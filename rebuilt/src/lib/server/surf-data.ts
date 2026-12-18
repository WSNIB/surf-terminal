import 'server-only';

// Readers for Surf data API bodies ({ data, meta }). They accept unknown input
// and return null instead of guessing, so a missing upstream value is never
// shown as 0 or as an empty string.

/**
 * The part of the SDK client the template services use. surf-client.ts passes
 * the real client; tests pass a fake. Only fixed paths and parameters written in
 * each service reach it: no route forwards a caller-chosen path.
 */
export interface SurfDataGetter {
  get(path: string, params?: Record<string, string | number | boolean>): Promise<unknown>;
}

const MAX_TEXT_LENGTH = 2_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `data` of an envelope when it is an array (null data counts as empty); otherwise null. */
export function readDataArray(body: unknown): unknown[] | null {
  if (!isRecord(body) || !('data' in body)) return null;
  if (body.data === null) return [];
  return Array.isArray(body.data) ? body.data : null;
}

/** `data` of an envelope when it is an object; otherwise null. */
export function readDataObject(body: unknown): Record<string, unknown> | null {
  return isRecord(body) && isRecord(body.data) ? body.data : null;
}

export function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function positiveOrNull(value: unknown): number | null {
  const n = finiteOrNull(value);
  return n !== null && n > 0 ? n : null;
}

export function nonNegativeOrNull(value: unknown): number | null {
  const n = finiteOrNull(value);
  return n !== null && n >= 0 ? n : null;
}

/** Trimmed, non-empty, length-capped string; otherwise null. */
export function textOrNull(value: unknown, maxLength = MAX_TEXT_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
}

/** Non-empty strings of an array, at most `max` of them. */
export function textList(value: unknown, max: number, maxLength = MAX_TEXT_LENGTH): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = textOrNull(item, maxLength);
    if (text !== null) out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

/** Unix seconds (positive safe integer) to milliseconds; otherwise null. */
export function secondsToMs(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value * 1000 : null;
}
