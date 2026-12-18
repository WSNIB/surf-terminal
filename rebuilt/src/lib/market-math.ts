import type { PricePoint, TimeframeKey } from './market-types.ts';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/**
 * Valid UTC Unix millisecond bounds: from 2000-01-01T00:00:00Z to 2286-11-20.
 * Guards against accidentally treating Unix seconds as milliseconds.
 */
const MIN_VALID_UNIX_MS = 946_684_800_000;
const MAX_VALID_UNIX_MS = 9_999_999_999_999;

/**
 * Tolerance band when locating the 24h reference sample (±1 hour around 24h).
 * Ensures 24h deltas reflect genuine ~24h-ago observations and degrade to
 * unavailable (null) when samples are sparse or missing.
 */
const TOLERANCE_24H_MS = HOUR_MS;
const MIN_24H_LOOKBACK_MS = DAY_MS - TOLERANCE_24H_MS;
const MAX_24H_LOOKBACK_MS = DAY_MS + TOLERANCE_24H_MS;

export const TIMEFRAME_WINDOW_MS: Record<TimeframeKey, number> = {
  '24H': DAY_MS,
  '7D': 7 * DAY_MS,
  '30D': 30 * DAY_MS,
};

export interface SanitizeResult {
  points: PricePoint[];
  dropped: number;
}

export function sanitizePricePoints(raw: unknown): SanitizeResult {
  if (!Array.isArray(raw)) {
    return { points: [], dropped: 0 };
  }

  const valid: PricePoint[] = [];
  let dropped = 0;

  for (const item of raw) {
    if (item === null || typeof item !== 'object') {
      dropped += 1;
      continue;
    }

    const candidate = item as { time?: unknown; price?: unknown };
    const time = candidate.time;
    const price = candidate.price;

    if (
      typeof time !== 'number' ||
      !Number.isFinite(time) ||
      time < MIN_VALID_UNIX_MS ||
      time > MAX_VALID_UNIX_MS ||
      typeof price !== 'number' ||
      !Number.isFinite(price) ||
      price <= 0
    ) {
      dropped += 1;
      continue;
    }

    valid.push({ time: Math.trunc(time), price });
  }

  if (valid.length <= 1) {
    return { points: valid, dropped };
  }

  // Sort ascending by UTC timestamp, preserving last occurrence for duplicates.
  const indexed = valid.map((point, index) => ({ point, index }));
  indexed.sort((a, b) => a.point.time - b.point.time || a.index - b.index);

  const deduped: PricePoint[] = [];
  for (const entry of indexed) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.time === entry.point.time) {
      deduped[deduped.length - 1] = entry.point;
    } else {
      deduped.push(entry.point);
    }
  }

  return { points: deduped, dropped };
}

export interface Change24hResult {
  changeAbs: number;
  changePct: number;
  referenceTime: number;
}

export function compute24hChange(points: readonly PricePoint[]): Change24hResult | null {
  if (points.length < 2) {
    return null;
  }

  const latest = points[points.length - 1];
  if (!latest) {
    return null;
  }

  const targetTime = latest.time - DAY_MS;
  const earliestAllowed = latest.time - MAX_24H_LOOKBACK_MS;
  const latestAllowed = latest.time - MIN_24H_LOOKBACK_MS;

  let best: PricePoint | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let i = points.length - 2; i >= 0; i -= 1) {
    const candidate = points[i];
    if (!candidate) {
      continue;
    }
    if (candidate.time < earliestAllowed) {
      break;
    }
    if (candidate.time > latestAllowed) {
      continue;
    }

    const distance = Math.abs(candidate.time - targetTime);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }

  if (!best || best.price <= 0) {
    return null;
  }

  const changeAbs = latest.price - best.price;
  const changePct = (changeAbs / best.price) * 100;

  return {
    changeAbs,
    changePct,
    referenceTime: best.time,
  };
}

