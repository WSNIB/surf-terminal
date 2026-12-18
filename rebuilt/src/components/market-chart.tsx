'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MetaFooter } from '@/components/shell/app-shell';
import { ChartFrame } from '@/components/ui/chart-frame';
import { Cells, Panel, PanelHead, Stat } from '@/components/ui/panel';
import { Segmented } from '@/components/ui/segmented';
import { StatePanel } from '@/components/ui/state-panel';
import { useCompactChart } from '@/components/ui/use-element-width';
import { SURF_REQUEST_HEADER, type ApiSuccess, type SafeApiError } from '@/lib/api-types';
import {
  candlePriceDomain,
  createKlineHttpError,
  createKlineNetworkError,
  formatBaseVolume,
  formatCandleTooltipMeta,
  formatQuoteAxis,
  formatQuotePrice,
  isSafeApiError,
  plannedKlineQuery,
  selectVisibleCandles,
  summarizeCandles,
} from '@/lib/kline-ui';
import {
  KLINES_API_PATH,
  KLINES_REQUEST_TAG,
  KLINE_INTERVALS,
  type Candle,
  type KlineInterval,
  type KlinesApiResponse,
  type KlinesData,
} from '@/lib/klines-types';
import { computePeriodStats, sliceTimeframe } from '@/lib/market-math';
import { describeMarketSample } from '@/lib/market-summary';
import {
  ASSET_METADATA,
  TIMEFRAMES,
  type AssetMarketSnapshot,
  type MarketApiResponse,
  type MarketSymbol,
  type PricePoint,
  type TimeframeKey,
} from '@/lib/market-types';
import {
  formatCompact,
  formatNumber,
  formatSignedNumber,
  formatSignedPercent,
  formatUtcClock,
  formatUtcDateTime,
  formatUtcDay,
  toneOf,
} from '@/lib/ui/format';

type ChartMode = 'line' | 'candles';

const MODE_OPTIONS: ReadonlyArray<{ value: ChartMode; label: string }> = [
  { value: 'line', label: 'Line' },
  { value: 'candles', label: 'Candles' },
];

const TIMEFRAME_OPTIONS: ReadonlyArray<{ value: TimeframeKey; label: string }> = TIMEFRAMES.map((tf) => ({
  value: tf,
  label: tf,
}));

const INTERVAL_OPTIONS: ReadonlyArray<{ value: KlineInterval; label: string }> = KLINE_INTERVALS.map((iv) => ({
  value: iv,
  label: iv.toUpperCase(),
}));

const pointTime = (p: PricePoint) => p.time;
const pointPrice = (p: PricePoint) => p.price;
const candleTime = (c: Candle) => c.openTime;
const candleClose = (c: Candle) => c.close;
const formatLineAxis = (v: number) => formatNumber(v, v >= 1000 ? 0 : 2);
const formatCandleAxis = (v: number) => formatQuoteAxis(v);
const formatUtcHourTick = (t: number) => `${formatUtcClock(t)} UTC`;
const formatUtcDayHour = (t: number) => `${formatUtcDay(t)} ${formatUtcClock(t)}`;

interface MarketChartProps {
  symbol: MarketSymbol;
  snapshot: AssetMarketSnapshot | null;
  marketData: MarketApiResponse | null;
  loading: boolean;
  refreshing: boolean;
  refreshSignal: number;
  onRetryMarket: () => void;
}

