// Sorting for DataTable. Pure; no React.

export type SortDirection = 'asc' | 'desc';

export interface SortState<K extends string = string> {
  key: K;
  direction: SortDirection;
}

export type SortValue = number | string | null | undefined;

const isMissing = (v: SortValue) => v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v));

/**
 * A sorted copy. Rows without a value (null, undefined, NaN) always go last,
 * in either direction, so "sort by volume" never starts with blanks. Ties keep
 * their original order. Strings compare case-insensitively.
 */
export function sortRows<Row>(rows: readonly Row[], value: (row: Row) => SortValue, direction: SortDirection): Row[] {
  const factor = direction === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, v: value(row) }))
    .sort((a, b) => {
      const aMissing = isMissing(a.v);
      const bMissing = isMissing(b.v);
      if (aMissing || bMissing) return aMissing === bMissing ? a.index - b.index : aMissing ? 1 : -1;
      const cmp =
        typeof a.v === 'number' && typeof b.v === 'number'
          ? a.v - b.v
          : String(a.v).localeCompare(String(b.v), 'en', { sensitivity: 'base' });
      return cmp === 0 ? a.index - b.index : cmp * factor;
    })
    .map((entry) => entry.row);
}

/** Clicking a header: same column flips direction, a new column starts at its default. */
export function nextSort<K extends string>(
  current: SortState<K> | null,
  key: K,
  firstDirection: SortDirection = 'desc',
): SortState<K> {
  if (current?.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  return { key, direction: firstDirection };
}
