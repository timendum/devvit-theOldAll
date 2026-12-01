export const sourcesKey = (): string => "sources";
export const processingQueueKey = (): string => "queue:processing";
export const fetchLockKey = (): string => "lock:fetch";
export const subredditClaimKey = (name: string): string => `claim:subreddit:${name}`;
export const postRecordKey = (postId: string): string => `post:record:${postId}`;
export const rankingIndexKey = (): string => "ranking:index";
export const crosspostKey = (postId: string): string => `crosspost:${postId}`;
export const crosspostLiveKey = (): string => "crosspost:live";
