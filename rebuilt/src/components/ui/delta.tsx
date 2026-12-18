import { formatSignedPercent, formatSignedUsd, toneOf } from '@/lib/ui/format';

export interface DeltaProps {
  value: number | null | undefined;
  /** "percent" (default): +1.23%; "usd": +$1,234.56; or your own formatter. */
  format?: 'percent' | 'usd' | ((value: number) => string);
  className?: string;
}

/** A change, coloured up/down. Renders nothing when the value is unknown. */
export function Delta({ value, format = 'percent', className }: DeltaProps) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const text =
    format === 'percent' ? formatSignedPercent(value) : format === 'usd' ? formatSignedUsd(value) : format(value);
  // A change that prints as zero ("0.00%") is not coloured up or down.
  const tone = /[1-9]/.test(text) ? toneOf(value) : 'flat';
  const classes = [tone === 'up' ? 'ui-up' : tone === 'down' ? 'ui-down' : '', className].filter(Boolean).join(' ');
  return <span className={classes || undefined}>{text}</span>;
}
