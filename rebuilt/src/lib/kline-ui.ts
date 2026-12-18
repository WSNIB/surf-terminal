import type { SafeApiError } from './api-types.ts';
import type { Candle, KlineInterval } from './klines-types.ts';
import { formatSignedPercent } from './ui/format.ts';

/** Phone charts draw at most this many recent candles so bodies stay legible. */
export const MOBILE_CANDLE_LIMIT = 60;

const quotePrecise = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const quoteSubUnit = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

const quoteAxisCompact = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const volumeCompact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 2,
});

const volumePrecise = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatQuotePrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (Math.abs(value) < 1) return quoteSubUnit.format(value);
  return quotePrecise.format(value);
}

export function formatQuoteAxis(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1000) return quoteAxisCompact.format(value);
  return formatQuotePrice(value);
}

export function formatBaseVolume(value: number | null, symbol: string): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const formatted =
    Math.abs(value) >= 1000 ? volumeCompact.format(value) : volumePrecise.format(value);
  return `${formatted} ${symbol}`;
}

/**
 * The query string for the /api/klines request a render should make, or null
 * for none. Candles load only after the user opens the candlestick view, so a
 * page load spends nothing on them; a manual refresh adds refresh=1.
 */
export function plannedKlineQuery(options: {
  opened: boolean;
  symbol: string;
  interval: KlineInterval;
  manualRefresh: boolean;
}): string | null {
  if (!options.opened) return null;
  const params = new URLSearchParams({ symbol: options.symbol, interval: options.interval });
  if (options.manualRefresh) params.set('refresh', '1');
  return params.toString();
}

export function isSafeApiError(value: unknown): value is SafeApiError {
  if (value === null || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.code === 'string' &&
    typeof c.status === 'number' &&
    typeof c.title === 'string' &&
    typeof c.message === 'string' &&
    typeof c.hint === 'string' &&
    typeof c.retryable === 'boolean'
  );
}

export function createKlineNetworkError(): SafeApiError {
  return {
    code: 'UPSTREAM_UNAVAILABLE',
    status: 503,
    title: 'Local klines endpoint unreachable',
    message: 'Could not reach GET /api/klines on this loopback instance.',
    hint: 'Verify the local Next.js server is running on 127.0.0.1 and click Try again.',
    retryable: true,
    autoRetry: false,
  };
}

export function createKlineHttpError(status: number): SafeApiError {
  const code =
    status === 400
      ? 'BAD_REQUEST'
      : status === 401
        ? 'UNAUTHORIZED'
        : status === 402
          ? 'QUOTA_EXCEEDED'
          : status === 403
            ? 'FORBIDDEN'
            : status === 429
              ? 'RATE_LIMITED'
              : 'UPSTREAM_UNAVAILABLE';
  return {
    code,
    status,
    title: `Klines request failed (HTTP ${status})`,
    message: 'The local /api/klines route returned an unexpected error.',
    hint: 'Retry manually once the issue is resolved.',
    retryable: status === 429 || status >= 500,
    autoRetry: false,
  };
}

/**
 * Slices candles for rendering: desktop draws the full series, phones draw
 * only the most recent `limit` bars (default 60) so wicks and bodies remain legible.
 */
export function selectVisibleCandles(
  candles: readonly Candle[],
  compact: boolean,
  limit = MOBILE_CANDLE_LIMIT,
): readonly Candle[] {
  if (!compact || limit <= 0 || candles.length <= limit) return candles;
  return candles.slice(-limit);
}

/**
 * Y-axis domain covering every candle's wick (low..high) with 8% vertical padding.
 * Undefined for an empty series.
 */
export function candlePriceDomain(candles: readonly Candle[]): [number, number] | undefined {
  if (candles.length === 0) return undefined;
  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;
  for (const c of candles) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
  }
  if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh)) return undefined;
  const spread = maxHigh - minLow;
  const pad = spread > 0 ? spread * 0.08 : Math.max(Math.abs(maxHigh) * 0.01, 1);
  return [Math.max(0, minLow - pad), maxHigh + pad];
}

export interface CandleSummary {
  open: number;
  openTime: number;
  close: number;
  closeTime: number;
  high: number;
  highTime: number;
  low: number;
  lowTime: number;
  volumeBase: number;
  changeAbs: number | null;
  changePct: number | null;
}

/** Open of the first bar, close of the last, total base volume, and wick high/low bars. */
export function summarizeCandles(candles: readonly Candle[]): CandleSummary | null {
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last) return null;

  let high = first.high;
  let highTime = first.openTime;
  let low = first.low;
  let lowTime = first.openTime;
  let volumeBase = first.volumeBase;

  for (let i = 1; i < candles.length; i += 1) {
    const c = candles[i];
    if (!c) continue;
    volumeBase += c.volumeBase;
    if (c.high > high) {
      high = c.high;
      highTime = c.openTime;
    }
    if (c.low < low) {
      low = c.low;
      lowTime = c.openTime;
    }
  }

  const hasDelta = first.open > 0;
  const changeAbs = hasDelta ? last.close - first.open : null;
  const changePct = hasDelta ? ((last.close - first.open) / first.open) * 100 : null;

  return {
    open: first.open,
    openTime: first.openTime,
    close: last.close,
    closeTime: last.openTime,
    high,
    highTime,
    low,
    lowTime,
    volumeBase,
    changeAbs,
    changePct,
  };
}

/** What a hovered candle means for the tooltip: period extreme, or its close-vs-open move. */
export function describeCandle(candle: Candle, summary: CandleSummary): string {
  if (candle.openTime === summary.highTime) return 'Window high';
  if (candle.openTime === summary.lowTime) return 'Window low';
  if (candle.openTime === summary.openTime) return 'Window open';
  if (candle.open <= 0) return 'Bar close';
  const pct = ((candle.close - candle.open) / candle.open) * 100;
  return `${formatSignedPercent(pct)} on this bar`;
}

/** Footer line inside the candle tooltip: base volume plus what this bar means. */
export function formatCandleTooltipMeta(
  candle: Candle,
  summary: CandleSummary | null,
  symbol: string,
): string {
  const vol = `Vol ${formatBaseVolume(candle.volumeBase, symbol)}`;
  if (!summary) return vol;

  const note = describeCandle(candle, summary);
  const isSpecialBar =
    candle.openTime === summary.highTime ||
    candle.openTime === summary.lowTime ||
    candle.openTime === summary.openTime;
  if (!isSpecialBar || candle.open <= 0) {
    return `${vol} · ${note}`;
  }
  const pct = ((candle.close - candle.open) / candle.open) * 100;
  return `${vol} · ${note} (${formatSignedPercent(pct)})`;
}
