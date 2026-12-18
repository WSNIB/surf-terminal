import 'server-only';
import {
  ASSET_METADATA,
  SUPPORTED_SYMBOLS,
  type AssetMarketSnapshot,
  type AuthBillingHint,
  type MarketApiResponse,
  type MarketSymbol,
  type SafeMarketError,
} from '../market-types.ts';
import {
  compute24hChange,
  computePeriodStats,
  sanitizePricePoints,
} from '../market-math.ts';
import {
  createConfigConflictError,
  createInvalidAuthModeError,
  createInvalidDataError,
  createNoDataError,
  isNonCacheableAuthOrQuotaError,
  mapUpstreamError,
} from './error-map.ts';

export const MARKET_SOURCE_LABEL = 'Surf Public Market API';
export const MARKET_HISTORY_DAYS = 30 as const;
export const DEFAULT_CACHE_TTL_MS = 60_000;
export const DEFAULT_MIN_REFRESH_INTERVAL_MS = 5_000;

const VALID_AUTH_MODES = new Set(['auto', 'anonymous']);

export interface SdkMarketPriceResponse {
  symbol: string;
  points: Array<{ time: number; price: number }>;
}

export type MarketPriceFetcher = (params: {
  symbol: MarketSymbol;
  days: typeof MARKET_HISTORY_DAYS;
}) => Promise<SdkMarketPriceResponse>;

