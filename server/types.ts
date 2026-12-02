export type DisableReason = "NSFW" | "QUARANTINED" | "DISCOVERY_NOT_ALLOWED" | "NOT_ACCESSIBLE";

export interface SourceStatus {
  status: "enabled" | "disabled";
  disableReasons: DisableReason[];
  lastCheckedAt: number | null; // epoch seconds, null = never checked
}

export interface PostRecord {
  postId: string;
  subreddit: string;
  title: string;
  score: number;
  createdAt: number; // epoch seconds
}

export interface EligibilityResult {
  disabled: boolean;
  reasons: DisableReason[];
}

export type UnitOfWorkOutcome = "processed" | "disabled" | "skipped" | "failed";

export interface UnitOfWorkResult {
  subreddit: string;
  outcome: UnitOfWorkOutcome;
  postsStored: number;
  durationMs: number;
}

export interface FetchRunSummary {
  ran: boolean; // false when the Fetch_Lock was not acquired
  processed: number;
  disabled: number;
  skipped: number;
  failed: number;
  postsStored: number;
}

export interface CrosspostRunSummary {
  crossposted: number;
  skipped: number;
  failed: number;
}

export interface RemoverSummary {
  removed: number;
  alreadyGone: number;
  failed: number;
}

export interface PostMonitorSummary {
  checked: number;
  invalid: number;
  failed: number;
}

export interface ReportRow {
  name: string;
  status: SourceStatus;
}
