export const RUN_BUDGET_MS = 180000;
export const SAFETY_MARGIN_MS = 15000;
export const MAX_UOW_DURATION_CAP_MS = 30000;
export const DEFAULT_UOW_ESTIMATE_MS = 5000;
export const LOCK_MARGIN_MS = 10000;
export const CLAIM_TTL_MS = 60000;
export const DATA_RETENTION_SECONDS = 7776000; // 90 days

export const RECENCY_EPOCH = 1795000000;
export const RECENCY_DIVISOR = 45000;

export const WIKI_PAGE_NAME = "crosspost-bot-sources";
// VERIFY: size limit not confirmed by type definitions (see task 2.4)
export const WIKI_PAGE_SIZE_LIMIT_BYTES = 500000;

export const SETTINGS_DEFAULTS = {
  crosspostCount: 20,
  crosspostKeep: 50,
  postsPerSubreddit: 50,
  retentionLimit: 1000,
} as const;

export const SETTINGS_RANGES = {
  crosspostCount: { min: 1, max: 50 },
  crosspostKeep: { min: 0, max: 200 },
  postsPerSubreddit: { min: 1, max: 100 },
  retentionLimit: { min: 100, max: 5000 },
} as const;
