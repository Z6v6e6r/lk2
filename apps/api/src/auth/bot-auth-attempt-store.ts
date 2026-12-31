import type { BotLoginBinding } from '@phub/database';
import type Redis from 'ioredis';

export type BotAuthProvider = 'MAX' | 'TELEGRAM';

export type BotAuthAttemptState =
  'CREATED' | 'PRESENCE_VERIFIED' | 'APPROVED' | 'CONSUMED' | 'CANCELLED' | 'FAILED';

/** Ephemeral browser-bound login attempt. It never contains a session credential. */
export interface BotAuthAttempt {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantKey: string;
  readonly provider: BotAuthProvider;
  readonly state: BotAuthAttemptState;
  readonly revision: number;
  readonly browserSecretHash: string;
  readonly requestHash: string;
  readonly presenceCodeHash: string;
  readonly presenceAttempts: number;
  readonly expiresAt: string;
  readonly publicOfferVersion: string;
  readonly personalDataPolicyVersion: string;
  readonly providerSubject?: string;
  readonly providerChatId?: string;
  readonly providerDisplayName?: string;
  readonly phoneE164?: string;
  readonly requestedPhone?: string;
  readonly directLogin?: BotLoginBinding;
  readonly userId?: string;
  readonly proofNonce?: string;
  readonly returnExpiresAt?: string;
  readonly completionAttempts?: number;
  readonly consumedByIdempotencyHash?: string;
}

export interface BotAuthAttemptStore {
  create(
    attempt: BotAuthAttempt,
    ttlSeconds: number,
    phoneKey?: string,
  ): Promise<boolean | 'limited'>;
  get(id: string): Promise<BotAuthAttempt | undefined>;
  /** Compare-and-set on revision; returns false when another request changed the attempt. */
  save(attempt: BotAuthAttempt, expectedRevision: number, ttlSeconds: number): Promise<boolean>;
  remove(id: string): Promise<void>;
}

const KEY_PREFIX = 'phub:auth:bot:attempt:';

function attemptKey(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

const STATE_VALUES = new Set<BotAuthAttemptState>([
  'CREATED',
  'PRESENCE_VERIFIED',
  'APPROVED',
  'CONSUMED',
  'CANCELLED',
  'FAILED',
]);

function parseAttempt(raw: string | null): BotAuthAttempt | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<BotAuthAttempt>;
    if (
      typeof value.id !== 'string' ||
      typeof value.tenantId !== 'string' ||
      typeof value.tenantKey !== 'string' ||
      (value.provider !== 'MAX' && value.provider !== 'TELEGRAM') ||
      !value.state ||
      !STATE_VALUES.has(value.state) ||
      !Number.isSafeInteger(value.revision) ||
      typeof value.browserSecretHash !== 'string' ||
      typeof value.requestHash !== 'string' ||
      typeof value.presenceCodeHash !== 'string' ||
      !Number.isSafeInteger(value.presenceAttempts) ||
      typeof value.expiresAt !== 'string' ||
      typeof value.publicOfferVersion !== 'string' ||
      typeof value.personalDataPolicyVersion !== 'string'
    ) {
      return undefined;
    }
    return value as BotAuthAttempt;
  } catch {
    return undefined;
  }
}

export class RedisBotAuthAttemptStore implements BotAuthAttemptStore {
  public constructor(private readonly redis: Redis) {}

  public async create(
    attempt: BotAuthAttempt,
    ttlSeconds: number,
    phoneKey?: string,
  ): Promise<boolean | 'limited'> {
    if (phoneKey) {
      // Only a new attempt spends quota. Include unknown numbers to avoid an account oracle.
      const key = 'phub:auth:bot:phone:' + phoneKey;
      const result = await this.redis.eval(
        `if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
         if redis.call('EXISTS', KEYS[2]) == 1 or tonumber(redis.call('GET', KEYS[3]) or '0') >= 6 then return -1 end
         redis.call('SET', KEYS[2], '1', 'EX', 60)
         if redis.call('INCR', KEYS[3]) == 1 then redis.call('EXPIRE', KEYS[3], 3600) end
         redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
         return 1`,
        3,
        attemptKey(attempt.id),
        key,
        key + ':hour',
        JSON.stringify(attempt),
        ttlSeconds,
      );
      return result === -1 ? 'limited' : result === 1;
    }
    const result = await this.redis.set(
      attemptKey(attempt.id),
      JSON.stringify(attempt),
      'EX',
      ttlSeconds,
      'NX',
    );
    return result === 'OK';
  }

  public async get(id: string): Promise<BotAuthAttempt | undefined> {
    return parseAttempt(await this.redis.get(attemptKey(id)));
  }

  public async save(
    attempt: BotAuthAttempt,
    expectedRevision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const result = await this.redis.eval(
      "local raw = redis.call('GET', KEYS[1]) " +
        'if not raw then return 0 end ' +
        'local current = cjson.decode(raw) ' +
        'if tonumber(current.revision) ~= tonumber(ARGV[1]) then return 0 end ' +
        "redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3])) " +
        'return 1',
      1,
      attemptKey(attempt.id),
      String(expectedRevision),
      JSON.stringify(attempt),
      String(ttlSeconds),
    );
    return result === 1;
  }

  public async remove(id: string): Promise<void> {
    await this.redis.del(attemptKey(id));
  }
}

export class MemoryBotAuthAttemptStore implements BotAuthAttemptStore {
  private readonly values = new Map<string, BotAuthAttempt>();

  public create(
    attempt: BotAuthAttempt,
    ttlSeconds: number,
    phoneKey?: string,
  ): Promise<boolean | 'limited'> {
    void ttlSeconds;
    void phoneKey;
    if (this.values.has(attempt.id)) return Promise.resolve(false);
    this.values.set(attempt.id, { ...attempt });
    return Promise.resolve(true);
  }

  public get(id: string): Promise<BotAuthAttempt | undefined> {
    const attempt = this.values.get(id);
    return Promise.resolve(attempt ? { ...attempt } : undefined);
  }

  public save(
    attempt: BotAuthAttempt,
    expectedRevision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    void ttlSeconds;
    const current = this.values.get(attempt.id);
    if (!current || current.revision !== expectedRevision) return Promise.resolve(false);
    this.values.set(attempt.id, { ...attempt });
    return Promise.resolve(true);
  }

  public remove(id: string): Promise<void> {
    this.values.delete(id);
    return Promise.resolve();
  }
}
