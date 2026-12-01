import { SETTINGS_DEFAULTS } from "../../constants";
import { checkEligibility } from "../../eligibility";
import { isAgeIneligible } from "../../ranking";
import { getTopPostsToday, type TopPostFields } from "../../reddit/redditApi";
import { devvitRedis, type RedisPort } from "../../redis/port";
import * as rankingIndex from "../../redis/rankingIndex";
import { getSource, setSourceAndQueue } from "../../redis/sourceList";
import type { EligibilityResult, PostRecord, RunBudgetState, UnitOfWorkResult } from "../../types";
import { markProcessed } from "./processingQueue";

/** Result of one Unit_Of_Work; `error` is set only when `outcome` is "failed". */
export type UnitOfWorkRunResult = UnitOfWorkResult & { error?: unknown };

export interface UnitOfWorkDeps {
  redis: RedisPort;
  /** Epoch milliseconds. */
  now: () => number;
  checkEligibility: (name: string) => Promise<EligibilityResult>;
  getTopPosts: (name: string, limit: number) => Promise<TopPostFields[]>;
  /** Settings.postsPerSubreddit. */
  postsPerSubreddit: number;
}

function defaultDeps(): UnitOfWorkDeps {
  return {
    redis: devvitRedis,
    now: Date.now,
    checkEligibility,
    getTopPosts: getTopPostsToday,
    postsPerSubreddit: SETTINGS_DEFAULTS.postsPerSubreddit,
  };
}

/**
 * Processes one source. Never throws: a failure sets the queue score to the failure time,
 * keeps the previous Source_Status, and is reported as outcome "failed" with the error.
 * Touches only this source's `sources` field, queue member, and its posts' records.
 */
export async function unitOfWork(
  subredditName: string,
  budget?: RunBudgetState,
  overrides: Partial<UnitOfWorkDeps> = {},
): Promise<UnitOfWorkRunResult> {
  const deps = { ...defaultDeps(), ...overrides };
  const startedMs = deps.now();
  const elapsed = () => deps.now() - startedMs;
  const finish = (
    outcome: UnitOfWorkResult["outcome"],
    postsStored: number,
  ): UnitOfWorkRunResult => {
    const durationMs = elapsed();
    if (budget && outcome !== "skipped") {
      budget.maxObservedUowMs = Math.max(budget.maxObservedUowMs, durationMs);
    }
    return { subreddit: subredditName, outcome, postsStored, durationMs };
  };

  try {
    // Never run for a disabled (or removed) source.
    const current = await getSource(subredditName, deps.redis);
    if (current === null || current.status === "disabled") return finish("skipped", 0);

    const elig = await deps.checkEligibility(subredditName);
    if (elig.disabled) {
      await setSourceAndQueue(
        subredditName,
        {
          status: "disabled",
          disableReasons: elig.reasons,
          lastCheckedAt: Math.floor(deps.now() / 1000),
        },
        { kind: "remove" },
        deps.redis,
      );
      return finish("disabled", 0);
    }

    const posts = await deps.getTopPosts(subredditName, deps.postsPerSubreddit);
    const nowSeconds = Math.floor(deps.now() / 1000);
    let stored = 0;
    for (const p of posts) {
      if (p.removed || p.authorDeleted) {
        // Reported as removed / no longer available: drop any stored record and index entry.
        await rankingIndex.removePost(deps.redis, p.id);
        continue;
      }
      if (p.nsfw) continue;
      const createdAt = Math.floor(p.createdAt.getTime() / 1000);
      if (isAgeIneligible(createdAt, nowSeconds)) continue;
      const record: PostRecord = {
        postId: p.id,
        subreddit: subredditName,
        title: p.title,
        score: p.score,
        createdAt,
      };
      // writePost scores the index entry with computeRankingScore(score, createdAt).
      if (await rankingIndex.writePost(deps.redis, record, nowSeconds)) stored += 1;
    }

    const doneSeconds = Math.floor(deps.now() / 1000);
    await setSourceAndQueue(
      subredditName,
      { status: "enabled", disableReasons: [], lastCheckedAt: doneSeconds },
      { kind: "setScore", score: doneSeconds },
      deps.redis,
    );
    return { ...finish("processed", stored) };
  } catch (error) {
    try {
      await markProcessed(subredditName, Math.floor(deps.now() / 1000), deps.redis);
    } catch {
      // the original error is the one reported
    }
    return { ...finish("failed", 0), error };
  }
}
