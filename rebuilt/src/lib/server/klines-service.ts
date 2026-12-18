import 'server-only';
import {
  KLINE_CANDLE_LIMITS,
  KLINE_INTERVALS,
  KLINES_API_PATH,
  KLINES_REQUEST_TAG,
  type Candle,
  type KlineInterval,
  type KlinesData,
} from '../klines-types.ts';
import { SUPPORTED_SYMBOLS, type MarketSymbol } from '../market-types.ts';
import { invalidDataError, noDataError } from './api-errors.ts';
import { loadSection, sectionOutcome, type ApiOptions, type ParseResult } from './api-loader.ts';
import { createApiRoute, enumParam } from './api-route.ts';
import {
  isRecord,
  nonNegativeOrNull,
  positiveOrNull,
  readDataArray,
  secondsToMs,
  type SurfDataGetter,
} from './surf-data.ts';

export interface KlinesParams {
  symbol: MarketSymbol;
  interval: KlineInterval;
}

const SUBJECT = 'Candle data';
const EXCHANGE = 'binance';

function readCandle(raw: unknown): Candle | null {
  if (!isRecord(raw)) return null;
  const openTime = secondsToMs(raw.timestamp);
  const open = positiveOrNull(raw.open);
  const high = positiveOrNull(raw.high);
  const low = positiveOrNull(raw.low);
  const close = positiveOrNull(raw.close);
  const volumeBase = nonNegativeOrNull(raw.volume);
  if (openTime === null || open === null || high === null || low === null || close === null || volumeBase === null) {
    return null;
  }
  if (high < Math.max(open, close, low) || low > Math.min(open, close)) return null;
  return { openTime, open, high, low, close, volumeBase };
}

/**
 * Parses /v1/exchange/klines for one pair. Upstream candle times are Unix
 * seconds; prices are in the quote currency (USDT here) and volume in base units.
 */
export function parseKlines(body: unknown, params: KlinesParams): ParseResult<KlinesData> {
  const pair = `${params.symbol}/USDT` as const;
  const items = readDataArray(body);
  if (items === null) return { ok: false, error: invalidDataError(SUBJECT) };
  if (items.length === 0) return { ok: false, error: noDataError(SUBJECT) };

  // The item must describe exactly what was asked for: same pair, venue and candle size.
  const item = items[0];
  if (
    !isRecord(item) ||
    typeof item.pair !== 'string' ||
    item.pair.toUpperCase() !== pair ||
    item.exchange !== EXCHANGE ||
    item.interval !== params.interval
  ) {
    return { ok: false, error: invalidDataError(SUBJECT) };
  }
  const rawCandles = Array.isArray(item.candles) ? item.candles : [];

  const candles: Candle[] = [];
  let lastTime = 0;
  for (const raw of rawCandles) {
    const candle = readCandle(raw);
    if (candle && candle.openTime > lastTime) {
      candles.push(candle);
      lastTime = candle.openTime;
    }
  }
  if (candles.length === 0) return { ok: false, error: noDataError(SUBJECT) };

  return {
    ok: true,
    value: {
      symbol: params.symbol,
      interval: params.interval,
      pair,
      exchange: EXCHANGE,
      marketType: 'spot',
      quote: 'USDT',
      candles,
      droppedInvalidCandles: rawCandles.length - candles.length,
      periodHigh: Math.max(...candles.map((c) => c.high)),
      periodLow: Math.min(...candles.map((c) => c.low)),
      periodVolumeBase: candles.reduce((sum, c) => sum + c.volumeBase, 0),
    },
  };
}

/** GET /api/klines?symbol=BTC|ETH&interval=1h|4h|1d — one SDK call per uncached request. */
export function createKlinesApi(client: () => SurfDataGetter, options: ApiOptions = {}) {
  return createApiRoute<KlinesParams, KlinesData>(
    {
      path: KLINES_API_PATH,
      name: 'klines',
      requestTag: KLINES_REQUEST_TAG,
      params: {
        symbol: enumParam('symbol', SUPPORTED_SYMBOLS),
        interval: enumParam('interval', KLINE_INTERVALS),
      },
    },
    async (params) =>
      sectionOutcome(
        await loadSection(
          () =>
            client().get('/v1/exchange/klines', {
              pair: `${params.symbol}/USDT`,
              type: 'spot',
              exchange: EXCHANGE,
              interval: params.interval,
              limit: KLINE_CANDLE_LIMITS[params.interval],
            }),
          (body) => parseKlines(body, params),
          SUBJECT,
        ),
      ),
    { source: 'Surf exchange klines API (Binance spot)', ...options },
  );
}
