import { Hono } from "hono";

import { form } from "./form/routes";
import { menu } from "./menu/routes";
import { scheduler } from "./scheduler/routes";
import { settingsRoutes } from "./settings/routes";

/** Every path declared in devvit.json is served by one of the mounted routers. */
export const app = new Hono()
  .route("/internal/scheduler", scheduler)
  .route("/internal/menu", menu)
  .route("/internal/form", form)
  .route("/internal/settings", settingsRoutes)
  .notFound((c) => {
    console.warn("path not handled", c.req.path);
    return c.json({ status: "error", message: "not found" }, 404);
  })
  .onError((error, c) => {
    console.error("request_failed", c.req.path, error);
    return c.json({ status: "error", message: error.message }, 500);
  });
