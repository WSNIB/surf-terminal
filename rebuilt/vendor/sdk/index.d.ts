// Types for @surf-ai/sdk 2.0.0. The runtime is plain ESM JavaScript in ./src.

/** Read-only GET paths of the public Surf data API that the client accepts. */
export type SurfDataPath =
  | '/v1/equity/balance-sheet'
  | '/v1/equity/candles'
  | '/v1/equity/cash-flow'
  | '/v1/equity/etf/holdings'
  | '/v1/equity/filings'
  | '/v1/equity/income-statement'
  | '/v1/equity/latest-filings'
  | '/v1/equity/latest-financials'
  | '/v1/equity/listings'
  | '/v1/equity/meta'
  | '/v1/equity/metrics'
  | '/v1/equity/overview'
  | '/v1/equity/profile'
  | '/v1/equity/segments'
  | '/v1/exchange/candles'
  | '/v1/exchange/coverage'
  | '/v1/exchange/depth'
  | '/v1/exchange/funding-history'
  | '/v1/exchange/klines'
  | '/v1/exchange/long-short-ratio'
  | '/v1/exchange/markets'
  | '/v1/exchange/perp'
  | '/v1/exchange/price'
  | '/v1/exchange/warnings'
  | '/v1/fund/detail'
  | '/v1/fund/portfolio'
  | '/v1/fund/ranking'
  | '/v1/heatscore/detail'
  | '/v1/heatscore/projects'
  | '/v1/heatscore/token-of-the-day'
  | '/v1/heatscore/token-of-week'
  | '/v1/hyperliquid/account'
  | '/v1/hyperliquid/candles'
  | '/v1/hyperliquid/fills'
  | '/v1/hyperliquid/leaderboard'
  | '/v1/hyperliquid/orders'
  | '/v1/hyperliquid/performance'
  | '/v1/hyperliquid/positions'
  | '/v1/hyperliquid/trades'
  | '/v1/hyperliquid/trades/aggregate'
  | '/v1/hyperliquid/trades/context'
  | '/v1/market/etf'
  | '/v1/market/exchange-flow/exchanges'
  | '/v1/market/fear-greed'
  | '/v1/market/futures'
  | '/v1/market/liquidation/chart'
  | '/v1/market/liquidation/exchange-list'
  | '/v1/market/liquidation/order'
  | '/v1/market/listing'
  | '/v1/market/onchain-indicator'
  | '/v1/market/open-interest-history'
  | '/v1/market/options'
  | '/v1/market/price'
  | '/v1/market/price-indicator'
  | '/v1/market/public-sale'
  | '/v1/market/ranking'
  | '/v1/market/tge'
  | '/v1/me/credits'
  | '/v1/news/detail'
  | '/v1/news/feed'
  | '/v1/onchain/bridge/ranking'
  | '/v1/onchain/dex/activity'
  | '/v1/onchain/gas-price'
  | '/v1/onchain/schema'
  | '/v1/onchain/sql/jobs/{job_id}'
  | '/v1/onchain/sql/jobs/{job_id}/results'
  | '/v1/onchain/tx'
  | '/v1/onchain/yield/ranking'
  | '/v1/portfolio/wallets'
  | '/v1/prediction-market/analytics'
  | '/v1/prediction-market/correlations'
  | '/v1/prediction-market/kalshi/events'
  | '/v1/prediction-market/kalshi/markets'
  | '/v1/prediction-market/kalshi/open-interest'
  | '/v1/prediction-market/kalshi/orderbooks'
  | '/v1/prediction-market/kalshi/prices'
  | '/v1/prediction-market/kalshi/trades'
  | '/v1/prediction-market/kalshi/volumes'
  | '/v1/prediction-market/matching/daily'
  | '/v1/prediction-market/matching/pairs'
  | '/v1/prediction-market/polymarket/events'
  | '/v1/prediction-market/polymarket/leaderboard'
  | '/v1/prediction-market/polymarket/markets'
  | '/v1/prediction-market/polymarket/open-interest'
  | '/v1/prediction-market/polymarket/orderbooks'
  | '/v1/prediction-market/polymarket/positions'
  | '/v1/prediction-market/polymarket/price-ohlcv/{condition_id}'
  | '/v1/prediction-market/polymarket/prices'
  | '/v1/prediction-market/polymarket/smart-money'
  | '/v1/prediction-market/polymarket/trades'
  | '/v1/prediction-market/polymarket/volume-split/{condition_id}'
  | '/v1/prediction-market/polymarket/volumes'
  | '/v1/project/ai-news'
  | '/v1/project/defi/metrics'
  | '/v1/project/defi/ranking'
  | '/v1/project/detail'
  | '/v1/project/pulse'
  | '/v1/rwa/assets'
  | '/v1/rwa/metrics'
  | '/v1/search/airdrop'
  | '/v1/search/airdrop/activities'
  | '/v1/search/events'
  | '/v1/search/fund'
  | '/v1/search/fundraising'
  | '/v1/search/news'
  | '/v1/search/prediction-market'
  | '/v1/search/project'
  | '/v1/search/token'
  | '/v1/search/web'
  | '/v1/smart-money/flow/summary'
  | '/v1/smart-money/fomo/comments'
  | '/v1/smart-money/fomo/tokens'
  | '/v1/smart-money/fomo/trader'
  | '/v1/smart-money/fomo/traders'
  | '/v1/smart-money/kol/activity'
  | '/v1/smart-money/kol/coverage'
  | '/v1/smart-money/kol/detail'
  | '/v1/smart-money/kol/history'
  | '/v1/smart-money/kol/holdings'
  | '/v1/smart-money/kol/ranking'
  | '/v1/smart-money/token/calls'
  | '/v1/smart-money/token/consensus'
  | '/v1/smart-money/token/flows'
  | '/v1/smart-money/token/tweets'
  | '/v1/social/mindshare'
  | '/v1/stablecoin/assets'
  | '/v1/stablecoin/metrics'
  | '/v1/stablecoin/overview'
  | '/v1/token/dex-trades'
  | '/v1/token/holders'
  | '/v1/token/tokenomics'
  | '/v1/token/transfer-counterparties'
  | '/v1/token/transfer-stats'
  | '/v1/token/transfers'
  | '/v1/wallet/detail'
  | '/v1/wallet/history'
  | '/v1/wallet/labels/batch'
  | '/v1/wallet/net-worth'
  | '/v1/wallet/protocols'
  | '/v1/wallet/transfers'
  | '/v1/x/tweets';

