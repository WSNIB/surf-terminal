import assert from 'node:assert/strict';
import test from 'node:test';
import type { SafeApiError } from '../src/lib/api-types.ts';
import { mapSurfError } from '../src/lib/server/api-errors.ts';
import { sectionsFailure, type LoadOutcome } from '../src/lib/server/api-loader.ts';
import {
  API_SECURITY_HEADERS,
  createApiRoute,
  enumParam,
  optionalEnumParam,
  patternParam,
} from '../src/lib/server/api-route.ts';
import { validateLoopbackRequest } from '../src/lib/server/request-guard.ts';
import {
  FAKE_SECRET,
  NOW,
  blockedRequests,
  cliRequest,
  deferred,
  surfError,
  uiRequest,
} from './api-test-helpers.ts';

interface Params {
  kind: 'a' | 'b';
  filter: 'x' | null;
  id: string;
}

const TAG = 'demo-ui';

function makeRoute(
  load: (params: Params) => Promise<LoadOutcome<{ echo: Params }>>,
  options: { now?: () => number; env?: Record<string, string | undefined>; maxEntries?: number; maxInFlight?: number } = {},
) {
  const calls: Params[] = [];
  const route = createApiRoute<Params, { echo: Params }>(
    {
      path: '/api/demo',
      name: 'demo',
      requestTag: TAG,
      params: {
        kind: enumParam('kind', ['a', 'b'] as const),
        filter: optionalEnumParam('filter', ['x'] as const),
        id: patternParam('id', /^[0-9a-fA-F]{4}$/, 'four hex digits', (v) => v.toLowerCase()),
      },
    },
    async (params) => {
      calls.push(params);
      return load(params);
    },
    { source: 'test', now: options.now ?? (() => NOW), env: options.env ?? {}, ...options },
  );
  return { route, calls };
}

const echo = async (params: Params): Promise<LoadOutcome<{ echo: Params }>> => ({ ok: true, data: { echo: params } });

test('valid CLI and same-origin UI requests reach the loader with normalized parameters', async () => {
  const { route, calls } = makeRoute(echo);
  const cli = await route.handle(cliRequest('/api/demo?kind=a&id=ABCD'));
  assert.equal(cli.status, 200);
  assert.deepEqual(cli.headers, API_SECURITY_HEADERS);
  assert.equal(cli.body.ok, true);
  assert.deepEqual(calls[0], { kind: 'a', filter: null, id: 'abcd' });

  const ui = await route.handle(uiRequest('/api/demo?kind=b&filter=x&id=0f0f&refresh=1', TAG));
  assert.equal(ui.status, 200);
  assert.deepEqual(calls[1], { kind: 'b', filter: 'x', id: '0f0f' });
});

test('blocked requests get 403 FORBIDDEN and never reach the loader', async () => {
  const { route, calls } = makeRoute(echo);
  for (const [name, request] of Object.entries(blockedRequests('/api/demo?kind=a&id=abcd', TAG))) {
    const result = await route.handle(request);
    assert.equal(result.status, 403, name);
    assert.equal(result.body.ok, false, name);
    assert.equal(result.body.error?.code, 'FORBIDDEN', name);
    assert.equal(result.body.error?.autoRetry, false, name);
  }
  assert.equal(calls.length, 0);
});

test('invalid query strings get 400 BAD_REQUEST and never reach the loader', async () => {
  const { route, calls } = makeRoute(echo);
  const cases = [
    '/api/demo?id=abcd', // missing required
    '/api/demo?kind=A&id=abcd', // enum is case-sensitive
    '/api/demo?kind=a&id=abcd&path=/v1/wallet/detail', // unknown parameter (no proxying)
    '/api/demo?kind=a&kind=b&id=abcd', // repeated
    '/api/demo?kind=a&id=abcd&refresh=true', // refresh must be 0 or 1
    '/api/demo?kind=a&id=abcde', // pattern
    '/api/demo?kind=a&id=', // empty
    '/api/demo?kind=a&filter=&id=abcd', // empty optional enum
  ];
  for (const query of cases) {
    const result = await route.handle(cliRequest(query));
    assert.equal(result.status, 400, query);
    assert.equal(result.body.error?.code, 'BAD_REQUEST', query);
  }
  assert.equal(calls.length, 0);
});

