import 'server-only';
import type { LiqBand, LiqBandsModel, LiqTierRow } from '../terminal-types.ts';

/**
 * Surf does not expose per-position liquidation heatmaps.
 * Estimate remaining liquidation "fuel" bands and 15-tier upper/lower ladders
 * from live Surf OI × LSR split × standard perp leverage mix.
 */

const MM = 0.005;
const LEV_MIX: Record<number, number> = { 25: 0.1, 20: 0.25, 10: 0.35, 5: 0.2, 3: 0.1 };

// High-resolution leverage distribution used to project estimated OI onto 15 price tiers
const TIER_LEV_CLUSTERS: readonly { lev: number; weight: number; sigmaTiers: number }[] = [
  { lev: 100, weight: 0.03, sigmaTiers: 0.65 },
  { lev: 50, weight: 0.08, sigmaTiers: 0.75 },
  { lev: 33, weight: 0.11, sigmaTiers: 0.85 },
  { lev: 25, weight: 0.16, sigmaTiers: 0.7 },
  { lev: 20, weight: 0.34, sigmaTiers: 0.55 },
  { lev: 15, weight: 0.16, sigmaTiers: 0.85 },
  { lev: 12, weight: 0.12, sigmaTiers: 1.05 },
];

function liqPrice(mark: number, side: 'long' | 'short', lev: number): number {
  if (side === 'long') return mark * (1 - 1 / lev + MM);
  return mark * (1 + 1 / lev - MM);
}

/** Pick a clean human-readable price step so 15 tiers span ~7.5% from mark price. */
export function pickNiceStep(mark: number): number {
  const raw = (mark * 0.075) / 15; // 0.5% per tier
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const norm = raw / base;
  const nice = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 4 ? 2.5 : norm < 7.5 ? 5 : 10;
  return Number((nice * base).toPrecision(6));
}

function roundToStep(value: number, step: number): number {
  const decimals = step < 1 ? Math.min(6, Math.ceil(-Math.log10(step)) + 1) : 2;
  return Number(value.toFixed(decimals));
}

function build15Tiers(
  mark: number,
  side: 'long' | 'short',
  sideOiUsd: number,
  step: number,
): LiqTierRow[] {
  // Fraction of side OI estimated to sit within the near ~7.5% high-leverage zone
  const nearZoneOi = sideOiUsd * 0.38;
  const base =
    side === 'long'
      ? Math.floor(mark / step) * step === mark
        ? mark - step
        : Math.floor(mark / step) * step
      : Math.ceil(mark / step) * step === mark
        ? mark + step
        : Math.ceil(mark / step) * step;

  const prices: number[] = [];
  for (let i = 0; i < 15; i++) {
    const p = side === 'long' ? base - i * step : base + i * step;
    prices.push(roundToStep(Math.max(step * 0.1, p), step));
  }

  const rawWeights = new Array<number>(15).fill(0);
  for (const cluster of TIER_LEV_CLUSTERS) {
    const target = liqPrice(mark, side, cluster.lev);
    for (let i = 0; i < 15; i++) {
      const distInTiers = Math.abs(prices[i]! - target) / step;
      const kernel = Math.exp(-0.5 * Math.pow(distInTiers / cluster.sigmaTiers, 2));
      rawWeights[i] = rawWeights[i]! + cluster.weight * kernel;
    }
  }

  // Keep tier 1 very small when it sits right next to mark (<0.25% away)
  if (Math.abs((prices[0]! - mark) / mark) < 0.0025) {
    rawWeights[0] = rawWeights[0]! * 0.05;
  }

  const weightSum = rawWeights.reduce((a, b) => a + b, 0) || 1;
  const amounts = rawWeights.map((w) => Math.round((nearZoneOi * w) / weightSum));
  const maxAmt = Math.max(0, ...amounts);

  return prices.map((price, idx) => ({
    rank: idx + 1,
    tag: (side === 'short' ? '上' : '下') + (idx + 1),
    side,
    price,
    distancePct: ((price - mark) / mark) * 100,
    amountUsd: amounts[idx]!,
    isWall: maxAmt > 0 && amounts[idx]! === maxAmt,
  }));
}

export function buildLiqBands(input: {
  markPrice: number | null;
  oiUsd: number | null;
  lsr: number | null;
}): LiqBandsModel {
  const disclaimer =
    '强平带为估算模型：由多所 OI、多空比与杠杆分布推导，不是交易所逐仓强平热力图。Surf 无逐仓强平价热力图接口。';

  const mark = input.markPrice;
  const oi = input.oiUsd;
  const lsr = input.lsr;

  if (mark == null || !(mark > 0) || oi == null || !(oi > 0)) {
    return {
      kind: 'derived',
      disclaimer,
      markPrice: mark,
      totalOiUsd: oi,
      longOiUsd: null,
      shortOiUsd: null,
      lsr,
      step: null,
      bands: [],
      upper15: [],
      lower15: [],
      nearestLong: null,
      nearestShort: null,
    };
  }

  const ratio = lsr != null && lsr > 0 ? lsr : 1;
  const longShare = ratio / (1 + ratio);
  const shortShare = 1 - longShare;
  const longOi = oi * longShare;
  const shortOi = oi * shortShare;

  const bands: LiqBand[] = [];
  for (const [levStr, weight] of Object.entries(LEV_MIX)) {
    const leverage = Number(levStr);
    for (const side of ['long', 'short'] as const) {
      const fuel = (side === 'long' ? longOi : shortOi) * weight;
      const price = liqPrice(mark, side, leverage);
      const distancePct = ((price - mark) / mark) * 100;
      bands.push({
        side,
        leverage,
        price,
        distancePct,
        oiFuelUsd: fuel,
        label: (side === 'long' ? '多头 ' : '空头 ') + leverage + 'x',
      });
    }
  }

  bands.sort((a, b) => a.price - b.price);
  const below = bands.filter((b) => b.side === 'long' && b.price < mark);
  const above = bands.filter((b) => b.side === 'short' && b.price > mark);
  const nearestLong = below.length
    ? below.reduce((a, b) => (Math.abs(a.distancePct) < Math.abs(b.distancePct) ? a : b))
    : null;
  const nearestShort = above.length
    ? above.reduce((a, b) => (Math.abs(a.distancePct) < Math.abs(b.distancePct) ? a : b))
    : null;

  const step = pickNiceStep(mark);
  const upper15 = build15Tiers(mark, 'short', shortOi, step);
  const lower15 = build15Tiers(mark, 'long', longOi, step);

  return {
    kind: 'derived',
    disclaimer,
    markPrice: mark,
    totalOiUsd: oi,
    longOiUsd: longOi,
    shortOiUsd: shortOi,
    lsr,
    step,
    bands,
    upper15,
    lower15,
    nearestLong,
    nearestShort,
  };
}
