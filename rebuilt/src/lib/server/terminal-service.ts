import 'server-only';
import {
  ASSET_KINDS,
  TERMINAL_SYMBOLS,
  TERMINAL_TIME_RANGES,
  type AssetKind,
  type ExchangeLiqRow,
  type LiqChartPoint,
  type LiqOrderRow,
  type PerpVenueSnapshot,
  type TerminalSnapshot,
  type TerminalSymbol,
  type TerminalTimeRange,
} from '../terminal-types.ts';
import { buildEntryGuidance, buildLayers, buildPlaybook, buildProfiles } from './analysis.ts';
import { classifyExchange, PERP_SNAPSHOT_VENUES, tierLabel } from './exchange-tiers.ts';
import { buildLiqBands } from './liq-model.ts';
import { getOiSamples, pushOiSample } from './oi-ring.ts';
import {
  finiteOrNull,
  isRecord,
  nonNegativeOrNull,
  positiveOrNull,
  readDataArray,
  readDataObject,
  textOrNull,
  type SurfDataGetter,
} from './surf-data.ts';

export const TERMINAL_API_PATH = '/api/terminal';
export const TERMINAL_REQUEST_TAG = 'terminal-ui';
export const LIQUIDATION_API_PATH = '/api/liquidation';
export const LIQUIDATION_REQUEST_TAG = 'liquidation-ui';

const COVERAGE_NOTE =
  '一级链上（Surf 清算覆盖）：Hyperliquid / Aster / Lighter。二级 CEX：Binance / OKX / Bybit / Bitget / Gate / HTX / Bitfinex / CoinEx。' +
  '永续 OI/资金费快照仅支持：hyperliquid, binance, okx, bybit, bitget, htx, bitfinex。' +
  'Surf 无逐仓强平热力图；强平带为 OI×杠杆分布估算。';

function one<T>(v: T | T[] | null | undefined): T | null {
  if (v == null) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

type SafeResult =
  | { ok: true; body: unknown }
  | { ok: false; message: string; rateLimited: boolean; error: unknown };

function isRateLimitError(err: unknown, message: string): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return status === 429 || /rate limit/i.test(message);
}

async function safeGet(
  client: SurfDataGetter,
  path: string,
  params: Record<string, string | number | boolean>,
): Promise<SafeResult> {
  try {
    const body = await client.get(path, params);
    return { ok: true, body };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'upstream error';
    return { ok: false, message: message.slice(0, 200), rateLimited: isRateLimitError(err, message), error: err };
  }
}

/**
 * Thrown when Surf rate-limited part of the batch and the core price is missing.
 * The route maps it to HTTP 429 (RATE_LIMITED); failures are never cached, so an
 * empty snapshot is not served for the whole TTL.
 */
export class TerminalRateLimitError extends Error {
  readonly status = 429;
  readonly code = 'RATE_LIMITED';
  constructor() {
    super('rate limit exceeded while loading terminal snapshot');
    this.name = 'TerminalRateLimitError';
  }
}

function detectKind(symbol: string): AssetKind {
  if (/x$/i.test(symbol) && symbol.length > 2) return 'xstock';
  // Common US tickers we treat as equity when not in crypto list
  if (!(TERMINAL_SYMBOLS as readonly string[]).includes(symbol.toUpperCase())) {
    if (/^[A-Z]{1,5}$/.test(symbol)) return 'stock';
  }
  return 'perp';
}

const SKIPPED: SafeResult = { ok: false, message: 'skipped', rateLimited: false, error: null };

function parseExchangeList(body: unknown): ExchangeLiqRow[] {
  const arr = readDataArray(body);
  if (!arr) return [];
  const rows: ExchangeLiqRow[] = [];
  let allTotal: number | null = null;
  for (const raw of arr) {
    if (!isRecord(raw)) continue;
    const exchange = textOrNull(raw.exchange) ?? '';
    const liquidationUsd = nonNegativeOrNull(raw.liquidation_usd) ?? 0;
    if (exchange === 'All') allTotal = liquidationUsd;
    const tier = classifyExchange(exchange);
    rows.push({
      exchange,
      tier,
      tierLabel: tierLabel(tier),
      liquidationUsd,
      longLiquidationUsd: nonNegativeOrNull(raw.long_liquidation_usd) ?? 0,
      shortLiquidationUsd: nonNegativeOrNull(raw.short_liquidation_usd) ?? 0,
      shareOfAll: null,
    });
  }
  if (allTotal && allTotal > 0) {
    for (const r of rows) {
      if (r.exchange !== 'All') r.shareOfAll = r.liquidationUsd / allTotal;
    }
  }
  return rows;
}

