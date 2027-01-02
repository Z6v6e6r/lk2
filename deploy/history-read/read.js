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

function scorecard(game, row, pairings = row.effectiveSetPairings) {
  const roster = row.resultRosterSnapshot;
  const members = roster.members;
  const published = row.rosterSnapshot?.members;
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

// A V1 submission has no V2 review or revision envelope. Missing or invalid
// V2 fields alone are never evidence that a result is V1.
function originalSubmission(row, game, slot) {
  const exercise = game.booking.vivaExerciseId;
  return (
    slot.key !== null &&
    row.deleted === false &&
    row.source == null &&
    (row.resultModelVersion === undefined || row.resultModelVersion === 1) &&
    row.effectiveState === undefined &&
    row.review === undefined &&
    row.lineageRootResultId === undefined &&
    row.supersedesResultId === undefined &&
    row.scoreRevision === undefined &&
    !row.disputedBy &&
    !row.disputedAt &&
    !row.disputedAtTs &&
    !row.correctionContext &&
    typeof row.resultSignature === 'string' &&
    row.resultSignature.length > 0 &&
    row.submittedAtTs >= slot.end &&
    row.submittedAtTs <= Date.now() &&
    (row.status === 'CONFIRMED'
      ? Number.isSafeInteger(row.confirmedAtTs) &&
        row.confirmedAtTs >= row.submittedAtTs &&
        row.confirmedAtTs <= Date.now()
      : row.status === 'PENDING_REVIEW' &&
        row.confirmedAtTs == null &&
        !row.confirmedAt &&
        !row.confirmedBy) &&
    (exercise === null ? row.vivaExerciseId === null : row.vivaExerciseId === exercise)
  );
}

function latestScore(game, rows, viewerId, withCard, slot) {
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
  const legacy = row.effectiveState === undefined;
  let card;
  if (legacy) {
    if (!withCard || versions.length !== 1 || !originalSubmission(row, game, slot)) return null;
    card = scorecard(
      game,
      row,
      row.effectiveSetPairings === undefined ? row.setPairings : row.effectiveSetPairings,
    );
    if (!card) return null;
  } else {
    if (
      game.booking.vivaExerciseId == null ||
      game.booking.vivaExerciseId !== game.metadata?.vivaExerciseId ||
      row.effectiveState !== 'EFFECTIVE' ||
      !(status === 'CONFIRMED' || (status === 'PENDING_REVIEW' && row.review?.state === 'OPEN'))
    )
      return null;
    if (withCard) card = scorecard(game, row);
  }
  return {
    status,
    ...(card ? { card } : {}),
    result: row.sets.map((s) => s.left + ':' + s.right).join(', '),
  };
}

function validLevel(value) {
  return (
    Number.isFinite(value) && Math.round(value * 1e5) / 1e5 === value && value >= 1 && value <= 7
  );
}
function category(row) {
  const type = row.eventType;
  if (row.change.before === null) return 'INITIAL';
  if (
    /CORRECTION|REVERTED|ANNULLED|MANUALLY_CHANGED|RECONCIL|START_RATING_CHANGED/.test(type) ||
    row.source?.kind === 'ADMIN_MANUAL'
  )
    return 'CORRECTION';
  if (
    type.startsWith('TOURNAMENT_') ||
    row.source?.kind === 'TOURNAMENT' ||
    row.source?.domain?.startsWith('TOURNAMENT')
  )
    return 'TOURNAMENT';
  if (
    type.startsWith('GAME_RESULT_') ||
    row.source?.kind === 'GAME' ||
    row.source?.domain?.startsWith('GAME_RESULT')
  )
    return 'GAME';
  return 'OTHER';
}
const pageSize = 10;
async function readLevels(client, input) {
  const { viewerId: clientId, after: pos } = input;
  if (
    Object.keys(input).sort().join(',') !== 'after,format,viewerId' ||
    typeof clientId !== 'string' ||
    !uuid.test(clientId) ||
    (pos !== null &&
      (!pos ||
        typeof pos !== 'object' ||
        Object.keys(pos).sort().join(',') !== 'at,binding,id' ||
        typeof pos.at !== 'string' ||
        new Date(pos.at).toISOString() !== pos.at ||
        typeof pos.id !== 'string' ||
        !/^[A-Za-z0-9._:~-]{1,256}$/.test(pos.id) ||
        typeof pos.binding !== 'string' ||
        !/^[0-9a-f]{32}$/.test(pos.binding)))
  )
    throw Error('request');
  const session = client.startSession({ snapshot: true });
  const options = { session, signal: AbortSignal.timeout(5500), maxTimeMS: 2000 };
  try {
    const db = client.db('games');
    const states = await db
      .collection('player_rating_state')
      .find(
        { clientId },
        { ...options, projection: { _id: 0, clientId: 1, playerKey: 1, ownership: 1 } },
      )
      .limit(2)
      .toArray();
    const state = states[0];
    if (!state && !pos) return { items: [], next: null };
    if (
      !state ||
      states.length !== 1 ||
      state.ownership !== 'CUP_CANONICAL' ||
      state.clientId !== clientId ||
      typeof state.playerKey !== 'string' ||
      !state.playerKey
    )
      throw new Error('HISTORY_IDENTITY_UNAVAILABLE');
    const binding = digest('cup-level-history-v1:' + clientId + ':' + state.playerKey).slice(0, 32);
    if (pos && binding !== pos.binding) throw Error('binding');

    // The CUP index orders a player's events by time. Only sort a timestamp
    // bucket on Mongo when it straddles the page boundary.
    const events = db.collection('rating_events');
    const filter = {
      'player.key': state.playerKey,
      $expr: {
        $or: [
          { $ne: ['$change.before', '$change.after'] },
          { $ne: ['$change.gradeBefore', '$change.gradeAfter'] },
        ],
      },
    };
    const fields = {
      ...options,
      projection: {
        _id: 0,
        id: 1,
        occurredAt: 1,
        eventType: 1,
        'player.key': 1,
        'player.clientId': 1,
        'change.before': 1,
        'change.after': 1,
        'change.gradeAfter': 1,
        'formula.version': 1,
        'source.kind': 1,
        'source.domain': 1,
      },
    };
    const rows = await events
      .find(
        {
          ...filter,
          ...(pos
            ? {
                occurredAt: { $lte: pos.at },
                $or: [{ occurredAt: { $lt: pos.at } }, { occurredAt: pos.at, id: { $gt: pos.id } }],
              }
            : {}),
        },
        fields,
      )
      .sort({ occurredAt: -1 })
      .limit(pageSize + 1)
      .toArray();
    const boundary = rows[pageSize]?.occurredAt;
    let page = rows.slice(0, pageSize);
    if (typeof boundary === 'string' && page.at(-1)?.occurredAt === boundary) {
      const newer = page.filter((row) => row.occurredAt !== boundary);
      const tied = await events
        .find(
          {
            ...filter,
            occurredAt: boundary,
            ...(pos?.at === boundary ? { id: { $gt: pos.id } } : {}),
          },
          fields,
        )
        .sort({ id: 1 })
        .limit(pageSize - newer.length)
        .toArray();
      page = [...newer, ...tied];
      if (page.length !== pageSize) throw new Error('HISTORY_PAGE_INVALID');
    }
    page.sort((a, b) =>
      a.occurredAt === b.occurredAt
        ? a.id === b.id
          ? 0
          : a.id < b.id
            ? -1
            : 1
        : a.occurredAt > b.occurredAt
          ? -1
          : 1,
    );
    const items = page.map((row) => {
      const { before, after, gradeAfter } = row.change;
      if (
        row.player.key !== state.playerKey ||
        (row.player.clientId != null && row.player.clientId !== clientId) ||
        typeof row.id !== 'string' ||
        !/^[A-Za-z0-9._:~-]{1,256}$/.test(row.id) ||
        typeof row.occurredAt !== 'string' ||
        new Date(row.occurredAt).toISOString() !== row.occurredAt ||
        !validLevel(after) ||
        (before !== null && !validLevel(before)) ||
        !['D', 'D+', 'C', 'C+', 'B', 'B+', 'A'].includes(gradeAfter)
      )
        throw new Error('HISTORY_EVENT_INVALID');
      return {
        changedAt: row.occurredAt,
        levelLabel: gradeAfter,
        legacyTournament:
          (row.source?.domain === 'TOURNAMENT' &&
            row.formula?.version === 'tournament-rating-v1' &&
            row.eventType.startsWith('TOURNAMENT_RATING_')) ||
          (row.eventType === 'RATING_BOOTSTRAPPED_FROM_TOURNAMENT' &&
            row.source?.domain === 'TOURNAMENT_BOOTSTRAP' &&
            row.formula?.version == null),
        levelValue: after,
        previousValue: before,
        kind: category(row),
      };
    });
    const last = page.at(-1);
    return {
      items,
      next: rows.length > pageSize && last ? { at: last.occurredAt, id: last.id, binding } : null,
    };
  } finally {
    await session.endSession();
  }
}

function matchesOccurrence(game, slot, withCard) {
  const exercise = game.booking.vivaExerciseId;
  const metadata = game.metadata?.vivaExerciseId;
  if (typeof exercise === 'string' && uuid.test(exercise)) {
    if (metadata !== exercise && !(withCard && slot.key && metadata === undefined)) return false;
    return (
      slot.key === null ||
      slot.key === digest('phub-local-public-clone-v1:viva-exercise:' + exercise.toLowerCase())
    );
  }
  // Early bookings lack an exercise ID. Only a server-bound exact booking
  // can match them. A present but conflicting exercise always wins a veto.
  const ids = game.metadata?.bookingIds;
  return (
    withCard &&
    exercise === null &&
    metadata === undefined &&
    !!slot.key &&
    !!slot.booking &&
    Array.isArray(ids) &&
    ids.filter(
      (id) =>
        typeof id === 'string' &&
        uuid.test(id) &&
        digest('phub-history:booking:' + id.toLowerCase()) === slot.booking,
    ).length === 1
  );
}

async function read(client, input) {
  if (input?.format === 'LEVEL_CHANGES_V1') return readLevels(client, input);
  const { viewerId, slots, format } = input;
  const withCard = format === 'SCORECARD_V1' || format === 'SCORECARD_V2';
  if (
    typeof viewerId !== 'string' ||
    !uuid.test(viewerId) ||
    !Array.isArray(slots) ||
    !slots.length ||
    slots.length > 50 ||
    !slots.every(
      ({ start, end, venue, key, booking }) =>
        (format === 'SCORECARD_V2'
          ? booking === null || (typeof booking === 'string' && /^[a-f0-9]{64}$/.test(booking))
          : booking === undefined) &&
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
        (withCard ? ' settings.ratingGame' : '') +
        (format === 'SCORECARD_V2' ? ' metadata.bookingIds' : ''),
      100,
    );
    const matches = slots.map((slot) => {
      const { start, end, venue } = slot;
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
          matchesOccurrence(g, slot, withCard)
        );
      });
      return candidates.length === 1 ? candidates[0] : null;
    });
    const ids = matches.filter(Boolean).map((g) => g.id);
    const rows = ids.length
      ? await fetchRows(
          'lk_game_results',
          { tenantKey: { $type: 'null' }, gameId: { $in: ids }, deleted: { $ne: true } },
          'id gameId tenantKey deleted source status lifecycleState effectiveState review submittedAtTs resultRosterSnapshot.members.id resultRosterSnapshot.organizerInMatch score.teamA score.teamB sets.left sets.right' +
            (withCard
              ? ' resultRosterSnapshot.members.memberKey rosterSnapshot.members.memberKey rosterSnapshot.members.name rosterSnapshot.members.ratingNumeric effectiveSetPairings.setIndex effectiveSetPairings.teamSlots.memberKey' +
                ' resultModelVersion scoreRevision lineageRootResultId supersedesResultId disputedAt disputedAtTs disputedBy correctionContext resultSignature confirmedAt confirmedAtTs confirmedBy vivaExerciseId setPairings.setIndex setPairings.teamSlots.memberKey'
              : ''),
          500,
        )
      : [];
    return matches.map((g, index) =>
      g && ids.filter((id) => id === g.id).length === 1
        ? latestScore(g, rows, viewerId, withCard, slots[index])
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
