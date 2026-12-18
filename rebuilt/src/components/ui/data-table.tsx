'use client';

import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { nextSort, sortRows, type SortDirection, type SortState, type SortValue } from '@/lib/ui/table-sort';

export interface DataTableColumn<Row> {
  key: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  /** Makes the column sortable. Null/undefined/NaN values sort last in both directions. */
  sortValue?: (row: Row) => SortValue;
  /** Direction of the first click on this header. Default "desc". */
  firstSort?: SortDirection;
  /** Default "right" (numbers); use "left" for names. */
  align?: 'left' | 'right';
  /** Hide at 640 px and below, to keep three columns on a phone. */
  hideOnMobile?: boolean;
}

export interface DataTableProps<Row> {
  columns: ReadonlyArray<DataTableColumn<Row>>;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Accessible name of the table. */
  caption: string;
  /** Initial sort when the table manages its own sort. */
  defaultSort?: SortState | null;
  /** Controlled sort: pass both `sort` and `onSortChange`. */
  sort?: SortState | null;
  onSortChange?: (sort: SortState) => void;
  /** Shown instead of the body when there are no rows. */
  empty?: ReactNode;
  /**
   * Keep the header row visible while scrolling. With `maxHeight` the table
   * scrolls in its own box; without it the header sticks to the top of the page
   * (the table then does not scroll sideways: hide columns on phones instead).
   */
  stickyHeader?: boolean;
  /** CSS max-height of the table box, e.g. 480 or "60vh". */
  maxHeight?: number | string;
  /** Makes rows clickable and focusable (Enter or Space, ↑/↓ to move between rows). */
  onRowClick?: (row: Row) => void;
  /** Extra class per row, e.g. to dim a row. */
  rowClassName?: (row: Row) => string | undefined;
  /** rowKey of the selected row: highlighted, with aria-selected. */
  selectedRowKey?: string | null;
}

const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;

/** Table with click-to-sort headers; the sorted header shows ↑ or ↓. */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  defaultSort = null,
  sort: controlledSort,
  onSortChange,
  empty,
  stickyHeader = false,
  maxHeight,
  onRowClick,
  rowClassName,
  selectedRowKey,
}: DataTableProps<Row>) {
  const [ownSort, setOwnSort] = useState<SortState | null>(defaultSort);
  const sort = controlledSort !== undefined ? controlledSort : ownSort;

  const sorted = useMemo(() => {
    const column = sort ? columns.find((c) => c.key === sort.key) : undefined;
    if (!sort || !column?.sortValue) return rows;
    return sortRows(rows, column.sortValue, sort.direction);
  }, [columns, rows, sort]);

  const onHeaderClick = (column: DataTableColumn<Row>) => {
    const next = nextSort(sort, column.key, column.firstSort);
    if (onSortChange) onSortChange(next);
    if (controlledSort === undefined) setOwnSort(next);
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, row: Row) => {
    // Keys pressed on a button or link inside the row belong to that element.
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onRowClick?.(row);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const sibling = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
      if (sibling instanceof HTMLElement) {
        event.preventDefault();
        sibling.focus();
      }
    }
  };

  const sticky = stickyHeader ? (maxHeight !== undefined ? 'box' : 'page') : undefined;
  return (
    <div className="ui-table-wrap" data-sticky={sticky} style={maxHeight !== undefined ? { maxHeight } : undefined}>
      <table className="ui-table">
        <caption className="ui-visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sort?.key === column.key ? sort.direction : null;
              return (
                <th
                  key={column.key}
                  scope="col"
                  data-align={column.align ?? 'right'}
                  data-mobile={column.hideOnMobile ? 'hide' : undefined}
                  aria-sort={active ? ARIA_SORT[active] : undefined}
                >
                  {column.sortValue ? (
                    <button type="button" className="ui-sort-button" onClick={() => onHeaderClick(column)}>
                      {column.header}
                      {active ? <span aria-hidden="true">{active === 'asc' ? '↑' : '↓'}</span> : null}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 && empty ? (
            <tr>
              <td colSpan={columns.length} data-align="left" className="ui-table-empty">
                {empty}
              </td>
            </tr>
          ) : (
            sorted.map((row) => {
              const key = rowKey(row);
              return (
                <tr
                  key={key}
                  className={rowClassName?.(row)}
                  aria-selected={selectedRowKey !== undefined ? key === selectedRowKey : undefined}
                  data-clickable={onRowClick ? '' : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onKeyDown={onRowClick ? (event) => onRowKeyDown(event, row) : undefined}
                >
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      data-align={column.align ?? 'right'}
                      data-mobile={column.hideOnMobile ? 'hide' : undefined}
                    >
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
