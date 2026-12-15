import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';

export interface ArchivedGame {
  readonly status: 'CONFIRMED' | 'PENDING_REVIEW';
  readonly result: string;
}
export interface ArchiveSlot {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly venue: string;
  readonly key: string | null;
}

function request(payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection('/run/ph-history/archive.sock');
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => socket.destroy(new Error('archive timeout')), 7000);
    socket.on('connect', () => socket.end(payload));
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 8192) socket.destroy(new Error('archive overflow'));
      else chunks.push(chunk);
    });
    socket.once('error', reject);
    socket.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.once('close', () => {
      clearTimeout(timer);
      reject(new Error('archive closed'));
    });
  });
}

export async function readArchivedGames(
  input: { readonly viewerId: string; readonly slots: readonly ArchiveSlot[] },
  transport = request,
): Promise<ReadonlyMap<string, ArchivedGame>> {
  const slots = input.slots.map(({ start, end, venue, key }) => ({
    start,
    end,
    key,
    venue: createHash('sha256').update(venue.trim().toLowerCase()).digest('hex'),
  }));
  const response: unknown = JSON.parse(
    await transport(JSON.stringify({ viewerId: input.viewerId, slots })),
  );
  if (!Array.isArray(response) || response.length !== slots.length)
    throw new Error('archive response');
  const scores = new Map<string, ArchivedGame>();
  input.slots.forEach(({ id }, index) => {
    const row: unknown = response[index];
    if (row === null) return;
    if (
      typeof row !== 'object' ||
      !('status' in row) ||
      !('result' in row) ||
      Object.keys(row).length !== 2 ||
      (row.status !== 'CONFIRMED' && row.status !== 'PENDING_REVIEW') ||
      typeof row.result !== 'string' ||
      !/^\d{1,3}:\d{1,3}(?:, \d{1,3}:\d{1,3}){0,9}$/.test(row.result)
    )
      throw new Error('archive score');
    scores.set(id, { status: row.status, result: row.result });
  });
  return scores;
}
