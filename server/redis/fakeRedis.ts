import type {
  HScanResult,
  RedisPort,
  SetOptionsPort,
  TxPort,
  ZMemberScore,
  ZRangeByRankOptions,
  ZRangeByScoreOptions,
  ZScanResult,
} from "./port";

/**
 * In-memory `RedisPort` for tests. Supports NX, expiration with an injectable clock
 * (milliseconds), KEEPTTL, and watch/multi/exec that aborts when a watched key changed.
 */
export interface FakeRedis extends RedisPort {
  /** Current time in ms from the injected clock. */
  now(): number;
  /** All live keys (expired keys purged first). */
  keys(): string[];
}

export function createFakeRedis(clock: () => number = Date.now): FakeRedis {
  const strings = new Map<string, string>();
  const hashes = new Map<string, Map<string, string>>();
  const zsets = new Map<string, Map<string, number>>();
  const expiresAt = new Map<string, number>(); // ms
  const versions = new Map<string, number>();

  const bump = (key: string): void => {
    versions.set(key, (versions.get(key) ?? 0) + 1);
  };
  const rawHas = (key: string): boolean => strings.has(key) || hashes.has(key) || zsets.has(key);
  const dropKey = (key: string): void => {
    strings.delete(key);
    hashes.delete(key);
    zsets.delete(key);
    expiresAt.delete(key);
  };
  /** Lazily expires the key; an expiry counts as a modification for watchers. */
  const purge = (key: string): void => {
    const at = expiresAt.get(key);
    if (at !== undefined && at <= clock()) {
      dropKey(key);
      bump(key);
    }
  };
  const touch = (key: string): void => {
    purge(key);
    bump(key);
  };
  /** Removes empty hashes and sets, as Redis does, along with their expiry. */
  const cleanup = (key: string): void => {
    if (hashes.get(key)?.size === 0) hashes.delete(key);
    if (zsets.get(key)?.size === 0) zsets.delete(key);
    if (!rawHas(key)) expiresAt.delete(key);
  };
  const hashOf = (key: string): Map<string, string> => {
    let h = hashes.get(key);
    if (!h) {
      h = new Map();
      hashes.set(key, h);
    }
    return h;
  };
  const zsetOf = (key: string): Map<string, number> => {
    let z = zsets.get(key);
    if (!z) {
      z = new Map();
      zsets.set(key, z);
    }
    return z;
  };
  const sortedAsc = (key: string): ZMemberScore[] =>
    [...(zsets.get(key) ?? new Map<string, number>()).entries()]
      .map(([member, score]) => ({ member, score }))
      .sort(
        (a, b) => a.score - b.score || (a.member < b.member ? -1 : a.member > b.member ? 1 : 0),
      );

  const resolveRange = (start: number, stop: number, len: number): [number, number] | null => {
    const s = Math.max(start < 0 ? len + start : start, 0);
    const e = Math.min(stop < 0 ? len + stop : stop, len - 1);
    return s > e || s >= len ? null : [s, e];
  };

  const core = {
    get(key: string): string | undefined {
      purge(key);
      return strings.get(key);
    },
    set(key: string, value: string, options?: SetOptionsPort): boolean {
      purge(key);
      if (options?.nx && rawHas(key)) return false;
      const keptExpiry = options?.keepTtl && !options.expiration ? expiresAt.get(key) : undefined;
      dropKey(key);
      strings.set(key, value);
      const at = options?.expiration?.getTime() ?? keptExpiry;
      if (at !== undefined) expiresAt.set(key, at);
      bump(key);
      return true;
    },
    del(keys: string[]): void {
      for (const key of keys) {
        purge(key);
        if (rawHas(key)) {
          dropKey(key);
          bump(key);
        }
      }
    },
    exists(keys: string[]): number {
      let n = 0;
      for (const key of keys) {
        purge(key);
        if (rawHas(key)) n++;
      }
      return n;
    },
    expire(key: string, seconds: number): void {
      purge(key);
      if (!rawHas(key)) return;
      expiresAt.set(key, clock() + seconds * 1000);
      bump(key);
    },
    ttl(key: string): number | null {
      purge(key);
      const at = expiresAt.get(key);
      if (!rawHas(key) || at === undefined) return null;
      return Math.max(0, Math.ceil((at - clock()) / 1000));
    },
    hGet(key: string, field: string): string | undefined {
      purge(key);
      return hashes.get(key)?.get(field);
    },
    hSet(key: string, fv: Record<string, string>): number {
      touch(key);
      if (strings.has(key) || zsets.has(key)) throw new Error("WRONGTYPE");
      const h = hashOf(key);
      let added = 0;
      for (const [f, v] of Object.entries(fv)) {
        if (!h.has(f)) added++;
        h.set(f, v);
      }
      cleanup(key);
      return added;
    },
    hLen(key: string): number {
      purge(key);
      return hashes.get(key)?.size ?? 0;
    },
    hScan(key: string, cursor: number, count = 100): HScanResult {
      purge(key);
      const all = [...(hashes.get(key) ?? new Map<string, string>()).entries()];
      const page = all.slice(cursor, cursor + count);
      const next = cursor + count >= all.length ? 0 : cursor + count;
      return { cursor: next, entries: page.map(([field, value]) => ({ field, value })) };
    },
    zAdd(key: string, members: ZMemberScore[]): number {
      touch(key);
      if (strings.has(key) || hashes.has(key)) throw new Error("WRONGTYPE");
      const z = zsetOf(key);
      let added = 0;
      for (const { member, score } of members) {
        if (!z.has(member)) added++;
        z.set(member, score);
      }
      cleanup(key);
      return added;
    },
    zRem(key: string, members: string[]): number {
      purge(key);
      const z = zsets.get(key);
      if (!z) return 0;
      let removed = 0;
      for (const m of members) if (z.delete(m)) removed++;
      if (removed > 0) bump(key);
      cleanup(key);
      return removed;
    },
    zScore(key: string, member: string): number | undefined {
      purge(key);
      return zsets.get(key)?.get(member);
    },
    zRangeByRank(
      key: string,
      start: number,
      stop: number,
      options?: ZRangeByRankOptions,
    ): ZMemberScore[] {
      purge(key);
      const list = sortedAsc(key);
      if (options?.reverse) list.reverse();
      const r = resolveRange(start, stop, list.length);
      return r ? list.slice(r[0], r[1] + 1) : [];
    },
    zRangeByScore(
      key: string,
      min: number,
      max: number,
      options?: ZRangeByScoreOptions,
    ): ZMemberScore[] {
      purge(key);
      let list = sortedAsc(key).filter((m) => m.score >= min && m.score <= max);
      if (options?.reverse) list.reverse();
      if (options?.limit)
        list = list.slice(options.limit.offset, options.limit.offset + options.limit.count);
      return list;
    },
    zScan(key: string, cursor: number, count = 100): ZScanResult {
      purge(key);
      const all = sortedAsc(key);
      const next = cursor + count >= all.length ? 0 : cursor + count;
      return { cursor: next, members: all.slice(cursor, cursor + count) };
    },
    zRemRangeByRank(key: string, start: number, stop: number): number {
      purge(key);
      const z = zsets.get(key);
      if (!z) return 0;
      const list = sortedAsc(key);
      const r = resolveRange(start, stop, list.length);
      if (!r) return 0;
      const doomed = list.slice(r[0], r[1] + 1);
      for (const { member } of doomed) z.delete(member);
      bump(key);
      cleanup(key);
      return doomed.length;
    },
    zCard(key: string): number {
      purge(key);
      return zsets.get(key)?.size ?? 0;
    },
  };

  class FakeTx implements TxPort {
    private queue: (() => unknown)[] = [];
    private readonly seen = new Map<string, number>();
    private open = true;

    constructor(keys: string[]) {
      for (const key of keys) {
        purge(key);
        this.seen.set(key, versions.get(key) ?? 0);
      }
    }
    private enqueue(fn: () => unknown): Promise<TxPort> {
      this.queue.push(fn);
      return Promise.resolve(this);
    }
    async multi(): Promise<void> {
      this.queue = [];
    }
    set(key: string, value: string, options?: { expiration?: Date }) {
      return this.enqueue(() => core.set(key, value, options));
    }
    del(...keys: string[]) {
      return this.enqueue(() => core.del(keys));
    }
    expire(key: string, seconds: number) {
      return this.enqueue(() => core.expire(key, seconds));
    }
    hSet(key: string, fv: Record<string, string>) {
      return this.enqueue(() => core.hSet(key, fv));
    }
    zAdd(key: string, ...members: ZMemberScore[]) {
      return this.enqueue(() => core.zAdd(key, members));
    }
    zRem(key: string, members: string[]) {
      return this.enqueue(() => core.zRem(key, members));
    }
    zRemRangeByRank(key: string, start: number, stop: number) {
      return this.enqueue(() => core.zRemRangeByRank(key, start, stop));
    }
    async exec(): Promise<unknown[] | null> {
      if (!this.open) throw new Error("Transaction already finished");
      this.open = false;
      for (const [key, version] of this.seen) {
        purge(key);
        if ((versions.get(key) ?? 0) !== version) return null;
      }
      return this.queue.map((fn) => fn());
    }
    async discard(): Promise<void> {
      this.open = false;
      this.queue = [];
    }
  }

  return {
    now: () => clock(),
    keys() {
      const all = new Set([...strings.keys(), ...hashes.keys(), ...zsets.keys()]);
      for (const key of all) purge(key);
      return [...all].filter(rawHas);
    },
    async get(key) {
      return core.get(key);
    },
    async set(key, value, options) {
      return core.set(key, value, options);
    },
    async del(...keys) {
      core.del(keys);
    },
    async exists(...keys) {
      return core.exists(keys);
    },
    async expire(key, seconds) {
      core.expire(key, seconds);
    },
    async ttl(key) {
      return core.ttl(key);
    },
    async hGet(key, field) {
      return core.hGet(key, field);
    },
    async hSet(key, fv) {
      return core.hSet(key, fv);
    },
    async hLen(key) {
      return core.hLen(key);
    },
    async hScan(key, cursor, count) {
      return core.hScan(key, cursor, count);
    },
    async zAdd(key, ...members) {
      return core.zAdd(key, members);
    },
    async zRem(key, members) {
      return core.zRem(key, members);
    },
    async zScore(key, member) {
      return core.zScore(key, member);
    },
    async zRangeByRank(key, start, stop, options) {
      return core.zRangeByRank(key, start, stop, options);
    },
    async zRangeByScore(key, min, max, options) {
      return core.zRangeByScore(key, min, max, options);
    },
    async zScan(key, cursor, count) {
      return core.zScan(key, cursor, count);
    },
    async zRemRangeByRank(key, start, stop) {
      return core.zRemRangeByRank(key, start, stop);
    },
    async zCard(key) {
      return core.zCard(key);
    },
    async watch(...keys) {
      return new FakeTx(keys);
    },
  };
}
