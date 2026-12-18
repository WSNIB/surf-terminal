import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compute24hChange,
  computeChartGeometry,
  computePeriodStats,
  DAY_MS,
  findNearestPointIndex,
  HOUR_MS,
  sanitizePricePoints,
  sliceTimeframe,
} from '../src/lib/market-math.ts';
import { formatAxisTimestamp, formatUsd, formatUtcTimestamp } from '../src/lib/format.ts';

const BASE_UTC = Date.UTC(2026, 10, 14, 0, 0, 0); // 2026-11-14T00:00:00Z

test('sanitizePricePoints filters invalid prices/timestamps, sorts ascending, and deduplicates', () => {
  const raw = [
    { time: BASE_UTC + 2 * HOUR_MS, price: 90200 },
    { time: BASE_UTC + HOUR_MS, price: 90100 },
    { time: BASE_UTC + HOUR_MS, price: 90150 }, // duplicate timestamp -> latest kept
    { time: BASE_UTC, price: 0 }, // non-positive -> dropped
    { time: BASE_UTC + 3 * HOUR_MS, price: -12 }, // negative -> dropped
    { time: BASE_UTC + 4 * HOUR_MS, price: Number.NaN }, // NaN -> dropped
    { time: BASE_UTC + 5 * HOUR_MS, price: Number.POSITIVE_INFINITY }, // Inf -> dropped
    { time: 1_700_000_000, price: 90000 }, // Unix seconds instead of ms -> dropped
    null,
    'bad',
  ];

  const { points, dropped } = sanitizePricePoints(raw);
  assert.equal(dropped, 7);
  assert.deepEqual(points, [
    { time: BASE_UTC + HOUR_MS, price: 90150 },
    { time: BASE_UTC + 2 * HOUR_MS, price: 90200 },
  ]);
});

test('compute24hChange calculates exact 24h delta on hourly series', () => {
  const points = Array.from({ length: 30 }, (_, i) => ({
    time: BASE_UTC + i * HOUR_MS,
    price: 80000 + i * 100,
  }));

  const delta = compute24hChange(points);
  assert.ok(delta !== null);
  // latest is index 29 (82900), 24h prior is index 5 (80500)
  assert.equal(delta.referenceTime, BASE_UTC + 5 * HOUR_MS);
  assert.equal(delta.changeAbs, 2400);
  assert.ok(Math.abs(delta.changePct - (2400 / 80500) * 100) < 1e-9);
});

test('compute24hChange enforces strict ±1h tolerance around 24h and degrades to null on sparse samples', () => {
  const MIN_MS = 60_000;

  // Within ±1h tolerance (23h05m and 24h55m) -> computed accurately
  const withinLower = compute24hChange([
    { time: BASE_UTC, price: 3000 },
    { time: BASE_UTC + 23 * HOUR_MS + 5 * MIN_MS, price: 3150 },
  ]);
  assert.ok(withinLower !== null);
  assert.equal(withinLower.changeAbs, 150);

  const withinUpper = compute24hChange([
    { time: BASE_UTC, price: 3000 },
    { time: BASE_UTC + 24 * HOUR_MS + 55 * MIN_MS, price: 3300 },
  ]);
  assert.ok(withinUpper !== null);
  assert.equal(withinUpper.changeAbs, 300);

  // Just outside ±1h tolerance (22h59m and 25h01m) -> unavailable (null)
  assert.equal(
    compute24hChange([
      { time: BASE_UTC, price: 3000 },
      { time: BASE_UTC + 22 * HOUR_MS + 59 * MIN_MS, price: 3100 },
    ]),
    null,
  );
  assert.equal(
    compute24hChange([
      { time: BASE_UTC, price: 3000 },
      { time: BASE_UTC + 25 * HOUR_MS + MIN_MS, price: 3100 },
    ]),
    null,
  );

  // Sparse feed (20h, 30h, 48h gaps) or single sample -> unavailable (null)
  assert.equal(
    compute24hChange([
      { time: BASE_UTC, price: 3000 },
      { time: BASE_UTC + 20 * HOUR_MS, price: 3100 },
    ]),
    null,
  );
  assert.equal(
    compute24hChange([
      { time: BASE_UTC, price: 3000 },
      { time: BASE_UTC + 30 * HOUR_MS, price: 3200 },
    ]),
    null,
  );
  assert.equal(
    compute24hChange([
      { time: BASE_UTC, price: 3000 },
      { time: BASE_UTC + 48 * HOUR_MS, price: 3200 },
    ]),
    null,
  );
  assert.equal(compute24hChange([{ time: BASE_UTC, price: 3000 }]), null);
});

