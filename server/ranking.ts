import { DATA_RETENTION_SECONDS, RECENCY_DIVISOR, RECENCY_EPOCH } from "./constants";

/**
 * Ranking_Score = quality + recency.
 * quality: log10(max(score, 1)), so scores <= 1 contribute 0.
 * recency: (createdAt - RECENCY_EPOCH) / RECENCY_DIVISOR, with createdAt in epoch seconds.
 */
export function computeRankingScore(score: number, createdAt: number): number {
  return Math.log10(Math.max(score, 1)) + (createdAt - RECENCY_EPOCH) / RECENCY_DIVISOR;
}

/** A post is Age_Ineligible when its creation time is at least the retention period before `now` (epoch seconds). */
export function isAgeIneligible(createdAt: number, now: number): boolean {
  return now - createdAt >= DATA_RETENTION_SECONDS;
}

/**
 * Remaining seconds until 90 days after creation. Not positive exactly when the post is
 * Age_Ineligible, so a positive value is always a valid Redis expire.
 */
export function postRecordTtlSeconds(createdAt: number, now: number): number {
  return createdAt + DATA_RETENTION_SECONDS - now;
}