export interface TimeframeSlice {
  points: PricePoint[];
  hasEnoughSamples: boolean;
  granularityNote: string | null;
}

export function sliceTimeframe(
  points: readonly PricePoint[],
  timeframe: TimeframeKey,
): TimeframeSlice {
  if (points.length === 0) {
    return {
      points: [],
      hasEnoughSamples: false,
      granularityNote: 'No market samples available for this asset.',
    };
  }

  if (timeframe === '30D') {
    const copy = points.slice();
    return {
      points: copy,
      hasEnoughSamples: copy.length >= 2,
      granularityNote:
        copy.length < 2 ? 'Only a single sample is available in the 30-day window.' : null,
    };
  }

  const latest = points[points.length - 1];
  if (!latest) {
    return { points: [], hasEnoughSamples: false, granularityNote: null };
  }

  const cutoff = latest.time - TIMEFRAME_WINDOW_MS[timeframe];
  const sliced = points.filter((point) => point.time >= cutoff);

  if (sliced.length < 2) {
    return {
      points: sliced,
      hasEnoughSamples: false,
      granularityNote:
        timeframe === '24H'
          ? 'Fewer than two samples in the last 24 hours. The feed may be daily or sparse — switch to 7D or 30D.'
          : 'Fewer than two samples in the last 7 days. Switch to 30D to inspect available history.',
    };
  }

  return {
    points: sliced,
    hasEnoughSamples: true,
    granularityNote: null,
  };
}

export interface PeriodStats {
  open: number | null;
  openTime: number | null;
  close: number | null;
  closeTime: number | null;
  high: number | null;
  highTime: number | null;
  low: number | null;
  lowTime: number | null;
  changeAbs: number | null;
  changePct: number | null;
  sampleCount: number;
  spanMs: number;
}

export function computePeriodStats(points: readonly PricePoint[]): PeriodStats {
  const first = points[0];
  const last = points[points.length - 1];

  if (!first || !last) {
    return {
      open: null,
      openTime: null,
      close: null,
      closeTime: null,
      high: null,
      highTime: null,
      low: null,
      lowTime: null,
      changeAbs: null,
      changePct: null,
      sampleCount: 0,
      spanMs: 0,
    };
  }

  let high = first.price;
  let highTime = first.time;
  let low = first.price;
  let lowTime = first.time;

  for (let i = 1; i < points.length; i += 1) {
    const point = points[i];
    if (!point) {
      continue;
    }
    if (point.price > high) {
      high = point.price;
      highTime = point.time;
    }
    if (point.price < low) {
      low = point.price;
      lowTime = point.time;
    }
  }

  const hasDelta = points.length >= 2 && first.price > 0;
  const changeAbs = hasDelta ? last.price - first.price : null;
  const changePct = hasDelta ? ((last.price - first.price) / first.price) * 100 : null;

  return {
    open: first.price,
    openTime: first.time,
    close: last.price,
    closeTime: last.time,
    high,
    highTime,
    low,
    lowTime,
    changeAbs,
    changePct,
    sampleCount: points.length,
    spanMs: Math.max(0, last.time - first.time),
  };
}

export interface ChartPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ChartCoordinate {
  x: number;
  y: number;
  point: PricePoint;
}

export interface ChartGeometry {
  coords: ChartCoordinate[];
  linePath: string;
  areaPath: string;
  minTime: number;
  maxTime: number;
  minY: number;
  maxY: number;
  yTicks: Array<{ value: number; y: number }>;
  xTicks: Array<{ time: number; x: number }>;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
}

/** Most intervals between x-axis labels (5 labels) on a wide chart. */
const MAX_X_TICK_INTERVALS = 4;
/**
 * Minimum distance between x-axis labels in SVG units. The widest label,
 * "14:00 UTC" in the 11px mono axis font, is about 60 units wide.
 */
const MIN_X_TICK_SPACING_PX = 90;

