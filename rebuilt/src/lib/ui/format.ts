// Number and time formatting for the UI. Pure functions, no React.
// Every time is shown in UTC and says so. Missing or non-finite values are "—".

import type { AuthBillingHint } from '../api-types.ts';

export const MISSING = '—';
/** U+2212: a real minus sign lines up with "+" in tabular figures. */
export const MINUS = '−';

const SUBSCRIPT_DIGITS = '₀₁₂₃₄₅₆₇₈₉';

// Intl.NumberFormat is slow to build; keep one per option set.
const formatters = new Map<string, Intl.NumberFormat>();
function numberFormat(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(options);
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', options);
    formatters.set(key, formatter);
  }
  return formatter;
}

const fixed = (digits: number) => numberFormat({ minimumFractionDigits: digits, maximumFractionDigits: digits });

const ok = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * The sign for a value whose magnitude prints as `shown`. A value that rounds
 * to zero ("0.00") gets no sign at all: never "−0.00" or "+0.00%".
 */
function signFor(value: number, shown: string, plus = false): string {
  if (!/[1-9]/.test(shown)) return '';
  if (value < 0) return MINUS;
  return plus && value > 0 ? '+' : '';
}

/** 46829.78 → "46,829.78"; −1234.5 → "−1,234.50". */
export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (!ok(value)) return MISSING;
  const shown = fixed(digits).format(Math.abs(value));
  return `${signFor(value, shown)}${shown}`;
}

/** 46829.78 → "$46,829.78"; −5 → "−$5.00"; −0.001 → "$0.00". */
export function formatUsd(value: number | null | undefined, digits = 2): string {
  if (!ok(value)) return MISSING;
  const shown = fixed(digits).format(Math.abs(value));
  return `${signFor(value, shown)}$${shown}`;
}

/**
 * A price that may be tiny. From $1: two decimals; $0.01 to $1: four
 * decimals ($0.0827). Below that it keeps four significant digits; with four
 * or more zeros after the decimal point the zeros are counted in a subscript:
 * 0.000001547 → "$0.0₅1547".
 */
export function formatPrice(value: number | null | undefined): string {
  if (!ok(value) || value < 0) return MISSING;
  if (value === 0 || value >= 1) return formatUsd(value);
  if (value >= 0.01) return formatUsd(value, 4);
  const [mantissa = '', exponent = '0'] = value.toExponential(3).split('e');
  const digits = mantissa.replace('.', '').replace(/0+$/, '');
  const zeros = -Number(exponent) - 1;
  if (zeros < 4) return `$0.${'0'.repeat(zeros)}${digits}`;
  const count = [...String(zeros)].map((d) => SUBSCRIPT_DIGITS[Number(d)]).join('');
  return `$0.0${count}${digits}`;
}

/** From here formatCompact writes scientific notation; "1000.00T" is the last abbreviation. */
const SCIENTIFIC_FROM = 1e15;

const UNITS: ReadonlyArray<readonly [number, string]> = [
  [1e6, 'M'],
  [1e9, 'B'],
  [1e12, 'T'],
];

/**
 * An amount such as a token balance (same rules as the portfolio template's
 * balances, with two decimals on abbreviations as in the design):
 * - from one million: 170.05M, 30.00B, 1.00T (999,999,999 → "1.00B", never "1000.00M")
 * - from 1e15 (a thousand trillion, e.g. meme-token supplies): scientific, 2.87e34
 * - 1,000 to 1M: up to 2 decimals (700,008.53); 1 to 1,000: up to 4 (12.3456)
 * - below 1: 4 significant digits, so dust never prints as 0 (0.00000001235)
 */
export function formatCompact(value: number | null | undefined): string {
  if (!ok(value)) return MISSING;
  const abs = Math.abs(value);
  let shown: string;
  if (abs === 0) {
    shown = '0';
  } else if (abs >= SCIENTIFIC_FROM) {
    shown = abs.toExponential(2).replace('e+', 'e');
  } else if (abs < 1) {
    shown = numberFormat({ maximumSignificantDigits: 4 }).format(abs);
  } else if (abs < 1000) {
    shown = numberFormat({ maximumFractionDigits: 4 }).format(abs);
  } else {
    shown = numberFormat({ maximumFractionDigits: 2 }).format(abs);
    // Abbreviate from 1M, moving up a unit when rounding reaches 1000 of the current one.
    if (Number(abs.toFixed(2)) >= 1e6) {
      for (const [index, [size, suffix]] of UNITS.entries()) {
        const scaled = (abs / size).toFixed(2);
        if (Number(scaled) < 1000 || index === UNITS.length - 1) {
          shown = `${scaled}${suffix}`;
          break;
        }
      }
    }
  }
  return `${signFor(value, shown)}${shown}`;
}

/** Axis labels: whole dollars from 1,000 up, compact from 1M up. */
export function formatAxisUsd(value: number): string {
  if (!ok(value)) return MISSING;
  const abs = Math.abs(value);
  if (abs >= 1e6) {
    const shown = formatCompact(abs);
    return `${signFor(value, shown)}$${shown}`;
  }
  if (abs >= 1000) return formatUsd(value, 0);
  if (value < 0 || abs >= 1) return formatUsd(value);
  // Ticks are round numbers: $0.50, $0.0825, not $0.5000.
  if (abs >= 0.01) return `$${numberFormat({ minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(value)}`;
  return formatPrice(value);
}

/** +1.23% / −1.77%; a value that rounds to zero is "0.00%". */
export function formatSignedPercent(value: number | null | undefined, digits = 2): string {
  if (!ok(value)) return MISSING;
  const shown = Math.abs(value).toFixed(digits);
  return `${signFor(value, shown, true)}${shown}%`;
}

/** +1,234.56 / −844.13: a change in a unit the label already names. */
export function formatSignedNumber(value: number | null | undefined, digits = 2): string {
  if (!ok(value)) return MISSING;
  const shown = fixed(digits).format(Math.abs(value));
  return `${signFor(value, shown, true)}${shown}`;
}

/** +$1,234.56 / −$844.13. */
export function formatSignedUsd(value: number | null | undefined, digits = 2): string {
  if (!ok(value)) return MISSING;
  const shown = fixed(digits).format(Math.abs(value));
  return `${signFor(value, shown, true)}$${shown}`;
}

/** "up" | "down" | "flat", for the ui-up / ui-down classes. Null when unknown. */
export function toneOf(value: number | null | undefined): 'up' | 'down' | 'flat' | null {
  if (!ok(value)) return null;
  return value > 0 ? 'up' : value < 0 ? 'down' : 'flat';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n: number) => String(n).padStart(2, '0');

/** "Dec 14" (UTC). */
export function formatUtcDay(unixMs: number | null | undefined): string {
  if (!ok(unixMs)) return MISSING;
  const d = new Date(unixMs);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** "10:36" (UTC, 24-hour). Add " UTC" yourself where the label stands alone. */
export function formatUtcClock(unixMs: number | null | undefined): string {
  if (!ok(unixMs)) return MISSING;
  const d = new Date(unixMs);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** "Dec 14 10:36 UTC". */
export function formatUtcDateTime(unixMs: number | null | undefined): string {
  if (!ok(unixMs)) return MISSING;
  return `${formatUtcDay(unixMs)} ${formatUtcClock(unixMs)} UTC`;
}

/** Who pays for the request, from the route's authModeHint. */
export function formatBilling(hint: AuthBillingHint | null | undefined): string {
  if (hint === 'anonymous') return 'Anonymous · free daily quota';
  if (hint === 'api-key') return 'Billed to your API key';
  return 'CLI key if saved, else free daily quota';
}
