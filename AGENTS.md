# AGENTS.md

Reddit Devvit app (r/theOldAll bot). Fetches posts from source subreddits, ranks by score and freshness, crossposts the top ones hourly. Server only: Hono on Node, bundled to `dist/server/index.cjs`.

## Commands (use pnpm)
- `pnpm type-check`, `pnpm test`, `pnpm lint`, `pnpm format`, `pnpm build`

## Docs
- `llms.txt` (repo root) indexes Devvit/Reddit developer docs as links with short descriptions. Consult it for Devvit APIs, `devvit.json` config, Redis, scheduler and settings, and fetch the relevant linked `.md` page.

## Layout (`server/`)
- `index.ts` / `app.ts`: Hono app entry and route mounting.
- `scheduler/`: cron endpoints declared in `devvit.json`.
  - `fetcher/`: pulls posts per source (every 4 min), with a processing queue and unit of work.
  - `crossposter/`: crossposts top-ranked posts (hourly); `remover.ts` removes old ones.
  - `postMonitor/`: half-hourly (minute 30) check of live crossposts' source posts; unrank and remove those removed/deleted.
  - `reporter/`: daily report (renders a table).
- `menu/`, `form/`, `settings/`: moderator menu item, add-source form, and setting validation endpoints (`/internal/...`).
- `redis/`: all Redis access behind `port.ts`. `keys.ts` holds key names. `fakeRedis.ts` is the in-memory test double.
- `reddit/`: Reddit and wiki API wrappers.
- `ranking.ts`, `eligibility.ts`, `sourceStatus.ts`, `constants.ts`, `types.ts`: domain logic and shared definitions.

## Conventions
- Endpoints, cron schedules, permissions and settings are defined in `devvit.json`. Keep it in sync with routes.
- Access Redis through the port interface so tests can use the fake.
- Tests are `*.test.ts` next to the code (vitest).
- Formatting/linting: oxfmt and oxlint.
