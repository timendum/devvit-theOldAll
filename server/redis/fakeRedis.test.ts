import { describe, expect, it } from "vitest";

import { createFakeRedis } from "./fakeRedis";

const setup = () => {
  let t = 1_000_000;
  const r = createFakeRedis(() => t);
  return {
    r,
    advance: (ms: number) => {
      t += ms;
    },
  };
};

describe("fakeRedis", () => {
  it("honors NX and expiry", async () => {
    const { r, advance } = setup();
    expect(await r.set("k", "a", { nx: true, expiration: new Date(r.now() + 5000) })).toBe(true);
    expect(await r.set("k", "b", { nx: true })).toBe(false);
    advance(5000);
    expect(await r.get("k")).toBeUndefined();
    expect(await r.set("k", "c", { nx: true })).toBe(true);
  });

  it("KEEPTTL keeps the remaining expiry", async () => {
    const { r, advance } = setup();
    await r.set("k", "a", { expiration: new Date(r.now() + 10_000) });
    advance(4000);
    await r.set("k", "b", { keepTtl: true });
    expect(await r.ttl("k")).toBe(6);
    advance(6000);
    expect(await r.get("k")).toBeUndefined();
  });

  it("exec aborts when a watched key changed", async () => {
    const { r } = setup();
    await r.set("k", "1");
    const tx = await r.watch("k");
    await r.set("k", "2");
    await tx.multi();
    await tx.set("k", "3");
    expect(await tx.exec()).toBeNull();
    expect(await r.get("k")).toBe("2");
    const tx2 = await r.watch("k");
    await tx2.multi();
    await tx2.set("k", "4");
    expect(await tx2.exec()).not.toBeNull();
    expect(await r.get("k")).toBe("4");
  });

  it("sorted set ranges, scan and trimming", async () => {
    const { r } = setup();
    await r.zAdd(
      "z",
      { member: "a", score: 1 },
      { member: "b", score: 2 },
      { member: "c", score: 3 },
    );
    expect((await r.zRangeByRank("z", 0, 1, { reverse: true })).map((m) => m.member)).toEqual([
      "c",
      "b",
    ]);
    expect((await r.zRangeByScore("z", 2, 3)).map((m) => m.member)).toEqual(["b", "c"]);
    const page = await r.zScan("z", 0, 2);
    expect(page.members).toHaveLength(2);
    expect(page.cursor).toBe(2);
    expect(await r.zRemRangeByRank("z", 0, 0)).toBe(1);
    expect(await r.zScore("z", "a")).toBeUndefined();
    expect(await r.zCard("z")).toBe(2);
  });

  it("hashes count and scan", async () => {
    const { r } = setup();
    expect(await r.hSet("h", { a: "1", b: "2" })).toBe(2);
    expect(await r.hLen("h")).toBe(2);
    expect((await r.hScan("h", 0)).entries).toHaveLength(2);
  });
});
