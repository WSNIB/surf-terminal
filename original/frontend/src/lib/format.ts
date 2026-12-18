export function pickDp(v: number | null | undefined): number {
  if (v == null || !Number.isFinite(v)) return 2
  return Math.abs(v) >= 1000 ? 1 : 4
}

export function fmt(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  if (Math.abs(v) >= 1000) return v.toLocaleString(undefined, { maximumFractionDigits: 1 })
  return v.toFixed(4)
}

export function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return v.toFixed(pickDp(v))
}

export function fmtUsd(v: number | null | undefined, compact = true): string {
  if (v == null || !Number.isFinite(v)) return '—'
  if (compact && Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (compact && Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  if (compact && Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(1)}K`
  return `$${v.toFixed(2)}`
}

export function fmtPct(v: number | null | undefined, dp = 4): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return `${(v * 100).toFixed(dp)}%`
}

/** Pick a tailwind text-color class based on whether `v` crosses thresholds.
 *  `invert=true` flips: high value → emerald (good), low → rose (bad). */
export function accentByBand(
  v: number | null | undefined,
  { hi, lo, invert = false }: { hi: number; lo: number; invert?: boolean }
): string {
  if (v == null || !Number.isFinite(v)) return 'text-zinc-200'
  if (v >= hi) return invert ? 'text-emerald-400' : 'text-rose-400'
  if (v <= lo) return invert ? 'text-rose-400' : 'text-emerald-400'
  return 'text-zinc-200'
}
