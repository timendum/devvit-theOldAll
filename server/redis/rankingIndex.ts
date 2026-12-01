import { computeRankingScore, isAgeIneligible, postRecordTtlSeconds } from "../ranking";
import type { PostRecord } from "../types";
import { postRecordKey, rankingIndexKey } from "./keys";
import type { RedisPort, ZMemberScore } from "./port";

/** Ranking_Index (`ranking:index`) and Post_Record (`post:record:{postId}`) access. Never touches `crosspost:*` keys. */

const FIELDS = ["postId", "subreddit", "title", "score", "createdAt"] as const;

/**
 * Stores the Post_Record (with TTL until 90 days after creation) and its Ranking_Index entry.
 * Age_Ineligible posts are skipped. Returns true when the post was stored.
 * `now` is epoch seconds.
 */
export async function writePost(redis: RedisPort, post: PostRecord, now: number): Promise<boolean> {
  if (isAgeIneligible(post.createdAt, now)) return false;
  const ttl = postRecordTtlSeconds(post.createdAt, now);
  if (ttl <= 0) return false;
  const key = postRecordKey(post.postId);
  await redis.hSet(key, {
    postId: post.postId,
    subreddit: post.subreddit,
    title: post.title,
    score: String(post.score),
    createdAt: String(post.createdAt),
  });
  await redis.expire(key, Math.ceil(ttl));
  await redis.zAdd(rankingIndexKey(), {
    member: post.postId,
    score: computeRankingScore(post.score, post.createdAt),
  });
  return true;
}

/** Returns the Post_Record, or null when it is missing (expired or never written) or malformed. */
export async function getRecord(redis: RedisPort, postId: string): Promise<PostRecord | null> {
  const key = postRecordKey(postId);
  const values = await Promise.all(FIELDS.map((f) => redis.hGet(key, f)));
  const [id, subreddit, title, score, createdAt] = values;
  if (id === undefined || subreddit === undefined || title === undefined) return null;
  if (score === undefined || createdAt === undefined) return null;
  const s = Number(score);
  const c = Number(createdAt);
  if (!Number.isFinite(s) || !Number.isFinite(c)) return null;
  return { postId: id, subreddit, title, score: s, createdAt: c };
}

/** Top `count` members by Ranking_Score, descending, in one range call. */
export async function topN(redis: RedisPort, count: number): Promise<ZMemberScore[]> {
  if (count <= 0) return [];
  return redis.zRangeByRank(rankingIndexKey(), 0, count - 1, { reverse: true });
}

/** Removes the Post_Record and the Ranking_Index entry. The Crosspost_Key is never touched. */
export async function removePost(redis: RedisPort, postId: string): Promise<void> {
  await redis.zRem(rankingIndexKey(), [postId]);
  await redis.del(postRecordKey(postId));
}

/** Keeps the `limit` highest-scoring members; removes the rest from the bottom. Returns the number removed. */
export async function trimToLimit(redis: RedisPort, limit: number): Promise<number> {
  const keep = Math.max(0, Math.floor(limit));
  const size = await redis.zCard(rankingIndexKey());
  if (size <= keep) return 0;
  return redis.zRemRangeByRank(rankingIndexKey(), 0, size - keep - 1);
}

/**
 * Reads the top `count` members and their Post_Records. Members without a Post_Record
 * are removed from the index (lazy removal) and not replaced by lower-ranked posts.
 */
export async function topRecords(
  redis: RedisPort,
  count: number,
): Promise<{ record: PostRecord; rankingScore: number }[]> {
  const members = await topN(redis, count);
  const out: { record: PostRecord; rankingScore: number }[] = [];
  const stale: string[] = [];
  for (const { member, score } of members) {
    const record = await getRecord(redis, member);
    if (record === null) stale.push(member);
    else out.push({ record, rankingScore: score });
  }
  if (stale.length > 0) await redis.zRem(rankingIndexKey(), stale);
  return out;
}