test('sliceTimeframe handles daily granularity gracefully without fabricating intraday points', () => {
  const dailyPoints = Array.from({ length: 30 }, (_, i) => ({
    time: BASE_UTC + i * DAY_MS,
    price: 3000 + i * 25,
  }));

  // Exactly 24h spacing includes previous day's point + latest = 2 points
  const slice24hExact = sliceTimeframe(dailyPoints, '24H');
  assert.equal(slice24hExact.points.length, 2);
  assert.equal(slice24hExact.hasEnoughSamples, true);

  // Sparse feed where last gap is 30 hours -> only 1 sample in last 24h -> degrades honestly
  const sparsePoints = [
    { time: BASE_UTC, price: 3000 },
    { time: BASE_UTC + 30 * HOUR_MS, price: 3050 },
  ];
  const slice24hSparse = sliceTimeframe(sparsePoints, '24H');
  assert.equal(slice24hSparse.points.length, 1);
  assert.equal(slice24hSparse.hasEnoughSamples, false);
  assert.ok(slice24hSparse.granularityNote?.includes('24 hours'));

  const slice7d = sliceTimeframe(dailyPoints, '7D');
  assert.equal(slice7d.points.length, 8);
  assert.equal(slice7d.hasEnoughSamples, true);
});

test('computePeriodStats returns accurate high/low/open/close and degrades on empty or single sample', () => {
  const empty = computePeriodStats([]);
  assert.equal(empty.open, null);
  assert.equal(empty.changePct, null);

  const single = computePeriodStats([{ time: BASE_UTC, price: 91000 }]);
  assert.equal(single.open, 91000);
  assert.equal(single.high, 91000);
  assert.equal(single.low, 91000);
  assert.equal(single.changeAbs, null);
  assert.equal(single.changePct, null);

  const series = [
    { time: BASE_UTC, price: 100 },
    { time: BASE_UTC + HOUR_MS, price: 125 },
    { time: BASE_UTC + 2 * HOUR_MS, price: 90 },
    { time: BASE_UTC + 3 * HOUR_MS, price: 110 },
  ];
  const stats = computePeriodStats(series);
  assert.equal(stats.open, 100);
  assert.equal(stats.close, 110);
  assert.equal(stats.high, 125);
  assert.equal(stats.highTime, BASE_UTC + HOUR_MS);
  assert.equal(stats.low, 90);
  assert.equal(stats.lowTime, BASE_UTC + 2 * HOUR_MS);
  assert.equal(stats.changeAbs, 10);
  assert.equal(stats.changePct, 10);
});

test('computeChartGeometry preserves time gaps proportionally and handles flat lines safely', () => {
  // Flat line (min === max) must not produce NaN or Infinity
  const flatPoints = [
    { time: BASE_UTC, price: 50000 },
    { time: BASE_UTC + DAY_MS, price: 50000 },
  ];
  const flatGeo = computeChartGeometry(flatPoints, 800, 300, {
    top: 20,
    right: 60,
    bottom: 30,
    left: 20,
  });
  assert.ok(flatGeo !== null);
  assert.ok(flatGeo.coords.every((c) => Number.isFinite(c.x) && Number.isFinite(c.y)));
  assert.ok(flatGeo.maxY > flatGeo.minY);

  // Uneven time gap: point 1 is at 10% of time span, not 50%
  const gappedPoints = [
    { time: BASE_UTC, price: 100 },
    { time: BASE_UTC + HOUR_MS, price: 105 },
    { time: BASE_UTC + 10 * HOUR_MS, price: 120 },
  ];
  const gapGeo = computeChartGeometry(gappedPoints, 1000, 300, {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  });
  assert.ok(gapGeo !== null);
  assert.equal(gapGeo.coords[0]?.x, 0);
  assert.equal(gapGeo.coords[1]?.x, 100);
  assert.equal(gapGeo.coords[2]?.x, 1000);
});

