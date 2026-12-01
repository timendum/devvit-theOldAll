import { CLAIM_TTL_MS } from "../constants";
import { subredditClaimKey } from "./keys";
import type { RedisPort } from "./port";

export type Clock = () => number;
export type TokenFactory = () => string;

export const randomToken = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

/** `SET key token NX PX ttlMs`. Returns the owner token when acquired, otherwise `null`. */
export async function acquireOwned(
  redis: RedisPort,
  key: string,
  ttlMs: number,
  now: Clock = Date.now,
  newToken: TokenFactory = randomToken,
): Promise<string | null> {
  const token = newToken();
  const ok = await redis.set(key, token, { nx: true, expiration: new Date(now() + ttlMs) });
  return ok ? token : null;
}

/**
 * Compare-and-delete with watch/multi/exec: deletes `key` only when it still holds `token`.
 * Returns true when this call deleted the key. A wrong token, a missing key, or an aborted
 * transaction (the key changed between the read and exec) changes nothing and returns false.
 */
export async function releaseOwned(redis: RedisPort, key: string, token: string): Promise<boolean> {
  const tx = await redis.watch(key);
  const stored = await redis.get(key);
  if (stored !== token) {
    await tx.discard();
    return false;
  }
  await tx.multi();
  await tx.del(key);
  const result = await tx.exec();
  return result !== null;
}

export interface SubredditClaimOptions {
  now?: Clock;
  newToken?: TokenFactory;
  ttlMs?: number;
}

/** Per-Source_Subreddit claim held during a Unit_Of_Work or Menu_Action (Requirements 1.15, 12.7). */
export function createSubredditClaim(redis: RedisPort, options: SubredditClaimOptions = {}) {
  const ttlMs = options.ttlMs ?? CLAIM_TTL_MS;
  return {
    /** Returns the owner token, or `null` when another holder has the claim. */
    acquire: (name: string): Promise<string | null> =>
      acquireOwned(redis, subredditClaimKey(name), ttlMs, options.now, options.newToken),
    /** Deletes the claim only when `token` matches the stored owner. */
    release: (name: string, token: string): Promise<boolean> =>
      releaseOwned(redis, subredditClaimKey(name), token),
    isClaimed: async (name: string): Promise<boolean> =>
      (await redis.exists(subredditClaimKey(name))) > 0,
  };
}

export type SubredditClaim = ReturnType<typeof createSubredditClaim>;
