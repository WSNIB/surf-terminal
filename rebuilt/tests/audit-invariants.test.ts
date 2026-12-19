import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEntryGuidance, buildLayers, buildProfiles } from '../src/lib/server/analysis.ts';
import { buildLiqBands } from '../src/lib/server/liq-model.ts';
import { DEFAULT_CACHE_TTL_MS, DEFAULT_MIN_REFRESH_INTERVAL_MS } from '../src/lib/server/api-loader.ts';
import {
  DEFAULT_CACHE_TTL_MS as MARKET_TTL,
  DEFAULT_MIN_REFRESH_INTERVAL_MS as MARKET_COOLDOWN,
} from '../src/lib/server/market-service.ts';

const baseLayerInput = {
  price: 100,
  change24hPct: 0,
  fundingRate: 0,
  lsr: 1,
  oiUsd: 1_000_000,
  fearGreed: 50,
  longLiq24h: 1,
  shortLiq24h: 1,
};

test('liq magnet is neutral when nearest long/short bands are symmetric (float noise)', () => {
  const bands = buildLiqBands({ markPrice: 45207.99838408051, oiUsd: 1e10, lsr: 2.7 });
  const layers = buildLayers({
    ...baseLayerInput,
    nearestLongDistPct: bands.nearestLong!.distancePct,
    nearestShortDistPct: bands.nearestShort!.distancePct,
  });
  assert.equal(layers.find((l) => l.key === 'liq_magnet')!.bias, 'neutral');
});

test('liq magnet still votes when one side is clearly closer', () => {
  const a = buildLayers({ ...baseLayerInput, nearestLongDistPct: -1.0, nearestShortDistPct: 3.5 });
  assert.equal(a.find((l) => l.key === 'liq_magnet')!.bias, 'short');
  const b = buildLayers({ ...baseLayerInput, nearestLongDistPct: -3.5, nearestShortDistPct: 1.0 });
  assert.equal(b.find((l) => l.key === 'liq_magnet')!.bias, 'long');
});

function guide(kind: 'perp' | 'stock', price: number, change: number, lsr: number, trend: number) {
  const bands = buildLiqBands({ markPrice: price, oiUsd: 1e9, lsr });
  const layers = buildLayers({
    ...baseLayerInput,
    price,
    change24hPct: trend,
    lsr,
    nearestLongDistPct: bands.nearestLong?.distancePct ?? null,
    nearestShortDistPct: bands.nearestShort?.distancePct ?? null,
  });
  return buildEntryGuidance({
    symbol: 'X', kind, price, change24hPct: change, fundingRate: 0, lsr, oiUsd: 1e9, fearGreed: 50, layers, bands,
  });
}

test('guidance invariants hold for long and short across prices', () => {
  let sawLong = false;
  let sawShort = false;
  for (const price of [0.52, 56.1, 1488.9, 45207.9]) {
    for (const kind of ['perp', 'stock'] as const) {
      for (const [lsr, trend] of [[0.5, 6], [3.5, -6], [1, 0]] as const) {
        const g = guide(kind, price, trend, lsr, trend);
        const nums = [g.entryLow, g.entryHigh, g.entryIdeal, g.stopLoss, g.takeProfit1, g.takeProfit2, g.riskReward1, g.riskReward2];
        for (const n of nums) if (n != null) assert.ok(Number.isFinite(n), 'finite');
        if (g.direction === 'long') {
          sawLong = true;
          assert.ok(g.stopLoss! < g.entryLow! && g.entryLow! <= g.entryHigh! && g.entryHigh! < g.takeProfit1! && g.takeProfit1! < g.takeProfit2!);
          const risk = g.entryIdeal! - g.stopLoss!;
          assert.ok(Math.abs(g.riskReward1! - (g.takeProfit1! - g.entryIdeal!) / risk) < 0.011);
          assert.ok(Math.abs(g.riskReward2! - (g.takeProfit2! - g.entryIdeal!) / risk) < 0.011);
        } else if (g.direction === 'short') {
          sawShort = true;
          assert.ok(g.stopLoss! > g.entryHigh! && g.entryHigh! >= g.entryLow! && g.entryLow! > g.takeProfit1! && g.takeProfit1! > g.takeProfit2!);
          const risk = g.stopLoss! - g.entryIdeal!;
          assert.ok(Math.abs(g.riskReward1! - (g.entryIdeal! - g.takeProfit1!) / risk) < 0.011);
          assert.ok(Math.abs(g.riskReward2! - (g.entryIdeal! - g.takeProfit2!) / risk) < 0.011);
        } else {
          assert.equal(g.suggestedMarginPct, 0);
          assert.equal(g.entryLow, null);
        }
        if (kind === 'stock') assert.equal(g.suggestedLeverage, 1);
      }
    }
  }
  assert.ok(sawLong && sawShort, 'covered both directions');
});

test('order-plan profiles lock leverage to 1x in stock/xstock mode', () => {
  const layers = buildLayers({ ...baseLayerInput, nearestLongDistPct: null, nearestShortDistPct: null });
  for (const kind of ['stock', 'xstock'] as const) {
    for (const p of buildProfiles({ price: 100, layers, kind })) assert.equal(p.leverage, '1x');
  }
  const perp = buildProfiles({ price: 100, layers, kind: 'perp' }).map((p) => p.leverage);
  assert.deepEqual(perp, ['3x', '5x', '10x']);
});

test('15-tier ladders stay strictly ordered and non-negative for small and large prices', () => {
  for (const mark of [0.08, 0.52, 56.12, 1488.9, 45208]) {
    const m = buildLiqBands({ markPrice: mark, oiUsd: 5e8, lsr: 1.8 });
    assert.equal(m.upper15.length, 15);
    assert.equal(m.lower15.length, 15);
    for (let i = 0; i < 15; i++) {
      const u = m.upper15[i]!;
      const l = m.lower15[i]!;
      assert.ok(u.price > mark, 'upper above mark');
      assert.ok(l.price < mark, 'lower below mark');
      if (i) {
        assert.ok(u.price > m.upper15[i - 1]!.price);
        assert.ok(l.price < m.lower15[i - 1]!.price);
      }
      for (const r of [u, l]) {
        assert.ok(Number.isFinite(r.amountUsd) && r.amountUsd >= 0);
        assert.ok(Number.isFinite(r.price));
      }
    }
  }
});

test('live cache defaults are 15 s TTL and 3 s force-refresh cooldown', () => {
  assert.equal(DEFAULT_CACHE_TTL_MS, 15_000);
  assert.equal(DEFAULT_MIN_REFRESH_INTERVAL_MS, 3_000);
  assert.equal(MARKET_TTL, 15_000);
  assert.equal(MARKET_COOLDOWN, 3_000);
});