export function MarketChart({
  symbol,
  snapshot,
  marketData,
  loading,
  refreshing,
  refreshSignal,
  onRetryMarket,
}: MarketChartProps) {
  // Candles cost credits, so the chart starts in Line mode and /api/klines is
  // never requested until the user selects Candles.
  const [chartMode, setChartMode] = useState<ChartMode>('line');
  const [timeframe, setTimeframe] = useState<TimeframeKey>('30D');
  const [interval, setInterval] = useState<KlineInterval>('4h');
  const [activeLineIndex, setActiveLineIndex] = useState<number | null>(null);
  const [activeCandleIndex, setActiveCandleIndex] = useState<number | null>(null);

  const [klineResponse, setKlineResponse] = useState<ApiSuccess<KlinesData> | null>(null);
  const [klineError, setKlineError] = useState<SafeApiError | null>(null);
  const [klineLoading, setKlineLoading] = useState(false);
  const [klineRefreshing, setKlineRefreshing] = useState(false);

  // ChartFrame's own compact threshold: phones slice candles to the latest 60 bars.
  const [stageRef, compact] = useCompactChart<HTMLDivElement>();

  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);
  const lastRefreshSignalRef = useRef(refreshSignal);

  useEffect(() => {
    setActiveLineIndex(null);
  }, [symbol, timeframe, snapshot?.latestTime]);

  useEffect(() => {
    setActiveCandleIndex(null);
  }, [symbol, interval, compact]);

  const loadKlines = useCallback(async (query: string, forceRefresh: boolean) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    if (forceRefresh) setKlineRefreshing(true);
    else setKlineLoading(true);
    setKlineError(null);

    try {
      const res = await fetch(`${KLINES_API_PATH}?${query}`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json', [SURF_REQUEST_HEADER]: KLINES_REQUEST_TAG },
        signal: controller.signal,
      });
      const payload = (await res.json().catch(() => null)) as KlinesApiResponse | null;
      if (controller.signal.aborted || reqId !== reqIdRef.current) return;

      if (payload && payload.ok === true && payload.data) {
        setKlineResponse(payload);
        setKlineError(null);
        setActiveCandleIndex(null);
      } else if (payload && payload.ok === false && isSafeApiError(payload.error)) {
        setKlineError(payload.error);
      } else {
        setKlineError(createKlineHttpError(res.status));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (reqId !== reqIdRef.current) return;
      setKlineError(createKlineNetworkError());
    } finally {
      if (!controller.signal.aborted && reqId === reqIdRef.current) {
        setKlineLoading(false);
        setKlineRefreshing(false);
      }
    }
  }, []);

  const candlesOpen = chartMode === 'candles';

  useEffect(() => {
    const isManualRefresh = refreshSignal !== lastRefreshSignalRef.current;
    lastRefreshSignalRef.current = refreshSignal;
    const query = plannedKlineQuery({
      opened: candlesOpen,
      symbol,
      interval,
      manualRefresh: isManualRefresh,
    });
    if (query === null) return;
    void loadKlines(query, isManualRefresh);
    return () => abortRef.current?.abort();
  }, [candlesOpen, symbol, interval, refreshSignal, loadKlines]);

  const retryKlines = useCallback(() => {
    const query = plannedKlineQuery({ opened: true, symbol, interval, manualRefresh: true });
    if (query !== null) void loadKlines(query, true);
  }, [symbol, interval, loadKlines]);

  // Line series data
  const sliced = useMemo(() => {
    if (!snapshot || snapshot.status !== 'ok') {
      return { points: [], hasEnoughSamples: false, granularityNote: null };
    }
    return sliceTimeframe(snapshot.points, timeframe);
  }, [snapshot, timeframe]);

  const lineStats = useMemo(() => computePeriodStats(sliced.points), [sliced.points]);
  const activeLinePoint = activeLineIndex !== null ? (sliced.points[activeLineIndex] ?? null) : null;

  // Candlestick series data
  const activeKlineResponse =
    klineResponse && klineResponse.data.symbol === symbol && klineResponse.data.interval === interval
      ? klineResponse
      : null;
  const klineData = activeKlineResponse?.data ?? null;
  const allCandles = useMemo(() => klineData?.candles ?? [], [klineData]);
  const visibleCandles = useMemo(
    () => selectVisibleCandles(allCandles, compact),
    [allCandles, compact],
  );
  const candleDomain = useMemo(() => candlePriceDomain(visibleCandles), [visibleCandles]);
  const candleSummary = useMemo(() => summarizeCandles(visibleCandles), [visibleCandles]);

  const inspectedCandle =
    activeCandleIndex !== null
      ? (visibleCandles[activeCandleIndex] ?? null)
      : (visibleCandles[visibleCandles.length - 1] ?? null);

  const barChangePct = useMemo(() => {
    if (!inspectedCandle || inspectedCandle.open <= 0) return null;
    return ((inspectedCandle.close - inspectedCandle.open) / inspectedCandle.open) * 100;
  }, [inspectedCandle]);

  const barTone = toneOf(barChangePct);
  const barToneClass = barTone === 'up' ? 'ui-up' : barTone === 'down' ? 'ui-down' : undefined;

  const meta = ASSET_METADATA[symbol];
  const formatLineX = timeframe === '24H' ? formatUtcHourTick : formatUtcDay;

  return (
    <Panel label={`${meta.name} ${chartMode === 'candles' ? 'candlestick' : 'price'} chart`}>
      <PanelHead>
        <Segmented label="Chart type" value={chartMode} onChange={setChartMode} options={MODE_OPTIONS} />

        {chartMode === 'line' ? (
          <>
            <Segmented
              label="Timeframe"
              value={timeframe}
              onChange={setTimeframe}
              options={TIMEFRAME_OPTIONS}
            />
            {activeLinePoint ? (
              <div className="market-ohlc">
                <span>
                  Price<b>{formatNumber(activeLinePoint.price)}</b>
                </span>
                <span>
                  Time<b>{formatUtcDateTime(activeLinePoint.time)}</b>
                </span>
                <span>{describeMarketSample(activeLinePoint, lineStats, timeframe)}</span>
              </div>
            ) : null}
            <span className="ui-spacer" />
            <span className="ui-label market-venue">{symbol}/USD · Surf spot</span>
          </>
        ) : (
          <>
            <Segmented
              label="Candle interval"
              value={interval}
              onChange={setInterval}
              options={INTERVAL_OPTIONS}
            />
            {inspectedCandle ? (
              <div className="market-ohlc">
                <span>
                  O<b>{formatQuotePrice(inspectedCandle.open)}</b>
                </span>
                <span>
                  H<b>{formatQuotePrice(inspectedCandle.high)}</b>
                </span>
                <span>
                  L<b>{formatQuotePrice(inspectedCandle.low)}</b>
                </span>
                <span>
                  C<b className={barToneClass}>{formatQuotePrice(inspectedCandle.close)}</b>
                </span>
                <span>
                  Δ<b className={barToneClass}>{formatSignedPercent(barChangePct)}</b>
                </span>
                <span>
                  Vol<b>{formatCompact(inspectedCandle.volumeBase)}</b>
                </span>
              </div>
            ) : null}
            <span className="ui-spacer" />
            <span className="ui-label market-venue">
              {klineData ? `${klineData.pair} · Binance spot` : `${symbol}/USDT · Binance spot`}
            </span>
          </>
        )}
      </PanelHead>

      <div className="market-chart-stage" ref={stageRef}>
        {chartMode === 'line' ? (
          loading && !snapshot ? (
            <StatePanel kind="loading" label={`Loading ${meta.name} price chart`} />
          ) : !snapshot || snapshot.status === 'error' ? (
            <StatePanel
              kind="error"
              title={`${meta.name} chart unavailable`}
              error={
                snapshot?.error ?? {
                  code: 'NO_DATA',
                  status: 502,
                  title: `${meta.name} series unavailable`,
                  message: 'Real market data could not be loaded.',
                  hint: 'Click Try again once the upstream API recovers.',
                  retryable: true,
                  autoRetry: false,
                }
              }
              onRetry={onRetryMarket}
              retrying={refreshing}
            />
          ) : sliced.points.length < 2 ? (
            <StatePanel
              kind="short-history"
              title={`Not enough samples in ${timeframe}`}
              message={
                sliced.granularityNote ??
                `Fewer than two samples exist in the ${timeframe} window.`
              }
            >
              {timeframe !== '30D' ? (
                <div className="market-short-actions">
                  <button type="button" className="ui-button" onClick={() => setTimeframe('30D')}>
                    Switch to 30D
                  </button>
                </div>
              ) : null}
            </StatePanel>
          ) : (
            <ChartFrame
              points={sliced.points}
              time={pointTime}
              value={pointPrice}
              label={`${meta.name} ${timeframe} price in USD`}
              formatY={formatLineAxis}
              formatX={formatLineX}
              height={340}
              compactHeight={240}
              activeIndex={activeLineIndex}
              onActiveIndexChange={setActiveLineIndex}
              tooltip={(point) => (
                <>
                  <b>${formatNumber(point.price)}</b>
                  <div>{formatUtcDateTime(point.time)}</div>
                  <div>{describeMarketSample(point, lineStats, timeframe)}</div>
                </>
              )}
            />
          )
        ) : (
          <>
            {klineData && klineError ? (
              <StatePanel
                kind="partial"
                message={`Refresh failed: ${klineError.title} (${klineError.status}). ${klineError.hint}`}
                onRetry={klineError.retryable ? retryKlines : undefined}
                retrying={klineRefreshing}
              />
            ) : null}

            {(klineLoading || klineRefreshing) && !klineData ? (
              <StatePanel kind="loading" label={`Loading ${symbol}/USDT ${interval} candlesticks`} />
            ) : !klineData || visibleCandles.length === 0 ? (
              <StatePanel
                kind="error"
                title={`${symbol}/USDT ${interval.toUpperCase()} candles didn’t load`}
                error={
                  klineError ?? {
                    code: 'NO_DATA',
                    status: 502,
                    title: `${symbol}/USDT candles unavailable`,
                    message: 'Real OHLC candles could not be loaded.',
                    hint: 'Click Try again once the upstream API recovers.',
                    retryable: true,
                    autoRetry: false,
                  }
                }
                onRetry={retryKlines}
                retrying={klineRefreshing}
              />
            ) : (
              <ChartFrame
                points={visibleCandles}
                time={candleTime}
                value={candleClose}
                domain={candleDomain}
                label={`${klineData.pair} ${interval} candlesticks in ${klineData.quote}`}
                formatY={formatCandleAxis}
                formatX={interval === '1h' ? formatUtcDayHour : formatUtcDay}
                height={420}
                compactHeight={300}
                bottomReserve={56}
                xInset="half-sample"
                markExtremes={false}
                showEndDot={false}
                showFocusDot={false}
                activeIndex={activeCandleIndex}
                onActiveIndexChange={setActiveCandleIndex}
                tooltip={(candle) => (
                  <>
                    <b>
                      {formatQuotePrice(candle.close)} {klineData.quote}
                    </b>
                    <div>{formatUtcDateTime(candle.openTime)}</div>
                    <div>
                      O {formatQuotePrice(candle.open)} · H {formatQuotePrice(candle.high)} · L{' '}
                      {formatQuotePrice(candle.low)}
                    </div>
                    <div>{formatCandleTooltipMeta(candle, candleSummary, symbol)}</div>
                  </>
                )}
              >
                {({ x, y, valuePlot, slot, reserve, width }) => {
                  const body = Math.max(1.5, Math.min(12, slot * 0.62));
                  let maxVol = 0;
                  for (const c of visibleCandles) {
                    if (c.volumeBase > maxVol) maxVol = c.volumeBase;
                  }
                  const last = visibleCandles[visibleCandles.length - 1];
                  const lastY = last ? y(last.close) : null;
                  const lastLabel = last ? formatCandleAxis(last.close) : '';
                  const tagWidth = Math.max(44, Math.min(width - valuePlot.right - 4, lastLabel.length * 6.8 + 12));

                  return (
                    <>
                      {last && lastY !== null ? (
                        <g>
                          <line
                            className="market-last-line"
                            x1={valuePlot.left}
                            x2={valuePlot.right}
                            y1={lastY}
                            y2={lastY}
                          />
                          <rect
                            className="market-last-tag"
                            x={valuePlot.right + 4}
                            y={lastY - 9}
                            width={tagWidth}
                            height={18}
                            rx={3}
                          />
                          <text
                            className="market-last-tag-text"
                            x={valuePlot.right + 4 + tagWidth / 2}
                            y={lastY + 4}
                            textAnchor="middle"
                          >
                            {lastLabel}
                          </text>
                        </g>
                      ) : null}

                      {visibleCandles.map((candle, index) => {
                        const cx = x(candle.openTime);
                        const tone = candle.close >= candle.open ? 'up' : 'down';
                        const active = index === activeCandleIndex ? ' active' : '';
                        const openY = y(candle.open);
                        const closeY = y(candle.close);
                        const bodyTop = Math.min(openY, closeY);
                        const bodyHeight = Math.max(1.5, Math.abs(closeY - openY));
                        const volHeight =
                          reserve && maxVol > 0
                            ? ((reserve.bottom - reserve.top) * candle.volumeBase) / maxVol
                            : 0;

                        return (
                          <g key={candle.openTime}>
                            {reserve && volHeight > 0 ? (
                              <rect
                                className={`market-vol${active}`}
                                x={cx - body / 2}
                                width={body}
                                y={reserve.bottom - volHeight}
                                height={volHeight}
                              />
                            ) : null}
                            <line
                              className={`market-wick ${tone}${active}`}
                              x1={cx}
                              x2={cx}
                              y1={y(candle.high)}
                              y2={y(candle.low)}
                            />
                            <rect
                              className={`market-body ${tone}${active}`}
                              x={cx - body / 2}
                              width={body}
                              y={bodyTop}
                              height={bodyHeight}
                            />
                          </g>
                        );
                      })}
                    </>
                  );
                }}
              </ChartFrame>
            )}
          </>
        )}
      </div>

      {chartMode === 'line' && lineStats.open !== null ? (
        <Cells columns="repeat(4, minmax(0, 1fr))" mobileColumns="repeat(2, minmax(0, 1fr))">
          <Stat
            label={`${timeframe} open`}
            value={formatNumber(lineStats.open)}
            sub={formatUtcDateTime(lineStats.openTime)}
          />
          <Stat
            label={`${timeframe} high`}
            value={formatNumber(lineStats.high)}
            sub={formatUtcDateTime(lineStats.highTime)}
          />
          <Stat
            label={`${timeframe} low`}
            value={formatNumber(lineStats.low)}
            sub={formatUtcDateTime(lineStats.lowTime)}
          />
          <Stat
            label={`${timeframe} change`}
            value={formatSignedPercent(lineStats.changePct)}
            tone={toneOf(lineStats.changePct)}
            sub={lineStats.changeAbs !== null ? formatSignedNumber(lineStats.changeAbs) : null}
          />
        </Cells>
      ) : chartMode === 'candles' && candleSummary && klineData ? (
        <Cells columns="repeat(4, minmax(0, 1fr))" mobileColumns="repeat(2, minmax(0, 1fr))">
          <Stat
            label={`Open (${klineData.quote})`}
            value={formatQuotePrice(candleSummary.open)}
            sub={formatUtcDateTime(candleSummary.openTime)}
          />
          <Stat
            label={`High (${klineData.quote})`}
            value={formatQuotePrice(candleSummary.high)}
            sub={formatUtcDateTime(candleSummary.highTime)}
          />
          <Stat
            label={`Low (${klineData.quote})`}
            value={formatQuotePrice(candleSummary.low)}
            sub={formatUtcDateTime(candleSummary.lowTime)}
          />
          <Stat
            label={`Change (${visibleCandles.length} bars)`}
            value={formatSignedPercent(candleSummary.changePct)}
            tone={toneOf(candleSummary.changePct)}
            sub={
              candleSummary.changeAbs !== null
                ? formatSignedNumber(candleSummary.changeAbs)
                : null
            }
          />
        </Cells>
      ) : null}

      <MetaFooter
        source={
          chartMode === 'candles'
            ? (activeKlineResponse?.source ?? marketData?.source)
            : marketData?.source
        }
        authModeHint={
          chartMode === 'candles'
            ? (activeKlineResponse?.authModeHint ?? marketData?.authModeHint)
            : marketData?.authModeHint
        }
        fetchedAt={
          chartMode === 'candles'
            ? (activeKlineResponse?.fetchedAt ?? marketData?.fetchedAt)
            : marketData?.fetchedAt
        }
        cached={
          chartMode === 'candles'
            ? (activeKlineResponse?.cached ?? marketData?.cached)
            : marketData?.cached
        }
      >
        {chartMode === 'candles' && klineData && candleSummary ? (
          <>
            <span>
              {visibleCandles.length < allCandles.length
                ? `Last ${visibleCandles.length} of ${allCandles.length}`
                : `${allCandles.length}`}{' '}
              bars · {interval} · range {formatQuotePrice(candleSummary.low)} –{' '}
              {formatQuotePrice(candleSummary.high)} {klineData.quote} · Vol{' '}
              {formatBaseVolume(candleSummary.volumeBase, symbol)}
            </span>
            {klineData.droppedInvalidCandles > 0 ? (
              <span>{klineData.droppedInvalidCandles} invalid bar(s) dropped</span>
            ) : null}
          </>
        ) : snapshot?.status === 'ok' ? (
          <span>
            {sliced.points.length} samples · {symbol}/USD · {timeframe}
          </span>
        ) : null}
      </MetaFooter>
    </Panel>
  );
}
