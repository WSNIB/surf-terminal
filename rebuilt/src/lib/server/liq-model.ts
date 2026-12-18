import 'server-only';
import type { LiqBand, LiqBandsModel } from '../terminal-types.ts';

/**
 * Surf does not expose per-position liquidation heatmaps.
 * Estimate remaining liquidation "fuel" bands from OI × LSR split × leverage mix.
 */

const MM = 0.005;
const LEV_MIX: Record<number, number> = { 25: 0.1, 20: 0.25, 10: 0.35, 5: 0.2, 3: 0.1 };

function liqPrice(mark: number, side: 'long' | 'short', lev: number): number {
  if (side === 'long') return mark * (1 - 1 / lev + MM);
  return mark * (1 + 1 / lev - MM);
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
      bands: [],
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

  return {
    kind: 'derived',
    disclaimer,
    markPrice: mark,
    totalOiUsd: oi,
    longOiUsd: longOi,
    shortOiUsd: shortOi,
    lsr,
    bands,
    nearestLong,
    nearestShort,
  };
}
