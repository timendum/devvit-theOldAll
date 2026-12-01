import { redis } from "@devvit/web/server";

/**
 * Narrow Redis interface used by every store. The Devvit adapter is `devvitRedis`;
 * tests use the in-memory fake (`fakeRedis.ts`). Capability findings: `capabilities.ts`.
 */

export interface ZMemberScore {
  member: string;
  score: number;
}

export interface SetOptionsPort {
  /** Only set when the key does not exist. */
  nx?: boolean;
  /** Absolute expiry. */
  expiration?: Date;
  /**
   * Keep the key's existing TTL. KEEPTTL is not in the Devvit types, so the adapter
   * emulates it (read `expireTime`, then set with that expiration). Not atomic outside
   * watch/multi/exec: callers that need atomicity must watch the key.
   */
  keepTtl?: boolean;
}

export interface ZRangeByRankOptions {
  reverse?: boolean;
}

export interface ZRangeByScoreOptions {
  reverse?: boolean;
  limit?: { offset: number; count: number };
}

export interface HScanResult {
  cursor: number;
  entries: { field: string; value: string }[];
}

export interface ZScanResult {
  cursor: number;
  members: ZMemberScore[];
}

/** Commands queued inside a transaction. Queued commands run on `exec`. */
export interface TxPort {
  multi(): Promise<void>;
  set(key: string, value: string, options?: { expiration?: Date }): Promise<TxPort>;
  del(...keys: string[]): Promise<TxPort>;
  expire(key: string, seconds: number): Promise<TxPort>;
  hSet(key: string, fieldValues: Record<string, string>): Promise<TxPort>;
  zAdd(key: string, ...members: ZMemberScore[]): Promise<TxPort>;
  zRem(key: string, members: string[]): Promise<TxPort>;
  zRemRangeByRank(key: string, start: number, stop: number): Promise<TxPort>;
  /** Results of the queued commands, or `null` when a watched key changed (aborted). */
  exec(): Promise<unknown[] | null>;
  discard(): Promise<void>;
}

