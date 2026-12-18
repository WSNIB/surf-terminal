export const SUPPORTED_SYMBOLS = ['BTC', 'ETH'] as const;

export type MarketSymbol = (typeof SUPPORTED_SYMBOLS)[number];

export const ASSET_METADATA: Record<MarketSymbol, { name: string; pair: string; accent: string }> = {
  BTC: {
    name: 'Bitcoin',
    pair: 'BTC / USD',
    accent: '#f59e0b',
  },
  ETH: {
    name: 'Ethereum',
    pair: 'ETH / USD',
    accent: '#818cf8',
  },
};

export const TIMEFRAMES = ['24H', '7D', '30D'] as const;

export type TimeframeKey = (typeof TIMEFRAMES)[number];

export interface PricePoint {
  time: number;
  price: number;
}

export type MarketErrorCode =
  | 'UNAUTHORIZED'
  | 'QUOTA_EXCEEDED'
  | 'FREE_QUOTA_EXHAUSTED'
  | 'PAID_BALANCE_ZERO'
  | 'RATE_LIMITED'
  | 'CONFIG_CONFLICT'
  | 'CONFIG_ERROR'
  | 'UPSTREAM_UNAVAILABLE'
  | 'INVALID_DATA'
  | 'NO_DATA';

export type AuthBillingHint = 'anonymous' | 'api-key' | 'auto';

export interface SafeMarketError {
  code: MarketErrorCode;
  status: number;
  title: string;
  message: string;
  hint: string;
  retryable: boolean;
  autoRetry: false;
}

export interface AssetMarketSnapshot {
  symbol: MarketSymbol;
  name: string;
  pair: string;
  status: 'ok' | 'error';
  points: PricePoint[];
  latestPrice: number | null;
  latestTime: number | null;
  change24hAbs: number | null;
  change24hPct: number | null;
  reference24hTime: number | null;
  high30d: number | null;
  low30d: number | null;
  droppedInvalidPoints: number;
  error: SafeMarketError | null;
}

export interface MarketApiResponse {
  source: string;
  authModeHint: AuthBillingHint;
  days: 30;
  fetchedAt: number;
  cached: boolean;
  cacheTtlMs: number;
  cacheExpiresAt: number;
  assets: Record<MarketSymbol, AssetMarketSnapshot>;
  error: SafeMarketError | null;
}
