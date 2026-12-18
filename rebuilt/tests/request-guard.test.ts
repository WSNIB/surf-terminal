import assert from 'node:assert/strict';
import test from 'node:test';
import { executeMarketGet } from '../src/lib/server/market-handler.ts';
import { createMarketService, type MarketPriceFetcher } from '../src/lib/server/market-service.ts';
import { validateLoopbackRequest } from '../src/lib/server/request-guard.ts';
import { DAY_MS } from '../src/lib/market-math.ts';

test('allows legitimate direct local requests (including curl) and exact same-origin browser fetches', () => {
  // Direct curl / CLI requests without browser metadata
  assert.deepEqual(
    validateLoopbackRequest(
      new Headers({
        host: '127.0.0.1:3000',
        'user-agent': 'curl/8.7.1',
        accept: '*/*',
      }),
      { requestUrl: 'http://127.0.0.1:3000/api/market' },
    ),
    { ok: true },
  );
  assert.deepEqual(
    validateLoopbackRequest(
      new Headers({ host: '127.0.0.1:3000' }),
      { requestUrl: 'http://127.0.0.1:3000/api/market?refresh=1' },
    ),
    { ok: true },
  );
  assert.deepEqual(
    validateLoopbackRequest(
      new Headers({ host: '[::1]:3000' }),
      { requestUrl: 'http://[::1]:3000/api/market' },
    ),
    { ok: true },
  );

  // Exact same-origin browser fetch
  assert.deepEqual(
    validateLoopbackRequest(
      new Headers({
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        referer: 'http://127.0.0.1:3000/',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
      }),
      { requestUrl: 'http://127.0.0.1:3000/api/market?refresh=1' },
    ),
    { ok: true },
  );
  assert.deepEqual(
    validateLoopbackRequest(
      new Headers({
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'sec-fetch-site': 'same-origin',
      }),
      { requestUrl: 'http://localhost:3000/api/market' },
    ),
    { ok: true },
  );
  assert.deepEqual(
    validateLoopbackRequest(
      new Headers({
        host: '[::1]:3000',
        origin: 'http://[::1]:3000',
        'sec-fetch-site': 'same-origin',
      }),
      { requestUrl: 'http://[::1]:3000/api/market' },
    ),
    { ok: true },
  );
});

test('rejects missing or non-loopback Host headers with 403', () => {
  for (const headers of [
    new Headers(),
    new Headers({ host: '' }),
    new Headers({ host: '   ' }),
    new Headers({ host: '192.168.1.50:3000' }),
    new Headers({ host: 'evil.example:3000' }),
    new Headers({ host: '127.0.0.1:3000/evil' }),
  ]) {
    const res = validateLoopbackRequest(headers, {
      requestUrl: 'http://127.0.0.1:3000/api/market',
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 403);
    }
  }
});

test('requires Origin to match exact request origin including port, hostname, and protocol', () => {
  const cases = [
    // Different local port on 127.0.0.1
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:4000',
      }),
      requestUrl: 'http://127.0.0.1:3000/api/market',
    },
    // Different loopback hostname (localhost vs 127.0.0.1)
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'http://localhost:3000',
      }),
      requestUrl: 'http://127.0.0.1:3000/api/market',
    },
    // Different protocol (https vs http)
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'https://127.0.0.1:3000',
      }),
      requestUrl: 'http://127.0.0.1:3000/api/market',
    },
    // Sandboxed / opaque Origin: null
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'null',
      }),
      requestUrl: 'http://127.0.0.1:3000/api/market',
    },
    // External origin
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'https://evil.example',
      }),
      requestUrl: 'http://127.0.0.1:3000/api/market',
    },
  ];

  for (const tc of cases) {
    const res = validateLoopbackRequest(tc.headers, { requestUrl: tc.requestUrl });
    assert.equal(res.ok, false, `Expected 403 for Origin=${tc.headers.get('origin')}`);
    if (!res.ok) {
      assert.equal(res.status, 403);
    }
  }
});

test('rejects non-same-origin Sec-Fetch-Site, cross-site/same-site Referer without Origin, and browser refresh=1 cache-bypass abuse', () => {
  const cases = [
    // same-site (another local page on a different port)
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        'sec-fetch-site': 'same-site',
      }),
      forceRefresh: false,
    },
    // cross-site without Origin
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        'sec-fetch-site': 'cross-site',
      }),
      forceRefresh: false,
    },
    // Sec-Fetch-Site: none (not same-origin)
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        'sec-fetch-site': 'none',
      }),
      forceRefresh: false,
    },
    // Cross-site Referer without Origin
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        referer: 'https://evil.example/page',
      }),
      forceRefresh: true,
    },
    // Same-site other local port Referer without Origin
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        referer: 'http://127.0.0.1:4000/dashboard',
      }),
      forceRefresh: true,
    },
    // no-cors fetch (e.g., <img> or fetch(url, { mode: 'no-cors' })) without Origin
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        'sec-fetch-mode': 'no-cors',
      }),
      forceRefresh: true,
    },
    // Legacy browser (Mozilla UA, no Origin, no Referer, no Sec-Fetch-Site) attempting refresh=1
    {
      headers: new Headers({
        host: '127.0.0.1:3000',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        accept: '*/*',
      }),
      forceRefresh: true,
    },
  ];

  for (const tc of cases) {
    const res = validateLoopbackRequest(tc.headers, {
      requestUrl: tc.forceRefresh
        ? 'http://127.0.0.1:3000/api/market?refresh=1'
        : 'http://127.0.0.1:3000/api/market',
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 403);
    }
  }
});

