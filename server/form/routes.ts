import { context } from "@devvit/web/server";
import type { UiResponse } from "@devvit/web/shared";
import { Hono } from "hono";

import { handleFormSubmit } from "./addSource";

type AddSourceRequest = { subredditName: string };

/** Form endpoints declared in devvit.json under `forms`. */
export const form = new Hono().post("/add-source", async (c) => {
  const values = await c.req.json<AddSourceRequest>();

  return c.json<UiResponse>(
    await handleFormSubmit(values, { hostCommunity: context.subredditName }),
  );
});
