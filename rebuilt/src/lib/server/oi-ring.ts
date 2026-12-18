import 'server-only';

export interface OiSample {
  symbol: string;
  ts: number; // unix seconds
  oiUsd: number | null;
  lsr: number | null;
  price: number | null;
  funding: number | null;
  longUsd: number | null;
  shortUsd: number | null;
}

const MAX_PER_SYMBOL = 240; // ~4h at 1/min if polled that fast
const store = new Map<string, OiSample[]>();

export function pushOiSample(sample: OiSample): void {
  const key = sample.symbol.toUpperCase();
  const arr = store.get(key) ?? [];
  const last = arr[arr.length - 1];
  // Dedup same-second writes
  if (last && last.ts === sample.ts) {
    arr[arr.length - 1] = sample;
  } else {
    arr.push(sample);
  }
  while (arr.length > MAX_PER_SYMBOL) arr.shift();
  store.set(key, arr);
}

export function getOiSamples(symbol: string, limit = 120): OiSample[] {
  const arr = store.get(symbol.toUpperCase()) ?? [];
  if (arr.length <= limit) return arr.slice();
  return arr.slice(arr.length - limit);
}

export function clearOiSamples(symbol?: string): void {
  if (symbol) store.delete(symbol.toUpperCase());
  else store.clear();
}