test('computeChartGeometry spaces x-axis labels so they do not overlap on a phone-width chart', () => {
  // market-chart.tsx padding; 320 is its narrowest stage, 860 a desktop one.
  const padding = { top: 20, right: 78, bottom: 34, left: 16 };
  const points = Array.from({ length: 31 }, (_, i) => ({ time: BASE_UTC + i * DAY_MS, price: 100 + i }));
  // An axis label ("Nov 14", "14:00 UTC") is up to ~60 SVG units wide in the 11px mono font.
  const LABEL_WIDTH = 60;
  // market-chart.tsx anchors the first label at its start, the last at its end and
  // the rest in the middle, so a label reaches this far past its tick toward a neighbour.
  const reach = (index: number, count: number, towardNext: boolean) => {
    if (index === 0) return towardNext ? LABEL_WIDTH : 0;
    if (index === count - 1) return towardNext ? 0 : LABEL_WIDTH;
    return LABEL_WIDTH / 2;
  };

  for (const width of [320, 390, 860]) {
    const geo = computeChartGeometry(points, width, 310, padding);
    assert.ok(geo !== null);
    const count = geo.xTicks.length;
    for (let i = 1; i < count; i += 1) {
      const gap = (geo.xTicks[i]?.x ?? 0) - (geo.xTicks[i - 1]?.x ?? 0);
      const needed = reach(i - 1, count, true) + reach(i, count, false);
      assert.ok(gap >= needed, `width ${width}: labels ${i - 1} and ${i} are ${gap.toFixed(1)} apart, need ${needed}`);
    }
  }
  assert.equal(computeChartGeometry(points, 860, 310, padding)?.xTicks.length, 5, 'desktop keeps five labels');
  assert.ok((computeChartGeometry(points, 320, 310, padding)?.xTicks.length ?? 0) >= 2, 'phone still shows both ends');
});

test('findNearestPointIndex snaps to the closest timestamp', () => {
  const points = [
    { time: BASE_UTC, price: 100 },
    { time: BASE_UTC + 10 * HOUR_MS, price: 110 },
    { time: BASE_UTC + 20 * HOUR_MS, price: 120 },
  ];
  assert.equal(findNearestPointIndex(points, BASE_UTC - 1000), 0);
  assert.equal(findNearestPointIndex(points, BASE_UTC + 4 * HOUR_MS), 0);
  assert.equal(findNearestPointIndex(points, BASE_UTC + 6 * HOUR_MS), 1);
  assert.equal(findNearestPointIndex(points, BASE_UTC + 99 * HOUR_MS), 2);
});

test('UTC timestamp and USD formatters handle month rollover and null cleanly', () => {
  const utcMs = Date.UTC(2026, 11, 1, 0, 5, 0); // Dec 01, 2026 00:05 UTC
  assert.ok(formatUtcTimestamp(utcMs).includes('Dec 01, 2026'));
  assert.ok(formatUtcTimestamp(utcMs).includes('00:05 UTC'));
  assert.equal(formatAxisTimestamp(utcMs, '30D'), 'Dec 01');
  assert.equal(formatAxisTimestamp(utcMs, '24H'), '00:05 UTC');
  assert.equal(formatUtcTimestamp(null), '—');
  assert.equal(formatUsd(null), '—');
  assert.equal(formatUsd(95432.1), '$95,432.10');
});
