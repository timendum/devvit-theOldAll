import { UiResponse } from "@devvit/web/shared";
import { Hono } from "hono";

import { handleMenuAction } from "./addSource";

/** Menu endpoints declared in devvit.json under `menu`. */
export const menu = new Hono().post("/add-source", (c) => c.json<UiResponse>(handleMenuAction()));
