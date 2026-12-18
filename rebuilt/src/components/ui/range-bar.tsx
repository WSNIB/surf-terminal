import type { ReactNode } from 'react';
import { rangePosition, rangeSpan } from '@/lib/ui/conclusion';

export interface RangeBarBand {
  low: number;
  high: number;
  /** Names the band, e.g. "30-day range"; shown between the end labels and read out. */
  label: string;
}

export interface RangeBarProps {
  value: number;
  low: number;
  high: number;
  format: (value: number) => string;
  /** Text before the low value. Default "30D low". */
  lowLabel?: ReactNode;
  /** Text before the high value. Default "high". */
  highLabel?: ReactNode;
  /** Accessible name of the bar. Default "Position in the 30-day range". */
  label?: string;
  /** A shaded span on the scale, e.g. where a 0–100 index moved in the last 30 days. */
  band?: RangeBarBand | null;
  /** 'inline': the 72 px track alone, for a table cell (put the numbers in `title` or a column). */
  variant?: 'block' | 'inline';
  /** Hover text, mainly for the inline variant, e.g. "24h low $1.02 · high $1.10". */
  title?: string;
}

/** Where the current value sits between a period's low and high. Renders nothing for an empty range. */
export function RangeBar({
  value,
  low,
  high,
  format,
  lowLabel = '30D low',
  highLabel = 'high',
  label = 'Position in the 30-day range',
  band = null,
  variant = 'block',
  title,
}: RangeBarProps) {
  const position = rangePosition(value, low, high);
  if (position === null) return null;
  const percent = Math.round(position * 1000) / 10;
  const span = band ? rangeSpan(band.low, band.high, low, high) : null;
  const bandText = band && span ? `${band.label} ${format(Math.min(band.low, band.high))} to ${format(Math.max(band.low, band.high))}` : null;
  const inline = variant === 'inline';
  const Track = inline ? 'span' : 'div';

  const track = (
    <Track
      className="ui-range-track"
      role="meter"
      aria-label={label}
      aria-valuemin={low}
      aria-valuemax={high}
      aria-valuenow={value}
      aria-valuetext={`${format(value)}, ${Math.round(position * 100)}% of the way from ${format(low)} to ${format(high)}${bandText ? `; ${bandText}` : ''}`}
    >
      {span ? (
        <span className="ui-range-band" style={{ left: `${span.start * 100}%`, width: `${(span.end - span.start) * 100}%` }} />
      ) : null}
      <span className="ui-range-marker" style={{ left: `${percent}%` }} />
    </Track>
  );

  if (inline) {
    return (
      <span className="ui-range" data-variant="inline" title={title}>
        {track}
      </span>
    );
  }
  return (
    <div className="ui-range" title={title}>
      {track}
      <div className="ui-range-labels">
        <span>
          {lowLabel} <b>{format(low)}</b>
        </span>
        {band && span ? (
          <span>
            {band.label}{' '}
            <b>
              {format(Math.min(band.low, band.high))}–{format(Math.max(band.low, band.high))}
            </b>
          </span>
        ) : null}
        <span>
          {highLabel} <b>{format(high)}</b>
        </span>
      </div>
    </div>
  );
}
