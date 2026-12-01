import type { DisableReason, SourceStatus } from "./types";

const VALID_REASONS: ReadonlySet<string> = new Set<DisableReason>([
  "NSFW",
  "QUARANTINED",
  "DISCOVERY_NOT_ALLOWED",
  "NOT_ACCESSIBLE",
]);

/** Defensive default for a missing or unparsable value. */
export const DEFAULT_SOURCE_STATUS: SourceStatus = {
  status: "enabled",
  disableReasons: [],
  lastCheckedAt: null,
};

export function serializeSourceStatus(status: SourceStatus): string {
  return JSON.stringify({
    status: status.status,
    disableReasons: status.disableReasons,
    lastCheckedAt: status.lastCheckedAt,
  });
}

/** Returns null for a missing, non-JSON, or wrong-shape value. */
export function parseSourceStatus(value: string | null | undefined): SourceStatus | null {
  if (typeof value !== "string" || value.length === 0) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.status !== "enabled" && obj.status !== "disabled") return null;
  const reasons = obj.disableReasons;
  if (!Array.isArray(reasons)) return null;
  if (!reasons.every((r) => typeof r === "string" && VALID_REASONS.has(r))) return null;
  const last = obj.lastCheckedAt;
  if (last !== null && !(typeof last === "number" && Number.isFinite(last))) return null;
  return {
    status: obj.status,
    disableReasons: [...(reasons as DisableReason[])],
    lastCheckedAt: last as number | null,
  };
}

/** Parsed status, or a fresh copy of the default when the value is missing or invalid. */
export function statusOrDefault(value: string | null | undefined): SourceStatus {
  return parseSourceStatus(value) ?? { ...DEFAULT_SOURCE_STATUS, disableReasons: [] };
}
