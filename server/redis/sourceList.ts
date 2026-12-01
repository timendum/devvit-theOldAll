import {
  DEFAULT_SOURCE_STATUS as DEFAULT_STATUS,
  serializeSourceStatus,
  statusOrDefault,
} from "../sourceStatus";
import type { SourceStatus } from "../types";
import { processingQueueKey, sourcesKey } from "./keys";
import { devvitRedis, type RedisPort } from "./port";

/** Defensive default for a missing or unparsable value (Requirement 2.6). */
export const DEFAULT_SOURCE_STATUS: SourceStatus = DEFAULT_STATUS;

export type QueueEffect =
  | { kind: "addAtZero" }
  | { kind: "remove" }
  | { kind: "setScore"; score: number };

/** Bounded retry when the watched keys change during the transaction. */
export const SET_SOURCE_MAX_ATTEMPTS = 3;

const SCAN_PAGE_SIZE = 1000;

/** `null` = name is not a member of the Source_List; unparsable value -> default status. */
export async function getSource(
  name: string,
  redis: RedisPort = devvitRedis,
): Promise<SourceStatus | null> {
  const value = await redis.hGet(sourcesKey(), name);
  if (value === undefined || value === null) return null;
  return statusOrDefault(value);
}

/** Pages through the `sources` hash with hScan; an unparsable value yields the default status. */
export async function* listSources(
  pageSize: number = SCAN_PAGE_SIZE,
  redis: RedisPort = devvitRedis,
): AsyncGenerator<{ name: string; status: SourceStatus }> {
  let cursor = 0;
  do {
    const page = await redis.hScan(sourcesKey(), cursor, pageSize);
    for (const { field, value } of page.entries) {
      yield { name: field, status: statusOrDefault(value) };
    }
    cursor = page.cursor;
  } while (cursor !== 0);
}

/**
 * Writes the `sources` field and the Processing_Queue effect in one watch/multi/exec.
 * Retries up to SET_SOURCE_MAX_ATTEMPTS times when the transaction aborts, then throws.
 */
export async function setSourceAndQueue(
  name: string,
  status: SourceStatus,
  queue: QueueEffect,
  redis: RedisPort = devvitRedis,
): Promise<void> {
  const value = serializeSourceStatus(status);
  for (let attempt = 0; attempt < SET_SOURCE_MAX_ATTEMPTS; attempt++) {
    const tx = await redis.watch(sourcesKey(), processingQueueKey());
    try {
      await tx.multi();
      await tx.hSet(sourcesKey(), { [name]: value });
      if (queue.kind === "addAtZero") {
        await tx.zAdd(processingQueueKey(), { member: name, score: 0 });
      } else if (queue.kind === "setScore") {
        await tx.zAdd(processingQueueKey(), { member: name, score: queue.score });
      } else {
        await tx.zRem(processingQueueKey(), [name]);
      }
      const result = await tx.exec();
      if (result !== null) return;
    } catch (err) {
      try {
        await tx.discard();
      } catch {
        // ignore discard failure; surface the original error
      }
      throw err;
    }
  }
  throw new Error(
    `setSourceAndQueue aborted ${SET_SOURCE_MAX_ATTEMPTS} times for source "${name}"`,
  );
}
