// Enrich an explicitly final protocol only. No fallback from names, points totals or podium order.
type RecordFields = Record<string, unknown>;
function fields(value: unknown): value is RecordFields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

export function personalStatistics(tournament: RecordFields, row: RecordFields, id: string) {
  const { pointsFor, pointsAgainst, pointDiff, matchesPlayed } = row;
  const excluded =
    Array.isArray(tournament.ratingExclusions) &&
    tournament.ratingExclusions.some(
      (e) =>
        fields(e) && e.playerId === id && Array.isArray(e.scopes) && e.scopes.includes('community'),
    );
  if (
    row.disqualified === true ||
    row.noShow === true ||
    matchesPlayed === 0 ||
    /^(DNF|DNS|DQ|DSQ|DISQUALIFIED|NO_SHOW|WITHDRAWN)$/i.test(String(row.status))
  ) {
    return { ineligible: true as const };
  }
  if (!count(pointsFor) || !count(pointsAgainst)) return {};
  const pointsDiff = pointsFor - pointsAgainst;
  if (pointDiff != null && pointDiff !== pointsDiff) return {};
  return {
    pointsDiff,
    ...(count(matchesPlayed) && matchesPlayed > 0 && !excluded ? { played: true as const } : {}),
  };
}

export function publications(tournament: RecordFields) {
  const list = tournament.publishedCommunities;
  if (!Array.isArray(list) || list.length > 100) return [];
  const unique = new Map<string, { externalId: string; name: string }>();
  for (const pub of list) {
    if (
      !fields(pub) ||
      typeof pub.communityId !== 'string' ||
      typeof pub.communityName !== 'string'
    )
      continue;
    const externalId = pub.communityId.trim();
    const name = pub.communityName.trim();
    if (
      !/^[\w.:-]{1,128}$/.test(externalId) ||
      !name ||
      name.length > 160 ||
      /[\p{Cc}]/u.test(name)
    )
      continue;
    if (unique.has(externalId) && unique.get(externalId)?.name !== name) return [];
    unique.set(externalId, { externalId, name });
  }
  return [...unique.values()];
}

export function blocked(tournament: RecordFields, params: RecordFields, summary: RecordFields) {
  const finishedAgain = [params, summary].every(
    (r) =>
      r.finished === true &&
      r.manualFinish === true &&
      String(r.status).toLowerCase() === 'completed',
  );
  return [tournament, params, summary].some((source) => {
    if (source.cancelled === true || source.canceled === true || source.testMode === true)
      return true;
    return ['status', 'state', 'tournamentStatus'].some((key) => {
      const status = String(source[key]).trim().toLowerCase();
      // A second manual finish in LK1 leaves two stale aliases under params.
      if (finishedAgain && source === params && key !== 'status' && status === 'in_progress')
        return false;
      return /^(cancelled|canceled|pending|active|in_progress|draft|reopened)$/.test(status);
    });
  });
}

function byTotal(params: RecordFields) {
  for (const key of [
    'americanoStandingsSortMode',
    'standingsSortMode',
    'winnerSortMode',
    'sortMode',
    'rankBy',
  ]) {
    const mode = String(params[key]).trim().toLowerCase().replace(/\s+/g, '_');
    if (
      [
        'total_points',
        'points',
        'points_for',
        'pointsfor',
        'по_очкам',
        'набранные_очки',
        'набранныеочки',
      ].includes(mode)
    )
      return true;
    if (
      [
        'point_diff',
        'points_diff',
        'difference',
        'diff',
        'по_разнице',
        'разница',
        'разница_очков',
      ].includes(mode)
    )
      return false;
  }
  return false;
}

// Never infer partners from adjacent ranks. An incomplete pair protocol still
// has personal statistics, but a disputed place cannot award a medal.
export function pairRanks(
  tournament: RecordFields,
  params: RecordFields,
  rows: readonly {
    externalParticipantId: string;
    place: number;
    pointsDiff?: number;
    ineligible?: boolean;
  }[],
) {
  const type = String(tournament.tournamentType || params.tournamentType).toLowerCase();
  if (
    !['paired_americano', 'paired_mexicano'].includes(type) &&
    String(params.tournamentSubtype).toLowerCase() !== 'paired' &&
    String(params.mexicanoMode).toLowerCase() !== 'paired'
  )
    return undefined;
  const pairs = params.pairAssignments;
  if (!Array.isArray(pairs) || pairs.length > 100 || !rows.length || rows.length % 2) return null;
  const cycles = params.pairedAmericanoCycles;
  if (
    cycles != null &&
    (!fields(cycles) ||
      cycles.version !== 1 ||
      cycles.phase !== 'finished' ||
      !count(cycles.number) ||
      !count(cycles.revision) ||
      !count(cycles.completedCycles) ||
      !cycles.completedCycles ||
      cycles.completedCycles > cycles.number ||
      !count(cycles.roundsPerCycle) ||
      !cycles.roundsPerCycle ||
      !Array.isArray(tournament.rounds) ||
      cycles.completedCycles * cycles.roundsPerCycle > tournament.rounds.length)
  )
    return null;
  const byId = new Map(rows.map((row) => [row.externalParticipantId, row]));
  const ranks = new Map<string, number>();
  const partners = new Set<string>();
  const explicit = new Set(rows.map((r) => r.place)).size === rows.length / 2;
  const totals = new Map<string, number>();
  if (Array.isArray(tournament.standings))
    for (const raw of tournament.standings) {
      if (!fields(raw) || typeof raw.id !== 'string') continue;
      const total = raw.tournamentPoints ?? raw.totalPoints ?? raw.pointsFor;
      if (count(total)) totals.set(raw.id.trim(), total);
    }
  const teams: { ids: string[]; value: number; rank: number }[] = [];
  const useTotal = byTotal(params);
  for (const pair of pairs) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !pair.every((p) => typeof p === 'string' && p.trim())
    )
      return null;
    const [left, right] = pair.map((p) => String(p).trim());
    if (!left || !right || left === right || partners.has(left) || partners.has(right)) return null;
    partners.add(left);
    partners.add(right);
    const a = byId.get(left),
      b = byId.get(right);
    if (!a && !b) continue;
    if (!a || !b || a.ineligible || b.ineligible) return null;
    if (explicit) {
      if (a.place !== b.place || a.place > rows.length / 2 || teams.some((t) => t.rank === a.place))
        return null;
    }
    const first = useTotal ? totals.get(left) : a.pointsDiff,
      second = useTotal ? totals.get(right) : b.pointsDiff;
    if (!explicit && (first === undefined || second === undefined)) return null;
    teams.push({ ids: [left, right], value: (first ?? 0) + (second ?? 0), rank: a.place });
  }
  if (teams.length * 2 !== rows.length) return null;
  // LK1 orders by the sum of the primary metric. If the stored rank is
  // individual and this metric ties, head-to-head/seed data is required.
  if (!explicit) teams.sort((a, b) => b.value - a.value);
  teams.forEach((team, i) => {
    if (!explicit && (teams[i - 1]?.value === team.value || teams[i + 1]?.value === team.value))
      return;
    for (const id of team.ids) ranks.set(id, explicit ? team.rank : i + 1);
  });
  return ranks;
}
