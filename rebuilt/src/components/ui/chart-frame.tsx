'use client';

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  baselineLabelSpots,
  chartLayout,
  estimateAxisWidth,
  estimateLabelWidth,
  evenTimeTicks,
  extremeIndices,
  extremeLabelSpots,
  isCompactWidth,
  linePath,
  linearScale,
  nearestIndex,
  nextActiveIndex,
  niceTicks,
  paddedExtent,
  placeLabel,
  placeTooltip,
  timeTickCount,
  valueTickCount,
  type Plot,
} from '@/lib/ui/chart-scale';
import { useElementWidth } from './use-element-width';

export interface ChartScales {
  /** Time (ms) → x pixel. */
  x: (time: number) => number;
  /** Value → y pixel, inside `valuePlot`. */
  y: (value: number) => number;
  /** The whole drawing area, including the bottom reserve. */
  plot: Plot;
  /** Where values, grid and value labels go: `plot` minus `bottomReserve`. */
  valuePlot: Plot;
  /** The band kept free below the values (a volume histogram), or null without `bottomReserve`. */
  reserve: { top: number; bottom: number } | null;
  /** Room one sample has on the time axis: size candle bodies and bars from it. */
  slot: number;
  width: number;
  height: number;
  compact: boolean;
}

export interface ChartFrameProps<P> {
  /** Ascending by time. */
  points: readonly P[];
  time: (point: P) => number;
  /** The value the crosshair, the extremes and the default line follow. */
  value: (point: P) => number;
  /** Accessible name, e.g. "BTC price, last 30 days". Arrow-key help is appended. */
  label: string;
  formatY: (value: number) => string;
  formatX: (time: number) => string;
  /** Selected sample (controlled). Null = none; the page shows the latest value. */
  activeIndex: number | null;
  onActiveIndexChange: (index: number | null) => void;
  /** Tooltip for the selected sample: say what the point means, not only its number. */
  tooltip?: (point: P, index: number) => ReactNode;
  /** Y range; default: the values padded by 8%. Pass it when your series has highs and lows (candles). */
  domain?: readonly [number, number];
  /** X range; default: first to last sample. A later end draws a dotted extension (short history). */
  timeDomain?: readonly [number, number];
  /** Pixel height on wide and narrow containers. */
  height?: number;
  compactHeight?: number;
  /** Time labels on a wide container (narrow ones always get 3). */
  xTicks?: number;
  yTicks?: number;
  /** Width of the value labels right of the plot. Default: estimated from the longest label. */
  yAxisWidth?: number;
  /** Pixels at the bottom kept free for `children`, e.g. a volume band under candles. */
  bottomReserve?: number;
  /** Free space at both ends of the time axis: pixels, or 'half-sample' so the first and last candle fit. */
  xInset?: number | 'half-sample';
  /** Label the highest and lowest sample. Default true. */
  markExtremes?: boolean;
  /** Accent dot on the latest sample. Default true. */
  showEndDot?: boolean;
  /** Accent dot on the selected sample (the crosshair is always drawn). Default true. */
  showFocusDot?: boolean;
  /** A dotted reference line, e.g. the value 24 hours ago. */
  baseline?: { value: number; label?: string } | null;
  /** Draw the series yourself (candles, bars). Default: line plus a faint area. */
  children?: (scales: ChartScales) => ReactNode;
}

/**
 * The frame around a hand-written SVG chart: grid, axis labels, high/low marks,
 * crosshair and tooltip, pointer and ←/→/Home/End/Esc keys. Measures its own
 * width; give it the series and draw anything extra through `children`.
 */
