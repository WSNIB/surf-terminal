import 'server-only';
import { createSurfClient } from '@surf-ai/sdk';
import { SURF_DEVKIT } from './surf-devkit.ts';
import { createKlinesApi } from './klines-service.ts';
import {
  createMarketService,
  MARKET_HISTORY_DAYS,
  type MarketPriceFetcher,
} from './market-service.ts';
import { createApiRoute, enumParam, patternParam } from './api-route.ts';
import {
  ASSET_KINDS,
  LIQUIDATION_API_PATH,
  LIQUIDATION_REQUEST_TAG,
  loadTerminalSnapshot,
  TERMINAL_API_PATH,
  TERMINAL_REQUEST_TAG,
  TERMINAL_TIME_RANGES,
  type TerminalParams,
} from './terminal-service.ts';
import type { TerminalSnapshot } from '../terminal-types.ts';
import { mapSurfError } from './api-errors.ts';

const surfFetcher: MarketPriceFetcher = async ({ symbol, days }) => {
  const client = createSurfClient({ devkit: SURF_DEVKIT });
  return client.marketPrice({ symbol, days: days ?? MARKET_HISTORY_DAYS });
};

const defaultMarketService = createMarketService({
  fetcher: surfFetcher,
});

export function getMarketSnapshot(params?: { forceRefresh?: boolean }) {
  return defaultMarketService.getSnapshot(params);
}

export const klinesApi = createKlinesApi(() => createSurfClient({ devkit: SURF_DEVKIT }));

const clientFactory = () => createSurfClient({ devkit: SURF_DEVKIT });

const SYMBOL_RE = /^[A-Za-z][A-Za-z0-9]{0,14}$/;

type LiqPayload = TerminalSnapshot['liquidation'] & {
  symbol: string;
  price: number | null;
  asOf: number;
};

export const terminalApi = createApiRoute<TerminalParams, TerminalSnapshot>(
  {
    path: TERMINAL_API_PATH,
    name: 'terminal',
    requestTag: TERMINAL_REQUEST_TAG,
    params: {
      symbol: patternParam('symbol', SYMBOL_RE, 'a ticker such as BTC or AAPL or TSLAx', (v) =>
        v.toUpperCase(),
      ),
      kind: enumParam('kind', ASSET_KINDS),
      range: enumParam('range', TERMINAL_TIME_RANGES),
    },
  },
  async (params) => {
    try {
      const data = await loadTerminalSnapshot(clientFactory(), params);
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: mapSurfError(error, 'Terminal snapshot') };
    }
  },
  {
    source: 'Surf terminal aggregate (perp/equity + liquidation tiers)',
    cacheTtlMs: 15_000,
    minRefreshIntervalMs: 3_000,
  },
);

export const liquidationApi = createApiRoute<TerminalParams, LiqPayload>(
  {
    path: LIQUIDATION_API_PATH,
    name: 'liquidation',
    requestTag: LIQUIDATION_REQUEST_TAG,
    params: {
      symbol: patternParam('symbol', SYMBOL_RE, 'a ticker such as BTC', (v) => v.toUpperCase()),
      kind: enumParam('kind', ASSET_KINDS),
      range: enumParam('range', TERMINAL_TIME_RANGES),
    },
  },
  async (params) => {
    try {
      const snap = await loadTerminalSnapshot(clientFactory(), params);
      return {
        ok: true,
        data: {
          ...snap.liquidation,
          symbol: snap.symbol,
          price: snap.price,
          asOf: snap.asOf,
        },
      };
    } catch (error) {
      return { ok: false, error: mapSurfError(error, 'Liquidation snapshot') };
    }
  },
  {
    source: 'Surf liquidation tiers + derived bands',
    cacheTtlMs: 15_000,
    minRefreshIntervalMs: 3_000,
  },
);
