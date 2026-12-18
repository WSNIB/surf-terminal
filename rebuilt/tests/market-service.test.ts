import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketService, type MarketPriceFetcher } from '../src/lib/server/market-service.ts';
import { DAY_MS, HOUR_MS } from '../src/lib/market-math.ts';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);

function makeSeries(basePrice: number) {
  return [
    { time: NOW - 30 * DAY_MS, price: basePrice * 0.9 },
    { time: NOW - DAY_MS, price: basePrice * 0.98 },
    { time: NOW, price: basePrice },
  ];
}

test('caches successful snapshots within TTL, bypasses on forceRefresh, and coalesces concurrent calls', async () => {
  let currentTime = NOW;
  let calls = 0;

  const fetcher: MarketPriceFetcher = async ({ symbol, days }) => {
    assert.equal(days, 30);
    assert.ok(symbol === 'BTC' || symbol === 'ETH');
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    return {
      symbol,
      points: makeSeries(symbol === 'BTC' ? 92000 : 3400),
    };
  };

  const service = createMarketService({
    fetcher,
    cacheTtlMs: 60_000,
    now: () => currentTime,
    env: {},
  });

  // Two concurrent callers coalesce into 1 pair of SDK calls (2 total: BTC + ETH)
  const [first, second] = await Promise.all([service.getSnapshot(), service.getSnapshot()]);
  assert.equal(calls, 2);
  assert.equal(first.httpStatus, 200);
  assert.equal(second.httpStatus, 200);
  assert.equal(first.body.cached, false);
  assert.equal(first.body.assets.BTC.latestPrice, 92000);
  assert.equal(first.body.assets.ETH.latestPrice, 3400);

  // Within TTL -> cache hit, zero extra SDK calls
  currentTime += 30_000;
  const third = await service.getSnapshot();
  assert.equal(calls, 2);
  assert.equal(third.body.cached, true);

  // Explicit forceRefresh bypasses cache after cooldown elapses
  const forced = await service.getSnapshot({ forceRefresh: true });
  assert.equal(calls, 4);
  assert.equal(forced.body.cached, false);

  // Consecutive forceRefresh within short-term cooldown (5s) returns cached snapshot
  currentTime += 2_000;
  const throttledRefresh = await service.getSnapshot({ forceRefresh: true });
  assert.equal(calls, 4);
  assert.equal(throttledRefresh.body.cached, true);

  // After TTL expiry -> refreshes automatically on next request
  currentTime += 61_000;
  const expired = await service.getSnapshot();
  assert.equal(calls, 6);
  assert.equal(expired.body.cached, false);
});

test('differentiates 402 FREE_QUOTA_EXHAUSTED and PAID_BALANCE_ZERO without caching either', async () => {
  let codeToThrow = 'FREE_QUOTA_EXHAUSTED';
  let calls = 0;

  const service = createMarketService({
    fetcher: async () => {
      calls += 1;
      const err = new Error('upstream 402') as Error & { status?: number; code?: string };
      err.status = 402;
      err.code = codeToThrow;
      throw err;
    },
    now: () => NOW,
    env: { SURF_AUTH_MODE: 'anonymous' },
  });

  const freeRes = await service.getSnapshot();
  assert.equal(freeRes.httpStatus, 402);
  assert.equal(freeRes.body.authModeHint, 'anonymous');
  assert.equal(freeRes.body.error?.code, 'FREE_QUOTA_EXHAUSTED');
  assert.equal(freeRes.body.error?.autoRetry, false);
  assert.match(freeRes.body.error?.message ?? '', /daily free/i);

  codeToThrow = 'PAID_BALANCE_ZERO';
  const paidRes = await service.getSnapshot();
  assert.equal(calls, 4);
  assert.equal(paidRes.httpStatus, 402);
  assert.equal(paidRes.body.error?.code, 'PAID_BALANCE_ZERO');
  assert.equal(paidRes.body.error?.autoRetry, false);
  assert.match(paidRes.body.error?.message ?? '', /paid credit balance/i);
});