export function ChartFrame<P>({
  points,
  time,
  value,
  label,
  formatY,
  formatX,
  activeIndex,
  onActiveIndexChange,
  tooltip,
  domain,
  timeDomain,
  height = 280,
  compactHeight = 220,
  xTicks = 6,
  yTicks = 6,
  yAxisWidth,
  bottomReserve = 0,
  xInset = 0,
  markExtremes = true,
  showEndDot = true,
  showFocusDot = true,
  baseline = null,
  children,
}: ChartFrameProps<P>) {
  const [hostRef, measured] = useElementWidth<HTMLDivElement>();
  const tipRef = useRef<HTMLDivElement | null>(null);
  const width = Math.max(240, measured ?? 720);
  const [tipSize, setTipSize] = useState({ width: 0, height: 0 });

  const compact = isCompactWidth(width);
  const chartHeight = compact ? compactHeight : height;

  const times = useMemo(() => points.map(time), [points, time]);
  const values = useMemo(() => points.map(value), [points, value]);

  const geometry = useMemo(() => {
    const yDomain = domain ?? paddedExtent(baseline ? [...values, baseline.value] : values);
    const first = times[0];
    const last = times[times.length - 1];
    if (!yDomain || first === undefined || last === undefined) return null;
    const [t0, t1] = timeDomain ?? [first, last];
    const yTickValues = niceTicks(yDomain[0], yDomain[1], valueTickCount(compact, yTicks));
    const layout = chartLayout({
      width,
      height: chartHeight,
      compact,
      yAxisWidth: yAxisWidth ?? estimateAxisWidth(yTickValues.map(formatY)),
      bottomReserve,
      xInset,
      samples: points.length,
    });
    const { plot, valuePlot, xRange, slot } = layout;
    const x = linearScale(t0, t1, xRange[0], xRange[1]);
    const y = linearScale(yDomain[0], yDomain[1], valuePlot.bottom, valuePlot.top);
    const scales: ChartScales = {
      x,
      y,
      plot,
      valuePlot,
      reserve: bottomReserve > 0 ? { top: valuePlot.bottom + 10, bottom: plot.bottom } : null,
      slot,
      width,
      height: chartHeight,
      compact,
    };
    const xs = times.map(x);
    const ys = values.map(y);
    // Labels go where they cross the line least (the usual spot first).
    const baselineSpot =
      baseline?.label
        ? placeLabel(baselineLabelSpots(y(baseline.value), valuePlot), estimateLabelWidth(baseline.label), xs, ys, valuePlot)
        : null;
    const extremes = markExtremes && points.length > 2 ? extremeIndices(values) : null;
    const extremeLabels =
      extremes && extremes.high !== extremes.low
        ? (['high', 'low'] as const).map((kind) => {
            const index = extremes[kind];
            const px = xs[index] ?? 0;
            const py = ys[index] ?? 0;
            const text = formatY(values[index] ?? 0);
            // The high may also use the empty margin above the plot.
            const bounds = { ...valuePlot, top: 2 };
            const spot = placeLabel(extremeLabelSpots(kind, px, py, valuePlot), estimateLabelWidth(text), xs, ys, bounds, [{ x: px, y: py }]);
            return { kind, index, x: px, y: py, text, spot };
          })
        : [];
    return {
      scales,
      t0,
      t1,
      xRange,
      yTickValues,
      xTickTimes: evenTimeTicks(t0, t1, timeTickCount(compact, xTicks)),
      xs,
      ys,
      baselineSpot,
      extremeLabels,
    };
  }, [baseline, bottomReserve, chartHeight, compact, domain, formatY, markExtremes, points.length, timeDomain, times, values, width, xInset, xTicks, yAxisWidth, yTicks]);

  // Measure the tooltip after each change of sample so it can be kept inside the chart.
  useLayoutEffect(() => {
    const node = tipRef.current;
    if (!node) return;
    const next = { width: node.offsetWidth, height: node.offsetHeight };
    setTipSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
  }, [activeIndex, width]);

  const pick = useCallback(
    (event: PointerEvent<SVGSVGElement>) => {
      if (!geometry) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) return;
      const [left, right] = geometry.xRange;
      const px = Math.min(right, Math.max(left, ((event.clientX - rect.left) / rect.width) * width));
      const t = geometry.t0 + ((px - left) / (right - left || 1)) * (geometry.t1 - geometry.t0);
      const index = nearestIndex(times, t);
      onActiveIndexChange(index >= 0 ? index : null);
    },
    [geometry, onActiveIndexChange, times, width],
  );

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const next = nextActiveIndex(activeIndex, event.key, points.length);
    if (next === undefined) return;
    event.preventDefault();
    onActiveIndexChange(next);
  };

  if (!geometry) return null;
  const { scales, xs, ys, baselineSpot, extremeLabels } = geometry;
  const { valuePlot } = scales;
  const lastIndex = points.length - 1;
  const endX = xs[lastIndex] ?? valuePlot.left;
  const endY = ys[lastIndex] ?? valuePlot.bottom;
  const activeX = activeIndex !== null ? xs[activeIndex] : undefined;
  const activeY = activeIndex !== null ? ys[activeIndex] : undefined;
  const activePoint = activeIndex !== null ? points[activeIndex] : undefined;
  const tipActive = Boolean(tooltip) && activePoint !== undefined && activeX !== undefined && activeY !== undefined;
  const tipPosition =
    tipActive && activeX !== undefined && activeY !== undefined
      ? placeTooltip({ x: activeX, y: activeY }, tipSize, { width, height: chartHeight })
      : null;
  const path = linePath(xs, ys);

  return (
    <div className="ui-chart-host" ref={hostRef} data-compact={compact}>
      <svg
        className="ui-chart"
        width={width}
        height={chartHeight}
        viewBox={`0 0 ${width} ${chartHeight}`}
        role="img"
        tabIndex={0}
        aria-label={`${label}. ${points.length} samples; use the left and right arrow keys to read them.`}
        onPointerDown={pick}
        onPointerMove={pick}
        onPointerLeave={(event) => {
          // Lifting a finger also fires pointerleave; keep a tapped point selected on touch.
          if (event.pointerType === 'mouse') onActiveIndexChange(null);
        }}
        onKeyDown={onKeyDown}
      >
        <g aria-hidden="true">
          {geometry.yTickValues.map((tick) => (
            <g key={tick}>
              <line className="grid" x1={valuePlot.left} x2={valuePlot.right} y1={scales.y(tick)} y2={scales.y(tick)} />
              <text className="tick" x={valuePlot.right + 8} y={scales.y(tick) + 4}>
                {formatY(tick)}
              </text>
            </g>
          ))}
          {geometry.xTickTimes.map((t, k, all) => (
            <text
              key={t}
              className="tick"
              x={scales.x(t)}
              y={chartHeight - 8}
              textAnchor={k === 0 ? 'start' : k === all.length - 1 ? 'end' : 'middle'}
            >
              {formatX(t)}
            </text>
          ))}

          {baseline ? (
            <g>
              <line className="baseline" x1={valuePlot.left} x2={valuePlot.right} y1={scales.y(baseline.value)} y2={scales.y(baseline.value)} />
              {baseline.label && baselineSpot ? (
                <text className="baseline-label" x={baselineSpot.x} y={baselineSpot.y} textAnchor={baselineSpot.anchor}>
                  {baseline.label}
                </text>
              ) : null}
            </g>
          ) : null}

          {children ? (
            children(scales)
          ) : path ? (
            <>
              <path className="series-area" d={`${path} L${endX.toFixed(1)},${valuePlot.bottom} L${(xs[0] ?? 0).toFixed(1)},${valuePlot.bottom} Z`} />
              <path className="series-line" d={path} />
            </>
          ) : null}

          {geometry.t1 > (times[lastIndex] ?? geometry.t1) ? (
            <line className="extension" x1={endX} x2={geometry.xRange[1]} y1={endY} y2={endY} />
          ) : null}

          {extremeLabels.map(({ kind, index, x, y, text, spot }) => (
            <g key={kind}>
              <circle className="annot-dot" cx={x} cy={y} r={3} />
              {index !== activeIndex && spot ? (
                <text className="annot" data-kind={kind} x={spot.x} y={spot.y} textAnchor={spot.anchor}>
                  {text}
                </text>
              ) : null}
            </g>
          ))}

          {showEndDot ? (
            <g>
              <circle className="end-halo" cx={endX} cy={endY} r={6} />
              <circle className="end-dot" cx={endX} cy={endY} r={3} />
            </g>
          ) : null}

          {activeX !== undefined && activeY !== undefined ? (
            <g>
              <line className="crosshair" x1={activeX} x2={activeX} y1={valuePlot.top} y2={scales.plot.bottom} />
              {showFocusDot ? <circle className="focus-dot" cx={activeX} cy={activeY} r={4} /> : null}
            </g>
          ) : null}
        </g>
      </svg>

      {/* Always mounted so screen readers keep it as a live region; only the content changes. */}
      <div
        ref={tipRef}
        className="ui-tooltip"
        aria-live="polite"
        data-active={tipActive}
        style={tipPosition ? { left: tipPosition.left, top: tipPosition.top } : undefined}
      >
        {tipActive && tooltip && activePoint !== undefined && activeIndex !== null ? tooltip(activePoint, activeIndex) : null}
      </div>
    </div>
  );
}
