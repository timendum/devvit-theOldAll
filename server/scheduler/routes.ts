import { context } from "@devvit/web/server";
import { Hono } from "hono";

import { readSettings } from "../settings/settings";
import { run as runCrosspost } from "./crossposter/crossposter";
import { runFetch } from "./fetcher/fetcher";
import { run as runReport } from "./reporter/reporter";

const ok = { status: "ok" } as const;

/** Scheduler endpoints declared in devvit.json under `scheduler.tasks`. */
export const scheduler = new Hono()
  .post("/fetch", async (c) => {
    const summary = await runFetch({
      loadSettings: async () => {
        const { postsPerSubreddit, retentionLimit } = await readSettings();
        return { postsPerSubreddit, retentionLimit };
      },
    });
    console.log("fetch_task_done", JSON.stringify(summary));
    return c.json(ok);
  })
  .post("/crosspost", async (c) => {
    const { crosspostCount } = await readSettings();
    await runCrosspost(crosspostCount, context.subredditName);
    return c.json(ok);
  })
  .post("/report", async (c) => {
    await runReport(context.subredditName);
    return c.json(ok);
  });
