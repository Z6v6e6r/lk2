type Raw = Record<string, unknown>;
function record(x: unknown): x is Raw {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}
function id(x: unknown) {
  return typeof x === 'string' ? x.trim() : '';
}
export function excludedStanding(row: Raw) {
  return (
    (row.matchesPlayed != null && (!count(row.matchesPlayed) || !row.matchesPlayed)) ||
    row.disqualified === true ||
    row.noShow === true ||
    /^(DNF|DNS|DQ|DSQ|DISQUALIFIED|NO_SHOW|WITHDRAWN)$/i.test(id(row.status))
  );
}
export function confirmedDifference(row: Raw) {
  const { pointsFor, pointsAgainst, pointDiff } = row;
  if (
    !count(pointsFor) ||
    !count(pointsAgainst) ||
    (pointDiff != null && pointDiff !== pointsFor - pointsAgainst) ||
    excludedStanding(row)
  )
    return;
  return pointsFor - pointsAgainst;
}

// LK1 deliberately leaves the generic status pending so a second rating worker
// cannot finalize FPR. Only the versioned, published inner protocol can confirm it.
export function completedFpr(tournament: Raw, params: Raw, summary: Raw, exercise: string) {
  const state = params.fpr6x25;
  if (
    !record(state) ||
    state.version !== 'fpr-6x25-1.1.0' ||
    state.status !== 'completed' ||
    state.testMode !== false ||
    state.tournamentId !== exercise ||
    params.sourceExerciseId !== exercise ||
    params.leagueResultStatus !== 'pending_community_recalculation' ||
    params.status !== 'awaiting_league_rules' ||
    summary.status !== 'awaiting_league_rules' ||
    ![tournament, params, summary].every(
      (source) =>
        !source.archived &&
        !source.testMode &&
        !source.cancelled &&
        !source.canceled &&
        ['state', 'status', 'tournamentStatus'].every(
          (k) => source[k] == null || source[k] === 'awaiting_league_rules',
        ),
    ) ||
    !(Date.parse(id(state.finishedAt)) <= Date.parse(id(tournament.updatedAt))) ||
    !Array.isArray(state.attempts) ||
    !state.attempts.every((a) => record(a) && ['closed', 'cancelled'].includes(id(a.status))) ||
    !Array.isArray(tournament.standings) ||
    tournament.standings.length > 200
  )
    return false;
  const participants = new Set<string>();
  let position = 0;
  let previous = 0;
  for (const row of tournament.standings as unknown[]) {
    if (!record(row) || !id(row.id) || participants.has(id(row.id))) return false;
    participants.add(id(row.id));
    if ((row.status === 'DNF' || row.status === 'no_matches') && row.rank === null) continue;
    position++;
    if (
      row.status !== 'active' ||
      !count(row.matchesPlayed) ||
      row.matchesPlayed === 0 ||
      confirmedDifference(row) === undefined ||
      !count(row.rank) ||
      (row.rank !== position && !(previous > 3 && row.rank === previous))
    )
      return false;
    previous = row.rank;
  }
  const closed = state.attempts.filter(
    (a: unknown): a is Raw => record(a) && a.status === 'closed',
  );
  const binding = state.communityRating;
  return (
    closed.length >= 6 &&
    closed.length <= 8 &&
    closed.every((a, i) => a.round === i + 1) &&
    record(binding) &&
    binding.policy === 'community-tournament-v1' &&
    binding.sourceExerciseId === exercise &&
    !!id(binding.communityId) &&
    !!id(binding.publicationId) &&
    Array.isArray(tournament.publishedCommunities) &&
    tournament.publishedCommunities.filter(
      (p) =>
        record(p) &&
        p.communityId === binding.communityId &&
        p.publicationId === binding.publicationId,
    ).length === 1
  );
}

export type LeagueFormat = 'AMERICANO' | 'MEXICANO' | 'PAIRED_AMERICANO' | 'PAIRED_MEXICANO';
export function leagueProtocol(tournament: Raw, params: Raw, rows: Raw[]) {
  const type = id(tournament.tournamentType || params.tournamentType).toLowerCase();
  const paired =
    ['paired_americano', 'paired_mexicano'].includes(type) ||
    [params.tournamentSubtype, params.mexicanoMode].some((v) => id(v).toLowerCase() === 'paired');
  const format: LeagueFormat | undefined = [
    'americano',
    'americano_classic',
    'paired_americano',
  ].includes(type)
    ? paired
      ? 'PAIRED_AMERICANO'
      : 'AMERICANO'
    : ['mexicano', 'mexicano_classic', 'paired_mexicano'].includes(type)
      ? paired
        ? 'PAIRED_MEXICANO'
        : 'MEXICANO'
      : undefined;
  const publications = Array.isArray(tournament.publishedCommunities)
    ? tournament.publishedCommunities
    : [];
  const publicationIds = [
    ...new Set(
      publications.flatMap((p: unknown) =>
        record(p) && id(p.publicationId) && id(p.communityId) && id(p.communityId).length <= 200
          ? [id(p.communityId)]
          : [],
      ),
    ),
  ].slice(0, 100);
  const pairRanks = paired ? rankPairs(params, rows, tournament.rounds) : undefined;
  return {
    paired,
    pairRanks,
    publicationIds,
    ...(format ? { format } : {}),
    ...(!paired
      ? { fieldSize: rows.length }
      : pairRanks && format
        ? { fieldSize: pairRanks.size / 2 }
        : {}),
  };
}

