import { WIKI_PAGE_NAME } from "../../constants";
import { wikiPageExists, writeWikiPage } from "../../reddit/wikiApi";
import { devvitRedis, type RedisPort } from "../../redis/port";
import { listSources } from "../../redis/sourceList";
import { createSubredditClaim } from "../../redis/subredditClaim";
import type { SourceStatus } from "../../types";
import { renderTable, type RenderRowInput } from "./renderTable";

const REPORT_PAGE_SIZE = 1000;
const WRITE_REASON = "Crosspost bot status report";

export interface ReporterDeps {
  redis: RedisPort;
  listSources: (pageSize: number) => AsyncIterable<{ name: string; status: SourceStatus }>;
  isClaimed: (name: string) => Promise<boolean>;
  wikiPageExists: (subredditName: string, page: string) => Promise<boolean>;
  writeWikiPage: (
    subredditName: string,
    page: string,
    content: string,
    exists: boolean,
    reason?: string,
  ) => Promise<void>;
  now: () => Date;
  log: (event: string, data: Record<string, unknown>) => void;
  logError: (event: string, error: unknown) => void;
}

function defaultDeps(): ReporterDeps {
  const redis = devvitRedis;
  const claim = createSubredditClaim(redis);
  return {
    redis,
    listSources: (pageSize) => listSources(pageSize, redis),
    isClaimed: claim.isClaimed,
    wikiPageExists,
    writeWikiPage,
    now: () => new Date(),
    log: (event, data) => console.log(event, JSON.stringify(data)),
    logError: (event, error) => console.error(event, error),
  };
}

/**
 * Daily report, written as HTML to the Wiki V2 page. A write error is logged and not retried;
 * the next scheduled run tries again.
 */
export async function run(
  hostCommunity: string,
  overrides: Partial<ReporterDeps> = {},
): Promise<void> {
  const deps: ReporterDeps = { ...defaultDeps(), ...overrides };

  const rows: RenderRowInput[] = [];
  for await (const { name, status } of deps.listSources(REPORT_PAGE_SIZE)) {
    const pending = await deps.isClaimed(name);
    rows.push(pending ? { name, status, displayStatus: "pending" } : { name, status });
  }

  const { html, truncatedCount } = renderTable(rows, deps.now());

  try {
    const exists = await deps.wikiPageExists(hostCommunity, WIKI_PAGE_NAME);
    await deps.writeWikiPage(
      hostCommunity,
      WIKI_PAGE_NAME,
      html,
      exists,
      exists ? undefined : WRITE_REASON,
    );
    deps.log("report_written", { rowCount: rows.length, truncatedCount });
  } catch (error) {
    deps.logError("report_write_failed", error);
    deps.log("report_write_failed", { rowCount: rows.length, truncatedCount });
  }
}
