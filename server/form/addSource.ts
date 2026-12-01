import { reddit } from "@devvit/web/server";

import { checkEligibility, SUBREDDIT_LOOKUP_METHOD } from "../eligibility";
import { isClearNotAccessible } from "../reddit/redditApi";
import { devvitRedis, type RedisPort } from "../redis/port";
import { getSource, setSourceAndQueue } from "../redis/sourceList";
import { createSubredditClaim, type SubredditClaim } from "../redis/subredditClaim";
import type { EligibilityResult, SourceStatus } from "../types";

/** Trim whitespace, strip a leading "r/" (case-insensitive), lowercase. */
const normalizeName = (input: string): string => input.trim().replace(/^r\//i, "").toLowerCase();

/** True only for non-empty names made of letters, digits, and underscore. */
const validateName = (name: string): boolean => /^[A-Za-z0-9_]+$/.test(name);

export interface ToastResponse {
  showToast: { text: string; appearance: "neutral" | "success" };
}

export interface FormSubmitDeps {
  hostCommunity: string;
  redis?: RedisPort;
  claim?: SubredditClaim;
  checkEligibility?: (name: string) => Promise<EligibilityResult>;
  /** Resolves false for a clear not-found/not-accessible answer; throws on other errors. */
  subredditExists?: (name: string) => Promise<boolean>;
  /** Epoch seconds. */
  now?: () => number;
}

const toast = (text: string, ok = false): ToastResponse => ({
  showToast: { text, appearance: ok ? "success" : "neutral" },
});

async function defaultSubredditExists(name: string): Promise<boolean> {
  try {
    await reddit[SUBREDDIT_LOOKUP_METHOD](name);
    return true;
  } catch (err) {
    if (isClearNotAccessible(err)) return false;
    throw err;
  }
}

/** Form submit handler. Fetches no posts (Requirement 1.21). */
export async function handleFormSubmit(
  values: { subredditName?: unknown } | undefined,
  deps: FormSubmitDeps,
): Promise<ToastResponse> {
  const redis = deps.redis ?? devvitRedis;
  const claimApi = deps.claim ?? createSubredditClaim(redis);
  const eligibility = deps.checkEligibility ?? checkEligibility;
  const exists = deps.subredditExists ?? defaultSubredditExists;
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));

  const raw = typeof values?.subredditName === "string" ? values.subredditName : "";
  const name = normalizeName(raw);
  if (name === "" || !validateName(name)) return toast("Invalid subreddit name");
  if (name === deps.hostCommunity.trim().toLowerCase()) {
    return toast("Cannot add the host community as a source");
  }

  const token = await claimApi.acquire(name);
  if (token === null) return toast("That subreddit is being processed, try again shortly");

  try {
    const current = await getSource(name, redis);
    if (current !== null && current.status === "enabled") {
      return toast(`Already scanned (${current.status})`);
    }
    const isNew = current === null;

    if (isNew) {
      let found: boolean;
      try {
        found = await exists(name);
      } catch {
        return toast("Could not check eligibility right now");
      }
      if (!found) return toast("Subreddit does not exist or is not accessible");
    }

    let elig: EligibilityResult;
    try {
      elig = await eligibility(name);
    } catch {
      return toast("Could not check eligibility right now");
    }

    const checkedAt = now();
    if (!elig.disabled) {
      const status: SourceStatus = {
        status: "enabled",
        disableReasons: [],
        lastCheckedAt: checkedAt,
      };
      await setSourceAndQueue(name, status, { kind: "addAtZero" }, redis);
      return toast(
        isNew ? "Added and passed eligibility check" : "Re-enabled: passed eligibility check",
        true,
      );
    }
    const status: SourceStatus = {
      status: "disabled",
      disableReasons: elig.reasons,
      lastCheckedAt: checkedAt,
    };
    await setSourceAndQueue(name, status, { kind: "remove" }, redis);
    const reasons = elig.reasons.join(", ");
    return toast(isNew ? `Added as disabled: ${reasons}` : `Still disabled: ${reasons}`);
  } catch {
    // Redis transaction failure after retries (design: error toast).
    return toast("Could not save the source, try again shortly");
  } finally {
    await claimApi.release(name, token);
  }
}
