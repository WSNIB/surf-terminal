import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MOBILE_CANDLE_LIMIT,
  candlePriceDomain,
  describeCandle,
  formatCandleTooltipMeta,
  plannedKlineQuery,
  selectVisibleCandles,
  summarizeCandles,
} from '../src/lib/kline-ui.ts';
import type { Candle } from '../src/lib/klines-types.ts';

test('no candle request before the user opens the panel, whatever else changes', () => {
  // A page load, picking ETH on an asset card, and the dashboard's refresh button:
  // none of them may reach /api/klines while the panel is closed.
  for (const symbol of ['BTC', 'ETH']) {
    for (const interval of ['1h', '4h', '1d'] as const) {
      for (const manualRefresh of [false, true]) {
        assert.equal(plannedKlineQuery({ opened: false, symbol, interval, manualRefresh }), null);
      }
    }
  }
});

test('once opened: one request for the shown symbol and interval, refresh=1 only on a manual refresh', () => {
  assert.equal(plannedKlineQuery({ opened: true, symbol: 'BTC', interval: '4h', manualRefresh: false }), 'symbol=BTC&interval=4h');
  assert.equal(plannedKlineQuery({ opened: true, symbol: 'ETH', interval: '1d', manualRefresh: true }), 'symbol=ETH&interval=1d&refresh=1');
});

const makeCandle = (index: number, open: number, high: number, low: number, close: number): Candle => ({
  openTime: Date.UTC(2026, 10, 14) + index * 4 * 3_600_000,
  open,
  high,
  low,
  close,
  volumeBase: 100 + index,
});

test('selectVisibleCandles trims to the latest 60 bars on phones and keeps all bars on desktop', () => {
  const all = Array.from({ length: 180 }, (_, i) => makeCandle(i, 100, 105, 95, 102));
  const desktop = selectVisibleCandles(all, false);
  const mobile = selectVisibleCandles(all, true);

  assert.equal(desktop.length, 180);
  assert.equal(mobile.length, MOBILE_CANDLE_LIMIT);
  assert.equal(mobile[0]?.openTime, all[120]?.openTime);
  assert.equal(mobile[mobile.length - 1]?.openTime, all[179]?.openTime);

  const short = all.slice(0, 20);
  assert.equal(selectVisibleCandles(short, true).length, 20);
});

test('candlePriceDomain covers candle wicks (low/high), not only closes, with vertical padding', () => {
  const candles = [
    makeCandle(0, 100, 150, 98, 102),
    makeCandle(1, 102, 104, 50, 101),
  ];
  const domain = candlePriceDomain(candles);
  assert.ok(domain);
  // Span is 150 - 50 = 100, 8% pad = 8 -> [42, 158].
  assert.equal(domain[0], 42);
  assert.equal(domain[1], 158);
  assert.equal(candlePriceDomain([]), undefined);
});

test('summarizeCandles sums volume over the passed slice and tracks wick extremes', () => {
  const candles = [
    makeCandle(0, 100, 110, 95, 105),
    makeCandle(1, 105, 140, 102, 130),
    makeCandle(2, 130, 132, 80, 90),
    makeCandle(3, 90, 120, 88, 115),
  ];
  const summary = summarizeCandles(candles);
  assert.ok(summary);
  assert.equal(summary.open, 100);
  assert.equal(summary.close, 115);
  assert.equal(summary.high, 140);
  assert.equal(summary.highTime, candles[1]!.openTime);
  assert.equal(summary.low, 80);
  assert.equal(summary.lowTime, candles[2]!.openTime);
  assert.equal(summary.volumeBase, 100 + 101 + 102 + 103);
  assert.equal(summary.changeAbs, 15);
  assert.equal(summary.changePct, 15);

  assert.equal(describeCandle(candles[0]!, summary), 'Window open');
  assert.equal(describeCandle(candles[1]!, summary), 'Window high');
  assert.equal(describeCandle(candles[2]!, summary), 'Window low');
  assert.equal(describeCandle(candles[3]!, summary), '+27.78% on this bar');
  assert.equal(formatCandleTooltipMeta(candles[1]!, summary, 'BTC'), 'Vol 101.00 BTC · Window high (+23.81%)');
  assert.equal(formatCandleTooltipMeta(candles[3]!, summary, 'BTC'), 'Vol 103.00 BTC · +27.78% on this bar');
  assert.equal(summarizeCandles([]), null);
});
