import { describe, expect, it, vi } from "vitest";

import type { PostId } from "../../reddit/redditApi";
import * as crosspostStore from "../../redis/crosspostStore";
import { createFakeRedis } from "../../redis/fakeRedis";
import { rankingIndexKey } from "../../redis/keys";
import * as rankingIndex from "../../redis/rankingIndex";
import { run } from "./postMonitor";

const NOW = 1_700_000_000;

async function seed(redis: ReturnType<typeof createFakeRedis>, postId: string) {
  await rankingIndex.writePost(
    redis,
    { postId, subreddit: "src", title: "t", score: 10, createdAt: NOW - 100 },
    NOW,
  );
  await crosspostStore.claim(postId, redis);
  await crosspostStore.setCrosspostId(postId, `x_${postId}`, 1, redis);
}

function setup(states: Record<string, unknown>) {
  const redis = createFakeRedis();
  const removePost = vi.fn(async () => {});
  const deps = {
    redis,
    getSourcePostState: async (id: PostId) => {
      const s = states[id];
      if (s instanceof Error) throw s;
      return s as { removed: boolean; authorDeleted: boolean };
    },
    getPostStatus: async () => ({
      id: "t3_x" as PostId,
      removed: false,
      removedByCategory: undefined,
      deleted: false,
    }),
    removePost,
    log: () => {},
  };
  return { redis, removePost, deps };
}

describe("postMonitor", () => {
  it("leaves valid posts untouched", async () => {
    const { redis, removePost, deps } = setup({ t3_a: { removed: false, authorDeleted: false } });
    await seed(redis, "t3_a");
    const summary = await run(deps);
    expect(summary).toEqual({ checked: 1, invalid: 0, failed: 0 });
    expect(removePost).not.toHaveBeenCalled();
    expect(await crosspostStore.isClaimed("t3_a", redis)).toBe(true);
  });

  it.each([
    ["removed", { removed: true, authorDeleted: false }],
    ["authorDeleted", { removed: false, authorDeleted: true }],
    ["notFound", new Error("5 NOT_FOUND: gone")],
  ])("cleans up a %s source post", async (_name, state) => {
    const { redis, removePost, deps } = setup({ t3_a: state });
    await seed(redis, "t3_a");
    const summary = await run(deps);
    expect(summary).toEqual({ checked: 1, invalid: 1, failed: 0 });
    expect(removePost).toHaveBeenCalledWith("x_t3_a");
    expect(await crosspostStore.listLive(redis)).toEqual([]);
    expect(await crosspostStore.isClaimed("t3_a", redis)).toBe(false);
    expect(await redis.zScore(rankingIndexKey(), "t3_a")).toBeUndefined();
  });

  it("keeps the post for the next run on a transient lookup error", async () => {
    const { redis, removePost, deps } = setup({ t3_a: new Error("503 upstream") });
    await seed(redis, "t3_a");
    const summary = await run(deps);
    expect(summary).toEqual({ checked: 0, invalid: 0, failed: 1 });
    expect(removePost).not.toHaveBeenCalled();
    expect(await crosspostStore.listLive(redis)).toHaveLength(1);
  });

  it("keeps Redis state when the Reddit removal fails", async () => {
    const { redis, deps } = setup({ t3_a: { removed: true, authorDeleted: false } });
    await seed(redis, "t3_a");
    const summary = await run({
      ...deps,
      removePost: async () => {
        throw new Error("503 upstream");
      },
    });
    expect(summary).toEqual({ checked: 1, invalid: 0, failed: 1 });
    expect(await crosspostStore.listLive(redis)).toHaveLength(1);
    expect(await crosspostStore.isClaimed("t3_a", redis)).toBe(true);
  });

  it("checks more posts than one batch", async () => {
    const ids = ["t3_a", "t3_b", "t3_c", "t3_d", "t3_e"];
    const { redis, deps } = setup(
      Object.fromEntries(ids.map((id) => [id, { removed: false, authorDeleted: false }])),
    );
    for (const id of ids) await seed(redis, id);
    expect((await run(deps)).checked).toBe(5);
  });
});
