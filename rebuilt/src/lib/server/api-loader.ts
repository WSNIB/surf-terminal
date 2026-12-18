import 'server-only';
import type {
  ApiResponse,
  ApiSection,
  ApiSuccess,
  AuthBillingHint,
  SafeApiError,
} from '../api-types.ts';
import { busyError, inspectAuthEnv, isFatalError, mapSurfError } from './api-errors.ts';

export const DEFAULT_CACHE_TTL_MS = 60_000;
export const DEFAULT_MIN_REFRESH_INTERVAL_MS = 5_000;
export const DEFAULT_MAX_CACHE_ENTRIES = 32;
export const DEFAULT_MAX_IN_FLIGHT = 4;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: SafeApiError };

export type LoadOutcome<T> = { ok: true; data: T } | { ok: false; error: SafeApiError };

export type Loader<P, T> = (params: P) => Promise<LoadOutcome<T>>;

export interface ApiResult<T> {
  httpStatus: number;
  body: ApiResponse<T>;
}

/** Calls one SDK request and parses it. SDK errors become safe section errors. */
export async function loadSection<T>(
  request: () => Promise<unknown>,
  parse: (body: unknown) => ParseResult<T>,
  subject: string,
): Promise<ApiSection<T>> {
  let body: unknown;
  try {
    body = await request();
  } catch (error) {
    return { status: 'error', value: null, error: mapSurfError(error, subject) };
  }
  const parsed = parse(body);
  return parsed.ok
    ? { status: 'ok', value: parsed.value, error: null }
    : { status: 'error', value: null, error: parsed.error };
}

/** For single-request routes: the section's error becomes the response error. */
export function sectionOutcome<T>(section: ApiSection<T>): LoadOutcome<T> {
  return section.status === 'ok'
    ? { ok: true, data: section.value }
    : { ok: false, error: section.error };
}

/**
 * The error that fails a multi-section response: an auth/quota/config error in
 * any section, or the first error when every section failed. Null otherwise.
 */
export function sectionsFailure(sections: ReadonlyArray<ApiSection<unknown>>): SafeApiError | null {
  const errors = sections.flatMap((section) => (section.error ? [section.error] : []));
  const fatal = errors.find((error) => isFatalError(error));
  if (fatal) return fatal;
  return errors.length > 0 && errors.length === sections.length ? (errors[0] ?? null) : null;
}

export interface CachedLoaderOptions {
  /** Human-readable source label returned in every success body. */
  source: string;
  cacheTtlMs?: number;
  /** A refresh=1 within this time of the last fetch is answered from cache. */
  minRefreshIntervalMs?: number;
  /** Distinct parameter sets kept in memory; least recently used is evicted first. */
  maxEntries?: number;
  /** Distinct parameter sets fetched at the same time; more get a local 429. */
  maxInFlight?: number;
  now?: () => number;
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * Checked on every request before the cache and in-flight lookups, so data
   * fetched under one credential mode is never served after switching to a
   * mode this route refuses. Return an error to refuse.
   */
  authorize?: (authModeHint: AuthBillingHint) => SafeApiError | null;
}

/** Overrides for tests and tuning: clock, env, cache limits. */
export type ApiOptions = Partial<Omit<CachedLoaderOptions, 'source'>>;

function failure<T>(error: SafeApiError): ApiResult<T> {
  return { httpStatus: error.status, body: { ok: false, data: null, error } };
}

/**
 * In-memory cache in front of a loader, keyed by validated parameters.
 * Concurrent calls for the same key share one upstream fetch. Failures are
 * never cached, and auth/quota/config failures also clear every cached entry.
 */
export function createCachedLoader<P, T>(load: Loader<P, T>, options: CachedLoaderOptions) {
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const minRefreshIntervalMs = options.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_INTERVAL_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  const now = options.now ?? (() => Date.now());
  const readEnv = () => options.env ?? process.env;

  const cache = new Map<string, ApiSuccess<T>>();
  const inFlight = new Map<string, Promise<ApiResult<T>>>();

  function remember(key: string, body: ApiSuccess<T>): void {
    cache.delete(key);
    cache.set(key, body);
    for (const oldest of cache.keys()) {
      if (cache.size <= maxEntries) break;
      cache.delete(oldest);
    }
  }

  async function fetchFresh(key: string, params: P, authModeHint: AuthBillingHint): Promise<ApiResult<T>> {
    let outcome: LoadOutcome<T>;
    try {
      outcome = await load(params);
    } catch (error) {
      outcome = { ok: false, error: mapSurfError(error, 'Data') };
    }
    if (!outcome.ok) {
      if (isFatalError(outcome.error)) cache.clear();
      return failure(outcome.error);
    }
    const fetchedAt = now();
    const body: ApiSuccess<T> = {
      ok: true,
      source: options.source,
      authModeHint,
      fetchedAt,
      cached: false,
      cacheTtlMs,
      cacheExpiresAt: fetchedAt + cacheTtlMs,
      data: outcome.data,
      error: null,
    };
    remember(key, body);
    return { httpStatus: 200, body };
  }

  async function get(key: string, params: P, request?: { forceRefresh?: boolean }): Promise<ApiResult<T>> {
    const auth = inspectAuthEnv(readEnv());
    if (auth.error) {
      cache.clear();
      return failure(auth.error);
    }
    const refused = options.authorize?.(auth.authModeHint) ?? null;
    if (refused) return failure(refused);

    const current = now();
    const hit = cache.get(key);
    if (hit && current < hit.cacheExpiresAt) {
      const forceRefresh = Boolean(request?.forceRefresh);
      const coolingDown = current - hit.fetchedAt < minRefreshIntervalMs;
      if (!forceRefresh || coolingDown) {
        remember(key, hit);
        return { httpStatus: 200, body: { ...hit, authModeHint: auth.authModeHint, cached: true } };
      }
    } else if (hit) {
      cache.delete(key);
    }

    const pending = inFlight.get(key);
    if (pending) return pending;
    if (inFlight.size >= maxInFlight) return failure(busyError());

    const run = fetchFresh(key, params, auth.authModeHint).finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, run);
    return run;
  }

  return { get };
}
