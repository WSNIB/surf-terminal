'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell, MetaFooter, type Freshness } from '@/components/shell/app-shell';
import { Cells, Panel } from '@/components/ui/panel';
import { StaleBanner, StatePanel } from '@/components/ui/state-panel';
import {
  SUPPORTED_SYMBOLS,
  type MarketApiResponse,
  type MarketSymbol,
  type SafeMarketError,
} from '@/lib/market-types';
import { AssetCard } from './asset-card';
import { MarketChart } from './market-chart';

function createNetworkFailureError(): SafeMarketError {
  return {
    code: 'UPSTREAM_UNAVAILABLE',
    status: 503,
    title: 'Local market server unreachable',
    message: 'Could not reach GET /api/market on this loopback instance.',
    hint: 'Verify the local Next.js server is running on 127.0.0.1 and click Try again.',
    retryable: true,
    autoRetry: false,
  };
}

function isSafeMarketError(value: unknown): value is SafeMarketError {
  if (value === null || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.code === 'string' &&
    typeof c.status === 'number' &&
    typeof c.title === 'string' &&
    typeof c.message === 'string' &&
    typeof c.hint === 'string'
  );
}

export function MarketDashboard() {
  const [data, setData] = useState<MarketApiResponse | null>(null);
  const [topError, setTopError] = useState<SafeMarketError | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [selectedSymbol, setSelectedSymbol] = useState<MarketSymbol>('BTC');
  const [klineRefreshSignal, setKlineRefreshSignal] = useState<number>(0);

  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);

  const loadMarket = useCallback(async (forceRefresh: boolean) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    if (forceRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      const url = forceRefresh ? '/api/market?refresh=1' : '/api/market';
      const response = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'X-Surf-Request': 'market-ui',
        },
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => null)) as
        | Partial<MarketApiResponse>
        | { error?: unknown }
        | null;

      if (controller.signal.aborted || reqId !== reqIdRef.current) return;

      if (payload && 'assets' in payload && payload.assets) {
        const typed = payload as MarketApiResponse;
        setData(typed);
        setTopError(typed.error ?? null);
      } else if (payload && 'error' in payload && isSafeMarketError(payload.error)) {
        setTopError(payload.error);
      } else if (!response.ok) {
        setTopError({
          code:
            response.status === 401
              ? 'UNAUTHORIZED'
              : response.status === 402
                ? 'QUOTA_EXCEEDED'
                : 'UPSTREAM_UNAVAILABLE',
          status: response.status,
          title: `Request failed (HTTP ${response.status})`,
          message: 'The market endpoint returned an unexpected error.',
          hint: 'Retry manually once the issue is resolved.',
          retryable: response.status !== 401 && response.status !== 402,
          autoRetry: false,
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (reqId !== reqIdRef.current) return;
      setTopError(createNetworkFailureError());
    } finally {
      if (!controller.signal.aborted && reqId === reqIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadMarket(false);
    return () => abortRef.current?.abort();
  }, [loadMarket]);

  const refresh = useCallback(() => {
    void loadMarket(true);
    setKlineRefreshSignal((n) => n + 1);
  }, [loadMarket]);

  const activeSnapshot = data?.assets[selectedSymbol] ?? null;
  const healthyCount = data
    ? SUPPORTED_SYMBOLS.filter((sym) => data.assets[sym].status === 'ok').length
    : 0;

  const freshness: Freshness =
    loading && !data
      ? { status: 'loading' }
      : data && healthyCount > 0 && topError
        ? { status: 'stale', fetchedAt: data.fetchedAt }
        : data && healthyCount > 0
          ? { status: 'live', fetchedAt: data.fetchedAt, cacheTtlMs: data.cacheTtlMs }
          : { status: 'unavailable' };

  const allFailed = !loading && healthyCount === 0 && topError !== null;

  return (
    <AppShell
      appName="Market"
      crumb="BTC · ETH spot"
      freshness={freshness}
      onRefresh={refresh}
      refreshing={refreshing}
      refreshDisabled={loading}
    >
      {data && healthyCount > 0 && topError ? (
        <StaleBanner
          shownAt={data.fetchedAt}
          error={topError}
          onRetry={refresh}
          retrying={refreshing}
        />
      ) : null}

      {allFailed ? (
        <Panel label="Market unavailable">
          <StatePanel
            kind="error"
            title="Market prices didn’t load"
            error={topError}
            onRetry={refresh}
            retrying={refreshing}
          />
          <MetaFooter
            source={data?.source}
            authModeHint={data?.authModeHint}
            fetchedAt={data?.fetchedAt}
            cached={data?.cached}
          />
        </Panel>
      ) : (
        <>
          <Panel label="Tracked assets">
            <Cells columns="1fr 1fr" mobileColumns="1fr">
              {SUPPORTED_SYMBOLS.map((sym) => (
                <AssetCard
                  key={sym}
                  symbol={sym}
                  snapshot={data?.assets[sym] ?? null}
                  loading={loading}
                  refreshing={refreshing}
                  selected={selectedSymbol === sym}
                  onSelect={setSelectedSymbol}
                  onRetry={refresh}
                />
              ))}
            </Cells>
          </Panel>

          <MarketChart
            symbol={selectedSymbol}
            snapshot={activeSnapshot}
            marketData={data}
            loading={loading}
            refreshing={refreshing}
            refreshSignal={klineRefreshSignal}
            onRetryMarket={refresh}
          />
        </>
      )}
    </AppShell>
  );
}
