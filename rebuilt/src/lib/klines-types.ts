import type { ApiResponse } from './api-types.ts';
import type { MarketSymbol } from './market-types.ts';

export const KLINES_API_PATH = '/api/klines';
export const KLINES_REQUEST_TAG = 'klines-ui';

export const KLINE_INTERVALS = ['1h', '4h', '1d'] as const;

export type KlineInterval = (typeof KLINE_INTERVALS)[number];

/** Fixed per interval by the server: 1h → 168 (7 days), 4h → 180 (30 days), 1d → 180. */
export const KLINE_CANDLE_LIMITS: Record<KlineInterval, number> = {
  '1h': 168,
  '4h': 180,
  '1d': 180,
};

/** Exchange-reported candle. Prices are in USDT, not USD. */
export interface Candle {
  /** Candle open time. */
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Traded volume in base-asset units (BTC or ETH). */
  volumeBase: number;
}

export interface KlinesData {
  symbol: MarketSymbol;
  interval: KlineInterval;
  pair: `${MarketSymbol}/USDT`;
  exchange: 'binance';
  marketType: 'spot';
  quote: 'USDT';
  /** Never empty (an empty page is a NO_DATA error). Strictly ascending by openTime. */
  candles: Candle[];
  /** Candles dropped for non-finite or non-positive OHLC, high < low, or out-of-order time. */
  droppedInvalidCandles: number;
  periodHigh: number;
  periodLow: number;
  /** Sum of volumeBase over the returned candles. */
  periodVolumeBase: number;
}

/** GET /api/klines?symbol=BTC|ETH&interval=1h|4h|1d[&refresh=0|1] — symbol and interval are required. */
export type KlinesApiResponse = ApiResponse<KlinesData>;
