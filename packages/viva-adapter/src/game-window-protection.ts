import { createHash } from 'node:crypto';
import { z } from 'zod';

const id = z.uuid();
const time = z.iso
  .datetime({ offset: true })
  .refine((v) => Number.isFinite(Date.parse(v)) && !/\.\d*[1-9]/.test(v));
const windowShape = {
  tenantId: id,
  stationId: id,
  courtId: id,
  intervalId: id,
  mappingVersion: z.int().positive(),
  poolVersion: z.int().positive(),
  startsAt: time,
  endsAt: time,
};
const windowSchema = z
  .strictObject(windowShape)
  .refine((v) => Date.parse(v.startsAt) < Date.parse(v.endsAt));
export type ProtectedWindow = z.infer<typeof windowSchema>;
export type ProtectionFinding = 'VERIFIED' | 'UNKNOWN' | 'CONFLICT' | 'LOST';

// The server resolves this binding from a single integration snapshot. It is never a client DTO.
const binding = z.strictObject({
  ...windowShape,
  studioId: id,
  roomId: id,
  proofIds: z.array(id).min(1).max(250),
});
const row = z.strictObject({
  id,
  studioId: id,
  roomId: id,
  canceled: z.boolean(),
  timeFrom: time,
  timeTo: time,
  title: z.string().optional(),
  comment: z.string().optional(),
  status: z.string().optional(),
  state: z.string().optional(),
  breakStatus: z.string().optional(),
  canceledAt: z.nullish(z.never()),
  cancelledAt: z.nullish(z.never()),
  cancelled: z.boolean().optional(),
  deleted: z.boolean().optional(),
  isCancelled: z.boolean().optional(),
  isCanceled: z.boolean().optional(),
  room: z.strictObject({ id }).optional(),
  court: z.strictObject({ id }).optional(),
  studio: z.strictObject({ id }).optional(),
  stationId: id.optional(),
  courtId: id.optional(),
  cancellationDate: z.nullish(z.never()),
  deletedAt: z.nullish(z.never()),
  roomPartGroup: z.nullish(z.never()),
  roomPartGroupId: z.nullish(z.never()),
  allocations: z.array(z.never()).nullish(),
  resources: z.array(z.never()).nullish(),
  rooms: z.array(z.never()).nullish(),
  roomIds: z.array(z.never()).nullish(),
  courts: z.array(z.never()).nullish(),
  courtIds: z.array(z.never()).nullish(),
});
const rows = z.array(row).max(999);
type Block = z.infer<typeof row>;
function valid(blocks: Block[], studioId: string) {
  return (
    new Set(blocks.map((b) => b.id.toLowerCase())).size === blocks.length &&
    blocks.every(
      (b) =>
        b.studioId === studioId &&
        Date.parse(b.timeFrom) < Date.parse(b.timeTo) &&
        [b.room?.id, b.court?.id, b.courtId].every((v) => v === undefined || v === b.roomId) &&
        [b.studio?.id, b.stationId].every((v) => v === undefined || v === studioId) &&
        [b.cancelled, b.deleted, b.isCanceled, b.isCancelled].every(
          (v) => v === undefined || v === b.canceled,
        ) &&
        [b.status, b.state, b.breakStatus].every(
          (v) =>
            v === undefined ||
            (b.canceled ? ['CANCELED', 'CANCELLED', 'DELETED'].includes(v) : v === 'ACTIVE'),
        ),
    )
  );
}
export type BreakBinding = z.infer<typeof binding>;
export function verifyPreblockedWindow(
  target: ProtectedWindow,
  trusted: BreakBinding,
  payload: unknown,
): ProtectionFinding {
  const t = windowSchema.safeParse(target),
    b = binding.safeParse(trusted),
    res = rows.safeParse(payload);
  if (!t.success || !b.success || !res.success) return 'UNKNOWN';
  if ((Object.keys(t.data) as (keyof ProtectedWindow)[]).some((k) => t.data[k] !== b.data[k]))
    return 'CONFLICT';
  const { proofIds, studioId, roomId } = b.data;
  if (!valid(res.data, studioId) || new Set(proofIds).size !== proofIds.length) return 'CONFLICT';
  const start = Date.parse(t.data.startsAt),
    end = Date.parse(t.data.endsAt);
  const active = res.data.filter(
    (v) =>
      !v.canceled &&
      v.roomId === roomId &&
      Date.parse(v.timeFrom) < end &&
      Date.parse(v.timeTo) > start,
  );
  if (active.some((v) => !proofIds.includes(v.id))) return 'CONFLICT';
  if (active.length !== proofIds.length) return 'LOST';
  let cursor = start;
  for (const part of active.sort((x, y) => Date.parse(x.timeFrom) - Date.parse(y.timeFrom))) {
    const from = Date.parse(part.timeFrom);
    if (from > cursor) return 'LOST';
    if (from < cursor) return 'CONFLICT';
    cursor = Date.parse(part.timeTo);
  }
  if (cursor > end) return 'CONFLICT';
  return cursor === end ? 'VERIFIED' : 'LOST';
}

