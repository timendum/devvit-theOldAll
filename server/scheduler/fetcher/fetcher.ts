import {
  CLAIM_TTL_MS,
  CONCURRENCY_LIMIT,
  DEFAULT_UOW_ESTIMATE_MS,
  LOCK_MARGIN_MS,
  MAX_UOW_DURATION_CAP_MS,
  RUN_BUDGET_MS,
  SAFETY_MARGIN_MS,
  SETTINGS_DEFAULTS,
} from "../../constants";
import { isRateLimitError } from "../../reddit/redditApi";
import { fetchLockKey, processingQueueKey, subredditClaimKey } from "../../redis/keys";
import { devvitRedis, type RedisPort } from "../../redis/port";
import { trimToLimit } from "../../redis/rankingIndex";
import { acquireOwned, releaseOwned } from "../../redis/subredditClaim";
import type { FetchRunSummary, RunBudgetState } from "../../types";
import { claimNext, syncWithSources } from "./processingQueue";
import { unitOfWork, type UnitOfWorkRunResult } from "./unitOfWork";

/** Run_Budget + longest Unit_Of_Work + margin (Requirement 12.14): 220,000 ms. */
const FETCH_LOCK_TTL_MS = RUN_BUDGET_MS + MAX_UOW_DURATION_CAP_MS + LOCK_MARGIN_MS;

const MAX_CONSECUTIVE_FAILURES = 5;

export interface FetchSettings {
  postsPerSubreddit: number;
  retentionLimit: number;
}

/** Runs one Unit_Of_Work; must not throw (a thrown error is counted as a failure). */
export type UnitRunner = (
  name: string,
  budget: RunBudgetState,
  settings: FetchSettings,
) => Promise<UnitOfWorkRunResult>;

export interface FetchRunOptions {
  redis?: RedisPort;
  /** Epoch milliseconds. */
  now?: () => number;
  runUnit?: UnitRunner;
  loadSettings?: () => Promise<FetchSettings>;
  newToken?: () => string;
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

const defaultSettings = async (): Promise<FetchSettings> => ({
  postsPerSubreddit: SETTINGS_DEFAULTS.postsPerSubreddit,
  retentionLimit: SETTINGS_DEFAULTS.retentionLimit,
});

const defaultLog = (message: string, fields?: Record<string, unknown>): void => {
  console.log(message, fields ?? {});
};

/** Scheduled fetch run (Requirements 3.1, 3.16, 3.17, 9.4, 9.6, 12.x). Never throws for unit failures. */
export async function runFetch(options: FetchRunOptions = {}): Promise<FetchRunSummary> {
  const redis = options.redis ?? devvitRedis;
  const now = options.now ?? Date.now;
  const log = options.log ?? defaultLog;
  const loadSettings = options.loadSettings ?? defaultSettings;
  const runUnit: UnitRunner =
    options.runUnit ??
    ((name, budget, s) =>
      unitOfWork(name, budget, { redis, now, postsPerSubreddit: s.postsPerSubreddit }));

  const lockToken = await acquireOwned(
    redis,
    fetchLockKey(),
    FETCH_LOCK_TTL_MS,
    now,
    options.newToken,
  );
  if (lockToken === null) {
    log("lock-skipped");
    return { ran: false, processed: 0, disabled: 0, skipped: 0, failed: 0, postsStored: 0 };
  }

  const startedAtMs = now();
  const budget: RunBudgetState = { startedAtMs, maxObservedUowMs: DEFAULT_UOW_ESTIMATE_MS };
  let completed = 0;
  let processed = 0;
  let disabledCount = 0;
  let failed = 0;
  let skippedUnits = 0;
  let skippedBudget = 0;
  let fetched = 0;
  let consecutiveFailures = 0;
  let breakerTripped = false;
  let concurrencyLimit = CONCURRENCY_LIMIT;

  try {
    await syncWithSources(redis);
    const settings = await loadSettings();
    const inFlight = new Set<Promise<void>>();
    // Each subreddit gets at most one Unit_Of_Work (one getTop) per scheduled run.
    const attempted = new Set<string>();

    const startUnit = (name: string): void => {
      const task: Promise<void> = (async () => {
        const unitStart = now();
        try {
          const result = await runUnit(name, budget, settings);
          const duration = Math.max(result.durationMs ?? 0, now() - unitStart);
          budget.maxObservedUowMs = Math.min(
            Math.max(budget.maxObservedUowMs, duration),
            MAX_UOW_DURATION_CAP_MS,
          );
          if (result.outcome === "failed") {
            console.log("error", name, result.error);
            failed += 1;
            consecutiveFailures += 1;
            if (isRateLimitError(result.error)) concurrencyLimit = 1;
          } else if (result.outcome === "skipped") {
            skippedUnits += 1;
          } else {
            consecutiveFailures = 0;
            completed += 1;
            fetched += result.postsStored;
            if (result.outcome === "disabled") disabledCount += 1;
            else processed += 1;
          }
        } catch (error) {
          console.log("error", name, error);
          failed += 1;
          consecutiveFailures += 1;
          if (isRateLimitError(error)) concurrencyLimit = 1;
        } finally {
          try {
            await releaseOwned(redis, subredditClaimKey(name), lockToken);
          } catch {
            // the claim expires by its own TTL
          }
        }
      })();
      inFlight.add(task);
      void task.then(() => inFlight.delete(task));
    };

    for (;;) {
      const remaining = RUN_BUDGET_MS - (now() - startedAtMs);
      if (
        remaining <
        SAFETY_MARGIN_MS + Math.min(budget.maxObservedUowMs, MAX_UOW_DURATION_CAP_MS)
      ) {
        skippedBudget = Math.max(0, (await redis.zCard(processingQueueKey())) - attempted.size);
        break;
      }
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        breakerTripped = true;
        break;
      }
      if (inFlight.size >= concurrencyLimit) {
        await Promise.race(inFlight);
        continue;
      }
      const name = await claimNext(lockToken, CLAIM_TTL_MS, redis, now, attempted);
      if (name === null) {
        if (inFlight.size === 0) break;
        await Promise.race(inFlight);
        continue;
      }
      attempted.add(name);
      startUnit(name);
    }

    await Promise.all(inFlight);
    await trimToLimit(redis, settings.retentionLimit);
  } finally {
    try {
      await releaseOwned(redis, fetchLockKey(), lockToken);
    } catch (error) {
      log("lock-release-failed", { error: String(error) });
    }
  }

  const durationMs = now() - startedAtMs;
  log("fetch-run-complete", {
    completed,
    failed,
    skippedBudget,
    skippedUnits,
    fetched,
    checkedDisabled: disabledCount,
    durationMs,
    concurrencyLimit,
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