test('maps 401 and 402 with autoRetry=false, never leaks raw details, and does not cache errors', async () => {
  let statusToThrow = 401;
  let calls = 0;

  const fetcher: MarketPriceFetcher = async () => {
    calls += 1;
    const err = new Error('SECRET_TOKEN_sk_live_12345 internal stack detail') as Error & {
      status?: number;
    };
    err.status = statusToThrow;
    throw err;
  };

  const service = createMarketService({
    fetcher,
    cacheTtlMs: 60_000,
    now: () => NOW,
    env: {},
  });

  const res401 = await service.getSnapshot();
  assert.equal(res401.httpStatus, 401);
  assert.equal(res401.body.error?.code, 'UNAUTHORIZED');
  assert.equal(res401.body.error?.autoRetry, false);
  assert.equal(res401.body.error?.retryable, false);
  assert.equal(res401.body.assets.BTC.points.length, 0);
  assert.ok(!JSON.stringify(res401.body).includes('SECRET_TOKEN_sk_live_12345'));

  // Next call is NOT cached; transitions to 402 cleanly
  statusToThrow = 402;
  const res402 = await service.getSnapshot();
  assert.equal(calls, 4);
  assert.equal(res402.httpStatus, 402);
  assert.equal(res402.body.error?.code, 'QUOTA_EXCEEDED');
  assert.equal(res402.body.error?.autoRetry, false);
  assert.equal(res402.body.error?.retryable, false);
});

test('enforces SDK-aligned SURF_AUTH_MODE lowercase rules and Object.hasOwn conflict without reading SURF_API_KEY value', async () => {
  let called = false;
  let keyGetterTouched = false;

  // Empty SURF_API_KEY + SURF_AUTH_MODE=anonymous must conflict without ever reading SURF_API_KEY's value
  const conflictEnv: Record<string, string | undefined> = {
    SURF_AUTH_MODE: 'anonymous',
  };
  Object.defineProperty(conflictEnv, 'SURF_API_KEY', {
    enumerable: true,
    configurable: true,
    get() {
      keyGetterTouched = true;
      return '';
    },
  });

  const conflictService = createMarketService({
    fetcher: async () => {
      called = true;
      return { symbol: 'BTC', points: [] };
    },
    env: conflictEnv,
  });

  const conflictRes = await conflictService.getSnapshot();
  assert.equal(called, false);
  assert.equal(keyGetterTouched, false);
  assert.equal(conflictRes.httpStatus, 400);
  assert.equal(conflictRes.body.error?.code, 'CONFIG_CONFLICT');

  // Non-lowercase or unknown SURF_AUTH_MODE must fail with CONFIG_ERROR (not conflict)
  for (const badMode of ['ANONYMOUS', 'AUTO', 'invalid', ' anonymous ']) {
    const invalidModeService = createMarketService({
      fetcher: async () => {
        called = true;
        return { symbol: 'BTC', points: [] };
      },
      env: { SURF_AUTH_MODE: badMode },
    });

    const res = await invalidModeService.getSnapshot();
    assert.equal(called, false);
    assert.equal(res.httpStatus, 400);
    assert.equal(res.body.error?.code, 'CONFIG_ERROR');
  }

  // Non-conflict API key env reports api-key hint without reading SURF_API_KEY's value
  let apiKeyHintGetterTouched = false;
  const apiKeyEnv: Record<string, string | undefined> = {};
  Object.defineProperty(apiKeyEnv, 'SURF_API_KEY', {
    enumerable: true,
    configurable: true,
    get() {
      apiKeyHintGetterTouched = true;
      return 'should-never-be-read-by-template';
    },
  });

  const apiKeyService = createMarketService({
    fetcher: async ({ symbol }) => ({
      symbol,
      points: makeSeries(symbol === 'BTC' ? 92000 : 3400),
    }),
    now: () => NOW,
    env: apiKeyEnv,
  });

  const okRes = await apiKeyService.getSnapshot();
  assert.equal(okRes.httpStatus, 200);
  assert.equal(okRes.body.authModeHint, 'api-key');
  assert.equal(apiKeyHintGetterTouched, false);
});

