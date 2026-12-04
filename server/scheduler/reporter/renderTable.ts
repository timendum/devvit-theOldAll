import { WIKI_PAGE_SIZE_LIMIT_BYTES } from "../../constants";
import type { SourceStatus } from "../../types";

export interface RenderRowInput {
  name: string;
  status: SourceStatus;
  /** Display status; "pending" is a runtime state supplied by the caller, never read from Redis here. */
  displayStatus?: "enabled" | "disabled" | "pending";
}

export interface RenderTableResult {
  html: string;
  truncatedCount: number;
}

const HEADER =
  "<table>\n<thead><tr><th>Subreddit</th><th>Status</th><th>Disable reasons</th><th>Last checked</th></tr></thead>\n<tbody>\n";
const FOOTER = "</tbody>\n</table>\n";

const byteLength = (s: string): number => Buffer.byteLength(s, "utf8");

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** One table row: a link to the subreddit, status, reasons or —, lastChecked or never. */
export function renderRow(row: RenderRowInput): string {
  const status = row.displayStatus ?? row.status.status;
  const reasons = row.status.disableReasons.length > 0 ? row.status.disableReasons.join(", ") : "—";
  const lastChecked =
    row.status.lastCheckedAt == null
      ? "never"
      : new Date(row.status.lastCheckedAt * 1000).toISOString();
  const name = escapeHtml(row.name);
  return `<tr><td><a href="https://www.reddit.com/r/${name}">r/${name}</a></td><td>${escapeHtml(status)}</td><td>${escapeHtml(reasons)}</td><td>${lastChecked}</td></tr>`;
}

const timestampLine = (generatedAt: Date): string =>
  `<p>Generated at ${generatedAt.toISOString()}</p>\n`;
const omittedNote = (count: number): string =>
  `<p><em>${count} subreddit(s) omitted for size.</em></p>\n`;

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
  const reserved = byteLength(FOOTER) + byteLength(stamp) + byteLength(omittedNote(sorted.length));
  const fullSize = (used: number): number => used + byteLength(FOOTER) + byteLength(stamp);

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
  let html = HEADER + built.map((l) => l + "\n").join("") + FOOTER + stamp;
  if (truncated) html += omittedNote(truncatedCount);
  return { html, truncatedCount };
}
