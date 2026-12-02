import { context } from "@devvit/web/server";
import { Hono } from "hono";

import { readSettings } from "../settings/settings";
import { run as runCrosspost } from "./crossposter/crossposter";
import { runFetch } from "./fetcher/fetcher";
import { run as runPostMonitor } from "./postMonitor/postMonitor";
import { run as runReport } from "./reporter/reporter";

const ok = { status: "ok" } as const;

/** Scheduler endpoints declared in devvit.json under `scheduler.tasks`. */
export const scheduler = new Hono()
  .post("/fetch", async (c) => {
    const summary = await runFetch();
    console.log("fetch_task_done", JSON.stringify(summary));
    return c.json(ok);
  })
  .post("/crosspost", async (c) => {
    const { crosspostCount, crosspostKeep } = await readSettings();
    await runCrosspost(crosspostCount, crosspostKeep, context.subredditName);
    return c.json(ok);
  })
  .post("/post-monitor", async (c) => {
    const summary = await runPostMonitor();
    console.log("post_monitor_done", JSON.stringify(summary));
    return c.json(ok);
  })
  .post("/report", async (c) => {
    await runReport(context.subredditName);
    return c.json(ok);
  });
