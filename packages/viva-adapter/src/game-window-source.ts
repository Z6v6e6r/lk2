import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  VivaProtectionReader,
  type BreakBinding,
  type ProtectionFinding,
} from './game-window-protection.js';

const dayMs = 86400000;
const limit = 8 * 1024 * 1024;
const moscowDay = (ms: number) => new Date(ms + 3 * 3600000).toISOString().slice(0, 10);

// A plain array does not prove that the backend returned all records. This
// attestation must come from an independent server source, never items.length.
const manifest = z.strictObject({
  correlationId: z.uuid(),
  tenantId: z.uuid(),
  studioId: z.uuid(),
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
  total: z.int().min(0).max(999),
  complete: z.literal(true),
  nextCursor: z.null(),
  bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
});
type Query = Pick<
  z.infer<typeof manifest>,
  'correlationId' | 'tenantId' | 'studioId' | 'dateFrom' | 'dateTo'
>;
type Access = { binding: BreakBinding; expiresAt: string; token: string };
export type BreakReadPort = {
  // Pinned server credential and exact mapping for this one observation.
  current(signal: AbortSignal): Promise<Access | null>;
  // Does not receive the response or its length.
  attest(query: Readonly<Query>, signal: AbortSignal): Promise<unknown>;
  metric(state: ProtectionFinding | 'OPEN'): void;
} & ({ mode: 'test'; transport: typeof fetch } | { mode: 'read_only'; transport?: never });

async function body(response: Response, signal: AbortSignal) {
  const stream = response.body?.getReader();
  if (!stream) throw Error('INVALID_BREAK_LIST');
  try {
    const headers = response.headers;
    if (
      response.status !== 200 ||
      response.redirected ||
      !/^application\/json(?:\s*;|$)/i.test(headers.get('content-type') ?? '') ||
      ['content-range', 'link', 'x-next-cursor', 'x-next-page'].some((k) => headers.has(k)) ||
      Number(headers.get('content-length')) > limit
    )
      throw Error('INVALID_BREAK_LIST');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      signal.throwIfAborted();
      const part = await stream.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw Error('INVALID_BREAK_LIST');
      chunks.push(part.value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await stream.cancel().catch(() => undefined);
  }
}

// Server-only, deliberately unregistered. Keep this instance across polls
// so that consecutive source failures open the existing circuit breaker.
export function createVivaBreakReader(tenantId: string, port: BreakReadPort) {
  const mode = port.mode;
  const transport =
    mode === 'test' ? port.transport : mode === 'read_only' ? globalThis.fetch : undefined;
  if (!transport || !z.uuid().safeParse(tenantId).success) throw Error('DISABLED_BREAK_READ');
  return new VivaProtectionReader(
    tenantId,
    async (binding, signal) => {
      const start = Date.parse(binding.startsAt),
        end = Date.parse(binding.endsAt);
      const day = moscowDay(start);
      if (day !== moscowDay(end - 1) || Date.now() >= start) return null;
      const query = Object.freeze({
        correlationId: randomUUID(),
        tenantId,
        studioId: binding.studioId,
        dateFrom: moscowDay(start - dayMs),
        dateTo: day,
      });
      const access = await port.current(signal);
      if (
        !access ||
        !isDeepStrictEqual(access.binding, binding) ||
        !z.iso.datetime({ offset: true }).safeParse(access.expiresAt).success ||
        !(Date.parse(access.expiresAt) > Date.now()) ||
        typeof access.token !== 'string' ||
        !/^\S+$/.test(access.token)
      )
        return null;
      const pinned = structuredClone(access);
      signal.throwIfAborted();
      const url = new URL('https://api.vivacrm.ru/api/v1/breaks');
      url.search = new URLSearchParams({
        studioId: query.studioId,
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
        includeCanceled: 'false',
      }).toString();
      const response = await transport(url, {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer ' + pinned.token,
          'X-Correlation-ID': query.correlationId,
        },
        signal,
      });
      const bytes = await body(response, signal);
      signal.throwIfAborted();
      const proof = manifest.safeParse(await port.attest(query, signal));
      if (!proof.success) return null;
      const { bodySha256, complete, total, nextCursor, ...owner } = proof.data;
      if (
        !isDeepStrictEqual(owner, query) ||
        createHash('sha256').update(bytes).digest('hex') !== bodySha256
      )
        return null;
      const items: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!Array.isArray(items) || items.length !== total) return null;
      signal.throwIfAborted();
      if (
        !isDeepStrictEqual(await port.current(signal), pinned) ||
        Date.parse(pinned.expiresAt) <= Date.now() ||
        Date.now() >= start
      )
        return null;
      return { complete, total, nextCursor, items };
    },
    (state) => port.metric(state),
  );
}
