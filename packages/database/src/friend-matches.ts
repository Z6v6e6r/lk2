export type FriendSet = [string[], string[], number, number];
export interface SharedGame {
  id: string;
  kind: string;
  status: string;
  date: string;
  venue: string | null;
  confirmed: boolean;
  participants: string[] | null;
  sets: FriendSet[];
}
type Result = 'W' | 'L' | null;
export interface Meeting {
  id: string;
  date: string;
  venue: string | null;
  role: 'pair' | 'vs' | 'rotation' | 'unknown';
  pair: Result;
  vs: Result;
  scores: { own: number; other: number; partner: boolean }[];
}
function outcome(delta: number): Result {
  return delta > 0 ? 'W' : delta < 0 ? 'L' : null;
}
export function emptyRecord() {
  const stats = () => ({ wins: 0, losses: 0, last: '' });
  return { games: 0, last: '', venue: null as string | null, pair: stats(), vs: stats() };
}
export type FriendRecord = ReturnType<typeof emptyRecord>;

function validSheet(match: SharedGame, roster: Set<string>) {
  return (
    roster.size === 4 &&
    match.sets.length > 0 &&
    match.sets.every(([a, b, x, y]) => {
      const ids = [...a, ...b];
      return (
        a.length === 2 &&
        b.length === 2 &&
        new Set(ids).size === 4 &&
        ids.every((id) => roster.has(id)) &&
        [x, y].every((n) => Number.isSafeInteger(n) && n >= 0)
      );
    })
  );
}

function meeting(match: SharedGame, viewer: string, peer: string, valid: boolean): Meeting {
  const scores = valid
    ? match.sets.map(([a, b, x, y]) => {
        const left = a.includes(viewer);
        return { own: left ? x : y, other: left ? y : x, partner: (left ? a : b).includes(peer) };
      })
    : [];
  const result = (partner: boolean) =>
    outcome(
      scores.reduce(
        (sum, s) => (s.partner === partner ? sum + Math.sign(s.own - s.other) : sum),
        0,
      ),
    );
  const pair = scores.some((s) => s.partner),
    vs = scores.some((s) => !s.partner);
  return {
    id: match.id,
    date: match.date,
    venue: match.venue,
    role: pair && vs ? 'rotation' : pair ? 'pair' : vs ? 'vs' : 'unknown',
    pair: result(true),
    vs: result(false),
    scores,
  };
}

// Consume a newest-first stream. Retain one aggregate per player and only the requested detail page.
export function friendMatches(
  viewer: string,
  friends: Set<string>,
  detail?: string,
  after?: string,
) {
  const seen = new Set<string>();
  const records = new Map<string, FriendRecord>();
  const history: Meeting[] = [];
  let started = !after;
  const result = { total: 0, partial: false, records, history };
  function add(match: SharedGame) {
    if (match.kind !== 'GAME' || match.status !== 'COMPLETED' || seen.has(match.id)) return;
    seen.add(match.id);
    const roster = new Set(match.participants);
    if (!match.participants || roster.size !== match.participants.length || !roster.has(viewer)) {
      result.partial = true;
      return;
    }
    if (roster.size < 2) result.partial = true;
    const valid = match.confirmed && validSheet(match, roster);
    if (match.confirmed && !valid) result.partial = true;
    if ([...roster].some((id) => friends.has(id))) result.total++;
    for (const id of roster) {
      if (id === viewer) continue;
      const record = records.get(id) ?? emptyRecord();
      records.set(id, record);
      record.games++;
      if (!record.last) {
        record.last = match.date;
        record.venue = match.venue;
      }
      const item = meeting(match, viewer, id, valid);
      for (const role of ['pair', 'vs'] as const) {
        if (!item[role]) continue;
        record[role][item[role] === 'W' ? 'wins' : 'losses']++;
        record[role].last ||= match.date;
      }
      if (id === detail && history.length < 25) {
        if (started) history.push(item);
        if (item.id === after) started = true;
      }
    }
  }
  return { add, result };
}

export function leaders<T extends { userId: string; record: FriendRecord }>(
  friends: T[],
  role: 'pair' | 'vs',
) {
  const total = (row: T) => row.record[role].wins + row.record[role].losses;
  return friends
    .filter(total)
    .sort(
      (a, b) =>
        total(b) - total(a) ||
        b.record[role].last.localeCompare(a.record[role].last) ||
        a.userId.localeCompare(b.userId),
    )
    .slice(0, 5);
}