function parseLiqChart(body: unknown, exchange: string): LiqChartPoint[] {
  const arr = readDataArray(body);
  if (!arr) return [];
  const tier = classifyExchange(exchange);
  const out: LiqChartPoint[] = [];
  for (const raw of arr) {
    if (!isRecord(raw)) continue;
    const timestamp = finiteOrNull(raw.timestamp);
    if (timestamp == null) continue;
    out.push({
      timestamp,
      longUsd: nonNegativeOrNull(raw.long_liquidation_usd) ?? 0,
      shortUsd: nonNegativeOrNull(raw.short_liquidation_usd) ?? 0,
      exchange,
      tier,
    });
  }
  return out;
}

function parseLiqOrders(body: unknown): LiqOrderRow[] {
  const arr = readDataArray(body);
  if (!arr) return [];
  const out: LiqOrderRow[] = [];
  for (const raw of arr) {
    if (!isRecord(raw)) continue;
    const exchange = textOrNull(raw.exchange) ?? '—';
    out.push({
      exchange,
      tier: classifyExchange(exchange),
      symbol: textOrNull(raw.symbol) ?? '',
      side: textOrNull(raw.side),
      amountUsd: nonNegativeOrNull(raw.usd_value ?? raw.amount_usd ?? raw.liquidation_usd ?? raw.usd_amount),
      price: positiveOrNull(raw.price),
      timestamp: finiteOrNull(raw.timestamp),
    });
    if (out.length >= 40) break;
  }
  return out;
}

function parsePerp(body: unknown, meta: (typeof PERP_SNAPSHOT_VENUES)[number]): PerpVenueSnapshot {
  const data = readDataObject(body);
  if (!data) {
    return {
      exchange: meta.label,
      tier: meta.tier,
      tierLabel: tierLabel(meta.tier),
      pair: '',
      markPrice: null,
      indexPrice: null,
      fundingRate: null,
      fundingRate8h: null,
      openInterestUsd: null,
      openInterestAmount: null,
      ok: false,
      error: 'empty',
    };
  }
  const funding = isRecord(data.funding) ? data.funding : null;
  const oi = isRecord(data.open_interest) ? data.open_interest : null;
  return {
    exchange: meta.label,
    tier: meta.tier,
    tierLabel: tierLabel(meta.tier),
    pair: textOrNull(data.pair) ?? '',
    markPrice: positiveOrNull(funding?.mark_price),
    indexPrice: positiveOrNull(funding?.index_price),
    fundingRate: finiteOrNull(funding?.funding_rate),
    fundingRate8h: finiteOrNull(funding?.funding_rate_8h),
    openInterestUsd: nonNegativeOrNull(oi?.open_interest_usd),
    openInterestAmount: nonNegativeOrNull(oi?.open_interest_amount),
    ok: true,
    error: null,
  };
}

function parseLsr(body: unknown): number | null {
  const arr = readDataArray(body);
  if (!arr || !arr.length) return null;
  const last = arr[arr.length - 1];
  if (!isRecord(last)) return null;
  return positiveOrNull(last.long_short_ratio);
}

function parseOiHistory(body: unknown): { timestamp: number; openInterestUsd: number }[] {
  const arr = readDataArray(body);
  if (!arr) return [];
  const out: { timestamp: number; openInterestUsd: number }[] = [];
  for (const raw of arr) {
    if (!isRecord(raw)) continue;
    const timestamp = finiteOrNull(raw.timestamp);
    const openInterestUsd = nonNegativeOrNull(raw.open_interest_usd);
    if (timestamp == null || openInterestUsd == null) continue;
    out.push({ timestamp, openInterestUsd });
  }
  return out;
}

function parseFearGreed(body: unknown): number | null {
  const data = readDataObject(body) ?? one(readDataArray(body));
  if (!isRecord(data)) return null;
  return finiteOrNull(data.value ?? data.fear_greed_value ?? data.score);
}