// The tenant-bound transport must attest the end of pagination and the original
// server count. A raw array (including a seemingly correct first page) is not
// evidence that all conflicts were observed. Never infer total from array length.
const completeListing = z.strictObject({
  complete: z.literal(true),
  nextCursor: z.null(),
  total: z.int().min(0).max(999),
  items: z.array(z.unknown()).max(999),
});
export class VivaProtectionReader {
  private failures = 0;
  private until = 0;
  constructor(
    private readonly tenantId: string,
    private readonly read: (scope: Readonly<BreakBinding>, signal: AbortSignal) => Promise<unknown>,
    private readonly metric: (result: ProtectionFinding | 'OPEN') => void,
  ) {}
  async observe(target: ProtectedWindow, source: BreakBinding): Promise<ProtectionFinding> {
    const b = binding.safeParse(source);
    if (
      !b.success ||
      !windowSchema.safeParse(target).success ||
      target.tenantId !== this.tenantId ||
      (Object.keys(windowShape) as (keyof ProtectedWindow)[]).some((k) => target[k] !== b.data[k])
    )
      return 'CONFLICT';
    if (Date.now() < this.until) {
      this.metric('OPEN');
      return 'UNKNOWN';
    }
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), 3000);
    let finding: ProtectionFinding;
    try {
      const raw = await Promise.race([
        this.read(structuredClone(b.data), control.signal),
        new Promise<never>((_, reject) =>
          control.signal.addEventListener('abort', () => reject(new Error('timeout')), {
            once: true,
          }),
        ),
      ]);
      const listing = completeListing.safeParse(raw);
      finding =
        listing.success && listing.data.total === listing.data.items.length
          ? verifyPreblockedWindow(target, b.data, listing.data.items)
          : 'UNKNOWN';
    } catch {
      finding = 'UNKNOWN';
    } finally {
      clearTimeout(timer);
    }
    if (finding === 'UNKNOWN') {
      if (++this.failures >= 3) this.until = Date.now() + 30000;
    } else this.failures = 0;
    this.metric(finding);
    return finding;
  }
}

// Diagnostic for separately owned historical blocks only. ADR 0030 forbids sending even
// an apparently safe removal. A missing reply never authorizes a second create.
const receipt = z.strictObject({
  ownerId: id,
  originId: id,
  studioId: id,
  roomId: id,
  revision: z.int().positive(),
  startsAt: time,
  endsAt: time,
  providerId: id.nullable(),
  action: z.enum(['placed', 'removed']),
});
type BreakReceipt = z.infer<typeof receipt>;
export function historicalBlockMarker(ownerId: string, originId: string) {
  return (
    'PadlHub LK2 ' +
    createHash('sha256')
      .update('isolated/' + id.parse(ownerId) + '/' + id.parse(originId))
      .digest('hex')
      .slice(0, 32)
  );
}
export function inspectHistoricalBreak(
  expected: Omit<BreakReceipt, 'providerId' | 'action'>,
  saved: BreakReceipt | undefined,
  payload: unknown,
) {
  const r = receipt.safeParse(saved),
    raw = rows.safeParse(payload);
  if (!raw.success || !r.success || !valid(raw.data, r.data.studioId)) return 'UNKNOWN';
  const v = r.data;
  if (
    v.ownerId !== expected.ownerId ||
    v.originId !== expected.originId ||
    v.revision !== expected.revision ||
    v.studioId !== expected.studioId ||
    v.roomId !== expected.roomId ||
    v.startsAt !== expected.startsAt ||
    v.endsAt !== expected.endsAt ||
    Date.parse(v.startsAt) >= Date.parse(v.endsAt)
  )
    return 'CONFLICT';
  const marker = historicalBlockMarker(v.ownerId, v.originId);
  const marked = raw.data.filter((b) => b.comment === marker);
  if (marked.length > 1) return 'CONFLICT';
  const found = marked[0];
  if (!v.providerId) return found ? 'ORPHAN' : 'UNKNOWN';
  if (!found)
    return raw.data.some((b) => b.id === v.providerId)
      ? 'CONFLICT'
      : v.action === 'removed'
        ? 'REMOVED'
        : 'LOST';
  if (
    found.id !== v.providerId ||
    found.roomId !== v.roomId ||
    found.title !== '' ||
    Date.parse(found.timeFrom) !== Date.parse(v.startsAt) ||
    Date.parse(found.timeTo) !== Date.parse(v.endsAt)
  )
    return 'CONFLICT';
  return found.canceled
    ? v.action === 'removed'
      ? 'REMOVED'
      : 'LOST'
    : v.action === 'placed'
      ? 'PRESENT'
      : 'CONFLICT';
}
