import { createHash } from 'node:crypto';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const number = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 999;

function latestScore(game, rows, viewerId) {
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
  const members = game.participants.filter((p) => p?.id === viewerId);
  if (
    members.length
      ? members.length !== 1 || !['PAID', 'CONFIRMED'].includes(members[0].status)
      : game.organizer?.id !== viewerId || roster.organizerInMatch !== true
  )
    return null;
  return { status, result: row.sets.map((s) => s.left + ':' + s.right).join(', ') };
}

async function read(client, { viewerId, slots }) {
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
      'id source createdByFlow tenantKey status archived booking.startTs booking.endTs booking.timeFromIso booking.timeToIso booking.studioName booking.vivaExerciseId metadata.vivaExerciseId participants.id participants.status organizer.id resultId resultStatus resultLifecycleState',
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
          'id gameId tenantKey deleted source status lifecycleState effectiveState review.state submittedAtTs resultRosterSnapshot.members.id resultRosterSnapshot.organizerInMatch score.teamA score.teamB sets.left sets.right',
          500,
        )
      : [];
    return matches.map((g) =>
      g && ids.filter((id) => id === g.id).length === 1 ? latestScore(g, rows, viewerId) : null,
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
