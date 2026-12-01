import { WIKI_PAGE_NAME } from "../../constants";
import {
  detectWikiVersion,
  wikiPageExists,
  writeWikiPage,
  type WikiVersion,
} from "../../reddit/wikiApi";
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
  detectWikiVersion: (subredditName: string) => Promise<WikiVersion>;
  wikiPageExists: (subredditName: string, page: string, version: WikiVersion) => Promise<boolean>;
  writeWikiPage: (
    subredditName: string,
    page: string,
    content: string,
    version: WikiVersion,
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
    detectWikiVersion,
    wikiPageExists,
    writeWikiPage,
    now: () => new Date(),
    log: (event, data) => console.log(event, JSON.stringify(data)),
    logError: (event, error) => console.error(event, error),
  };
}

/**
 * Daily report (Requirements 10.2-10.4, 10.7-10.11, 10.16). Detects the wiki version once and uses
 * it for the existence check and the create/update. A write error is logged and not retried with
 * the other wiki version; the next scheduled run tries again.
 */
export async function run(
  hostCommunity: string,
  overrides: Partial<ReporterDeps> = {},
): Promise<void> {
  const deps: ReporterDeps = { ...defaultDeps(), ...overrides };

  const wikiVersion = await deps.detectWikiVersion(hostCommunity);

  const rows: RenderRowInput[] = [];
  for await (const { name, status } of deps.listSources(REPORT_PAGE_SIZE)) {
    const pending = await deps.isClaimed(name);
    rows.push(pending ? { name, status, displayStatus: "pending" } : { name, status });
  }

  const { markdown, truncatedCount } = renderTable(rows, deps.now());

  try {
    const exists = await deps.wikiPageExists(hostCommunity, WIKI_PAGE_NAME, wikiVersion);
    await deps.writeWikiPage(
      hostCommunity,
      WIKI_PAGE_NAME,
      markdown,
      wikiVersion,
      exists,
      exists ? undefined : WRITE_REASON,
    );
    deps.log("report_written", { wikiVersion, rowCount: rows.length, truncatedCount });
  } catch (error) {
    deps.logError("report_write_failed", error);
    deps.log("report_write_failed", { wikiVersion, rowCount: rows.length, truncatedCount });
  }
}