export interface RedisPort {
  get(key: string): Promise<string | undefined>;
  /** Returns true when the value was written (false when `nx` found an existing key). */
  set(key: string, value: string, options?: SetOptionsPort): Promise<boolean>;
  del(...keys: string[]): Promise<void>;
  exists(...keys: string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<void>;
  /** Remaining seconds, or `null` when the key is missing or has no expiry. Derived from `expireTime`. */
  ttl(key: string): Promise<number | null>;
  hGet(key: string, field: string): Promise<string | undefined>;
  hSet(key: string, fieldValues: Record<string, string>): Promise<number>;
  hLen(key: string): Promise<number>;
  hScan(key: string, cursor: number, count?: number): Promise<HScanResult>;
  zAdd(key: string, ...members: ZMemberScore[]): Promise<number>;
  zRem(key: string, members: string[]): Promise<number>;
  zScore(key: string, member: string): Promise<number | undefined>;
  zRangeByRank(
    key: string,
    start: number,
    stop: number,
    options?: ZRangeByRankOptions,
  ): Promise<ZMemberScore[]>;
  zRangeByScore(
    key: string,
    min: number,
    max: number,
    options?: ZRangeByScoreOptions,
  ): Promise<ZMemberScore[]>;
  zScan(key: string, cursor: number, count?: number): Promise<ZScanResult>;
  zRemRangeByRank(key: string, start: number, stop: number): Promise<number>;
  zCard(key: string): Promise<number>;
  /** Starts a transaction watching `keys`; call `multi()` then queue commands, then `exec()`. */
  watch(...keys: string[]): Promise<TxPort>;
}

/** Stay well under the 5 MB request limit (Requirement 5.6 / design error table). */
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

const byteLength = (s: string): number => new TextEncoder().encode(s).length;

/**
 * Splits `items` into consecutive batches whose summed `sizeOf` stays within `maxBytes`.
 * An item larger than `maxBytes` gets a batch of its own. Never returns empty batches.
 */
export function batchBySize<T>(
  items: readonly T[],
  sizeOf: (item: T) => number,
  maxBytes: number = MAX_REQUEST_BYTES,
): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const item of items) {
    const s = sizeOf(item);
    if (current.length > 0 && size + s > maxBytes) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += s;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Matches Redis' failed-`SET NX` result: nothing written. */
// VERIFY: a failed `nx` set is untyped (`Promise<string>`); an empty/nullish result is treated as "not set".
const wasSet = (result: unknown): boolean =>
  typeof result === "string" ? result !== "" : Boolean(result);

class DevvitTx implements TxPort {
  constructor(private readonly tx: Awaited<ReturnType<typeof redis.watch>>) {}
  multi() {
    return this.tx.multi();
  }
  async set(key: string, value: string, options?: { expiration?: Date }) {
    await this.tx.set(key, value, options);
    return this;
  }
  async del(...keys: string[]) {
    await this.tx.del(...keys);
    return this;
  }
  async expire(key: string, seconds: number) {
    await this.tx.expire(key, seconds);
    return this;
  }
  async hSet(key: string, fv: Record<string, string>) {
    await this.tx.hSet(key, fv);
    return this;
  }
  async zAdd(key: string, ...m: ZMemberScore[]) {
    await this.tx.zAdd(key, ...m);
    return this;
  }
  async zRem(key: string, members: string[]) {
    await this.tx.zRem(key, members);
    return this;
  }
  async zRemRangeByRank(key: string, start: number, stop: number) {
    await this.tx.zRemRangeByRank(key, start, stop);
    return this;
  }
  // VERIFY: behavior of exec() on an aborted transaction (null vs throw) is untyped (`Promise<any[]>`).
  async exec() {
    const r = await this.tx.exec();
    return r ?? null;
  }
  discard() {
    return this.tx.discard();
  }
}

const sumBatches = async (
  batches: unknown[][],
  run: (b: any[]) => Promise<number>,
): Promise<number> => {
  let total = 0;
  for (const b of batches) total += await run(b);
  return total;
};

/** Devvit-backed `RedisPort`. Oversized writes are split into several requests. */
export const devvitRedis: RedisPort = {
  get: (key) => redis.get(key),
  async set(key, value, options) {
    let expiration = options?.expiration;
    if (options?.keepTtl && !expiration) {
      const at = await redis.expireTime(key);
      if (at > 0) expiration = new Date(at * 1000);
    }
    const result = await redis.set(key, value, { nx: options?.nx, expiration });
    return options?.nx ? wasSet(result) : true;
  },
  async del(...keys) {
    for (const b of batchBySize(keys, (k) => byteLength(k) + 8)) await redis.del(...b);
  },
  exists: (...keys) => redis.exists(...keys),
  expire: (key, seconds) => redis.expire(key, seconds),
  async ttl(key) {
    const at = await redis.expireTime(key);
    if (at <= 0) return null;
    return Math.max(0, at - Math.floor(Date.now() / 1000));
  },
  hGet: (key, field) => redis.hGet(key, field),
  async hSet(key, fieldValues) {
    const batches = batchBySize(
      Object.entries(fieldValues),
      ([f, v]) => byteLength(f) + byteLength(v) + 16,
    );
    return sumBatches(batches, (b) => redis.hSet(key, Object.fromEntries(b)));
  },
  hLen: (key) => redis.hLen(key),
  async hScan(key, cursor, count) {
    const r = await redis.hScan(key, cursor, undefined, count);
    return {
      cursor: r.cursor,
      entries: r.fieldValues.map(({ field, value }) => ({ field, value })),
    };
  },
  async zAdd(key, ...members) {
    const batches = batchBySize(members, (m) => byteLength(m.member) + 32);
    return sumBatches(batches, (b) => redis.zAdd(key, ...b));
  },
  async zRem(key, members) {
    const batches = batchBySize(members, (m) => byteLength(m) + 8);
    return sumBatches(batches, (b) => redis.zRem(key, b));
  },
  zScore: (key, member) => redis.zScore(key, member),
  zRangeByRank: (key, start, stop, options) =>
    redis.zRange(key, start, stop, { by: "rank", reverse: options?.reverse }),
  zRangeByScore(key, min, max, options) {
    // Redis `ZRANGE ... BYSCORE REV` takes the upper bound first.
    const [a, b] = options?.reverse ? [max, min] : [min, max];
    return redis.zRange(key, a, b, {
      by: "score",
      reverse: options?.reverse,
      limit: options?.limit,
    });
  },
  async zScan(key, cursor, count) {
    const r = await redis.zScan(key, cursor, undefined, count);
    return { cursor: r.cursor, members: r.members.map(({ member, score }) => ({ member, score })) };
  },
  zRemRangeByRank: (key, start, stop) => redis.zRemRangeByRank(key, start, stop),
  zCard: (key) => redis.zCard(key),
  async watch(...keys) {
    return new DevvitTx(await redis.watch(...keys));
  },
};
