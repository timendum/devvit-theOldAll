import { isAgeIneligible } from "../../ranking";
import { crosspostTo, type PostId } from "../../reddit/redditApi";
import * as crosspostStore from "../../redis/crosspostStore";
import { devvitRedis, type RedisPort } from "../../redis/port";
import * as rankingIndex from "../../redis/rankingIndex";
import { getSource } from "../../redis/sourceList";
import type { CrosspostRunSummary, PostRecord, RemoverSummary } from "../../types";
import { run as runRemover } from "./remover";

/** Result of the Reddit crosspost call: a returned crosspost id, or any thrown value. */
type CrosspostCallResult =
  | { ok: true; crosspostId: string | null | undefined }
  | { ok: false; error: unknown };

/** Success with an id gives `created`; anything else (any error) gives `release`. */
function classifyCrosspostOutcome(
  result: CrosspostCallResult,
): { kind: "created"; crosspostId: string } | { kind: "release" } {
  if (result.ok && typeof result.crosspostId === "string" && result.crosspostId.length > 0) {
    return { kind: "created", crosspostId: result.crosspostId };
  }
  return { kind: "release" };
}

/** Store and Reddit calls the Crossposter needs; injectable for tests. */
export interface CrossposterDeps {
  redis: RedisPort;
  crosspost: (args: { postId: PostId; subredditName: string; title: string }) => Promise<string>;
  runRemover: (crosspostCount: number) => Promise<RemoverSummary>;
  /** Epoch milliseconds. */
  now: () => number;
  log: (event: string, data: Record<string, unknown>) => void;
}

function defaultDeps(): CrossposterDeps {
  return {
    redis: devvitRedis,
    crosspost: crosspostTo,
    runRemover: (count) => runRemover(count),
    now: Date.now,
    log: (event, data) => console.log(event, JSON.stringify(data)),
  };
}

/**
 * Reads only the top `count` Ranking_Index members and keeps the posts that may be
 * crossposted: Post_Record present, no Crosspost_Key, source listed and enabled, not Age_Ineligible.
 * Members without a Post_Record are removed lazily and not replaced by lower-ranked posts.
 */
export async function selectEligible(
  count: number,
  overrides: Partial<CrossposterDeps> = {},
): Promise<PostRecord[]> {
  const deps = { ...defaultDeps(), ...overrides };
  const nowSeconds = Math.floor(deps.now() / 1000);
  const entries = await rankingIndex.topRecords(deps.redis, count);
  const result: PostRecord[] = [];
  for (const { record } of entries) {
    if (await crosspostStore.isClaimed(record.postId, deps.redis)) continue;
    const source = await getSource(record.subreddit, deps.redis);
    if (source === null || source.status === "disabled") continue;
    if (isAgeIneligible(record.createdAt, nowSeconds)) continue;
    result.push(record);
  }
  return result;
}

/**
 * Claim-before-call crosspost run for the top `crosspostCount` posts, then the Remover.
 * `hostCommunity` is the subreddit the app is installed on (from the request context).
 */
export async function run(
  crosspostCount: number,
  hostCommunity: string,
  overrides: Partial<CrossposterDeps> = {},
): Promise<CrosspostRunSummary & RemoverSummary> {
  const deps = { ...defaultDeps(), ...overrides };
  const candidates = await selectEligible(crosspostCount, deps);
  const summary: CrosspostRunSummary = { crossposted: 0, skipped: 0, failed: 0 };

  for (const post of candidates) {
    if (!(await crosspostStore.claim(post.postId, deps.redis, deps.now))) {
      summary.skipped += 1;
      continue;
    }

    let result: CrosspostCallResult;
    try {
      const crosspostId = await deps.crosspost({
        postId: post.postId as PostId,
        subredditName: hostCommunity,
        title: post.title,
      });
      result = { ok: true, crosspostId };
    } catch (error) {
      result = { ok: false, error };
    }

    const outcome = classifyCrosspostOutcome(result);
    if (outcome.kind === "release") {
      deps.log("crosspost_failed", {
        postId: post.postId,
        error: result.ok ? "no crosspost id returned" : String(result.error),
      });
      try {
        await crosspostStore.release(post.postId, deps.redis);
      } catch (error) {
        deps.log("crosspost_release_failed", { postId: post.postId, error: String(error) });
      }
      summary.failed += 1;
      continue;
    }

    // Outside the try block: a Redis failure must not release the claim of a created post.
    try {
      await crosspostStore.setCrosspostId(
        post.postId,
        outcome.crosspostId,
        deps.now(),
        deps.redis,
        deps.now,
      );
    } catch (error) {
      deps.log("crosspost_record_failed", {
        postId: post.postId,
        crosspostId: outcome.crosspostId,
        error: String(error),
      });
    }
    summary.crossposted += 1;
  }

  let removerSummary: RemoverSummary = { removed: 0, alreadyGone: 0, failed: 0 };
  try {
    removerSummary = await deps.runRemover(crosspostCount);
  } catch (error) {
    deps.log("remover_failed", { error: String(error) });
  }
  deps.log("crosspost_run", { ...summary, ...removerSummary });
  return { ...summary, ...removerSummary };
}
