import { reddit } from "@devvit/web/server";

import { isClearNotAccessible } from "./reddit/redditApi";
import type { DisableReason, EligibilityResult } from "./types";

// `getSubredditInfoByName` returns SubredditInfo (@devvit/reddit 0.15.6); `getSubredditByName` is deprecated.
export const SUBREDDIT_LOOKUP_METHOD = "getSubredditInfoByName" as const;

type SubredditInfoLike = {
  isNsfw?: boolean | null;
  isQuarantined?: boolean | null;
  isDiscoveryAllowed?: boolean | null;
};

/**
 * Pure. Reasons come in a fixed order: NSFW, QUARANTINED, DISCOVERY_NOT_ALLOWED. NSFW and
 * quarantine count only when explicitly `true`; discovery disables only when explicitly `false`.
 */
export function evaluateSubreddit(info: SubredditInfoLike): EligibilityResult {
  const reasons: DisableReason[] = [];
  if (info.isNsfw === true) reasons.push("NSFW");
  if (info.isQuarantined === true) reasons.push("QUARANTINED");
  if (info.isDiscoveryAllowed === false) reasons.push("DISCOVERY_NOT_ALLOWED");
  return { disabled: reasons.length > 0, reasons };
}

/**
 * Shared by the Fetcher and the menu form. Only a clear 404/403 answer disables the source
 * (NOT_ACCESSIBLE); any other lookup error is rethrown so the caller treats it as a failure.
 */
export async function checkEligibility(subredditName: string): Promise<EligibilityResult> {
  try {
    return evaluateSubreddit(await reddit[SUBREDDIT_LOOKUP_METHOD](subredditName));
  } catch (err) {
    if (isClearNotAccessible(err)) return { disabled: true, reasons: ["NOT_ACCESSIBLE"] };
    throw err;
  }
}
