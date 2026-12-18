/**
 * Which tab a key moves to in a tab list of `count` tabs (WAI-ARIA tabs
 * pattern): ←/→ wrap around, Home/End jump to the ends. Undefined for other keys.
 */
export function tabKeyTarget(index: number, key: string, count: number): number | undefined {
  if (count <= 0) return undefined;
  switch (key) {
    case 'ArrowRight':
      return (index + 1) % count;
    case 'ArrowLeft':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return undefined;
  }
}

/** The tab to show: `wanted` when it is one of `ids`, else the first (e.g. a stale controlled value). */
export function resolveActiveTab<T>(ids: readonly T[], wanted: T | undefined): T | undefined {
  return wanted !== undefined && ids.includes(wanted) ? wanted : ids[0];
}