// LK1 monthlyPairPlaces: rank whole fixed pairs using the final totals, then direct
// encounters and the assignment seed. Individual positions never break a pair tie.
function rankPairs(params: Raw, rows: Raw[], rounds: unknown) {
  const assignments = params.pairAssignments;
  if (
    !Array.isArray(assignments) ||
    assignments.length * 2 !== rows.length ||
    !Array.isArray(rounds)
  )
    return;
  const mode =
    params.americanoStandingsSortMode ??
    params.standingsSortMode ??
    params.winnerSortMode ??
    params.sortMode ??
    params.rankBy ??
    'point_diff';
  if (mode !== 'total_points' && mode !== 'point_diff') return;
  const byId = new Map(rows.map((r) => [id(r.id), r]));
  const team = new Map<string, number>();
  const pairs = [];
  for (const pair of assignments) {
    if (!Array.isArray(pair) || pair.length !== 2) return;
    const seed: number = pairs.length;
    let total = 0,
      diff = 0,
      scored = 0,
      wins = 0;
    for (const member of pair) {
      const key = id(member),
        row = byId.get(key);
      if (!key || team.has(key) || !row) return;
      const delta = confirmedDifference(row);
      const points = row.tournamentPoints ?? row.totalPoints ?? row.pointsFor;
      if (
        delta === undefined ||
        !count(row.pointsFor) ||
        !count(row.wins) ||
        typeof points !== 'number' ||
        !Number.isFinite(points) ||
        points < 0 ||
        points > Number.MAX_SAFE_INTEGER / 100
      )
        return;
      team.set(key, seed);
      total += Math.round(points * 100);
      diff += delta;
      scored += row.pointsFor;
      wins += row.wins;
    }
    pairs.push({ seed, total, diff, scored, wins });
  }
  let limit = rounds.length;
  if (params.pairedAmericanoCycles != null) {
    const cycles = params.pairedAmericanoCycles;
    if (
      !record(cycles) ||
      cycles.version !== 1 ||
      !count(cycles.number) ||
      !count(cycles.revision) ||
      !count(cycles.completedCycles) ||
      cycles.completedCycles > cycles.number ||
      cycles.phase !== 'finished' ||
      !count(cycles.roundsPerCycle)
    )
      return;
    limit = cycles.completedCycles * cycles.roundsPerCycle;
    if (!limit || limit > rounds.length) return;
  }
  const side = (pair: unknown) => {
    if (!Array.isArray(pair) || pair.length !== 2) return;
    const [a, b] = pair.map((v: unknown) => id(record(v) ? v.id : v));
    if (!a || !b || a === b || team.get(a) !== team.get(b)) return;
    return team.get(a);
  };
  const direct = new Map<string, { wins: number; diff: number }>();
  for (const round of rounds.slice(0, limit)) {
    if (!record(round) || !Array.isArray(round.matches)) return;
    for (const m of round.matches) {
      if (!record(m)) return;
      if (m.score1 == null || m.score2 == null) continue;
      const a = side(m.pair1),
        b = side(m.pair2);
      if (a === undefined || b === undefined || a === b || !count(m.score1) || !count(m.score2))
        return;
      const key = Math.min(a, b) + '/' + Math.max(a, b);
      const d = (m.score1 - m.score2) * (a < b ? 1 : -1);
      const prev = direct.get(key) ?? { wins: 0, diff: 0 };
      direct.set(key, { wins: prev.wins + Math.sign(d), diff: prev.diff + d });
    }
  }
  pairs.sort((a, b) => {
    const meeting = direct.get(Math.min(a.seed, b.seed) + '/' + Math.max(a.seed, b.seed));
    const head = meeting ? (meeting.wins || meeting.diff) * (a.seed < b.seed ? -1 : 1) : 0;
    return (
      (mode === 'total_points' ? b.total - a.total : b.diff - a.diff) ||
      b.diff - a.diff ||
      b.total - a.total ||
      b.scored - a.scored ||
      b.wins - a.wins ||
      head ||
      a.seed - b.seed
    );
  });
  const ranks = new Map(pairs.map((p, i) => [p.seed, i + 1]));
  return new Map([...team].map(([key, seed]) => [key, ranks.get(seed)!]));
}
