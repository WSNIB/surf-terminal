// Response contract shared by every template route except the original
// /api/market (which keeps MarketApiResponse in market-types.ts).
//
// All times in these bodies are UTC Unix milliseconds. Every route is GET,
// accepts an optional `refresh=0|1`, and rejects any query parameter it does
// not list. Browser calls must send `x-surf-request: <tag>`, where the tag is
// the route's *_REQUEST_TAG constant.

export const SURF_REQUEST_HEADER = 'x-surf-request';

export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'QUOTA_EXCEEDED'
  | 'FREE_QUOTA_EXHAUSTED'
  | 'PAID_BALANCE_ZERO'
  | 'RATE_LIMITED'
  | 'CONFIG_CONFLICT'
  | 'CONFIG_ERROR'
  | 'UPSTREAM_UNAVAILABLE'
  | 'INVALID_DATA'
  | 'NO_DATA';

export type AuthBillingHint = 'anonymous' | 'api-key' | 'auto';

/** Safe to show as is: never carries upstream bodies, stack traces or credentials. */
export interface SafeApiError {
  code: ApiErrorCode;
  /** Same value as the HTTP status when this error is the top-level error. */
  status: number;
  title: string;
  message: string;
  hint: string;
  /** True when a manual retry may succeed; the UI never retries on its own. */
  retryable: boolean;
  autoRetry: false;
}

/** One independently fetched part of a response. A failed part does not fail the whole response. */
export type ApiSection<T> =
  | { status: 'ok'; value: T; error: null }
  | { status: 'error'; value: null; error: SafeApiError };

export interface ApiSuccess<T> {
  ok: true;
  /** Human-readable data source label. */
  source: string;
  authModeHint: AuthBillingHint;
  fetchedAt: number;
  /** True when served from the in-memory server cache. */
  cached: boolean;
  cacheTtlMs: number;
  cacheExpiresAt: number;
  data: T;
  error: null;
}

/**
 * Returned with a non-2xx status: 400 bad query, 403 request guard, 404 not found,
 * 401/402/429 auth or quota, 4xx/5xx config and upstream failures.
 */
export interface ApiFailure {
  ok: false;
  data: null;
  error: SafeApiError;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;
