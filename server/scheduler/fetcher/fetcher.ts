import {
  CLAIM_TTL_MS,
  DEFAULT_UOW_ESTIMATE_MS,
  LOCK_MARGIN_MS,
  MAX_UOW_DURATION_CAP_MS,
  RUN_BUDGET_MS,
  SAFETY_MARGIN_MS,
} from "../../constants";
import { checkEligibility } from "../../eligibility";
import { isAgeIneligible } from "../../ranking";
import { getTopPostsToday } from "../../reddit/redditApi";
import { fetchLockKey, processingQueueKey, subredditClaimKey } from "../../redis/keys";
import { devvitRedis as redis } from "../../redis/port";
import * as rankingIndex from "../../redis/rankingIndex";
import { getSource, setSourceAndQueue } from "../../redis/sourceList";
import { acquireOwned, releaseOwned } from "../../redis/subredditClaim";
import { readSettings } from "../../settings/settings";
import type { FetchRunSummary, PostRecord, UnitOfWorkResult } from "../../types";
import { claimNext, markProcessed, syncWithSources } from "./processingQueue";

/** Run_Budget + longest Unit_Of_Work + margin (Requirement 12.14): 220,000 ms. */
const FETCH_LOCK_TTL_MS = RUN_BUDGET_MS + MAX_UOW_DURATION_CAP_MS + LOCK_MARGIN_MS;

const MAX_CONSECUTIVE_FAILURES = 5;

/** `error` is set only when `outcome` is "failed". */
type UnitResult = Pick<UnitOfWorkResult, "outcome" | "postsStored"> & { error?: unknown };

/**
 * Processes one source. Never throws: a failure sets the queue score to the failure time,
 * keeps the previous Source_Status, and is reported as outcome "failed" with the error.
 * Touches only this source's `sources` field, queue member, and its posts' records.
 */
async function unitOfWork(name: string, postsPerSubreddit: number): Promise<UnitResult> {
  try {
    // Never run for a disabled (or removed) source.
    const current = await getSource(name, redis);
    if (current === null || current.status === "disabled") {
      return { outcome: "skipped", postsStored: 0 };
    }

    const elig = await checkEligibility(name);
    if (elig.disabled) {
      await setSourceAndQueue(
        name,
        {
          status: "disabled",
          disableReasons: elig.reasons,
          lastCheckedAt: Math.floor(Date.now() / 1000),
        },
        { kind: "remove" },
        redis,
      );
      return { outcome: "disabled", postsStored: 0 };
    }

    const posts = await getTopPostsToday(name, postsPerSubreddit);
    const nowSeconds = Math.floor(Date.now() / 1000);
    let stored = 0;
    for (const p of posts) {
      if (p.removed || p.authorDeleted) {
        // Reported as removed / no longer available: drop any stored record and index entry.
        await rankingIndex.removePost(redis, p.id);
        continue;
      }
      if (p.nsfw) continue;
      const createdAt = Math.floor(p.createdAt.getTime() / 1000);
      if (isAgeIneligible(createdAt, nowSeconds)) continue;
      const record: PostRecord = {
        postId: p.id,
        subreddit: name,
        title: p.title,
        score: p.score,
        createdAt,
      };
      // writePost scores the index entry with computeRankingScore(score, createdAt).
      if (await rankingIndex.writePost(redis, record, nowSeconds)) stored += 1;
    }

    const doneSeconds = Math.floor(Date.now() / 1000);
    await setSourceAndQueue(
      name,
      { status: "enabled", disableReasons: [], lastCheckedAt: doneSeconds },
      { kind: "setScore", score: doneSeconds },
      redis,
    );
    return { outcome: "processed", postsStored: stored };
  } catch (error) {
    try {
      await markProcessed(name, Math.floor(Date.now() / 1000));
    } catch {
      // the original error is the one reported
    }
    return { outcome: "failed", postsStored: 0, error };
  }
}

/** Scheduled fetch run (Requirements 3.1, 3.16, 3.17, 9.4, 9.6, 12.x). Never throws for unit failures. */
export async function runFetch(): Promise<FetchRunSummary> {
  const lockToken = await acquireOwned(redis, fetchLockKey(), FETCH_LOCK_TTL_MS);
  if (lockToken === null) {
    console.log("lock-skipped");
    return { ran: false, processed: 0, disabled: 0, skipped: 0, failed: 0, postsStored: 0 };
  }

  const startedAtMs = Date.now();
  let maxObservedUowMs = DEFAULT_UOW_ESTIMATE_MS;
  let completed = 0;
  let processed = 0;
  let disabledCount = 0;
  let failed = 0;
  let skippedUnits = 0;
  let skippedBudget = 0;
  let fetched = 0;
  let consecutiveFailures = 0;
  let breakerTripped = false;

  try {
    await syncWithSources();
    const { postsPerSubreddit, retentionLimit } = await readSettings();
    // Each subreddit gets at most one Unit_Of_Work (one getTop) per scheduled run.
    const attempted = new Set<string>();

    for (;;) {
      const remaining = RUN_BUDGET_MS - (Date.now() - startedAtMs);
      if (remaining < SAFETY_MARGIN_MS + Math.min(maxObservedUowMs, MAX_UOW_DURATION_CAP_MS)) {
        skippedBudget = Math.max(0, (await redis.zCard(processingQueueKey())) - attempted.size);
        break;
      }
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        breakerTripped = true;
        break;
      }
      const name = await claimNext(lockToken, CLAIM_TTL_MS, attempted);
      if (name === null) break;
      attempted.add(name);

      const unitStart = Date.now();
      let result: UnitResult;
      try {
        result = await unitOfWork(name, postsPerSubreddit);
      } finally {
        try {
          await releaseOwned(redis, subredditClaimKey(name), lockToken);
        } catch {
          // the claim expires by its own TTL
        }
      }
      maxObservedUowMs = Math.min(
        Math.max(maxObservedUowMs, Date.now() - unitStart),
        MAX_UOW_DURATION_CAP_MS,
      );

      if (result.outcome === "failed") {
        console.log("error", name, result.error);
        failed += 1;
        consecutiveFailures += 1;
      } else if (result.outcome === "skipped") {
        skippedUnits += 1;
      } else {
        consecutiveFailures = 0;
        completed += 1;
        fetched += result.postsStored;
        if (result.outcome === "disabled") disabledCount += 1;
        else processed += 1;
      }
    }

    await rankingIndex.trimToLimit(redis, retentionLimit);
  } finally {
    try {
      await releaseOwned(redis, fetchLockKey(), lockToken);
    } catch (error) {
      console.log("lock-release-failed", { error: String(error) });
    }
  }

  console.log("fetch-run-complete", {
    completed,
    failed,
    skippedBudget,
    skippedUnits,
    fetched,
    checkedDisabled: disabledCount,
    durationMs: Date.now() - startedAtMs,
    breakerTripped,
  });
  return {
    ran: true,
    processed,
    disabled: disabledCount,
    skipped: skippedBudget + skippedUnits,
    failed,
    postsStored: fetched,
  };
}
