import assert from 'node:assert/strict';
import test from 'node:test';
import { KLINES_REQUEST_TAG } from '../src/lib/klines-types.ts';
import { createKlinesApi } from '../src/lib/server/klines-service.ts';
import { NOW_S, blockedRequests, cliRequest, envelope, fakeSurf, surfError, testOptions, uiRequest } from './api-test-helpers.ts';

// Synthetic /v1/exchange/klines body: one item per pair, candle times in Unix seconds.
function candle(t: number, o: number, h: number, l: number, c: number, v = 10) {
  return { timestamp: t, open: o, high: h, low: l, close: c, volume: v };
}

function klinesBody(pair: string, candles: unknown[], interval = '1h', exchange = 'binance') {
  return envelope([{ exchange, pair, interval, candles, count: candles.length }]);
}

test('requests a fixed Binance spot USDT pair and limit, and converts candles to ms', async () => {
  const surf = fakeSurf({
    '/v1/exchange/klines': () =>
      klinesBody('BTC/USDT', [candle(NOW_S - 14_400, 100, 110, 95, 105, 2), candle(NOW_S, 105, 120, 100, 118, 3)], '4h'),
  });
  const api = createKlinesApi(surf.client, testOptions());
  const result = await api.handle(uiRequest('/api/klines?symbol=BTC&interval=4h', KLINES_REQUEST_TAG));

  assert.deepEqual(surf.calls, [
    {
      path: '/v1/exchange/klines',
      params: { pair: 'BTC/USDT', type: 'spot', exchange: 'binance', interval: '4h', limit: 180 },
    },
  ]);
  assert.equal(result.status, 200);
  assert.ok(result.body.ok);
  const data = result.body.data;
  assert.equal(data.quote, 'USDT');
  assert.equal(data.pair, 'BTC/USDT');
  assert.deepEqual(data.candles[1], { openTime: NOW_S * 1000, open: 105, high: 120, low: 100, close: 118, volumeBase: 3 });
  assert.equal(data.periodHigh, 120);
  assert.equal(data.periodLow, 95);
  assert.equal(data.periodVolumeBase, 5);
  assert.equal(data.droppedInvalidCandles, 0);
});

test('drops impossible or out-of-order candles and reports how many', async () => {
  const surf = fakeSurf({
    '/v1/exchange/klines': () =>
      klinesBody('ETH/USDT', [
        candle(NOW_S - 7200, 10, 12, 9, 11),
        candle(NOW_S - 7200, 10, 12, 9, 11), // duplicate time
        candle(NOW_S - 3600, 10, 9, 8, 11), // high below close
        { timestamp: null, open: 1, high: 1, low: 1, close: 1, volume: 1 },
        candle(NOW_S - 1800, 0, 12, 9, 11), // zero open
        candle(NOW_S, 11, 13, 10, 12, -1), // negative volume
        candle(NOW_S, 11, 13, 10, 12),
      ], '1d'),
  });
  const result = await createKlinesApi(surf.client, testOptions()).handle(cliRequest('/api/klines?symbol=ETH&interval=1d'));
  assert.ok(result.body.ok);
  assert.equal(result.body.data.candles.length, 2);
  assert.equal(result.body.data.droppedInvalidCandles, 5);
  assert.equal(surf.calls[0]?.params.limit, 180);
});

test('empty, all-invalid, wrong-pair and malformed bodies are errors, not placeholder candles', async () => {
  const bodies: Array<[unknown, string]> = [
    [envelope([]), 'NO_DATA'],
    [envelope(null), 'NO_DATA'],
    [klinesBody('BTC/USDT', []), 'NO_DATA'],
    [klinesBody('BTC/USDT', [candle(NOW_S, -1, 1, 1, 1)]), 'NO_DATA'],
    [klinesBody('ETH/USDT', [candle(NOW_S, 1, 1, 1, 1)]), 'INVALID_DATA'], // other pair
    [klinesBody('BTC/USDT', [candle(NOW_S, 1, 1, 1, 1)], '4h'), 'INVALID_DATA'], // other interval
    [klinesBody('BTC/USDT', [candle(NOW_S, 1, 1, 1, 1)], '1h', 'okx'), 'INVALID_DATA'], // other venue
    [{ error: 'nope' }, 'INVALID_DATA'],
  ];
  for (const [body, code] of bodies) {
    const surf = fakeSurf({ '/v1/exchange/klines': () => body });
    const result = await createKlinesApi(surf.client, testOptions()).handle(cliRequest('/api/klines?symbol=BTC&interval=1h'));
    assert.equal(result.body.ok, false);
    assert.equal(result.body.error?.code, code, JSON.stringify(body));
  }
});

test('validates symbol and interval strictly and guards like /api/market', async () => {
  const surf = fakeSurf({ '/v1/exchange/klines': () => klinesBody('BTC/USDT', [candle(NOW_S, 1, 1, 1, 1)]) });
  const api = createKlinesApi(surf.client, testOptions());
  for (const query of [
    '/api/klines?symbol=BTC',
    '/api/klines?interval=1h',
    '/api/klines?symbol=SOL&interval=1h',
    '/api/klines?symbol=btc&interval=1h',
    '/api/klines?symbol=BTC&interval=1m',
    '/api/klines?symbol=BTC&interval=1h&exchange=okx',
    '/api/klines?symbol=BTC&interval=1h&pair=DOGE/USDT',
  ]) {
    assert.equal((await api.handle(cliRequest(query))).status, 400, query);
  }
  for (const request of Object.values(blockedRequests('/api/klines?symbol=BTC&interval=1h', KLINES_REQUEST_TAG))) {
    assert.equal((await api.handle(request)).status, 403);
  }
  assert.equal(surf.calls.length, 0);
});

test('upstream errors are mapped without leaking the upstream message', async () => {
  const surf = fakeSurf({
    '/v1/exchange/klines': () => {
      throw surfError(429, 'RATE_LIMITED', { retryAfterSeconds: 3 });
    },
  });
  const result = await createKlinesApi(surf.client, testOptions()).handle(cliRequest('/api/klines?symbol=BTC&interval=1h'));
  assert.equal(result.status, 429);
  assert.equal(result.body.error?.retryable, true);
  assert.ok(!JSON.stringify(result.body).includes('upstream said'));
});
