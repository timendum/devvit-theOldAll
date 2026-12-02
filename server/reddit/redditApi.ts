// Thin typed wrappers over the Devvit Reddit client, plus error predicates.
//
// Confirmed against installed @devvit/reddit 0.15.6 type definitions:
// - reddit.crosspost(opts: SubredditOptions & CrosspostOptions): Promise<Post>
//   CrosspostOptions = { title, postId: T3, subredditName, ...optional flair/nsfw/spoiler }.
//   The new post id is the returned Post's `id` (T3, "t3_...").
// - reddit.getPostById(id: T3): Promise<Post>
// - Post.remove(isSpam?: boolean): Promise<void>
// - reddit.getTopPosts({ subredditName, timeframe, limit }): Listing<Post>;
//   timeframe is 'hour' | 'day' | 'week' | 'month' | 'year' | 'all', so "today" is "day".
//   Listing<Post> has all() and get(count).
// - Post fields: removed (boolean), removedByCategory (string | undefined, e.g. "moderator",
//   "author", "deleted"), nsfw (boolean), authorName (string), authorId (T2 | undefined).
//   There is no `deleted` or `removedByModerator` field.
import { reddit } from "@devvit/web/server";
import type { Post } from "@devvit/web/server";

export type PostId = `t3_${string}`;

export type TopPostFields = {
  id: PostId;
  title: string;
  subredditName: string;
  score: number;
  createdAt: Date;
  removed: boolean;
  nsfw: boolean;
  authorDeleted: boolean;
};

export type PostStatus = {
  id: PostId;
  removed: boolean;
  removedByCategory: string | undefined;
  deleted: boolean;
};

/** Devvit timeframe value for "today". */
export const TOP_TIMEFRAME_TODAY = "day" as const;

// VERIFY: the types do not document how a deleted author is represented. Reddit returns the
// literal author name "[deleted]" (and no author id) for deleted accounts; confirm at runtime.
export function isAuthorDeleted(post: Pick<Post, "authorName" | "authorId">): boolean {
  return post.authorName === "[deleted]" || post.authorId === undefined;
}

export function toTopPostFields(post: Post): TopPostFields {
  return {
    id: post.id,
    title: post.title,
    subredditName: post.subredditName,
    score: post.score,
    createdAt: post.createdAt,
    removed: post.removed,
    nsfw: post.nsfw,
    authorDeleted: isAuthorDeleted(post),
  };
}

export function toPostStatus(post: Post): PostStatus {
  return {
    id: post.id,
    removed: post.removed,
    removedByCategory: post.removedByCategory,
    // "deleted" is a removedByCategory value per the Post type docs.
    deleted: post.removedByCategory === "deleted" || post.removedByCategory === "author",
  };
}

export type SourcePostState = Pick<TopPostFields, "removed" | "authorDeleted">;

/** Looks up a source post with the same removed/author checks the Fetcher uses. Throws on not found. */
export async function getSourcePostState(postId: PostId): Promise<SourcePostState> {
  const { removed, authorDeleted } = toTopPostFields(await reddit.getPostById(postId));
  return { removed, authorDeleted };
}

/** Top posts of today for a subreddit, at most `limit`. */
export async function getTopPostsToday(
  subredditName: string,
  limit: number,
): Promise<TopPostFields[]> {
  const listing = reddit.getTopPosts({
    subredditName,
    timeframe: TOP_TIMEFRAME_TODAY,
    limit,
    pageSize: Math.min(limit, 100),
  });
  const posts = await listing.get(limit);
  return posts.map(toTopPostFields);
}

/** Looks up a post. Throws on not found; see isNotFoundError. */
export async function getPostStatus(postId: PostId): Promise<PostStatus> {
  return toPostStatus(await reddit.getPostById(postId));
}

/** Crossposts `postId` into `subredditName`; returns the id of the new crosspost. */
export async function crosspostTo(args: {
  postId: PostId;
  subredditName: string;
  title: string;
}): Promise<PostId> {
  const created = await reddit.crosspost({
    postId: args.postId,
    subredditName: args.subredditName,
    title: args.title,
  });
  return created.id;
}

/** Removes a post (not as spam). */
export async function removePost(postId: PostId): Promise<void> {
  const post = await reddit.getPostById(postId);
  await post.remove(false);
}

// ---- Error predicates ----
// The installed types declare no error class or status field for Reddit calls, so these read
// the error structurally. Devvit plugin errors are gRPC-style: numeric `code` (5 NOT_FOUND,
// 7 PERMISSION_DENIED, 8 RESOURCE_EXHAUSTED) and a message such as "5 NOT_FOUND: ...".
// VERIFY: confirm the shape (code vs. message text vs. an HTTP `status`) against a live error.

type ErrorLike = { code?: unknown; status?: unknown; statusCode?: unknown; message?: unknown };

function asErrorLike(err: unknown): ErrorLike {
  return typeof err === "object" && err !== null ? (err as ErrorLike) : {};
}

function messageOf(err: unknown): string {
  const m = asErrorLike(err).message;
  return typeof m === "string" ? m : typeof err === "string" ? err : "";
}

function httpStatusOf(err: unknown): number | undefined {
  const e = asErrorLike(err);
  for (const v of [e.status, e.statusCode]) if (typeof v === "number") return v;
  return undefined;
}

const GRPC_NOT_FOUND = 5;
const GRPC_PERMISSION_DENIED = 7;
const GRPC_RESOURCE_EXHAUSTED = 8;

/** True for a clear "not found" answer (HTTP 404 / gRPC NOT_FOUND). */
export function isNotFoundError(err: unknown): boolean {
  const e = asErrorLike(err);
  return (
    httpStatusOf(err) === 404 ||
    e.code === GRPC_NOT_FOUND ||
    e.code === "NOT_FOUND" ||
    /\bNOT_FOUND\b|\b404\b/.test(messageOf(err))
  );
}

/** True only for a clear 404 or 403 answer (gone, private, banned); never for 5xx, timeouts, or rate limits. */
export function isClearNotAccessible(err: unknown): boolean {
  const e = asErrorLike(err);
  const status = httpStatusOf(err);
  if (status === 404 || status === 403) return true;
  if (e.code === GRPC_NOT_FOUND || e.code === GRPC_PERMISSION_DENIED) return true;
  if (e.code === "NOT_FOUND" || e.code === "PERMISSION_DENIED") return true;
  return /\b(NOT_FOUND|PERMISSION_DENIED)\b|\b(404|403)\b/.test(messageOf(err));
}

/** True when Reddit rejects the crosspost because the source post is unusable (e.g. removed by a moderator). Permanent. */
export function isInvalidCrosspostError(err: unknown): boolean {
  return /\bINVALID_CROSSPOST_THING\b/.test(messageOf(err));
}
/** True for a rate-limit answer (HTTP 429 / gRPC RESOURCE_EXHAUSTED). */
export function isRateLimitError(err: unknown): boolean {
  const e = asErrorLike(err);
  return (
    httpStatusOf(err) === 429 ||
    e.code === GRPC_RESOURCE_EXHAUSTED ||
    e.code === "RESOURCE_EXHAUSTED" ||
    /\bRESOURCE_EXHAUSTED\b|\b429\b|rate.?limit/i.test(messageOf(err))
  );
}
