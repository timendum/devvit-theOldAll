import {
  getPostStatus,
  isNotFoundError,
  removePost,
  type PostId,
  type PostStatus,
} from "../../reddit/redditApi";
import * as crosspostStore from "../../redis/crosspostStore";
import { devvitRedis, type RedisPort } from "../../redis/port";
import { topN } from "../../redis/rankingIndex";
import type { RemoverSummary } from "../../types";

/** Reddit and store calls the Remover needs; injectable for tests. */
export interface RemoverDeps {
  redis: RedisPort;
  listLive: () => Promise<crosspostStore.LiveCrosspost[]>;
  removeLive: (postId: string) => Promise<void>;
  getPostStatus: (id: PostId) => Promise<PostStatus>;
  removePost: (id: PostId) => Promise<void>;
  now: () => number;
  log: (event: string, data: Record<string, unknown>) => void;
}

function defaultDeps(): RemoverDeps {
  const redis = devvitRedis;
  return {
    redis,
    listLive: () => crosspostStore.listLive(redis),
    removeLive: (postId) => crosspostStore.removeLive(postId, redis),
    getPostStatus,
    removePost,
    now: Date.now,
    log: (event, data) => console.log(event, JSON.stringify(data)),
  };
}

/**
 * Attempts one Crosspost_Removal and reports what happened. Every kind except `error` is done;
 * an `error` is retried next run.
 */
export async function attemptRemoval(
  deps: Pick<RemoverDeps, "getPostStatus" | "removePost">,
  crosspostId: string,
): Promise<
  | { kind: "removed" | "deleted" | "alreadyRemoved" | "notFound" }
  | { kind: "error"; error: unknown }
> {
  const id = crosspostId as PostId;
  try {
    const status = await deps.getPostStatus(id);
    if (status.deleted) return { kind: "deleted" };
    if (status.removed) return { kind: "alreadyRemoved" };
    await deps.removePost(id);
    return { kind: "removed" };
  } catch (error) {
    if (isNotFoundError(error)) return { kind: "notFound" };
    return { kind: "error", error };
  }
}

/**
 * Removes the crossposts of source posts that left the Retained_Window (the top
 * `max(crosspostCount, crosspostKeep)` of the Ranking_Index). Posts missing from the index count as outside.
 * `crosspostKeep` 0 disables the Remover. Never deletes a Crosspost_Key; failed removals stay in the live set for the next run.
 */
export async function run(
  crosspostCount: number,
  crosspostKeep: number,
  overrides: Partial<RemoverDeps> = {},
): Promise<RemoverSummary> {
  const summary: RemoverSummary = { removed: 0, alreadyGone: 0, failed: 0 };
  if (crosspostKeep <= 0) return summary;
  const deps = { ...defaultDeps(), ...overrides };
  const window = await topN(deps.redis, Math.max(crosspostCount, crosspostKeep));
  const retained = new Set(window.map((entry) => entry.member));

  for (const entry of await deps.listLive()) {
    if (retained.has(entry.postId)) continue;
    const result = await attemptRemoval(deps, entry.crosspostId);
    if (result.kind === "error") {
      deps.log("removal_failed", {
        postId: entry.postId,
        crosspostId: entry.crosspostId,
        error: String(result.error),
      });
      summary.failed += 1;
      continue;
    }
    try {
      await deps.removeLive(entry.postId);
    } catch (error) {
      deps.log("removal_live_cleanup_failed", { postId: entry.postId, error: String(error) });
      summary.failed += 1;
      continue;
    }
    deps.log("removal_done", { postId: entry.postId, outcome: result.kind, removedAt: deps.now() });
    if (result.kind === "removed") summary.removed += 1;
    else summary.alreadyGone += 1;
  }
  return summary;
}