test('caches by validated parameters, honours refresh cooldown, and evicts least recently used', async () => {
  let now = NOW;
  const { route, calls } = makeRoute(echo, { now: () => now, maxEntries: 2 });

  const first = await route.handle(cliRequest('/api/demo?kind=a&id=ABCD'));
  const second = await route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  assert.equal(calls.length, 1, 'same normalized parameters share a cache entry');
  assert.equal(first.body.ok && first.body.cached, false);
  assert.equal(second.body.ok && second.body.cached, true);

  now += 2_000;
  await route.handle(cliRequest('/api/demo?kind=a&id=abcd&refresh=1'));
  assert.equal(calls.length, 1, 'refresh inside the 5 s cooldown is served from cache');
  now += 4_000;
  await route.handle(cliRequest('/api/demo?kind=a&id=abcd&refresh=1'));
  assert.equal(calls.length, 2, 'refresh after the cooldown fetches again');

  await route.handle(cliRequest('/api/demo?kind=b&id=abcd'));
  await route.handle(cliRequest('/api/demo?kind=b&id=1234'));
  assert.equal(calls.length, 4);
  await route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  assert.equal(calls.length, 5, 'oldest entry was evicted at maxEntries=2');

  now += 61_000;
  await route.handle(cliRequest('/api/demo?kind=b&id=1234'));
  assert.equal(calls.length, 6, 'entries expire after the 60 s TTL');
});