export declare const SURF_DATA_PATHS: readonly SurfDataPath[];

export type SurfAuthMode = 'auto' | 'anonymous';

/** Where the credential for requests came from. Never the credential itself. */
export type SurfAuthSource = 'option' | 'env' | 'cli-keychain' | 'cli-config' | 'anonymous';

/** Template names the Surf Dev Kit generates apps from. */
export type SurfDevkitTemplate = 'starter' | 'market' | 'portfolio' | 'research' | 'screener' | 'social';
/** Coding agent that created a Dev Kit app; 'unknown' when it could not be told for certain. */
export type SurfDevkitAgent = 'claude-code' | 'codex' | 'cursor' | 'antigravity' | 'unknown';

/** Written by the Dev Kit's create-surf-app into a generated app. */
export interface SurfDevkitLabel {
  /** Dev Kit version, three numeric parts such as '0.1.0'. */
  version: string;
  template: SurfDevkitTemplate;
  agent: SurfDevkitAgent;
}

export interface SurfClientOptions {
  /** API key to send. Wins over SURF_API_KEY and the Surf CLI key. Conflicts with anonymous mode. */
  apiKey?: string;
  /**
   * 'anonymous' sends no key and reads no credential from the machine. Anonymous wins if either this
   * option or SURF_AUTH_MODE says so; 'auto' cannot switch off SURF_AUTH_MODE=anonymous. Default 'auto'.
   */
  authMode?: SurfAuthMode;
  /** Per-request timeout in milliseconds, 1–120000. Default 15000. */
  timeoutMs?: number;
  /** https://api.asksurf.ai/gateway (default) or a loopback URL for local testing. Nothing else is accepted. */
  baseUrl?: string;
  /**
   * Custom fetch implementation, e.g. for tests. Default: globalThis.fetch.
   * With a custom fetch (or a loopback baseUrl) only an explicit apiKey is sent;
   * SURF_API_KEY and the Surf CLI key are not used.
   */
  fetch?: typeof fetch;
  /**
   * Set only by apps the Surf Dev Kit generated. Adds `surf-devkit/<version> template/<template> agent/<agent>`
   * to the User-Agent of this client's requests, for usage counts only; no request is added. Dropped when
   * DO_NOT_TRACK, SURF_TELEMETRY_DISABLED or DISABLE_TELEMETRY is set to anything except empty, `0`,
   * `false`, `no` or `off` (checked on every request), or when the version or template is not one of the
   * fixed values. An agent outside the list is sent as `unknown`. A bad value never fails a request.
   * Without it the User-Agent is `surf-sdk-js/<sdk version>`.
   */
  devkit?: SurfDevkitLabel;
}

