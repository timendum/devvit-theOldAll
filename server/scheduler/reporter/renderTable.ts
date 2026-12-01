import { WIKI_PAGE_SIZE_LIMIT_BYTES } from "../../constants";
import type { SourceStatus } from "../../types";

export interface RenderRowInput {
  name: string;
  status: SourceStatus;
  /** Display status; "pending" is a runtime state supplied by the caller, never read from Redis here. */
  displayStatus?: "enabled" | "disabled" | "pending";
}

export interface RenderTableResult {
  markdown: string;
  truncatedCount: number;
}

const HEADER =
  "| Subreddit | Status | Disable reasons | Last checked |\n| --- | --- | --- | --- |\n";

const byteLength = (s: string): number => Buffer.byteLength(s, "utf8");

/** One table row: `| [r/name](url) | status | reasons or — | lastChecked or never |`. */
export function renderRow(row: RenderRowInput): string {
  const status = row.displayStatus ?? row.status.status;
  const reasons = row.status.disableReasons.length > 0 ? row.status.disableReasons.join(", ") : "—";
  const lastChecked =
    row.status.lastCheckedAt == null
      ? "never"
      : new Date(row.status.lastCheckedAt * 1000).toISOString();
  return `| [r/${row.name}](https://www.reddit.com/r/${row.name}) | ${status} | ${reasons} | ${lastChecked} |`;
}

const timestampLine = (generatedAt: Date): string =>
  `\n\nGenerated at ${generatedAt.toISOString()}`;
const omittedNote = (count: number): string => `\n\n_${count} subreddit(s) omitted for size._`;

/**
 * Renders the status table. Disabled sources first, then by name. Rows are added while the whole
 * output (header, rows, timestamp, and the omitted note when needed) stays within `limitBytes`.
 */
export function renderTable(
  rows: RenderRowInput[],
  generatedAt: Date,
  limitBytes: number = WIKI_PAGE_SIZE_LIMIT_BYTES,
): RenderTableResult {
  const sorted = [...rows].sort((a, b) => {
    const da = a.status.status === "disabled" ? 0 : 1;
    const db = b.status.status === "disabled" ? 0 : 1;
    if (da !== db) return da - db;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  const stamp = timestampLine(generatedAt);
  // Reserve the worst-case note (all rows omitted) so the footer always fits.
  const reserved = byteLength(stamp) + byteLength(omittedNote(sorted.length));
  const fullSize = (used: number): number => used + byteLength(stamp);

  const built: string[] = [];
  let used = byteLength(HEADER);
  let truncated = false;
  for (const row of sorted) {
    const line = renderRow(row);
    const add = byteLength(line) + 1; // newline
    const next = used + add;
    const isLast = built.length === sorted.length - 1;
    // The last row needs no note reserve; any earlier cut needs the note.
    const fits = isLast ? fullSize(next) <= limitBytes : next + reserved <= limitBytes;
    if (!fits) {
      truncated = true;
      break;
    }
    built.push(line);
    used = next;
  }

  const truncatedCount = sorted.length - built.length;
  let markdown = HEADER + built.map((l) => l + "\n").join("") + stamp.replace(/^\n\n/, "\n");
  if (truncated) markdown += omittedNote(truncatedCount);
  return { markdown, truncatedCount };
}
