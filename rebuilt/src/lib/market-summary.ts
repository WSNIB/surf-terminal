// Derived summaries and conclusion sentences for the market template.
// Pure functions, tested in tests/market-summary.test.ts. Nothing here invents
// a value: when the series cannot answer a question the result is null.

import type { PeriodStats } from './market-math.ts';
import type { AssetMarketSnapshot, PricePoint, TimeframeKey } from './market-types.ts';
import { conclusion, describeChange, describeRangePosition, rangePosition } from './ui/conclusion.ts';
import { formatSignedPercent } from './ui/format.ts';

/**
 * One-line summary under an asset's quote, e.g.
 * "Down 30.3% over 30 days, in the bottom fifth of its 30-day range."
 * Null when the snapshot failed, has fewer than two samples, lacks a positive
 * open or valid range (high30d <= low30d), or has non-finite prices.
 */
export function marketConclusion(
  snapshot: Pick<AssetMarketSnapshot, 'status' | 'points' | 'latestPrice' | 'high30d' | 'low30d'> | null,
  days = 30,
): string | null {
  if (!snapshot || snapshot.status !== 'ok' || snapshot.points.length < 2) return null;
  const open = snapshot.points[0]?.price;
  const latest = snapshot.latestPrice ?? snapshot.points[snapshot.points.length - 1]?.price;
  const low = snapshot.low30d;
  const high = snapshot.high30d;
  if (
    open === undefined ||
    latest === undefined ||
    low === null ||
    high === null ||
    !Number.isFinite(open) ||
    open <= 0 ||
    !Number.isFinite(latest)
  ) {
    return null;
  }

  const changePct = ((latest - open) / open) * 100;
  const position = rangePosition(latest, low, high);
  return conclusion([
    describeChange(changePct, `${days} days`),
    describeRangePosition(position, `${days}-day`),
  ]);
}

/** What a hovered sample means for the line chart tooltip. */
export function describeMarketSample(
  point: PricePoint,
  stats: PeriodStats,
  timeframe: TimeframeKey,
): string {
  if (stats.highTime !== null && point.time === stats.highTime) return `${timeframe} high`;
  if (stats.lowTime !== null && point.time === stats.lowTime) return `${timeframe} low`;
  if (stats.openTime !== null && point.time === stats.openTime) return `${timeframe} open`;
  if (stats.open === null || stats.open <= 0) return `${timeframe} sample`;
  const pct = ((point.price - stats.open) / stats.open) * 100;
  return `${formatSignedPercent(pct)} since the ${timeframe} open`;
}