test('partial failure degrades the failed asset honestly while preserving real data for the healthy asset', async () => {
  const fetcher: MarketPriceFetcher = async ({ symbol }) => {
    if (symbol === 'ETH') {
      const err = new Error('upstream 503') as Error & { status?: number };
      err.status = 503;
      throw err;
    }
    return {
      symbol: 'BTC',
      points: [
        { time: NOW - HOUR_MS, price: 91000 },
        { time: NOW, price: 91500 },
      ],
    };
  };

  const service = createMarketService({
    fetcher,
    now: () => NOW,
    env: {},
  });

  const res = await service.getSnapshot();
  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.assets.BTC.status, 'ok');
  assert.equal(res.body.assets.BTC.latestPrice, 91500);
  // Only 1h of history -> 24h change must be null, never fabricated
  assert.equal(res.body.assets.BTC.change24hPct, null);
  assert.equal(res.body.assets.ETH.status, 'error');
  assert.equal(res.body.assets.ETH.points.length, 0);
  assert.equal(res.body.assets.ETH.latestPrice, null);
  assert.equal(res.body.assets.ETH.error?.code, 'UPSTREAM_UNAVAILABLE');
});

test('maps CREDENTIAL_ERROR and TIMEOUT SDK error codes safely without leaking raw messages', async () => {
  const credService = createMarketService({
    fetcher: async () => {
      const err = new Error('macOS security binary error at /Users/alice/secret') as Error & {
        status?: number;
        code?: string;
      };
      err.status = 500;
      err.code = 'CREDENTIAL_ERROR';
      throw err;
    },
    env: {},
  });

  const credRes = await credService.getSnapshot();
  assert.equal(credRes.httpStatus, 401);
  assert.equal(credRes.body.error?.code, 'UNAUTHORIZED');
  assert.equal(credRes.body.error?.autoRetry, false);
  assert.ok(!JSON.stringify(credRes.body).includes('/Users/alice/secret'));

  const timeoutService = createMarketService({
    fetcher: async () => {
      const err = new Error('timeout after 15000ms') as Error & {
        status?: number;
        code?: string;
      };
      err.status = 504;
      err.code = 'TIMEOUT';
      throw err;
    },
    env: {},
  });

  const timeoutRes = await timeoutService.getSnapshot();
  assert.equal(timeoutRes.httpStatus, 504);
  assert.equal(timeoutRes.body.error?.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(timeoutRes.body.error?.retryable, true);
});

test('rejects mismatched or missing response symbol so wrong-asset prices are never displayed', async () => {
  const fetcher: MarketPriceFetcher = async ({ symbol }) => {
    if (symbol === 'BTC') {
      // Upstream erroneously returned ETH data for a BTC query
      return {
        symbol: 'ETH',
        points: makeSeries(3400),
      };
    }
    return {
      symbol: 'eth', // case-insensitive match for ETH should succeed
      points: makeSeries(3400),
    };
  };

  const service = createMarketService({
    fetcher,
    now: () => NOW,
    env: {},
  });

  const res = await service.getSnapshot();
  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.assets.BTC.status, 'error');
  assert.equal(res.body.assets.BTC.error?.code, 'INVALID_DATA');
  assert.equal(res.body.assets.BTC.latestPrice, null);
  assert.equal(res.body.assets.BTC.points.length, 0);
  assert.equal(res.body.assets.ETH.status, 'ok');
  assert.equal(res.body.assets.ETH.latestPrice, 3400);

  // Missing / blank symbol for both assets must fail closed
  const missingSymbolService = createMarketService({
    fetcher: async () => ({
      symbol: '',
      points: makeSeries(92000),
    }),
    now: () => NOW,
    env: {},
  });

  const missingRes = await missingSymbolService.getSnapshot();
  assert.equal(missingRes.httpStatus, 502);
  assert.equal(missingRes.body.assets.BTC.status, 'error');
  assert.equal(missingRes.body.assets.BTC.error?.code, 'INVALID_DATA');
  assert.equal(missingRes.body.assets.ETH.status, 'error');
  assert.equal(missingRes.body.assets.ETH.error?.code, 'INVALID_DATA');
});

test('empty or all-invalid upstream points degrade to NO_DATA without fabricating prices', async () => {
  const service = createMarketService({
    fetcher: async ({ symbol }) => ({
      symbol,
      points: [
        { time: NOW, price: -5 },
        { time: NOW, price: Number.NaN },
      ],
    }),
    now: () => NOW,
    env: {},
  });

  const res = await service.getSnapshot();
  assert.equal(res.httpStatus, 502);
  assert.equal(res.body.assets.BTC.status, 'error');
  assert.equal(res.body.assets.BTC.error?.code, 'NO_DATA');
  assert.equal(res.body.assets.ETH.status, 'error');
});
