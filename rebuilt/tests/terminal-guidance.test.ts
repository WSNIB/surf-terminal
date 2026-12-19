import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEntryGuidance, buildLayers } from '../src/lib/server/analysis.ts';
import { buildLiqBands, pickNiceStep } from '../src/lib/server/liq-model.ts';

test('pickNiceStep picks clean human steps around ~0.5% per tier', () => {
  assert.equal(pickNiceStep(91.5), 0.5);
  assert.equal(pickNiceStep(95000), 500);
  assert.equal(pickNiceStep(3200), 20);
});

test('buildLiqBands produces 15 upper short tiers and 15 lower long tiers with walls', () => {
  const model = buildLiqBands({ markPrice: 91.2, oiUsd: 50_000_000, lsr: 1.1 });
  assert.equal(model.upper15.length, 15);
  assert.equal(model.lower15.length, 15);
  assert.equal(model.upper15[0]?.tag, '上1');
  assert.equal(model.upper15[14]?.tag, '上15');
  assert.equal(model.lower15[0]?.tag, '下1');
  assert.equal(model.lower15[14]?.tag, '下15');

  // Upper strictly ascending above mark, lower strictly descending below mark
  for (let i = 0; i < 15; i++) {
    assert.ok(model.upper15[i]!.price > 91.2);
    assert.ok(model.lower15[i]!.price < 91.2);
    if (i > 0) {
      assert.ok(model.upper15[i]!.price > model.upper15[i - 1]!.price);
      assert.ok(model.lower15[i]!.price < model.lower15[i - 1]!.price);
    }
  }

  assert.equal(model.upper15.filter((r) => r.isWall).length, 1);
  assert.equal(model.lower15.filter((r) => r.isWall).length, 1);
});

test('buildLiqBands returns empty 15-tier arrays when price or OI is missing', () => {
  const model = buildLiqBands({ markPrice: null, oiUsd: 1_000_000, lsr: 1 });
  assert.equal(model.upper15.length, 0);
  assert.equal(model.lower15.length, 0);
});

test('buildEntryGuidance produces structured LONG guidance on bullish Surf confluence', () => {
  const bands = buildLiqBands({ markPrice: 100000, oiUsd: 2_000_000_000, lsr: 0.78 });
  const layers = buildLayers({
    price: 100000,
    change24hPct: 3.2,
    fundingRate: -0.0003,
    lsr: 0.78,
    oiUsd: 2_000_000_000,
    fearGreed: 26,
    longLiq24h: 10_000_000,
    shortLiq24h: 45_000_000,
    nearestLongDistPct: bands.nearestLong?.distancePct ?? null,
    nearestShortDistPct: bands.nearestShort?.distancePct ?? null,
  });

  const g = buildEntryGuidance({
    symbol: 'BTC',
    kind: 'perp',
    price: 100000,
    change24hPct: 3.2,
    fundingRate: -0.0003,
    lsr: 0.78,
    oiUsd: 2_000_000_000,
    fearGreed: 26,
    layers,
    bands,
  });

  assert.equal(g.direction, 'long');
  assert.equal(g.isEquityMode, false);
  assert.ok(g.entryLow != null && g.entryHigh != null && g.entryLow < g.entryHigh);
  assert.ok(g.stopLoss != null && g.entryIdeal != null && g.stopLoss < g.entryIdeal);
  assert.ok(g.takeProfit1 != null && g.takeProfit1 > g.entryIdeal);
  assert.ok(g.takeProfit2 != null && g.takeProfit2 > g.takeProfit1);
  assert.ok(g.riskReward1 != null && g.riskReward1 > 1);
  assert.ok(g.suggestedLeverage >= 2 && g.suggestedLeverage <= 5);
  assert.ok(g.suggestedMarginPct > 0);
});

test('buildEntryGuidance handles stock/xStock mode with 1x leverage and equity disclaimer', () => {
  const bands = buildLiqBands({ markPrice: 240, oiUsd: null, lsr: null });
  const layers = buildLayers({
    price: 240,
    change24hPct: 4.5,
    fundingRate: null,
    lsr: null,
    oiUsd: null,
    fearGreed: 55,
    longLiq24h: null,
    shortLiq24h: null,
    nearestLongDistPct: null,
    nearestShortDistPct: null,
  });

  const g = buildEntryGuidance({
    symbol: 'AAPL',
    kind: 'stock',
    price: 240,
    change24hPct: 4.5,
    fundingRate: null,
    lsr: null,
    oiUsd: null,
    fearGreed: 55,
    layers,
    bands,
  });

  assert.equal(g.isEquityMode, true);
  assert.equal(g.suggestedLeverage, 1);
  assert.ok(g.disclaimer.includes('美股'));
});
