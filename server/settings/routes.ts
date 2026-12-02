import type { SettingsValidationRequest, SettingsValidationResponse } from "@devvit/web/shared";
import { Hono } from "hono";

import { validateSetting, type SettingName } from "./settings";

const settingEndpoints: Record<string, SettingName> = {
  "crosspost-count": "crosspostCount",
  "crosspost-keep": "crosspostKeep",
  "posts-per-subreddit": "postsPerSubreddit",
  "retention-limit": "retentionLimit",
};

/** Validation endpoints declared in devvit.json under `settings`. */
export const settingsRoutes = new Hono().post("/validate/:name", async (c) => {
  const setting = settingEndpoints[c.req.param("name")];
  if (!setting) return c.notFound();
  const { value } = await c.req.json<SettingsValidationRequest<number>>();
  return c.json<SettingsValidationResponse>(validateSetting(setting, value));
});
