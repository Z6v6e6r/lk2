import { isDeepStrictEqual } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { id, requireSale } from '../local-orders/order.js';
import { checkMode, mutations, principal, type OpenOptions } from '../open-seats/contract.js';
import { readOpenCreation } from '../open-seats/routes.js';
import {
  currentGrant,
  dayInput,
  readPlayerDay,
  readShiftDay,
  type OpenDaySession,
} from './directory.js';

// Resolve both proofs from one authenticated server request. A D07 principal
// alone has no grant ID or expiry. The day binding cannot supply D07 rights.
export type Current = (request: FastifyRequest) => ReturnType<OpenDaySession>;
export async function bindDaySubject(
  options: OpenOptions,
  request: FastifyRequest,
  session: Current,
  permission: 'games.play' | 'game_sales.roster.read',
) {
  async function verify() {
    checkMode(options);
    const scope = permission === 'games.play' ? 'user' : permission;
    const result = principal.safeParse(await options.authorize(request, scope));
    requireSale(result.success, 'FORBIDDEN');
    const grant = await currentGrant(() => session(request), permission);
    const { tenantId, actorId, tenantKey, stationId } = grant;
    requireSale(
      isDeepStrictEqual(result.data, { tenantId, actorId, tenantKey, stationId }),
      'FORBIDDEN',
    );
    return { subject: result.data, grant };
  }
  const initial = await verify();
  const current = async () => {
    const next = await verify();
    requireSale(isDeepStrictEqual(initial, next), 'FORBIDDEN');
    return next.grant;
  };
  return { current, subject: Object.freeze(initial.subject), grantId: initial.grant.grantId };
}

export async function bindShiftDay(
  options: OpenOptions,
  request: FastifyRequest,
  session: Current,
) {
  const { current } = await bindDaySubject(options, request, session, 'game_sales.roster.read');
  return { list: (day: string) => readShiftDay(options, current, day) };
}

const journalScope = principal.extend({ grantId: id, day: dayInput });
type Scope = Readonly<z.infer<typeof journalScope>>;
// Keys are opaque and case-sensitive to D07. Never normalize the key before
// reading its digest. D09 accepts only UUID pointers for this preview.
export const operationKeySchema = z
  .uuid()
  .refine((value) => id.safeParse(value).success && value === value.toLowerCase());
const pending = z.strictObject({
  draftId: id,
  operationKey: operationKeySchema,
  body: z.unknown(),
});
const source = journalScope.extend({
  complete: z.literal(true),
  entries: z.array(pending).max(100),
});
export type CreationJournal = (scope: Scope) => Promise<unknown>;

export async function bindPlayerDay(
  options: OpenOptions,
  request: FastifyRequest,
  day: string,
  session: Current,
  journal: CreationJournal,
) {
  dayInput.parse(day);
  const { current, subject, grantId } = await bindDaySubject(
    options,
    request,
    session,
    'games.play',
  );
  const scope = Object.freeze({ ...subject, grantId, day });
  async function check() {
    await current();
    requireSale((await options.canReadCreation(subject)) === true, 'FORBIDDEN');
    await current();
  }
  async function read() {
    await check();
    const snapshot = source.safeParse(await journal(scope));
    requireSale(snapshot.success);
    const { entries, complete, ...owner } = snapshot.data;
    requireSale(complete && isDeepStrictEqual(owner, scope), 'FORBIDDEN');
    const drafts = new Set<string>(),
      operations = new Set<string>();
    const originals = entries.map(({ draftId, operationKey, body }) => {
      requireSale(!drafts.has(draftId) && !operations.has(operationKey));
      drafts.add(draftId);
      operations.add(operationKey);
      const input = mutations.safeParse({ op: 'create', body });
      requireSale(input.success && input.data.op === 'create');
      return { draftId, operationKey, body: input.data.body };
    });
    await check();
    return originals;
  }
  return {
    async directory() {
      const result = await readPlayerDay(options, current, day);
      const entries = await read();
      requireSale(Date.parse(result.freshUntil) > Date.now(), 'FORBIDDEN');
      return {
        ...result,
        pendingCreations: entries.map(({ draftId, operationKey }) => ({ draftId, operationKey })),
      };
    },
    async lookupCreation(draftId: string, operationKey: string) {
      const draft = id.parse(draftId);
      operationKeySchema.parse(operationKey);
      const match = (row: z.infer<typeof pending>) =>
        row.draftId === draft && row.operationKey === operationKey;
      const original = (await read()).find(match);
      if (!original) return null;
      const receipt = await readOpenCreation(options, subject, original.body, operationKey);
      if (!receipt) {
        await check();
        return null;
      }
      const result = await readPlayerDay(options, current, day);
      requireSale(
        result.games.some((row) => row.gameId === receipt.gameId),
        'FORBIDDEN',
      );
      requireSale(isDeepStrictEqual(original, (await read()).find(match)));
      requireSale(Date.parse(result.freshUntil) > Date.now(), 'FORBIDDEN');
      return receipt;
    },
  };
}