export function computeChartGeometry(
  points: readonly PricePoint[],
  width: number,
  height: number,
  padding: ChartPadding,
): ChartGeometry | null {
  if (points.length === 0 || width <= padding.left + padding.right || height <= padding.top + padding.bottom) {
    return null;
  }

  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) {
    return null;
  }

  const plotLeft = padding.left;
  const plotRight = width - padding.right;
  const plotTop = padding.top;
  const plotBottom = height - padding.bottom;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const minTime = first.time;
  const maxTime = last.time;
  const timeSpan = maxTime - minTime;

  let rawMin = first.price;
  let rawMax = first.price;
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i];
    if (!p) {
      continue;
    }
    if (p.price < rawMin) rawMin = p.price;
    if (p.price > rawMax) rawMax = p.price;
  }

  // Pad Y domain gracefully; handle flat-line series without division by zero.
  const rawSpread = rawMax - rawMin;
  const padAmount = rawSpread > 0 ? rawSpread * 0.1 : Math.max(rawMax * 0.01, 1);
  const minY = Math.max(0, rawMin - padAmount);
  const maxY = rawMax + padAmount;
  const ySpan = maxY - minY || 1;

  const coords: ChartCoordinate[] = points.map((point) => {
    const xRatio = timeSpan > 0 ? (point.time - minTime) / timeSpan : 0.5;
    const yRatio = (point.price - minY) / ySpan;
    return {
      x: plotLeft + xRatio * plotWidth,
      y: plotBottom - yRatio * plotHeight,
      point,
    };
  });

  let linePath = '';
  let areaPath = '';

  if (coords.length >= 2) {
    linePath = coords
      .map((coord, index) => `${index === 0 ? 'M' : 'L'}${coord.x.toFixed(2)},${coord.y.toFixed(2)}`)
      .join(' ');
    const startCoord = coords[0];
    const endCoord = coords[coords.length - 1];
    if (startCoord && endCoord) {
      areaPath = `${linePath} L${endCoord.x.toFixed(2)},${plotBottom.toFixed(2)} L${startCoord.x.toFixed(2)},${plotBottom.toFixed(2)} Z`;
    }
  }

  const yTickCount = 4;
  const yTicks: Array<{ value: number; y: number }> = [];
  for (let i = 0; i <= yTickCount; i += 1) {
    const ratio = i / yTickCount;
    const value = minY + ratio * ySpan;
    const y = plotBottom - ratio * plotHeight;
    yTicks.push({ value, y });
  }

  const xTicks: Array<{ time: number; x: number }> = [];
  if (timeSpan === 0) {
    xTicks.push({ time: minTime, x: plotLeft + plotWidth * 0.5 });
  } else {
    // Fewer date labels on narrow (phone) charts so neighbours never overlap.
    const xTickCount = Math.max(1, Math.min(MAX_X_TICK_INTERVALS, Math.floor(plotWidth / MIN_X_TICK_SPACING_PX)));
    for (let i = 0; i <= xTickCount; i += 1) {
      const ratio = i / xTickCount;
      const time = Math.round(minTime + ratio * timeSpan);
      const x = plotLeft + ratio * plotWidth;
      xTicks.push({ time, x });
    }
  }

  return {
    coords,
    linePath,
    areaPath,
    minTime,
    maxTime,
    minY,
    maxY,
    yTicks,
    xTicks,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
  };
}

export function findNearestPointIndex(points: readonly PricePoint[], targetTime: number): number {
  if (points.length === 0) {
    return -1;
  }
  if (points.length === 1) {
    return 0;
  }

  let lo = 0;
  let hi = points.length - 1;

  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const midPoint = points[mid];
    if (!midPoint) {
      break;
    }
    if (midPoint.time < targetTime) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  if (lo === 0) {
    return 0;
  }

  const curr = points[lo];
  const prev = points[lo - 1];
  if (!curr || !prev) {
    return lo;
  }

  return Math.abs(curr.time - targetTime) < Math.abs(prev.time - targetTime) ? lo : lo - 1;
}
