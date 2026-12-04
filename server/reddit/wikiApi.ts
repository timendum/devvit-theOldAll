import { reddit } from "@devvit/web/server";

/** Only Wiki V2 is supported. It expects HTML content, not markdown. */
const WIKI_VERSION = "v2" as const;

// VERIFY: the types do not document the error thrown for a missing wiki page; 404 / NOT_FOUND assumed.
function isMissingPageError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: unknown; status?: unknown; message?: unknown };
  if (e.code === 5 || e.code === 404 || e.status === 404 || e.code === "NOT_FOUND") return true;
  const msg = typeof e.message === "string" ? e.message : "no error message";
  return /not[ _]?found|404|PAGE_NOT_CREATED/i.test(msg);
}

/** True when the page exists in Wiki V2; false only for a missing-page error. */
export async function wikiPageExists(subredditName: string, page: string): Promise<boolean> {
  try {
    await reddit.getWikiPage(subredditName, page, { wikiVersion: WIKI_VERSION });
    return true;
  } catch (err) {
    if (isMissingPageError(err)) return false;
    throw err;
  }
}

/** Creates the page when `exists` is false, otherwise updates it. `content` must be HTML. */
export async function writeWikiPage(
  subredditName: string,
  page: string,
  content: string,
  exists: boolean,
  reason?: string,
): Promise<void> {
  const options = {
    subredditName,
    page,
    content,
    wikiVersion: WIKI_VERSION,
    ...(reason !== undefined ? { reason } : {}),
  };
  if (exists) {
    await reddit.updateWikiPage(options);
  } else {
    await reddit.createWikiPage(options);
  }
}
