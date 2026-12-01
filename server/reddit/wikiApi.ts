import { reddit } from "@devvit/web/server";

// Confirmed in @devvit/reddit 0.15.6 types (RedditClient.d.ts, models/WikiPage.d.ts):
// - reddit.isWikiV2Enabled(subredditName): Promise<boolean>
// - reddit.getWikiPage(subreddit, page, { wikiVersion? }): Promise<WikiPage>
// - reddit.createWikiPage({ subredditName, page, content, reason?, wikiVersion? })
// - reddit.updateWikiPage({ subredditName, page, content, reason?, wikiVersion? })
// - wikiVersion is 'v1' | 'v2' and defaults to 'v1'.
// The types do not state a wiki page size limit; see WIKI_PAGE_SIZE_LIMIT_BYTES in constants.ts.

export type WikiVersion = "v1" | "v2";

/** Returns 'v2' when the subreddit supports Wiki V2, otherwise 'v1'. Call once per run. */
export async function detectWikiVersion(subredditName: string): Promise<WikiVersion> {
  const v2 = await reddit.isWikiV2Enabled(subredditName);
  return v2 ? "v2" : "v1";
}

// VERIFY: the types do not document the error thrown for a missing wiki page; 404 / NOT_FOUND assumed.
function isMissingPageError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: unknown; status?: unknown; message?: unknown };
  if (e.code === 5 || e.code === 404 || e.status === 404 || e.code === "NOT_FOUND") return true;
  const msg = typeof e.message === "string" ? e.message : "no error message";
  return /not[ _]?found|404|PAGE_NOT_CREATED/i.test(msg);
}

/** True when the page exists in the given wiki version; false only for a missing-page error. */
export async function wikiPageExists(
  subredditName: string,
  page: string,
  wikiVersion: WikiVersion,
): Promise<boolean> {
  try {
    await reddit.getWikiPage(subredditName, page, { wikiVersion });
    return true;
  } catch (err) {
    if (isMissingPageError(err)) return false;
    throw err;
  }
}

/** Creates the page when `exists` is false, otherwise updates it, in the same wiki version. */
export async function writeWikiPage(
  subredditName: string,
  page: string,
  content: string,
  wikiVersion: WikiVersion,
  exists: boolean,
  reason?: string,
): Promise<void> {
  const options = {
    subredditName,
    page,
    content,
    wikiVersion,
    ...(reason !== undefined ? { reason } : {}),
  };
  if (exists) {
    await reddit.updateWikiPage(options);
  } else {
    await reddit.createWikiPage(options);
  }
}
