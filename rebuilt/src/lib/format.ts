import type { TimeframeKey } from './market-types.ts';

const usdPreciseFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usdCompactAxisFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const usdSubDollarFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

export function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  if (Math.abs(value) < 1) {
    return usdSubDollarFormatter.format(value);
  }
  return usdPreciseFormatter.format(value);
}

export function formatAxisUsd(value: number): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  if (Math.abs(value) >= 1000) {
    return usdCompactAxisFormatter.format(value);
  }
  if (Math.abs(value) < 1) {
    return usdSubDollarFormatter.format(value);
  }
  return usdPreciseFormatter.format(value);
}

export function formatSignedUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${formatUsd(Math.abs(value))}`;
}

export function formatSignedPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${Math.abs(value).toFixed(2)}%`;
}

const utcDateShortFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: '2-digit',
  timeZone: 'UTC',
});

const utcTimeShortFormatter = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
});

const utcDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
});

export function formatAxisTimestamp(unixMs: number, timeframe: TimeframeKey): string {
  if (!Number.isFinite(unixMs)) {
    return '—';
  }
  const date = new Date(unixMs);
  if (timeframe === '24H') {
    return `${utcTimeShortFormatter.format(date)} UTC`;
  }
  return utcDateShortFormatter.format(date);
}

export function formatUtcTimestamp(unixMs: number | null): string {
  if (unixMs === null || !Number.isFinite(unixMs)) {
    return '—';
  }
  return `${utcDateTimeFormatter.format(new Date(unixMs))} UTC`;
}

export function formatLocalTimestamp(unixMs: number | null): string {
  if (unixMs === null || !Number.isFinite(unixMs)) {
    return '—';
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(unixMs));
}
