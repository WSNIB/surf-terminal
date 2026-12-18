// Test helpers shared by every template's server tests. All upstream bodies in
// these tests are synthetic: they follow the Surf data API field names and
// units, but none of the numbers are real market data.

import type { RequestLike } from '../src/lib/server/api-route.ts';
import type { SurfDataGetter } from '../src/lib/server/surf-data.ts';

export const ORIGIN = 'http://127.0.0.1:3000';
export const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
export const NOW_S = NOW / 1000;

/** A key-shaped string that must never appear in a response. Built at runtime and marked fake. */
export const FAKE_SECRET = ['sk', 'FAKE', 'x'.repeat(30)].join('-');

/** curl or another local CLI client: no browser headers at all. */
export function cliRequest(pathAndQuery: string): RequestLike {
  return { url: `${ORIGIN}${pathAndQuery}`, headers: new Headers({ host: '127.0.0.1:3000', 'user-agent': 'curl/8.7.1' }) };
}

/** The template's own page calling its API with fetch(): same-origin metadata plus the request tag. */
export function uiRequest(pathAndQuery: string, requestTag: string): RequestLike {
  return {
    url: `${ORIGIN}${pathAndQuery}`,
    headers: new Headers({
      host: '127.0.0.1:3000',
      origin: ORIGIN,
      referer: `${ORIGIN}/`,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
      'user-agent': 'Mozilla/5.0',
      'x-surf-request': requestTag,
    }),
  };
}

/** Requests that must be refused with 403 before any upstream call. */
export function blockedRequests(pathAndQuery: string, requestTag: string): Record<string, RequestLike> {
  const url = `${ORIGIN}${pathAndQuery}`;
  return {
    'cross-site Origin': {
      url,
      headers: new Headers({ host: '127.0.0.1:3000', origin: 'https://evil.example', 'x-surf-request': requestTag }),
    },
    'other local port': {
      url,
      headers: new Headers({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:4000' }),
    },
    'cross-site fetch metadata': {
      url,
      headers: new Headers({ host: '127.0.0.1:3000', 'sec-fetch-site': 'cross-site', 'x-surf-request': requestTag }),
    },
    'image embed': {
      url,
      headers: new Headers({ host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'image' }),
    },
    'browser without same-origin proof': {
      url,
      headers: new Headers({ host: '127.0.0.1:3000', 'user-agent': 'Mozilla/5.0', accept: 'text/html' }),
    },
    'browser with another template tag': {
      url,
      headers: new Headers({ host: '127.0.0.1:3000', 'user-agent': 'Mozilla/5.0', 'x-surf-request': 'other-ui' }),
    },
    'non-loopback Host (DNS rebinding)': {
      url,
      headers: new Headers({ host: 'attacker.example:3000', 'user-agent': 'curl/8.7.1' }),
    },
    'missing Host': { url, headers: new Headers({ 'user-agent': 'curl/8.7.1' }) },
  };
}

export interface RecordedCall {
  path: string;
  params: Record<string, string | number | boolean>;
}

type Responder = (params: Record<string, string | number | boolean>) => unknown;

/**
 * Fake SDK client. Each path maps to a responder that returns a body, throws a
 * SurfError-like object, or returns a promise. Unlisted paths fail the test.
 */
export function fakeSurf(responders: Record<string, Responder>) {
  const calls: RecordedCall[] = [];
  const client: SurfDataGetter = {
    async get(path, params = {}) {
      calls.push({ path, params });
      const responder = responders[path];
      if (!responder) throw new Error(`unexpected upstream path ${path}`);
      return responder(params);
    },
  };
  return { client: () => client, calls };
}

/** Shaped like the SDK's SurfError, with a message that must not be forwarded. */
export function surfError(status: number, code = `HTTP_${status}`, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`upstream said: Bearer ${FAKE_SECRET} at /internal/path`), {
    name: 'SurfError',
    status,
    code,
    ...extra,
  });
}

export function envelope(data: unknown) {
  return { data, meta: { credits_used: 1, cached: false } };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Options every service test passes: a fixed clock and an empty environment (auto mode, no key). */
export function testOptions(overrides: { now?: () => number; env?: Record<string, string | undefined> } = {}) {
  return { now: overrides.now ?? (() => NOW), env: overrides.env ?? {} };
}
