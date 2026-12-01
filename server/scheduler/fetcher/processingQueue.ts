import { processingQueueKey, sourcesKey, subredditClaimKey } from "../../redis/keys";
import { devvitRedis, type RedisPort } from "../../redis/port";
import { acquireOwned, type Clock } from "../../redis/subredditClaim";
import { parseSourceStatus } from "../../sourceStatus";
import { DEFAULT_SOURCE_STATUS } from "../../sourceStatus";

const PAGE_SIZE = 1000;

/**
 * Repairs drift between `sources` and `queue:processing` (Requirement 2.10).
 * Adds missing enabled names at score 0 (existing scores unchanged) and removes
 * queue members that are disabled or absent, re-checking each with hGet first.
 */
export async function syncWithSources(redis: RedisPort = devvitRedis): Promise<void> {
  let cursor = 0;
  do {
    const page = await redis.hScan(sourcesKey(), cursor, PAGE_SIZE);
    for (const { field: name, value } of page.entries) {
      const status = parseSourceStatus(value) ?? DEFAULT_SOURCE_STATUS;
      if (
        status.status !== "disabled" &&
        (await redis.zScore(processingQueueKey(), name)) === undefined
      ) {
        await redis.zAdd(processingQueueKey(), { member: name, score: 0 });
      }
    }
    cursor = page.cursor;
  } while (cursor !== 0);

  cursor = 0;
  do {
    const page = await redis.zScan(processingQueueKey(), cursor, PAGE_SIZE);
    for (const { member: name } of page.members) {
      const value = await redis.hGet(sourcesKey(), name);
      const status =
        value === undefined || value === null
          ? null
          : (parseSourceStatus(value) ?? DEFAULT_SOURCE_STATUS);
      if (status === null || status.status === "disabled") {
        await redis.zRem(processingQueueKey(), [name]);
      }
    }
    cursor = page.cursor;
  } while (cursor !== 0);
}

/**
 * Returns the lowest-scored queue member whose per-subreddit claim this call acquires
 * (the claim value is `ownerToken`), or `null` when none can be claimed. Members in
 * `exclude` are skipped (used to fetch each subreddit at most once per run). Reads pages of
 * at most 1000 members in ascending score order. The caller releases the claim.
 */
export async function claimNext(
  ownerToken: string,
  ttlMs: number,
  redis: RedisPort = devvitRedis,
  now: Clock = Date.now,
  exclude: ReadonlySet<string> = new Set(),
): Promise<string | null> {
  for (let start = 0; ; start += PAGE_SIZE) {
    const page = await redis.zRangeByRank(processingQueueKey(), start, start + PAGE_SIZE - 1);
    for (const { member } of page) {
      if (exclude.has(member)) continue;
      const token = await acquireOwned(
        redis,
        subredditClaimKey(member),
        ttlMs,
        now,
        () => ownerToken,
      );
      if (token !== null) return member;
    }
    if (page.length < PAGE_SIZE) return null;
  }
}

/**
 * Moves a processed (or failed) source to the back of the queue by setting its score.
 * Does nothing for a member that left the queue (for example a disabled source).
 */
export async function markProcessed(
  subreddit: string,
  atEpochSeconds: number,
  redis: RedisPort = devvitRedis,
): Promise<void> {
  if ((await redis.zScore(processingQueueKey(), subreddit)) === undefined) return;
  await redis.zAdd(processingQueueKey(), { member: subreddit, score: atEpochSeconds });
}