test('coalesces concurrent identical requests and caps distinct in-flight lookups', async () => {
  const gate = deferred<void>();
  const { route, calls } = makeRoute(
    async (params) => {
      await gate.promise;
      return { ok: true, data: { echo: params } };
    },
    { maxInFlight: 1 },
  );
  const a1 = route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  const a2 = route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  const other = await route.handle(cliRequest('/api/demo?kind=b&id=abcd'));
  assert.equal(other.status, 429);
  assert.equal(other.body.error?.code, 'RATE_LIMITED');
  gate.resolve();
  const [r1, r2] = await Promise.all([a1, a2]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(calls.length, 1);
  assert.equal((await route.handle(cliRequest('/api/demo?kind=b&id=abcd'))).status, 200, 'slot is released');
});

test('failures are not cached; auth and quota failures also clear cached data', async () => {
  let outcome: LoadOutcome<{ echo: Params }> = { ok: false, error: mapSurfError(surfError(503), 'Demo') };
  const { route, calls } = makeRoute(async () => outcome);

  assert.equal((await route.handle(cliRequest('/api/demo?kind=a&id=abcd'))).status, 502, 'upstream 5xx is reported as 502');
  outcome = { ok: true, data: { echo: { kind: 'a', filter: null, id: 'abcd' } } };
  assert.equal((await route.handle(cliRequest('/api/demo?kind=a&id=abcd'))).status, 200);
  assert.equal(calls.length, 2, 'the failed result was not cached');

  outcome = { ok: false, error: mapSurfError(surfError(402, 'FREE_QUOTA_EXHAUSTED'), 'Demo') };
  const quota = await route.handle(cliRequest('/api/demo?kind=b&id=abcd'));
  assert.equal(quota.status, 402);
  assert.equal(quota.body.error?.code, 'FREE_QUOTA_EXHAUSTED');
  outcome = { ok: true, data: { echo: { kind: 'a', filter: null, id: 'abcd' } } };
  await route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  assert.equal(calls.length, 4, 'the 402 cleared the earlier cached success');
});

test('auth env problems fail closed without calling upstream or reading the key value', async () => {
  const env: Record<string, string | undefined> = { SURF_AUTH_MODE: 'anonymous' };
  Object.defineProperty(env, 'SURF_API_KEY', {
    enumerable: true,
    get() {
      throw new Error('SURF_API_KEY value must not be read');
    },
  });
  const conflict = makeRoute(echo, { env });
  const result = await conflict.route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  assert.equal(result.status, 400);
  assert.equal(result.body.error?.code, 'CONFIG_CONFLICT');
  assert.equal(conflict.calls.length, 0);

  const badMode = makeRoute(echo, { env: { SURF_AUTH_MODE: 'Anonymous' } });
  const bad = await badMode.route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  assert.equal(bad.body.error?.code, 'CONFIG_ERROR');
  assert.equal(badMode.calls.length, 0);

  const anonymous = makeRoute(echo, { env: { SURF_AUTH_MODE: 'anonymous' } });
  const ok = await anonymous.route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  assert.equal(ok.body.ok && ok.body.authModeHint, 'anonymous');
});

test('SDK errors map to fixed safe text and never carry the upstream message', () => {
  const cases: Array<[unknown, SafeApiError['code'], number, boolean]> = [
    [surfError(401, 'UNAUTHORIZED'), 'UNAUTHORIZED', 401, false],
    [surfError(500, 'CREDENTIAL_ERROR'), 'UNAUTHORIZED', 401, false],
    [surfError(500, 'CONFIG_ERROR'), 'CONFIG_ERROR', 400, false],
    [surfError(402, 'FREE_QUOTA_EXHAUSTED'), 'FREE_QUOTA_EXHAUSTED', 402, false],
    [surfError(402, 'PAID_BALANCE_ZERO'), 'PAID_BALANCE_ZERO', 402, false],
    [surfError(402), 'QUOTA_EXCEEDED', 402, false],
    [surfError(404, 'NOT_FOUND'), 'NOT_FOUND', 404, false],
    [surfError(422), 'BAD_REQUEST', 400, false],
    [surfError(400, 'INVALID_ARGUMENT'), 'BAD_REQUEST', 400, false],
    [surfError(429, 'RATE_LIMITED', { retryAfterSeconds: 12 }), 'RATE_LIMITED', 429, true],
    [surfError(504, 'TIMEOUT'), 'UPSTREAM_UNAVAILABLE', 504, true],
    [surfError(502, 'NETWORK_ERROR'), 'UPSTREAM_UNAVAILABLE', 502, true],
    [new Error(`boom ${FAKE_SECRET}`), 'UPSTREAM_UNAVAILABLE', 503, true],
    [null, 'UPSTREAM_UNAVAILABLE', 503, true],
  ];
  for (const [error, code, status, retryable] of cases) {
    const mapped = mapSurfError(error, 'Demo data');
    assert.equal(mapped.code, code);
    assert.equal(mapped.status, status);
    assert.equal(mapped.retryable, retryable);
    assert.equal(mapped.autoRetry, false);
    const text = JSON.stringify(mapped);
    assert.ok(!text.includes(FAKE_SECRET) && !text.includes('/internal/path') && !text.includes('upstream said'));
  }
  assert.match(mapSurfError(surfError(429, 'RATE_LIMITED', { retryAfterSeconds: 12 }), 'Demo').hint, /12 seconds/);
});

test('a loader that throws is reported as a safe error', async () => {
  const { route } = makeRoute(async () => {
    throw new Error(`bug with ${FAKE_SECRET}`);
  });
  const result = await route.handle(cliRequest('/api/demo?kind=a&id=abcd'));
  assert.equal(result.status, 503);
  assert.ok(!JSON.stringify(result.body).includes(FAKE_SECRET));
});

test('sectionsFailure: fatal errors win, partial failures do not fail the response', () => {
  const ok = { status: 'ok', value: 1, error: null } as const;
  const down = { status: 'error', value: null, error: mapSurfError(surfError(503), 'A') } as const;
  const auth = { status: 'error', value: null, error: mapSurfError(surfError(401), 'B') } as const;
  assert.equal(sectionsFailure([ok, down]), null);
  assert.equal(sectionsFailure([down, down])?.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(sectionsFailure([ok, auth])?.code, 'UNAUTHORIZED');
});

test('the shared guard keeps the original /api/market defaults', () => {
  const browser = new Headers({ host: '127.0.0.1:3000', 'user-agent': 'Mozilla/5.0' });
  assert.deepEqual(validateLoopbackRequest(browser, { requestUrl: `http://127.0.0.1:3000/api/market` }), {
    ok: false,
    status: 403,
    reason: 'Browser requests to /api/market require same-origin verification.',
  });
  browser.set('x-surf-request', 'market-ui');
  assert.deepEqual(validateLoopbackRequest(browser), { ok: true });
  browser.set('x-surf-request', 'price-ui');
  assert.equal(validateLoopbackRequest(browser).ok, false, 'another tag is not market proof');
  assert.equal(validateLoopbackRequest(browser, { requestTag: 'price-ui' }).ok, true);
});
