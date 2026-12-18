// Building blocks for the one-line conclusion each template shows next to its
// main number ("Down 30.3% over 30 days, in the bottom fifth of its 30-day range.").
//
// Rules: compute only from data the API returned; when any part cannot be
// computed the whole sentence is dropped (null), never shown half-done or as
// "N/A". Each template keeps its own sentence in a pure function with tests.

/** Where `value` sits between `low` (0) and `high` (1). Null when unknown or the range is empty. */
export function rangePosition(value: number, low: number, high: number): number | null {
  if (![value, low, high].every(Number.isFinite) || high <= low) return null;
  return Math.min(1, Math.max(0, (value - low) / (high - low)));
}

/**
 * Where a sub-range (e.g. the last 30 days of a 0–100 index) sits on the
 * scale low…high, as fractions 0–1: clamped to the scale, either order of the
 * ends. Null when the scale is empty or nothing of the sub-range is left to
 * draw: equal ends, or lying outside the scale (clamped to zero width).
 */
export function rangeSpan(
  spanLow: number,
  spanHigh: number,
  low: number,
  high: number,
): { start: number; end: number } | null {
  if (![spanLow, spanHigh, low, high].every(Number.isFinite) || high <= low) return null;
  const [a, b] = spanLow <= spanHigh ? [spanLow, spanHigh] : [spanHigh, spanLow];
  const at = (v: number) => Math.min(1, Math.max(0, (v - low) / (high - low)));
  const start = at(a);
  const end = at(b);
  return end > start ? { start, end } : null;
}

/**
 * "at its 30-day low", "in the bottom fifth of its 30-day range",
 * "62% of the way up its 30-day range", "in the top fifth of …", "at its 30-day high".
 * `range` names the window, e.g. "30-day".
 */
export function describeRangePosition(position: number | null, range: string): string | null {
  if (position === null || !Number.isFinite(position)) return null;
  if (position <= 0) return `at its ${range} low`;
  if (position >= 1) return `at its ${range} high`;
  if (position < 0.2) return `in the bottom fifth of its ${range} range`;
  if (position >= 0.8) return `in the top fifth of its ${range} range`;
  return `${Math.round(position * 100)}% of the way up its ${range} range`;
}

/** Percentage magnitude with one decimal, no sign: −30.333 → "30.3%". */
export function percentMagnitude(pct: number): string {
  return `${Math.abs(pct).toFixed(1)}%`;
}

/**
 * "up 4.2% over 30 days" / "down 30.3% over 30 days" / "flat over 30 days"
 * (a change that rounds to 0.0%). `window` is e.g. "30 days" or "24 hours".
 */
export function describeChange(pct: number | null, window: string): string | null {
  if (pct === null || !Number.isFinite(pct)) return null;
  if (Math.abs(pct) < 0.05) return `flat over ${window}`;
  return `${pct > 0 ? 'up' : 'down'} ${percentMagnitude(pct)} over ${window}`;
}

/**
 * Joins clauses into one sentence: first letter upper-cased, ending in a
 * full stop. Null if any clause is null, so a partial sentence never shows.
 */
export function conclusion(clauses: ReadonlyArray<string | null>, separator = ', '): string | null {
  if (clauses.length === 0 || clauses.some((c) => c === null || c === '')) return null;
  const text = (clauses as string[]).join(separator);
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
