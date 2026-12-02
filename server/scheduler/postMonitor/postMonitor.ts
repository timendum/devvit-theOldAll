import {
  getSourcePostState,
  isNotFoundError,
  getPostStatus,
  removePost,
  type PostId,
  type PostStatus,
  type SourcePostState,
} from "../../reddit/redditApi";
import * as crosspostStore from "../../redis/crosspostStore";
import { devvitRedis, type RedisPort } from "../../redis/port";
import * as rankingIndex from "../../redis/rankingIndex";
import type { PostMonitorSummary } from "../../types";
import { attemptRemoval } from "../crossposter/remover";

/** Source posts looked up in parallel; batches run one after another. */
export const CONCURRENCY = 3;

type InvalidReason = "removed" | "authorDeleted" | "notFound";

/** Reddit and store calls the Post_Monitor needs; injectable for tests. */
export interface PostMonitorDeps {
  redis: RedisPort;
  getSourcePostState: (id: PostId) => Promise<SourcePostState>;
  getPostStatus: (id: PostId) => Promise<PostStatus>;
  removePost: (id: PostId) => Promise<void>;
  log: (event: string, data: Record<string, unknown>) => void;
}

function defaultDeps(): PostMonitorDeps {
  const redis = devvitRedis;
  return {
    redis,
    getSourcePostState,
    getPostStatus,
    removePost,
    log: (event, data) => console.log(event, JSON.stringify(data)),
  };
}

/** Returns why the source post is no longer valid, or null when it is fine. Rethrows transient errors. */
async function invalidReason(deps: PostMonitorDeps, postId: string): Promise<InvalidReason | null> {
  try {
    const state = await deps.getSourcePostState(postId as PostId);
    if (state.removed) return "removed";
    if (state.authorDeleted) return "authorDeleted";
    return null;
  } catch (error) {
    if (isNotFoundError(error)) return "notFound";
    throw error;
  }
}

/** Checks one live crosspost. Redis is written only when the source post is invalid. */
async function check(
  deps: PostMonitorDeps,
  entry: crosspostStore.LiveCrosspost,
  summary: PostMonitorSummary,
): Promise<void> {
  const { postId, crosspostId } = entry;
  try {
    const reason = await invalidReason(deps, postId);
    summary.checked += 1;
    if (reason === null) return;

    const removal = await attemptRemoval(deps, crosspostId);
    if (removal.kind === "error") throw removal.error;

    // Key last: a failure before it leaves the post in the live set, so the next run retries.
    await rankingIndex.removePost(deps.redis, postId);
    await crosspostStore.removeLive(postId, deps.redis);
    await crosspostStore.release(postId, deps.redis);
    deps.log("post_monitor_invalid", { postId, crosspostId, reason, outcome: removal.kind });
    summary.invalid += 1;
  } catch (error) {
    deps.log("post_monitor_failed", { postId, crosspostId, error: String(error) });
    summary.failed += 1;
  }
}

/**
 * Checks the source post of every live crosspost (removed, authorDeleted, not found). For an invalid
 * one it removes the crosspost, then drops the post from the Ranking_Index, the live set and the
 * Crosspost_Key, so it no longer takes a crosspostCount slot. Errors leave the post for the next run.
 */
export async function run(overrides: Partial<PostMonitorDeps> = {}): Promise<PostMonitorSummary> {
  const deps = { ...defaultDeps(), ...overrides };
  const summary: PostMonitorSummary = { checked: 0, invalid: 0, failed: 0 };
  const live = await crosspostStore.listLive(deps.redis);
  for (let i = 0; i < live.length; i += CONCURRENCY) {
    await Promise.all(live.slice(i, i + CONCURRENCY).map((entry) => check(deps, entry, summary)));
  }
  return summary;
}