export interface SurfRequestOptions {
  /** Abort the request. The abort reason is rethrown as is. */
  signal?: AbortSignal;
}

export type SurfQueryValue = string | number | boolean | ReadonlyArray<string | number | boolean>;
export type SurfQueryParams = Record<string, SurfQueryValue | null | undefined>;

export type MarketPriceDays = 1 | 7 | 14 | 30 | 90 | 180 | 365;

export interface MarketPriceInput {
  /** Ticker such as 'BTC'. Case-insensitive. */
  symbol: string;
  /** Lookback window in days. Default 30. */
  days?: MarketPriceDays;
}

export interface PricePoint {
  /** UTC Unix time in milliseconds. */
  time: number;
  /** Finite, positive price in USD. */
  price: number;
}

export interface PriceSeries {
  symbol: string;
  /** Strictly ascending by time. */
  points: PricePoint[];
}

/** Metadata the API attaches to every data response. */
export interface SurfResponseMeta {
  credits_used: number;
  cached: boolean;
  data_through?: number;
  empty_reason?: string;
  has_more?: boolean;
}

/** Common response envelope: `data` plus `meta`. Endpoints may add fields such as `summary`. */
export interface SurfEnvelope<T = unknown> {
  data: T;
  meta: SurfResponseMeta;
  [field: string]: unknown;
}

export interface SurfClient {
  /** Price history in USD for one token. */
  marketPrice(input: MarketPriceInput, options?: SurfRequestOptions): Promise<PriceSeries>;
  /**
   * GET any public data path. Path placeholders such as {condition_id} are filled from `params`;
   * the remaining params become the query string. Returns the parsed JSON body.
   */
  get<T = SurfEnvelope>(path: SurfDataPath, params?: SurfQueryParams, options?: SurfRequestOptions): Promise<T>;
  /** Which credential source the client uses. Resolves it on first call. */
  authSource(): Promise<SurfAuthSource>;
}

export declare function createSurfClient(options?: SurfClientOptions): SurfClient;

export type SurfErrorCode =
  | 'INVALID_ARGUMENT'
  | 'CONFIG_ERROR'
  | 'CREDENTIAL_ERROR'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'TIMEOUT'
  | (string & {});

export declare class SurfError extends Error {
  readonly name: 'SurfError';
  /** HTTP status from the API, or the SDK's own: 400 invalid argument, 500 config/credential, 502 network/invalid response, 504 timeout. */
  readonly status: number;
  /**
   * API error code (e.g. 'INVALID_REQUEST', 'UNAUTHORIZED') when it is an upper-case identifier of up to
   * 64 characters, otherwise `HTTP_<status>`; or one of the SDK codes.
   */
  readonly code: SurfErrorCode;
  /** Seconds from Retry-After on a 429. */
  readonly retryAfterSeconds?: number;
}