export interface MarketServiceOptions {
  fetcher: MarketPriceFetcher;
  cacheTtlMs?: number;
  minRefreshIntervalMs?: number;
  now?: () => number;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface MarketServiceResult {
  httpStatus: number;
  body: MarketApiResponse;
}

function buildErrorAsset(symbol: MarketSymbol, error: SafeMarketError): AssetMarketSnapshot {
  const meta = ASSET_METADATA[symbol];
  return {
    symbol,
    name: meta.name,
    pair: meta.pair,
    status: 'error',
    points: [],
    latestPrice: null,
    latestTime: null,
    change24hAbs: null,
    change24hPct: null,
    reference24hTime: null,
    high30d: null,
    low30d: null,
    droppedInvalidPoints: 0,
    error,
  };
}

interface AuthEnvInspection {
  authModeHint: AuthBillingHint;
  error: SafeMarketError | null;
}

/**
 * Mirrors @surf-ai/sdk credential config rules without reading SURF_API_KEY's value:
 * - SURF_AUTH_MODE must be strictly lowercase "auto" or "anonymous" (when non-empty).
 * - In "anonymous" mode, Object.hasOwn(env, 'SURF_API_KEY') (even empty) is a conflict.
 */
function inspectAuthEnv(env: Readonly<Record<string, string | undefined>>): AuthEnvInspection {
  const hasApiKeyVar = Object.hasOwn(env, 'SURF_API_KEY');
  const rawMode = Object.hasOwn(env, 'SURF_AUTH_MODE') ? env.SURF_AUTH_MODE : undefined;

  if (rawMode !== undefined && rawMode !== '') {
    if (typeof rawMode !== 'string' || !VALID_AUTH_MODES.has(rawMode)) {
      return {
        authModeHint: hasApiKeyVar ? 'api-key' : 'auto',
        error: createInvalidAuthModeError(),
      };
    }
  }

  if (rawMode === 'anonymous') {
    if (hasApiKeyVar) {
      return {
        authModeHint: 'anonymous',
        error: createConfigConflictError(),
      };
    }
    return {
      authModeHint: 'anonymous',
      error: null,
    };
  }

  return {
    authModeHint: hasApiKeyVar ? 'api-key' : 'auto',
    error: null,
  };
}

function parseAssetPayload(symbol: MarketSymbol, payload: unknown): AssetMarketSnapshot {
  const meta = ASSET_METADATA[symbol];
  if (payload === null || typeof payload !== 'object') {
    return buildErrorAsset(symbol, createInvalidDataError(symbol));
  }

  const record = payload as { symbol?: unknown; points?: unknown };
  if (
    typeof record.symbol !== 'string' ||
    record.symbol.trim().toUpperCase() !== symbol ||
    !Array.isArray(record.points)
  ) {
    return buildErrorAsset(symbol, createInvalidDataError(symbol));
  }

  const { points, dropped } = sanitizePricePoints(record.points);
  if (points.length === 0) {
    return buildErrorAsset(symbol, createNoDataError(symbol));
  }

  const latest = points[points.length - 1];
  const change24h = compute24hChange(points);
  const stats = computePeriodStats(points);

  return {
    symbol,
    name: meta.name,
    pair: meta.pair,
    status: 'ok',
    points,
    latestPrice: latest?.price ?? null,
    latestTime: latest?.time ?? null,
    change24hAbs: change24h?.changeAbs ?? null,
    change24hPct: change24h?.changePct ?? null,
    reference24hTime: change24h?.referenceTime ?? null,
    high30d: stats.high,
    low30d: stats.low,
    droppedInvalidPoints: dropped,
    error: null,
  };
}

function selectPrimaryError(
  btcError: SafeMarketError | null,
  ethError: SafeMarketError | null,
): SafeMarketError | null {
  const errors = [btcError, ethError].filter((e): e is SafeMarketError => e !== null);
  if (errors.length === 0) {
    return null;
  }

  // Prioritize auth/quota/config errors so the UI immediately stops and explains why.
  const fatal = errors.find((e) => isNonCacheableAuthOrQuotaError(e));
  if (fatal) {
    return fatal;
  }

  return errors[0] ?? null;
}

export function createMarketService(options: MarketServiceOptions) {
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const minRefreshIntervalMs =
    options.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const readEnv = () => options.env ?? process.env;

  let cachedSnapshot: MarketApiResponse | null = null;
  let inFlight: Promise<MarketServiceResult> | null = null;

  async function fetchFresh(authInspection: AuthEnvInspection): Promise<MarketServiceResult> {
    const fetchedAt = now();

    if (authInspection.error) {
      const envError = authInspection.error;
      return {
        httpStatus: envError.status,
        body: {
          source: MARKET_SOURCE_LABEL,
          authModeHint: authInspection.authModeHint,
          days: MARKET_HISTORY_DAYS,
          fetchedAt,
          cached: false,
          cacheTtlMs,
          cacheExpiresAt: fetchedAt,
          assets: {
            BTC: buildErrorAsset('BTC', envError),
            ETH: buildErrorAsset('ETH', envError),
          },
          error: envError,
        },
      };
    }

    const settled = await Promise.allSettled(
      SUPPORTED_SYMBOLS.map((symbol) =>
        options.fetcher({ symbol, days: MARKET_HISTORY_DAYS }),
      ),
    );

    const assetsBySymbol = {} as Record<MarketSymbol, AssetMarketSnapshot>;
    for (let i = 0; i < SUPPORTED_SYMBOLS.length; i += 1) {
      const symbol = SUPPORTED_SYMBOLS[i];
      const result = settled[i];
      if (!symbol || !result) {
        continue;
      }

      if (result.status === 'fulfilled') {
        assetsBySymbol[symbol] = parseAssetPayload(symbol, result.value);
      } else {
        assetsBySymbol[symbol] = buildErrorAsset(symbol, mapUpstreamError(result.reason));
      }
    }

    const btc = assetsBySymbol.BTC;
    const eth = assetsBySymbol.ETH;
    const anySuccess = btc.status === 'ok' || eth.status === 'ok';
    const topError = selectPrimaryError(btc.error, eth.error);
    const hasFatalAuthOrQuota = isNonCacheableAuthOrQuotaError(topError);

    const canCache = anySuccess && !hasFatalAuthOrQuota;
    const cacheExpiresAt = canCache ? fetchedAt + cacheTtlMs : fetchedAt;

    const body: MarketApiResponse = {
      source: MARKET_SOURCE_LABEL,
      authModeHint: authInspection.authModeHint,
      days: MARKET_HISTORY_DAYS,
      fetchedAt,
      cached: false,
      cacheTtlMs,
      cacheExpiresAt,
      assets: {
        BTC: btc,
        ETH: eth,
      },
      error: !anySuccess || hasFatalAuthOrQuota ? topError : null,
    };

    if (canCache) {
      cachedSnapshot = body;
    } else if (hasFatalAuthOrQuota) {
      cachedSnapshot = null;
    }

    let httpStatus = 200;
    if (hasFatalAuthOrQuota && topError) {
      httpStatus = topError.status;
    } else if (!anySuccess && topError) {
      httpStatus = topError.status;
    }

    return { httpStatus, body };
  }

  async function getSnapshot(params?: { forceRefresh?: boolean }): Promise<MarketServiceResult> {
    const forceRefresh = Boolean(params?.forceRefresh);
    const currentNow = now();
    const authInspection = inspectAuthEnv(readEnv());

    if (authInspection.error) {
      cachedSnapshot = null;
      return fetchFresh(authInspection);
    }

    if (cachedSnapshot && currentNow < cachedSnapshot.cacheExpiresAt) {
      const withinRefreshCooldown =
        forceRefresh &&
        minRefreshIntervalMs > 0 &&
        currentNow - cachedSnapshot.fetchedAt < minRefreshIntervalMs;

      if (!forceRefresh || withinRefreshCooldown) {
        return {
          httpStatus: 200,
          body: {
            ...cachedSnapshot,
            authModeHint: authInspection.authModeHint,
            cached: true,
          },
        };
      }
    }

    if (!inFlight) {
      inFlight = fetchFresh(authInspection).finally(() => {
        inFlight = null;
      });
    }

    return inFlight;
  }

  function clearCache(): void {
    cachedSnapshot = null;
  }

  return {
    getSnapshot,
    clearCache,
  };
}
