import assert from 'node:assert/strict';
import test from 'node:test';
import { computePeriodStats } from '../src/lib/market-math.ts';
import { describeMarketSample, marketConclusion } from '../src/lib/market-summary.ts';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 14, 12);

const walk = (from: number, to: number, hours: number) =>
  Array.from({ length: hours + 1 }, (_, i) => ({
    time: T0 + i * HOUR,
    price: from + ((to - from) * i) / hours,
  }));

test('marketConclusion computes the window change and range position from snapshot points', () => {
  // Open 67,218.40, low 41,334.39, latest 46,829.78:
  // change = -30.33%, position = (46829.78 - 41334.39) / (67218.40 - 41334.39) = 0.212 (21%)
  const points = [
    { time: T0, price: 67218.4 },
    { time: T0 + 100 * HOUR, price: 41334.39 },
    { time: T0 + 720 * HOUR, price: 46829.78 },
  ];
  assert.equal(
    marketConclusion({
      status: 'ok',
      points,
      latestPrice: 46829.78,
      high30d: 67218.4,
      low30d: 41334.39,
    }),
    'Down 30.3% over 30 days, 21% of the way up its 30-day range.',
  );

  // Bottom fifth (< 20% of range)
  const nearLow = [...walk(100, 40, 20), { time: T0 + 21 * HOUR, price: 46 }];
  assert.equal(
    marketConclusion({
      status: 'ok',
      points: nearLow,
      latestPrice: 46,
      high30d: 100,
      low30d: 40,
    }),
    'Down 54.0% over 30 days, in the bottom fifth of its 30-day range.',
  );

  // At high
  const rising = walk(80, 100, 10);
  assert.equal(
    marketConclusion({
      status: 'ok',
      points: rising,
      latestPrice: 100,
      high30d: 100,
      low30d: 80,
    }),
    'Up 25.0% over 30 days, at its 30-day high.',
  );
});

test('marketConclusion returns null when data is insufficient, flat, or errored', () => {
  assert.equal(marketConclusion(null), null);
  assert.equal(
    marketConclusion({
      status: 'error',
      points: walk(100, 80, 5),
      latestPrice: 80,
      high30d: 100,
      low30d: 80,
    }),
    null,
  );
  assert.equal(
    marketConclusion({
      status: 'ok',
      points: [{ time: T0, price: 100 }],
      latestPrice: 100,
      high30d: 100,
      low30d: 100,
    }),
    null,
  );
  // Flat range (high === low) cannot place the price in a range
  assert.equal(
    marketConclusion({
      status: 'ok',
      points: walk(100, 100, 10),
      latestPrice: 100,
      high30d: 100,
      low30d: 100,
    }),
    null,
  );
  assert.equal(
    marketConclusion({
      status: 'ok',
      points: walk(100, 120, 10),
      latestPrice: 120,
      high30d: null,
      low30d: 100,
    }),
    null,
  );
});

test('describeMarketSample labels high, low, open, and intermediate samples', () => {
  const points = [
    { time: 1, price: 100 },
    { time: 2, price: 140 },
    { time: 3, price: 70 },
    { time: 4, price: 110 },
  ];
  const stats = computePeriodStats(points);
  assert.equal(describeMarketSample(points[1]!, stats, '30D'), '30D high');
  assert.equal(describeMarketSample(points[2]!, stats, '30D'), '30D low');
  assert.equal(describeMarketSample(points[0]!, stats, '30D'), '30D open');
  assert.equal(describeMarketSample(points[3]!, stats, '30D'), '+10.00% since the 30D open');
});
