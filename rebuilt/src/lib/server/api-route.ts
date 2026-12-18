import 'server-only';
import { SURF_REQUEST_HEADER, type ApiFailure, type ApiResponse, type SafeApiError } from '../api-types.ts';
import { badRequestError, forbiddenError } from './api-errors.ts';
import { createCachedLoader, type CachedLoaderOptions, type Loader } from './api-loader.ts';
import { validateLoopbackRequest } from './request-guard.ts';

export const API_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  Vary: 'Origin',
} as const;

export type ParamResult<V> = { ok: true; value: V } | { ok: false; error: SafeApiError };

/** Parses one query parameter; `raw` is null when the parameter is absent. */
export type ParamParser<V> = (raw: string | null) => ParamResult<V>;

export type ParamParsers<P> = { [K in keyof P]: ParamParser<P[K]> };

export interface ApiRouteSpec<P> {
  /** Route path, e.g. "/api/price". */
  path: string;
  /** Short name used in messages, e.g. "price". */
  name: string;
  /** Value of the x-surf-request header the app's own UI sends. */
  requestTag: string;
  /** Every accepted query parameter except `refresh`. Anything else is a 400. */
  params: ParamParsers<P>;
  /** Cache key for validated parameters. Default: JSON of the values in spec order. */
  cacheKey?: (params: P) => string;
}

export interface RequestLike {
  headers: Headers;
  url: string;
}

export interface ApiRouteResult<T = unknown> {
  status: number;
  body: ApiResponse<T>;
  headers: Readonly<Record<string, string>>;
}

function invalidParam(name: string, expected: string): SafeApiError {
  return badRequestError(
    `Invalid ${name} parameter`,
    `The ${name} query parameter must be ${expected}.`,
    'Fix the query string and try again.',
  );
}

function missingParam(name: string, expected: string): SafeApiError {
  return badRequestError(
    `Missing ${name} parameter`,
    `The ${name} query parameter is required and must be ${expected}.`,
    'Add it to the query string and try again.',
  );
}

/** Required parameter that must be one of `values` exactly (case-sensitive). */
export function enumParam<V extends string>(name: string, values: readonly V[]): ParamParser<V> {
  const expected = `one of ${values.join(', ')}`;
  return (raw) => {
    if (raw === null) return { ok: false, error: missingParam(name, expected) };
    return (values as readonly string[]).includes(raw)
      ? { ok: true, value: raw as V }
      : { ok: false, error: invalidParam(name, expected) };
  };
}

/** Optional parameter that, when present, must be one of `values`; absent is null. */
export function optionalEnumParam<V extends string>(name: string, values: readonly V[]): ParamParser<V | null> {
  const required = enumParam(name, values);
  return (raw) => (raw === null ? { ok: true, value: null } : required(raw));
}

/** Required parameter, trimmed, that must match `pattern` (anchor it with ^ and $). */
export function patternParam(
  name: string,
  pattern: RegExp,
  expected: string,
  normalize: (value: string) => string = (value) => value,
): ParamParser<string> {
  return (raw) => {
    if (raw === null || raw.trim() === '') return { ok: false, error: missingParam(name, expected) };
    const trimmed = raw.trim();
    return pattern.test(trimmed)
      ? { ok: true, value: normalize(trimmed) }
      : { ok: false, error: invalidParam(name, expected) };
  };
}

function reject(error: SafeApiError): ApiRouteResult<never> {
  const body: ApiFailure = { ok: false, data: null, error };
  return { status: error.status, body, headers: API_SECURITY_HEADERS };
}

/**
 * A GET route: loopback/same-origin guard, strict query validation, then a
 * cached loader. Rejected requests never reach the loader.
 */
export function createApiRoute<P extends object, T>(
  spec: ApiRouteSpec<P>,
  load: Loader<P, T>,
  options: CachedLoaderOptions,
) {
  const loader = createCachedLoader(load, options);
  const paramNames = Object.keys(spec.params) as Array<keyof P & string>;
  const allowed = new Set<string>([...paramNames, 'refresh']);
  const cacheKey = spec.cacheKey ?? ((params: P) => JSON.stringify(paramNames.map((name) => params[name])));
  const usage = `Accepted query parameters on ${spec.path}: ${[...allowed].join(', ')}.`;

  async function handle(request: RequestLike): Promise<ApiRouteResult<T>> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return reject(badRequestError('Invalid request URL', 'The request URL could not be parsed.', usage));
    }

    const guard = validateLoopbackRequest(request.headers, {
      requestUrl: url,
      requestTag: spec.requestTag,
      apiPath: spec.path,
      apiName: spec.name,
    });
    if (!guard.ok) {
      return reject(
        forbiddenError(
          guard.reason,
          `Open the app on http://127.0.0.1:3000; its own requests send ${SURF_REQUEST_HEADER}: ${spec.requestTag}.`,
        ),
      );
    }

    for (const key of new Set(url.searchParams.keys())) {
      if (!allowed.has(key)) {
        return reject(badRequestError('Unsupported query parameter', `"${key.slice(0, 40)}" is not accepted.`, usage));
      }
      if (url.searchParams.getAll(key).length > 1) {
        return reject(badRequestError('Repeated query parameter', `"${key}" may appear only once.`, usage));
      }
    }

    const refresh = url.searchParams.get('refresh');
    if (refresh !== null && refresh !== '0' && refresh !== '1') {
      return reject(invalidParam('refresh', '0 or 1'));
    }

    const params = {} as P;
    for (const name of paramNames) {
      const parsed = spec.params[name](url.searchParams.get(name));
      if (!parsed.ok) return reject(parsed.error);
      params[name] = parsed.value;
    }

    const result = await loader.get(cacheKey(params), params, { forceRefresh: refresh === '1' });
    return { status: result.httpStatus, body: result.body, headers: API_SECURITY_HEADERS };
  }

  return { handle };
}

/** Turns a route result into the Response a Next.js route handler returns. */
export function toResponse(result: ApiRouteResult): Response {
  return Response.json(result.body, { status: result.status, headers: result.headers });
}