function parseEquityMeta(body: unknown, symbol: string) {
  const arr = readDataArray(body);
  const item = arr?.find((x) => isRecord(x) && textOrNull(x.symbol)?.toUpperCase() === symbol) ?? arr?.[0];
  if (!isRecord(item)) return null;
  return {
    symbol,
    name: textOrNull(item.name ?? item.company_name),
    last: positiveOrNull(item.price ?? item.last ?? item.close),
    changePct: finiteOrNull(
      item.day_change_percent ?? item.change_percent ?? item.change_pct ?? item.day_change_pct,
    ),
    marketCap: nonNegativeOrNull(item.market_cap),
    note: 'Surf equity-meta',
  };
}

export interface TerminalParams {
  symbol: string;
  kind: AssetKind;
  range: TerminalTimeRange;
}

export function normalizeTerminalSymbol(raw: string): string {
  return raw.trim().toUpperCase();
}

export async function loadTerminalSnapshot(
  client: SurfDataGetter,
  params: TerminalParams,
): Promise<TerminalSnapshot> {
  const symbol = normalizeTerminalSymbol(params.symbol);
  const kind = params.kind;
  const range = params.range;
  const gaps: string[] = [];
  const sources: { label: string; detail: string }[] = [];

  const pairUsdt = symbol + '/USDT';
  const pairUsdc = symbol + '/USDC';

  // Credit-aware parallel batch
  const [
    priceRes,
    liqExRes,
    lsrRes,
    oiHistRes,
    fgRes,
    ordersRes,
    chartHlRes,
    chartBnRes,
    equityRes,
    ...perpResults
  ] = await Promise.all([
    kind === 'perp'
      ? safeGet(client, '/v1/market/price', { symbol, time_range: '1d' })
      : Promise.resolve(SKIPPED),
    safeGet(client, '/v1/market/liquidation/exchange-list', {
      symbol,
      time_range: range,
      sort_by: 'liquidation_usd',
      order: 'desc',
    }),
    kind === 'perp'
      ? safeGet(client, '/v1/exchange/long-short-ratio', {
          pair: pairUsdt,
          exchange: 'binance',
          interval: '1h',
          limit: 48,
        })
      : Promise.resolve(SKIPPED),
    kind === 'perp'
      ? safeGet(client, '/v1/market/open-interest-history', {
          symbol,
          interval: '1h',
          limit: 48,
        })
      : Promise.resolve(SKIPPED),
    safeGet(client, '/v1/market/fear-greed', {}),
    safeGet(client, '/v1/market/liquidation/order', {
      symbol,
      min_amount: 50000,
      limit: 30,
    }),
    safeGet(client, '/v1/market/liquidation/chart', {
      symbol,
      exchange: 'Hyperliquid',
      interval: '1h',
      limit: 48,
    }),
    safeGet(client, '/v1/market/liquidation/chart', {
      symbol,
      exchange: 'Binance',
      interval: '1h',
      limit: 48,
    }),
    kind === 'stock' || kind === 'xstock'
      ? safeGet(client, '/v1/equity/meta', {
          symbol: kind === 'xstock' ? symbol.replace(/X$/i, '') : symbol,
          include_tokenized: true,
        })
      : Promise.resolve(SKIPPED),
    ...PERP_SNAPSHOT_VENUES.map((v) => {
      if (kind !== 'perp') return Promise.resolve({ ...SKIPPED, venue: v });
      const pair = v.pairQuote === 'USDC' ? pairUsdc : pairUsdt;
      return safeGet(client, '/v1/exchange/perp', { pair, exchange: v.id, fields: 'funding,oi' }).then(
        (r) => ({ ...r, venue: v }),
      );
    }),
  ]);

  // Price
  let price: number | null = null;
  let change24hPct: number | null = null;
  if (priceRes.ok) {
    sources.push({ label: 'market/price', detail: 'Surf USD 现货序列' });
    const arr = readDataArray(priceRes.body);
    if (arr && arr.length) {
      const points: { t: number; v: number }[] = [];
      for (const raw of arr) {
        if (!isRecord(raw)) continue;
        const t = finiteOrNull(raw.timestamp);
        const v = positiveOrNull(raw.value ?? raw.price ?? raw.close);
        if (t != null && v != null) points.push({ t, v });
      }
      points.sort((a, b) => a.t - b.t);
      if (points.length) {
        const lastPt = points[points.length - 1]!;
        price = lastPt.v;
        const cutoff = lastPt.t - 86400;
        const ref = [...points].reverse().find((p) => p.t <= cutoff) ?? points[0]!;
        if (ref.v > 0 && price != null) change24hPct = ((price - ref.v) / ref.v) * 100;
      }
    }
  } else if (kind === 'perp') {
    gaps.push('现货价格序列不可用: ' + priceRes.message);
  }

  // Venues
  const venues: PerpVenueSnapshot[] = [];
  for (const pr of perpResults) {
    const venue = 'venue' in pr ? pr.venue : null;
    if (!venue) continue;
    if (!pr.ok) {
      venues.push({
        exchange: venue.label,
        tier: venue.tier,
        tierLabel: tierLabel(venue.tier),
        pair: '',
        markPrice: null,
        indexPrice: null,
        fundingRate: null,
        fundingRate8h: null,
        openInterestUsd: null,
        openInterestAmount: null,
        ok: false,
        error: pr.message,
      });
      continue;
    }
    sources.push({ label: 'exchange/perp:' + venue.id, detail: '永续资金费+OI' });
    venues.push(parsePerp(pr.body, venue));
  }

  // Prefer mark from venues if spot price missing
  const markFromVenues = venues.map((v) => v.markPrice).find((p) => p != null && p > 0) ?? null;
  if (price == null) price = markFromVenues;

  const fundingRate =
    venues.map((v) => v.fundingRate8h ?? v.fundingRate).find((f) => f != null) ?? null;
  const oiUsd = venues.reduce((sum, v) => sum + (v.openInterestUsd ?? 0), 0) || null;

  // LSR
  let lsr: number | null = null;
  if (lsrRes.ok) {
    sources.push({ label: 'exchange/long-short-ratio', detail: 'Binance 多空比' });
    lsr = parseLsr(lsrRes.body);
  } else if (kind === 'perp') {
    gaps.push('多空比不可用: ' + lsrRes.message);
  }

  // Fear greed
  let fearGreed: number | null = null;
  if (fgRes.ok) {
    sources.push({ label: 'market/fear-greed', detail: '情绪指数' });
    fearGreed = parseFearGreed(fgRes.body);
  }

  // Liquidation exchange list
  let allRow: ExchangeLiqRow | null = null;
  const onchain: ExchangeLiqRow[] = [];
  const cex: ExchangeLiqRow[] = [];
  const unknown: ExchangeLiqRow[] = [];
  if (liqExRes.ok) {
    sources.push({ label: 'market/liquidation/exchange-list', detail: '分所清算量 ' + range });
    for (const row of parseExchangeList(liqExRes.body)) {
      if (row.exchange === 'All') allRow = row;
      else if (row.tier === 'onchain') onchain.push(row);
      else if (row.tier === 'cex') cex.push(row);
      else unknown.push(row);
    }
  } else {
    gaps.push('分所清算列表不可用: ' + liqExRes.message);
  }

  // Charts
  const chart: LiqChartPoint[] = [];
  if (chartHlRes.ok) {
    sources.push({ label: 'liquidation/chart:Hyperliquid', detail: '一级链上清算序列' });
    chart.push(...parseLiqChart(chartHlRes.body, 'Hyperliquid'));
  } else {
    gaps.push('Hyperliquid 清算图: ' + chartHlRes.message);
  }
  if (chartBnRes.ok) {
    sources.push({ label: 'liquidation/chart:Binance', detail: '二级 CEX 清算序列' });
    chart.push(...parseLiqChart(chartBnRes.body, 'Binance'));
  } else {
    gaps.push('Binance 清算图: ' + chartBnRes.message);
  }

  // Orders
  let recentOrders: LiqOrderRow[] = [];
  if (ordersRes.ok) {
    sources.push({ label: 'market/liquidation/order', detail: '大额清算单' });
    recentOrders = parseLiqOrders(ordersRes.body);
  } else {
    gaps.push('大额清算单: ' + ordersRes.message);
  }

  // OI history
  let oiHistory: { timestamp: number; openInterestUsd: number }[] = [];
  if (oiHistRes.ok) {
    sources.push({ label: 'market/open-interest-history', detail: '全网 OI 历史' });
    oiHistory = parseOiHistory(oiHistRes.body);
    if (oiUsd == null && oiHistory.length) {
      // fall through — use last history point below
    }
  }

  const lastOi = oiHistory.length ? oiHistory[oiHistory.length - 1] : undefined;
  const oiResolved =
    oiUsd && oiUsd > 0 ? oiUsd : lastOi ? lastOi.openInterestUsd : null;

  // Equity
  let equity: TerminalSnapshot['equity'] = null;
  const equityKindMismatch =
    (kind === 'stock' || kind === 'xstock') &&
    (TERMINAL_SYMBOLS as readonly string[]).includes(symbol);
  if (equityKindMismatch) {
    gaps.push(
      symbol + ' 是加密货币标的，不适用「' + (kind === 'stock' ? '美股' : 'xStock') + '」类型；请把类型切回「加密永续」。',
    );
  } else if ((kind === 'stock' || kind === 'xstock') && equityRes.ok) {
    sources.push({ label: 'equity/meta', detail: '美股/代币化股票元数据' });
    equity = parseEquityMeta(equityRes.body, symbol);
    if (equity?.last && price == null) price = equity.last;
    if (equity?.changePct != null && change24hPct == null) change24hPct = equity.changePct;
  } else if ((kind === 'stock' || kind === 'xstock') && !equityKindMismatch) {
    gaps.push('equity/meta: ' + ('message' in equityRes ? equityRes.message : 'fail'));
  }

  const batch: SafeResult[] = [
    priceRes, liqExRes, lsrRes, oiHistRes, fgRes, ordersRes, chartHlRes, chartBnRes, equityRes,
    ...perpResults,
  ];
  if (price == null && batch.some((r) => !r.ok && r.rateLimited)) {
    throw new TerminalRateLimitError();
  }

  const bands = buildLiqBands({ markPrice: price, oiUsd: oiResolved, lsr });

  // Ring buffer sample
  const nowSec = Math.floor(Date.now() / 1000);
  pushOiSample({
    symbol,
    ts: nowSec,
    oiUsd: oiResolved,
    lsr,
    price,
    funding: fundingRate,
    longUsd: bands.longOiUsd,
    shortUsd: bands.shortOiUsd,
  });
  const oiRing = getOiSamples(symbol, 120).map((s) => ({
    ts: s.ts,
    oiUsd: s.oiUsd,
    price: s.price,
    lsr: s.lsr,
  }));

  const layers = buildLayers({
    price,
    change24hPct,
    fundingRate,
    lsr,
    oiUsd: oiResolved,
    fearGreed,
    longLiq24h: allRow?.longLiquidationUsd ?? null,
    shortLiq24h: allRow?.shortLiquidationUsd ?? null,
    nearestLongDistPct: bands.nearestLong?.distancePct ?? null,
    nearestShortDistPct: bands.nearestShort?.distancePct ?? null,
  });
  const guidance = buildEntryGuidance({
    symbol,
    kind,
    price,
    change24hPct,
    fundingRate,
    lsr,
    oiUsd: oiResolved,
    fearGreed,
    layers,
    bands,
  });
  const profiles = buildProfiles({ price, layers, kind });
  const playbook = buildPlaybook(layers);

  gaps.push(
    '未接入：TradingView、直接 Hyperliquid/OKX HTTP、Jupiter、钱包自动交易、Postgres oi_samples（已改为内存 ring）。',
  );

  return {
    symbol,
    kind,
    asOf: Date.now(),
    price,
    change24hPct,
    fundingRate,
    lsr,
    oiUsd: oiResolved,
    fearGreed,
    layers,
    guidance,
    profiles,
    playbook,
    venues,
    liquidation: {
      timeRange: range,
      all: allRow,
      onchain,
      cex,
      unknown,
      chart,
      recentOrders,
      bands,
      coverageNote: COVERAGE_NOTE,
    },
    equity,
    oiHistory,
    oiRing,
    contract: {
      symbol,
      kind,
      mark: price,
      direction: guidance.direction,
      nearestLiqLong: bands.nearestLong?.price ?? null,
      nearestLiqShort: bands.nearestShort?.price ?? null,
      disclaimer: bands.disclaimer,
    },
    sources,
    gaps,
  };
}

export { detectKind, TERMINAL_SYMBOLS, TERMINAL_TIME_RANGES, ASSET_KINDS };
