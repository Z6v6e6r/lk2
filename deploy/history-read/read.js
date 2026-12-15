import { createHash } from 'node:crypto';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const number = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 999;

// Matches buildPublicMemberKey in LK1 fn_result_submit_build_query.js. Reject collisions
// within the verified roster. Never match players by display name or array order.
function publicMemberKey(key) {
  if (typeof key !== 'string' || !key || key.length > 256) return null;
  if (/^rm_[a-z0-9]+$/i.test(key)) return key;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return 'rm_' + (hash >>> 0).toString(36);
}

function scorecard(game, row) {
  const roster = row.resultRosterSnapshot;
  const members = roster.members;
  const published = row.rosterSnapshot?.members;
  const pairings = row.effectiveSetPairings;
  if (
    members.length !== 4 ||
    !Array.isArray(published) ||
    published.length !== 4 ||
    !Array.isArray(pairings) ||
    pairings.length !== row.sets.length ||
    new Set(members.map((m) => m?.id)).size !== 4
  )
    return;
  const keys = members.map((m) => publicMemberKey(m?.memberKey));
  if (keys.includes(null) || new Set(keys).size !== 4) return;
  const players = [];
  for (const [index, member] of members.entries()) {
    if (
      typeof member?.id !== 'string' ||
      !uuid.test(member.id) ||
      !playing(game, roster, member.id)
    )
      return;
    const player = published.find((p) => p?.memberKey === keys[index]);
    if (typeof player?.name !== 'string') return;
    const displayName = player.name.trim().split(/\s+/u)[0];
    if (displayName.length > 32 || !/^[\p{L}]{1,32}(?:[-’'][\p{L}]{1,20})?$/u.test(displayName))
      return;
    const levelValue = player.ratingNumeric;
    players.push({
      displayName,
      levelValue:
        Number.isFinite(levelValue) && levelValue >= 0 && levelValue <= 10 ? levelValue : null,
      photoKey: digest('phub-local-public-clone-v1:player:' + member.id.toLowerCase()),
    });
  }
  const slots = [];
  for (const [index, pair] of pairings.entries()) {
    if (pair?.setIndex !== index || !Array.isArray(pair.teamSlots) || pair.teamSlots.length !== 4)
      return;
    const positions = pair.teamSlots.map((p) => keys.indexOf(p?.memberKey));
    if (positions.includes(-1) || new Set(positions).size !== 4) return;
    slots.push(positions);
  }
  return { kind: game.settings?.ratingGame === true ? 'RATING' : 'FRIENDLY', players, slots };
}
function playing(game, roster, id) {
  const members = game.participants.filter((p) => p?.id === id);
  return members.length
    ? members.length === 1 && ['PAID', 'CONFIRMED'].includes(members[0].status)
    : game.organizer?.id === id && roster.organizerInMatch === true;
}

function latestScore(game, rows, viewerId, withCard) {
  const versions = rows.filter(
    (r) => r.gameId === game.id && r.tenantKey === null && r.deleted !== true,
  );
  if (!versions.length || versions.some((r) => !Number.isSafeInteger(r.submittedAtTs))) return null;
  versions.sort((a, b) => b.submittedAtTs - a.submittedAtTs);
  const [row, previous] = versions;
  const status = row.status;
  const roster = row.resultRosterSnapshot;
  if (
    previous?.submittedAtTs === row.submittedAtTs ||
    !row.id ||
    row.id !== game.resultId ||
    row.source === 'LK2' ||
    row.lifecycleState !== status ||
    game.resultStatus !== status ||
    game.resultLifecycleState !== status ||
    row.effectiveState !== 'EFFECTIVE' ||
    !(status === 'CONFIRMED' || (status === 'PENDING_REVIEW' && row.review?.state === 'OPEN')) ||
    !Array.isArray(roster?.members) ||
    roster.members.filter((m) => m?.id === viewerId).length !== 1 ||
    !number(row.score?.teamA) ||
    !number(row.score?.teamB) ||
    !Array.isArray(row.sets) ||
    !row.sets.length ||
    row.sets.length > 10 ||
    !row.sets.every((s) => number(s?.left) && number(s?.right))
  )
    return null;
  if (!playing(game, roster, viewerId)) return null;
  const card = withCard ? scorecard(game, row) : undefined;
  return {
    status,
    ...(card ? { card } : {}),
    result: row.sets.map((s) => s.left + ':' + s.right).join(', '),
  };
}

async function read(client, { viewerId, slots, format }) {
  const withCard = format === 'SCORECARD_V1';
  if (
    typeof viewerId !== 'string' ||
    !uuid.test(viewerId) ||
    !Array.isArray(slots) ||
    !slots.length ||
    slots.length > 50 ||
    !slots.every(
      ({ start, end, venue, key }) =>
        Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) &&
        start > 0 &&
        start < end &&
        end <= Date.now() &&
        typeof venue === 'string' &&
        /^[a-f0-9]{64}$/.test(venue) &&
        (key === null || (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))),
    )
  )
    throw Error('request');
  const session = client.startSession({ snapshot: true });
  try {
    const db = client.db('games');
    async function fetchRows(collection, filter, fields, limit) {
      const projection = Object.fromEntries(fields.split(' ').map((k) => [k, 1]));
      const rows = await db
        .collection(collection)
        .find(filter, { session, maxTimeMS: 1500, projection: { _id: 0, ...projection } })
        .limit(limit + 1)
        .toArray();
      if (rows.length > limit) throw Error('limit');
      return rows;
    }
    const games = await fetchRows(
      'lk_games',
      {
        source: 'padlhub_lk',
        createdByFlow: true,
        tenantKey: { $type: 'null' },
        status: 'PAID',
        archived: false,
        'booking.startTs': { $in: slots.map((s) => s.start) },
        $or: [{ 'participants.id': viewerId }, { 'organizer.id': viewerId }],
      },
      'id source createdByFlow tenantKey status archived booking.startTs booking.endTs booking.timeFromIso booking.timeToIso booking.studioName booking.vivaExerciseId metadata.vivaExerciseId participants.id participants.status organizer.id resultId resultStatus resultLifecycleState' +
        (withCard ? ' settings.ratingGame' : ''),
      100,
    );
    const matches = slots.map(({ start, end, venue, key }) => {
      const candidates = games.filter((g) => {
        const b = g.booking;
        return (
          g.source === 'padlhub_lk' &&
          g.createdByFlow === true &&
          g.tenantKey === null &&
          g.status === 'PAID' &&
          g.archived === false &&
          typeof g.id === 'string' &&
          g.id &&
          Array.isArray(g.participants) &&
          (g.participants.some((p) => p?.id === viewerId) || g.organizer?.id === viewerId) &&
          b?.startTs === start &&
          b.endTs === end &&
          Date.parse(b.timeFromIso) === start &&
          Date.parse(b.timeToIso) === end &&
          typeof b.studioName === 'string' &&
          digest(b.studioName.trim().toLowerCase()) === venue &&
          typeof b.vivaExerciseId === 'string' &&
          uuid.test(b.vivaExerciseId) &&
          b.vivaExerciseId === g.metadata?.vivaExerciseId &&
          (key === null ||
            key ===
              digest('phub-local-public-clone-v1:viva-exercise:' + b.vivaExerciseId.toLowerCase()))
        );
      });
      return candidates.length === 1 ? candidates[0] : null;
    });
    const ids = matches.filter(Boolean).map((g) => g.id);
    const rows = ids.length
      ? await fetchRows(
          'lk_game_results',
          { tenantKey: { $type: 'null' }, gameId: { $in: ids }, deleted: { $ne: true } },
          'id gameId tenantKey deleted source status lifecycleState effectiveState review.state submittedAtTs resultRosterSnapshot.members.id resultRosterSnapshot.organizerInMatch score.teamA score.teamB sets.left sets.right' +
            (withCard
              ? ' resultRosterSnapshot.members.memberKey rosterSnapshot.members.memberKey rosterSnapshot.members.name rosterSnapshot.members.ratingNumeric effectiveSetPairings.setIndex effectiveSetPairings.teamSlots.memberKey'
              : ''),
          500,
        )
      : [];
    return matches.map((g) =>
      g && ids.filter((id) => id === g.id).length === 1
        ? latestScore(g, rows, viewerId, withCard)
        : null,
    );
  } finally {
    await session.endSession();
  }
}
export { read };
async function main() {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.HISTORY_DB, {
    maxPoolSize: 1,
    retryReads: false,
    serverSelectionTimeoutMS: 1500,
    socketTimeoutMS: 2000,
    connectTimeoutMS: 1500,
  });
  try {
    let data = '';
    for await (const chunk of process.stdin) {
      data += chunk;
      if (data.length > 16384) throw Error('limit');
    }
    process.stdout.write(JSON.stringify(await read(client, JSON.parse(data))));
  } finally {
    await client.close();
  }
}
if (process.argv[1] === undefined)
  main().catch(() => {
    process.exitCode = 1;
  });
