import { DATA_RETENTION_SECONDS } from "../constants";
import { crosspostKey, crosspostLiveKey } from "./keys";
import { devvitRedis, type RedisPort } from "./port";

/**
 * `crosspost:{postId}` holds `pending` (claimed) or the crosspost id; the key expires
 * 90 days after the claim and the expiry is never extended. `crosspost:live` is the
 * Live_Crosspost_Set (member postId, score crosspostTime).
 */
export const PENDING = "pending";

export interface LiveCrosspost {
  postId: string;
  crosspostId: string;
  crosspostTime: number;
}

/** Atomic `SET NX` with a 90 day expiry. */
export async function claim(
  postId: string,
  port: RedisPort = devvitRedis,
  now: () => number = Date.now,
): Promise<boolean> {
  const expiration = new Date(now() + DATA_RETENTION_SECONDS * 1000);
  return port.set(crosspostKey(postId), PENDING, { nx: true, expiration });
}

/**
 * Writes the crosspost id without extending the expiry, then adds the post to the live set.
 * KEEPTTL is emulated by the port adapter (the installed types have no KEEPTTL).
 * When the key has no expiry (expired or never claimed), the full 90 days apply, so the
 * key can never outlive 90 days from this call.
 */
export async function setCrosspostId(
  postId: string,
  crosspostId: string,
  crosspostTime: number,
  port: RedisPort = devvitRedis,
  now: () => number = Date.now,
): Promise<void> {
  const key = crosspostKey(postId);
  const remaining = await port.ttl(key);
  if (remaining === null) {
    const expiration = new Date(now() + DATA_RETENTION_SECONDS * 1000);
    await port.set(key, crosspostId, { expiration });
  } else {
    await port.set(key, crosspostId, { keepTtl: true });
  }
  await port.zAdd(crosspostLiveKey(), { member: postId, score: crosspostTime });
}

/** Deletes the key (any crosspost error releases the claim). */
export async function release(postId: string, port: RedisPort = devvitRedis): Promise<void> {
  await port.del(crosspostKey(postId));
}

/** Crossposted_Index membership: the key exists (pending, crossposted, or removed). */
export async function isClaimed(postId: string, port: RedisPort = devvitRedis): Promise<boolean> {
  return (await port.exists(crosspostKey(postId))) > 0;
}

/**
 * Live posts whose key still exists. Members whose key expired are removed from the set
 * in the same read; `pending` values are skipped defensively.
 */
export async function listLive(port: RedisPort = devvitRedis): Promise<LiveCrosspost[]> {
  const members = await port.zRangeByRank(crosspostLiveKey(), 0, -1);
  const live: LiveCrosspost[] = [];
  const expired: string[] = [];
  for (const { member, score } of members) {
    const value = await port.get(crosspostKey(member));
    if (value === undefined) expired.push(member);
    else if (value !== PENDING)
      live.push({ postId: member, crosspostId: value, crosspostTime: score });
  }
  if (expired.length > 0) await port.zRem(crosspostLiveKey(), expired);
  return live;
}

/** Removes only the live-set member; the Crosspost_Key stays. */
export async function removeLive(postId: string, port: RedisPort = devvitRedis): Promise<void> {
  await port.zRem(crosspostLiveKey(), [postId]);
}