test('executeMarketGet returns 403 with 0 fetcher calls on all negative cases and preserves legitimate local/curl access', async () => {
  let now = Date.UTC(2026, 11, 14, 12, 0, 0);
  let fetcherCalls = 0;

  const fetcher: MarketPriceFetcher = async ({ symbol }) => {
    fetcherCalls += 1;
    const price = symbol === 'BTC' ? 92000 : 3400;
    return {
      symbol,
      points: [
        { time: now - DAY_MS, price: price * 0.99 },
        { time: now, price },
      ],
    };
  };

  const service = createMarketService({
    fetcher,
    cacheTtlMs: 60_000,
    minRefreshIntervalMs: 5_000,
    now: () => now,
    env: {},
  });

  const blockedRequests = [
    // Missing Host
    { url: 'http://127.0.0.1:3000/api/market', headers: new Headers() },
    // Wrong Origin port
    {
      url: 'http://127.0.0.1:3000/api/market',
      headers: new Headers({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:4000' }),
    },
    // Wrong Origin hostname (localhost vs 127.0.0.1)
    {
      url: 'http://127.0.0.1:3000/api/market',
      headers: new Headers({ host: '127.0.0.1:3000', origin: 'http://localhost:3000' }),
    },
    // Wrong Origin protocol (https vs http)
    {
      url: 'http://127.0.0.1:3000/api/market',
      headers: new Headers({ host: '127.0.0.1:3000', origin: 'https://127.0.0.1:3000' }),
    },
    // Same-site other local page
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({ host: '127.0.0.1:3000', 'sec-fetch-site': 'same-site' }),
    },
    // Non-same-origin Sec-Fetch-Site (cross-site & none)
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({ host: '127.0.0.1:3000', 'sec-fetch-site': 'cross-site' }),
    },
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({ host: '127.0.0.1:3000', 'sec-fetch-site': 'none' }),
    },
    // Cross-site Referer without Origin attempting refresh=1
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({
        host: '127.0.0.1:3000',
        referer: 'https://evil.example/drain',
      }),
    },
    // Legacy browser without Origin/Referer/Sec-Fetch-Site attempting refresh=1
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({
        host: '127.0.0.1:3000',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      }),
    },
  ];

  for (const req of blockedRequests) {
    const res = await executeMarketGet(req, service.getSnapshot);
    assert.equal(res.status, 403);
  }
  assert.equal(fetcherCalls, 0);

  // Legitimate direct curl access succeeds and populates cache (2 SDK calls: BTC + ETH)
  const curlRes = await executeMarketGet(
    {
      url: 'http://127.0.0.1:3000/api/market',
      headers: new Headers({ host: '127.0.0.1:3000', 'user-agent': 'curl/8.7.1', accept: '*/*' }),
    },
    service.getSnapshot,
  );
  assert.equal(curlRes.status, 200);
  assert.equal(fetcherCalls, 2);

  // Blocked refresh=1 cannot bypass cache or trigger extra fetcher calls
  const blockedRefresh = await executeMarketGet(
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({ host: '127.0.0.1:3000', 'sec-fetch-site': 'same-site' }),
    },
    service.getSnapshot,
  );
  assert.equal(blockedRefresh.status, 403);
  assert.equal(fetcherCalls, 2);

  // Legitimate same-origin browser request gets cached hit (still 2 calls)
  const sameOriginCached = await executeMarketGet(
    {
      url: 'http://127.0.0.1:3000/api/market',
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        referer: 'http://127.0.0.1:3000/',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
        'x-surf-request': 'market-ui',
      }),
    },
    service.getSnapshot,
  );
  assert.equal(sameOriginCached.status, 200);
  assert.equal((sameOriginCached.body as { cached: boolean }).cached, true);
  assert.equal(fetcherCalls, 2);

  // Immediate refresh=1 within 5s cooldown is protected and reuses cache (still 2 calls)
  now += 1_000;
  const rapidRefresh = await executeMarketGet(
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        referer: 'http://127.0.0.1:3000/',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
        'x-surf-request': 'market-ui',
      }),
    },
    service.getSnapshot,
  );
  assert.equal(rapidRefresh.status, 200);
  assert.equal((rapidRefresh.body as { cached: boolean }).cached, true);
  assert.equal(fetcherCalls, 2);

  // Legitimate same-origin browser refresh=1 refreshes cleanly once cooldown elapses
  now += 5_000;
  const sameOriginRefresh = await executeMarketGet(
    {
      url: 'http://127.0.0.1:3000/api/market?refresh=1',
      headers: new Headers({
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        referer: 'http://127.0.0.1:3000/',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
        'x-surf-request': 'market-ui',
      }),
    },
    service.getSnapshot,
  );
  assert.equal(sameOriginRefresh.status, 200);
  assert.equal((sameOriginRefresh.body as { cached: boolean }).cached, false);
  assert.equal(fetcherCalls, 4);
});
