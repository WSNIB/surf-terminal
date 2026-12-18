import type { CSSProperties, ReactNode } from 'react';

export interface PanelProps {
  /** Accessible name of the section. */
  label?: string;
  className?: string;
  children: ReactNode;
}

/** One framed sheet. Inside it: PanelHead, Cells, ChartFrame, DataTable, MetaFooter. */
export function Panel({ label, className, children }: PanelProps) {
  return (
    <section className={className ? `ui-panel ${className}` : 'ui-panel'} aria-label={label}>
      {children}
    </section>
  );
}

/** A header row inside a Panel: a title, then controls (Segmented, filters…). */
export function PanelHead({ title, children }: { title?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ui-panel-head">
      {title ? <h2>{title}</h2> : null}
      {children}
    </div>
  );
}

export interface CellsProps {
  /** CSS grid-template-columns, e.g. "repeat(4, 1fr)" or "1fr 2fr". Default: one column. */
  columns?: string;
  /** Columns at 640 px and below. Default: same as `columns`. */
  mobileColumns?: string;
  className?: string;
  children: ReactNode;
}

/** A grid of cells separated by 1 px hairlines. */
export function Cells({ columns, mobileColumns, className, children }: CellsProps) {
  const style = {
    ...(columns ? { '--cols': columns } : {}),
    ...(mobileColumns ? { '--cols-mobile': mobileColumns } : {}),
  } as CSSProperties;
  return (
    <div className={className ? `ui-cells ${className}` : 'ui-cells'} style={style}>
      {children}
    </div>
  );
}

export function Cell({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={className ? `ui-cell ${className}` : 'ui-cell'}>{children}</div>;
}

export interface StatProps {
  label: ReactNode;
  value: ReactNode;
  /** Small line under the value, e.g. the time of a high. */
  sub?: ReactNode;
  /** Colours the value for a change: "up" / "down". */
  tone?: 'up' | 'down' | 'flat' | null;
}

/** A Cell holding label / value / sub, for the 4-up statistics rows. */
export function Stat({ label, value, sub, tone }: StatProps) {
  const toneClass = tone === 'up' ? ' ui-up' : tone === 'down' ? ' ui-down' : '';
  return (
    <div className="ui-cell">
      <div className="ui-label">{label}</div>
      <div className={`ui-stat-value${toneClass}`}>{value}</div>
      {sub ? <div className="ui-label">{sub}</div> : null}
    </div>
  );
}
