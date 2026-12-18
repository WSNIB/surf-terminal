import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import { api } from './lib/api'
import type { Profile } from './lib/types'
import { Waves, RefreshCw, Activity, Maximize2, Minimize2, GripHorizontal, AlertTriangle } from 'lucide-react'
import { PriceChart } from './components/PriceChart'
import { SegmentedPicker } from './components/SegmentedPicker'
import { TokenPicker } from './components/TokenPicker'
import { StatsBar } from './components/StatsBar'
import { OrderBook } from './components/OrderBook'
import { StrategyPanel } from './components/StrategyPanel'
import { DerivedPanel } from './components/DerivedPanel'
import { ContractPanel } from './components/ContractPanel'
import { XStockInfoCard } from './components/XStockInfoCard'
import { StockInfoCard } from './components/StockInfoCard'
import { LongShortPanel } from './components/LongShortPanel'
import { PlaybookPanel } from './components/PlaybookPanel'
import { PositioningPanel } from './components/PositioningPanel'
import { LiquidationTab } from './components/LiquidationTab'
import { PrimaryMarketPanel } from './components/PrimaryMarketPanel'
import { EquityLayersPanel } from './components/EquityLayersPanel'
import { StockOIPanel } from './components/StockOIPanel'
import { LiqLadderPanel } from './components/LiqLadderPanel'
import { DataLayersPanel } from './components/DataLayersPanel'
import { SourceTag, SourceLine } from './components/SourceTag'
import { SpotHoldingsPanel } from './components/SpotHoldingsPanel'
import { TradingViewTerminal } from './components/TradingViewTerminal'
import { fmtUsd, fmtPct, fmtPrice } from './lib/format'
import { loadDecibelMarkets } from './lib/decibel'
const AutoTradePanel = lazy(() => import('./components/AutoTradePanel').then((m) => ({ default: m.AutoTradePanel })))

const INTERVALS = ['5m', '15m', '1h', '4h', '1d', '1w'] as const
const INTERVAL_LABELS: Record<string, string> = {
  '5m': '5分', '15m': '15分', '1h': '1小时', '4h': '4小时', '1d': '天', '1w': '周',
}

type ReasonType = 'funding' | 'rsi' | 'macd' | 'lsr' | 'fg' | 'mvrv'
const REASONS: Record<ReasonType, { hi: number; lo: number; hiBadge: string; loBadge: string; hiColor: string; loColor: string; fmt: (v: number) => string }> = {
  funding: { hi: 0.0005, lo: -0.0003, hiBadge: '多头过热', loBadge: '空头过热', hiColor: 'text-rose-400', loColor: 'text-emerald-400', fmt: (v) => `${(v * 100).toFixed(4)}%` },
  rsi:     { hi: 70,     lo: 30,      hiBadge: '超买',     loBadge: '超卖',     hiColor: 'text-rose-400', loColor: 'text-emerald-400', fmt: (v) => v.toFixed(2) },
  macd:    { hi: 0,      lo: 0,       hiBadge: '多头动能',   loBadge: '空头动能',   hiColor: 'text-emerald-400', loColor: 'text-rose-400', fmt: (v) => v.toFixed(2) },
  lsr:     { hi: 2.3,    lo: 0.9,     hiBadge: '多头拥挤',   loBadge: '空头拥挤',   hiColor: 'text-rose-400', loColor: 'text-emerald-400', fmt: (v) => v.toFixed(2) },
  fg:      { hi: 75,     lo: 25,      hiBadge: '极度贪婪',   loBadge: '极度恐惧',   hiColor: 'text-rose-400', loColor: 'text-emerald-400', fmt: (v) => v.toFixed(0) },
  mvrv:    { hi: 3,      lo: 1,       hiBadge: '过热',       loBadge: '低估区',     hiColor: 'text-rose-400', loColor: 'text-emerald-400', fmt: (v) => v.toFixed(2) },
}

// Bottom-tab sets are asset-class specific. Perp (crypto) exposes the full
// derivatives suite; xStocks are 24/7 on-chain tracker tokens (no perp order
// flow / funding / liquidations) so they get a DEX-native tab set; real stocks
// are cash equities with a professional-analysis set. The nav renders ONLY the
// set matching the current asset — never the fixed perp array for everything.
const PERP_TABS = [
  { key: 'equity', label: '五层分析' },
  { key: 'reasons', label: '指标解读' },
  { key: 'longshort', label: '全网多空' },
  { key: 'playbook', label: '🎯 主力套路' },
  { key: 'lsr', label: '多空比 24h' },
  { key: 'liq', label: '多空清算带' },
  { key: 'holdings', label: '现货持有量' },
  { key: 'plan', label: '订单计划' },
  { key: 'auto', label: '⚡ 自动交易' },
  { key: 'derived', label: '派生指标' },
  { key: 'contract', label: '输出契约' },
  { key: 'sources', label: '数据源' },
] as const

const XSTOCK_TABS = [
  { key: 'equity', label: '五层分析' },
  { key: 'oi', label: '股票 OI' },
  { key: 'xstock-overview', label: 'xStock 概览' },
  { key: 'holdings', label: '现货持有量' },
  { key: 'premium', label: '溢价/折价' },
  { key: 'liquidity', label: '流动性' },
  { key: 'reserve', label: '足额抵押' },
  { key: 'session', label: '交易时段' },
  { key: 'plan', label: '订单计划' },
  { key: 'derived', label: '派生指标' },
  { key: 'contract', label: '输出契约' },
  { key: 'sources', label: '数据源' },
] as const

const STOCK_TABS = [
  { key: 'equity', label: '五层分析' },
  { key: 'oi', label: '股票 OI' },
  { key: 'stock-analysis', label: '专业分析' },
  { key: 'holdings', label: '现货持有量' },
  { key: 'session', label: '交易时段' },
  { key: 'plan', label: '订单计划' },
  { key: 'derived', label: '派生指标' },
  { key: 'contract', label: '输出契约' },
  { key: 'sources', label: '数据源' },
] as const

type TabKey =
  | typeof PERP_TABS[number]['key']
  | typeof XSTOCK_TABS[number]['key']
  | typeof STOCK_TABS[number]['key']

export default function App() {
  const [mode, setMode] = useState<'guide' | 'tv'>('guide')
  // 一级市场（发行端）与二级市场（已上市交易）是两套完全不同的数据模版。
  const [level, setLevel] = useState<'secondary' | 'primary'>('secondary')
  const [symbol, setSymbol] = useState('BTC')
  const [timeframe, setTimeframe] = useState<typeof INTERVALS[number]>('15m')
  const [selected, setSelected] = useState<string>('balanced')
  const [tab, setTab] = useState<TabKey>('reasons')
  const [chartFullscreen, setChartFullscreen] = useState(false)
  // Decibel 完整永续清单（含传统金融/商品：SKHYNIX/GOLD/SPY/NVDA/MSTR…）异步加载到运行时缓存；
  // 加载完成后 bump 一次以让 marketForSymbol 对这些标的生效（自动交易面板重算）。
  const [, setMktVer] = useState(0)
  useEffect(() => {
    loadDecibelMarkets(api('decibel-markets')).then(() => setMktVer((v) => v + 1))
  }, [])
  // Chart container height (only honored when bottom tabs are present, i.e. not fullscreen)
  const [chartHeight, setChartHeight] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('vs:chartHeight')
      return saved ? Math.max(320, Math.min(900, Number(saved))) : 520
    } catch {
      return 520
    }
  })
  useEffect(() => {
    try { localStorage.setItem('vs:chartHeight', String(chartHeight)) } catch { /* noop */ }
  }, [chartHeight])

  // Esc exits fullscreen
  useEffect(() => {
    if (!chartFullscreen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setChartFullscreen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [chartFullscreen])

  const signalQ = useQuery({
    queryKey: ['signal', symbol],
    queryFn: () => fetch(api(`signal?symbol=${encodeURIComponent(symbol)}`)).then((r) => r.json()),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true, // 后台标签页也持续抓取，保证指导器/自动交易数据最新
    refetchOnWindowFocus: true,
    retry: 3,
    retryDelay: (n) => Math.min(1000 * 2 ** n, 8000),
  })

  const sig = signalQ.data
  const resolvedPair = sig?.pair ?? `${symbol}/USDT`
  const isXStock = !!sig?.is_xstock
  const isStock = !!sig?.is_stock
  const assetKind: 'perp' | 'xstock' | 'stock' = isXStock ? 'xstock' : isStock ? 'stock' : 'perp'

  // Nav renders ONLY the tab set matching the current asset class.
  const visibleTabs = useMemo(
    () => (isXStock ? XSTOCK_TABS : isStock ? STOCK_TABS : PERP_TABS),
    [isXStock, isStock],
  )

  // Reset to the asset's default tab whenever the asset class or symbol changes,
  // so switching BTC → SPCXx never strands the user on a now-invalid tab.
  useEffect(() => {
    setTab('equity')
  }, [isXStock, isStock, sig?.symbol])

  // Defensive: if the active tab isn't in the visible set (e.g. mid-transition),
  // snap to the first valid tab.
  useEffect(() => {
    if (!visibleTabs.some((t) => t.key === tab)) {
      setTab(visibleTabs[0].key)
    }
  }, [tab, visibleTabs])

  const klineQ = useQuery({
    queryKey: ['klines', isXStock || isStock ? `eq:${symbol}` : resolvedPair, timeframe],
    queryFn: () =>
      fetch(
        api(
          isXStock || isStock
            ? `klines?symbol=${encodeURIComponent(symbol)}&interval=${timeframe}&limit=120${isStock ? '&kind=stock' : ''}`
            : `klines?pair=${encodeURIComponent(resolvedPair)}&interval=${timeframe}&limit=120`,
        ),
      ).then((r) => r.json()),
    refetchInterval: 20_000,
    refetchIntervalInBackground: true,
    enabled: !!sig && (isXStock || isStock || !!sig?.pair),
  })
  const profiles: Record<string, Profile> | undefined = sig?.profiles
  const activeProfile = profiles?.[selected]
  const lastUpdated = sig?.timestamp ? new Date(sig.timestamp).toLocaleTimeString() : '—'

  const lsrRaw = sig?.sentiment?.long_short_ratio
  const lsrSeries = useMemo(() => {
    const arr = lsrRaw ?? []
    return arr.map((p: any) => ({ t: p.timestamp * 1000, v: p.long_short_ratio }))
  }, [lsrRaw])
  const lastLsr = lsrRaw && lsrRaw.length ? lsrRaw[lsrRaw.length - 1]?.long_short_ratio : undefined

  return (
    <div className="min-h-screen text-zinc-100 flex flex-col app-shell">
      {/* 唯美暗色背景层（极光 + 网格 + 颗粒），固定在最底层 */}
      <div className="app-aurora" aria-hidden="true" />
      {/* Top mode nav — 合约指导 vs TradingView 终端 */}
      <div className="flex items-center gap-3 px-4 py-2 border-b border-white/5 bg-zinc-900/60">
        <div className="flex items-center gap-1.5">
          <Waves className="w-4 h-4 text-pink-400" />
          <span className="text-sm font-bold tracking-tight">Surf 交易终端</span>
        </div>
        <div className="ml-3 flex items-center gap-1">
          <button
            onClick={() => setMode('guide')}
            className={`px-3 py-1.5 text-xs rounded-md font-semibold ${
              mode === 'guide' ? 'bg-pink-500/20 text-pink-300' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
            }`}
          >
            {isStock ? 'AI 个股指导' : isXStock ? 'AI xStock 指导' : 'AI 合约指导'}
          </button>
          <button
            onClick={() => setMode('tv')}
            className={`px-3 py-1.5 text-xs rounded-md font-semibold ${
              mode === 'tv' ? 'bg-pink-500/20 text-pink-300' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
            }`}
          >
            📈 TradingView 终端
          </button>
        </div>
        {mode === 'guide' && (
          <div className="ml-3 flex items-center gap-1 pl-3 border-l border-white/10">
            <span className="text-[10px] text-zinc-600 mr-1">市场层级</span>
            <button
              onClick={() => setLevel('secondary')}
              className={`px-2.5 py-1 text-[11px] rounded-md font-semibold ${
                level === 'secondary' ? 'bg-emerald-500/20 text-emerald-300' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
              }`}
            >
              二级市场
            </button>
            <button
              onClick={() => setLevel('primary')}
              className={`px-2.5 py-1 text-[11px] rounded-md font-semibold ${
                level === 'primary' ? 'bg-indigo-500/20 text-indigo-300' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
              }`}
            >
              一级市场
            </button>
          </div>
        )}
        {mode === 'tv' && (
          <span className="ml-auto text-[11px] text-zinc-500">实时行情 · 全市场搜索 · 指标 / 私有指标 · 硬核回测</span>
        )}
        {mode === 'guide' && (
          <span className="ml-auto text-[10px] text-zinc-600 hidden md:inline">
            {level === 'secondary' ? '已上市标的 · 行情 / 持仓 / 爆仓 / 策略' : '发行端 · 融资 / 热度 / 解锁 / TGE'}
          </span>
        )}
      </div>

      {mode === 'tv' ? (
        <TradingViewTerminal />
      ) : (
        <>
      {/* OKX backup-channel banner — Surf failed but the redundant CEX feed is live */}
      {sig?.data_source === 'okx_backup' && !isXStock && (
        <div className="flex items-start gap-3 px-4 py-2.5 bg-sky-500/10 border-b border-sky-500/30 text-[12px]">
          <Activity className="w-4 h-4 text-sky-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <div className="font-semibold text-sky-300">
              已切换到 OKX 备用数据源 — 行情仍为实时
            </div>
            <div className="text-sky-200/80 mt-0.5">
              主数据源 (Surf) 暂时不可用，系统已自动切换到 OKX 公共行情接口拉取标记价格、资金费率、K 线与盘口深度，
              交易指导与风控大脑继续正常运行。主源恢复后会自动切回，无需操作。
            </div>
          </div>
        </div>
      )}

      {/* Upstream-down banner — keeps users from thinking the app is broken */}
      {sig?.upstream_down && !isXStock && (
        <div className="flex items-start gap-3 px-4 py-2.5 bg-amber-500/10 border-b border-amber-500/30 text-[12px]">
          <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <div className="font-semibold text-amber-300">
              加密数据源暂时不可用 — Surf API 鉴权失败
            </div>
            <div className="text-amber-200/80 mt-0.5">
              平台 SURF_API_KEY 当前返回 401，所有加密合约行情 (BTC/ETH/SOL …) 暂时无法拉取。这是上游服务问题，等密钥恢复后会自动回灌，无需操作。
              <span className="text-amber-300 ml-1">
                xStocks（如 SPCXx / AAPLx）走独立数据源 (Yahoo + Jupiter)，不受影响，可正常使用 →
              </span>
            </div>
          </div>
          <button
            onClick={() => { signalQ.refetch(); klineQ.refetch() }}
            className="text-[11px] px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold whitespace-nowrap"
          >
            重试
          </button>
        </div>
      )}

      {/* Top header: token picker + stats */}
      <div className="border-b border-white/5 bg-zinc-900/40">
        <div className="flex items-stretch divide-x divide-white/5">
          <div className="px-3 py-1 flex items-center">
            <TokenPicker symbol={symbol} onChange={setSymbol} />
          </div>
          <div className="flex-1 flex items-center overflow-x-auto">
            {sig && !sig.error ? (
              level === 'primary' ? (
                <div className="px-4 py-2 text-[11px] text-zinc-500">
                  一级市场模版 · 仅展示发行端数据，不混入二级行情 / 资金费率 / 未平仓
                </div>
              ) : (
                <StatsBar symbol={sig.symbol} pair={sig.pair} market={sig.market} exchange={sig.exchange} />
              )
            ) : (
              <div className="px-4 py-2 text-sm text-zinc-500">
                {signalQ.isLoading ? `正在加载 ${symbol} 数据…` : sig?.error ? `错误: ${sig.error}` : '—'}
              </div>
            )}
          </div>
          <div className="px-3 flex items-center gap-2 text-[11px] text-zinc-500">
            <Activity className={`w-3 h-3 ${signalQ.isFetching ? 'text-emerald-400 animate-pulse' : ''}`} />
            <span className="font-mono">{lastUpdated}</span>
            <button
              onClick={() => { signalQ.refetch(); klineQ.refetch() }}
              className="p-1 rounded hover:bg-white/10"
              aria-label="refresh"
            >
              <RefreshCw className={`w-3 h-3 ${signalQ.isFetching ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {level === 'primary' ? (
        /* 一级市场模版：全宽，独立于行情/持仓/爆仓体系 */
        <div className="flex-1 overflow-y-auto">
          <PrimaryMarketPanel symbol={sig?.symbol ?? symbol} kind={assetKind} />
        </div>
      ) : (
      <>
      {/* Main 3-column area */}
      <div className="flex-1 flex min-h-0">
        {/* Chart column */}
        <div
          className={
            chartFullscreen
              ? 'fixed inset-0 z-50 bg-zinc-950 flex flex-col'
              : 'flex-1 flex flex-col min-w-0 border-r border-white/5'
          }
        >
          <div className="flex items-center gap-3 px-3 py-2 border-b border-white/5">
            <SegmentedPicker
              options={INTERVALS.map((i) => ({ value: i, label: INTERVAL_LABELS[i] }))}
              value={timeframe}
              onChange={(v) => setTimeframe(v as typeof INTERVALS[number])}
              size="sm"
            />
            <div className="text-[11px] text-zinc-500">
              叠加 <span className="text-pink-400 font-semibold">{activeProfile?.name ?? '—'}</span> 信号线
            </div>
            {chartFullscreen && (
              <div className="ml-2 text-[11px] text-zinc-400 font-mono">
                {sig?.symbol ?? symbol} · {sig?.pair ?? '—'} · {fmtMarkPrice(sig?.market?.mark_price)}
              </div>
            )}
            <div className="ml-auto flex items-center gap-1">
              {isXStock || isStock ? (
                <SourceTag k="yahoo" className="mr-1 hidden lg:inline-flex" />
              ) : (
                <SourceTag k="klines" freq="20s" extra={sig?.market?.exchange_name ?? undefined} className="mr-1 hidden lg:inline-flex" />
              )}
              {!chartFullscreen && (
                <span className="text-[10px] text-zinc-600 mr-1 hidden md:inline">
                  高 {chartHeight}px
                </span>
              )}
              <button
                onClick={() => setChartFullscreen((v) => !v)}
                className="p-1.5 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
                aria-label={chartFullscreen ? 'exit fullscreen' : 'fullscreen'}
                title={chartFullscreen ? '退出全屏 (Esc)' : '全屏 K 线'}
              >
                {chartFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div
            className="flex-1 p-2 min-h-0"
            style={chartFullscreen ? undefined : { height: chartHeight, flex: 'none' }}
          >
            <PriceChart
              candles={klineQ.data?.candles ?? []}
              entry={activeProfile?.entry}
              sl={activeProfile?.stop_loss}
              tp1={activeProfile?.take_profit_1}
              tp2={activeProfile?.take_profit_2}
              direction={activeProfile?.direction}
            />
          </div>
          {!chartFullscreen && (
            <VerticalResizer
              height={chartHeight}
              onChange={(h) => setChartHeight(Math.max(320, Math.min(900, h)))}
            />
          )}
          {!chartFullscreen && (
            <div className="flex-1 min-h-0 border-t border-white/5 overflow-y-auto">
              {assetKind === 'perp' ? (
                <PositioningPanel symbol={sig?.symbol ?? symbol} kind={assetKind} />
              ) : (
                <SpotHoldingsPanel symbol={sig?.symbol ?? symbol} kind={assetKind} />
              )}
            </div>
          )}
        </div>

        {/* Order book / xStock info column */}
        <div className="w-[260px] flex flex-col border-r border-white/5">
          {isXStock && sig?.xstock ? (
            <>
              <div className="flex items-center gap-3 px-3 py-2 border-b border-white/5">
                <div className="text-xs font-semibold text-sky-300">关于此 xStock</div>
                <div className="text-xs text-zinc-500">{sig.xstock.underlying}</div>
              </div>
              <div className="flex-1 overflow-y-auto">
                <XStockInfoCard x={sig.xstock} accuracy={sig.accuracy} market={sig.market} compact />
              </div>
            </>
          ) : isStock && sig?.stock ? (
            <>
              <div className="flex items-center gap-3 px-3 py-2 border-b border-white/5">
                <div className="text-xs font-semibold text-emerald-300">关于此股票</div>
                <div className="text-xs text-zinc-500">{sig.stock.name}</div>
              </div>
              <div className="flex-1 overflow-y-auto">
                <StockInfoCard
                  stock={sig.stock}
                  market={sig.market}
                  analysis={sig.analysis}
                  source={sig.data_source}
                  stale={!!sig.stale}
                />
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-3 px-3 py-2 border-b border-white/5">
                <div className="text-xs font-semibold text-pink-400">订单簿</div>
                <div className="text-xs text-zinc-500">实时</div>
                <SourceTag k="depth" freq="4s" className="ml-auto" />
              </div>
              <div className="flex-1 min-h-0">
                <OrderBook pair={sig?.pair ?? `${symbol}/USDT`} markPrice={sig?.market?.mark_price ?? null} />
              </div>
            </>
          )}
        </div>

        {/* Strategy column */}
        <div className="w-[320px] flex flex-col">
          <div className="flex items-center justify-between px-3 py-2 border-b border-white/5">
            <div className="flex items-center gap-1.5">
              <Waves className="w-4 h-4 text-pink-400" />
              <div className="text-xs font-semibold">{isStock ? 'AI 个股指导' : isXStock ? 'AI xStock 指导' : 'AI 合约指导'}</div>
            </div>
            <DataFreshness ts={sig?.timestamp} fetching={signalQ.isFetching} down={!!sig?.upstream_down} source={sig?.data_source} />
          </div>
          {sig?.error || sig?.data_available === false ? (
            <div className="p-4 text-xs text-amber-400 leading-relaxed">
              ⚠ {sig?.error ?? sig?.no_data_reason ?? '拿不到该标的的行情'}
              <div className="mt-1 text-zinc-500">没有真实行情就不给方向、胜率和开仓点位，请确认代码是否正确，或稍后再试。</div>
            </div>
          ) : profiles ? (
            <StrategyPanel
              symbol={sig.symbol}
              kind={assetKind}
              contextTicker={
                isXStock
                  ? (sig.xstock?.underlying ?? String(sig.symbol ?? symbol).replace(/x$/i, ''))
                  : String(sig.symbol ?? symbol)
              }
              profiles={profiles}
              selected={selected}
              onSelect={setSelected}
              overallDirection={sig.direction}
              overallScore={sig.score}
              confidence={sig.confidence}
              winRate={sig.win_rate}
              analysis={sig.analysis}
              directions={sig.directions ?? null}
              winRateMeta={sig.win_rate_meta ?? null}
              dataSourceLabel={sig.data_source_label ?? null}
            />
          ) : (
            <div className="p-4 text-xs text-zinc-500">正在计算策略…</div>
          )}
        </div>
      </div>

      {/* Bottom tabs */}
      <div className="border-t border-white/5 bg-zinc-900/40">
        <div className="flex items-center gap-1 px-3 pt-1.5 border-b border-white/5">
          {visibleTabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`px-3 py-1.5 text-xs rounded-t ${
                tab === t.key
                  ? 'text-white border-b-2 border-pink-500'
                  : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="px-4 py-3 min-h-[140px] text-sm">
          {!sig ? (
            <div className="text-xs text-zinc-500">加载中…</div>
          ) : tab === 'sources' ? (
            <DataLayersPanel symbol={sig.symbol ?? symbol} />
          ) : tab === 'derived' ? (
            <DerivedPanel symbol={sig.symbol ?? symbol} />
          ) : tab === 'contract' ? (
            <ContractPanel symbol={sig.symbol ?? symbol} />
          ) : tab === 'reasons' ? (
            <ReasonsTab sig={sig} lastLsr={lastLsr} />
          ) : tab === 'longshort' ? (
            <LongShortPanel symbol={sig.symbol} />
          ) : tab === 'playbook' ? (
            <PlaybookPanel symbol={sig.symbol} />
          ) : tab === 'lsr' ? (
            <LsrMini data={lsrSeries} />
          ) : tab === 'liq' ? (
            <LiquidationTab symbol={sig.symbol} markPrice={sig.market?.mark_price ?? null} />
          ) : tab === 'xstock-overview' ? (
            <XStockOverviewTab sig={sig} />
          ) : tab === 'premium' ? (
            <PremiumTab sig={sig} />
          ) : tab === 'liquidity' ? (
            <LiquidityTab sig={sig} />
          ) : tab === 'reserve' ? (
            <ReserveTab sig={sig} />
          ) : tab === 'oi' ? (
            <div className="space-y-3">
              <StockOIPanel
                ticker={
                  isXStock
                    ? (sig.xstock?.underlying ?? String(sig.symbol ?? symbol).replace(/x$/i, ''))
                    : String(sig.symbol ?? symbol)
                }
                displaySymbol={sig.symbol ?? symbol}
              />
              <LiqLadderPanel symbol={sig.symbol ?? symbol} />
            </div>
          ) : tab === 'equity' ? (
            <EquityLayersPanel
              kind={assetKind}
              ticker={
                isXStock
                  ? (sig.xstock?.underlying ?? String(sig.symbol ?? symbol).replace(/x$/i, ''))
                  : String(sig.symbol ?? symbol)
              }
              displaySymbol={sig.symbol ?? symbol}
            />
          ) : tab === 'holdings' ? (
            <SpotHoldingsPanel symbol={sig.symbol ?? symbol} kind={assetKind} />
          ) : tab === 'session' ? (
            <SessionTab sig={sig} kind={assetKind} />
          ) : tab === 'stock-analysis' ? (
            <StockAnalysisTab sig={sig} />
          ) : tab === 'auto' ? (
            <Suspense fallback={<div className="text-xs text-zinc-500">加载自动交易模块…</div>}>
              <AutoTradePanel
                symbol={sig.symbol}
                balanced={profiles?.balanced}
                markPrice={sig.market?.mark_price}
                fundingRate={sig.market?.funding_rate ?? null}
                fundingIntervalHours={sig.market?.funding_interval ?? null}
                atrPct={sig.analysis?.atr_pct ?? null}
                intel={{
                  symbol: sig.symbol,
                  strategyAction: profiles?.balanced?.action ?? 'wait',
                  rsi1h: sig.sentiment?.rsi_1h ?? null,
                  rsi4h: sig.sentiment?.rsi_4h ?? null,
                  macdHist: sig.sentiment?.macd?.macd_hist ?? null,
                  fundingRate: sig.market?.funding_rate ?? null,
                  fundingRising: sig.analysis?.funding_trend?.rising ?? null,
                  lsr: lastLsr ?? null,
                  lsrDelta: null,
                  fearGreed: sig.sentiment?.fear_greed?.value ?? null,
                  mvrv: sig.onchain?.mvrv ?? null,
                  trendStrength: sig.analysis?.trend?.strength ?? null,
                  trendLabel: sig.analysis?.trend?.label ?? null,
                  atrPct: sig.analysis?.atr_pct ?? null,
                  volRatio: sig.analysis?.volume_4h?.ratio ?? null,
                  obImbalance: sig.analysis?.order_book?.imbalance ?? null,
                  liqLongUsd: sig.sentiment?.liquidation_24h?.longUsd ?? null,
                  liqShortUsd: sig.sentiment?.liquidation_24h?.shortUsd ?? null,
                  change24h: sig.market?.change_24h ?? null,
                  playbookSide: sig.playbook?.dominant?.side ?? null,
                  playbookConfidence: sig.playbook?.dominant?.confidence ?? null,
                  playbookName: sig.playbook?.dominant?.name ?? null,
                  primaryBias: sig.playbook?.market_split?.primary_bias ?? null,
                  secondaryBias: sig.playbook?.market_split?.secondary_bias ?? null,
                }}
              />
            </Suspense>
          ) : (
            <PlanTab profile={activeProfile} symbol={sig.symbol} kind={assetKind} />
          )}
        </div>
      </div>
      </>
      )}
        </>
      )}
    </div>
  )
}

function ReasonsTab({ sig, lastLsr }: { sig: any; lastLsr: number | undefined }) {
  return (
    <ul className="grid grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5 text-xs">
      <ReasonRow label="资金费率" value={sig.market.funding_rate} type="funding" />
      <ReasonRow label="RSI 1h" value={sig.sentiment.rsi_1h} type="rsi" />
      <ReasonRow label="RSI 4h" value={sig.sentiment.rsi_4h} type="rsi" />
      <ReasonRow label="MACD 柱" value={sig.sentiment.macd?.macd_hist} type="macd" />
      <ReasonRow label="多空比" value={lastLsr} type="lsr" />
      <ReasonRow label="恐惧贪婪" value={sig.sentiment.fear_greed?.value} type="fg" />
      {sig.onchain?.mvrv != null && (
        <ReasonRow label="链上 MVRV" value={sig.onchain.mvrv} type="mvrv" />
      )}
    </ul>
  )
}

function ReasonRow({
  label,
  value,
  type,
}: {
  label: string
  value: number | null | undefined
  type: ReasonType
}) {
  const cfg = REASONS[type]
  let badge = '中性'
  let color = 'text-zinc-400'
  let fmtVal = '—'
  if (value != null && Number.isFinite(value)) {
    fmtVal = cfg.fmt(value)
    if (value > cfg.hi) { badge = cfg.hiBadge; color = cfg.hiColor }
    else if (value < cfg.lo) { badge = cfg.loBadge; color = cfg.loColor }
  }
  const src: Record<string, string> = { funding: 'perp', rsi: 'indicator', macd: 'indicator', lsr: 'lsr', fg: 'fear_greed', mvrv: 'onchain' }
  return (
    <li className="py-0.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-zinc-500">{label}</span>
        <span className="flex items-center gap-2 font-mono">
          <span>{fmtVal}</span>
          <span className={`text-[10px] ${color}`}>{badge}</span>
        </span>
      </div>
      {src[type] && <SourceTag k={src[type]} freq="随信号 15s" className="mt-0.5" />}
    </li>
  )
}

function LsrMini({ data }: { data: { t: number; v: number }[] }) {
  const { pts, min, max, lastV } = useMemo(() => {
    if (!data.length) return { pts: '', min: 0, max: 0, lastV: 0 }
    const vs = data.map((d) => d.v)
    const mn = Math.min(...vs)
    const mx = Math.max(...vs)
    const range = mx - mn || 1
    const w = 800
    const h = 80
    const p = data
      .map((d, i) => {
        const x = (i / (data.length - 1)) * w
        const y = h - ((d.v - mn) / range) * h
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
    return { pts: p, min: mn, max: mx, lastV: data[data.length - 1].v }
  }, [data])
  if (!data.length) return <div className="text-xs text-zinc-500">—</div>
  return (
    <div>
      <svg viewBox="0 0 800 80" className="w-full h-20" preserveAspectRatio="none">
        <polyline points={pts} fill="none" stroke="#ec4899" strokeWidth="1.5" />
      </svg>
      <div className="flex justify-between text-[10px] text-zinc-500 mt-1 font-mono">
        <span>min {min.toFixed(2)}</span>
        <span className="text-pink-400">现 {lastV.toFixed(2)} — Binance Top Trader</span>
        <span>max {max.toFixed(2)}</span>
      </div>
      <SourceTag k="lsr" extra="binance 1h × 24" className="mt-1" />
    </div>
  )
}

function PlanTab({ profile, symbol, kind }: { profile: Profile | undefined; symbol: string; kind: 'perp' | 'xstock' | 'stock' }) {
  if (!profile) return <div className="text-xs text-zinc-500">—</div>
  if (profile.action === 'wait') {
    return <div className="text-xs text-zinc-500">{profile.name} 当前观望，无订单计划。</div>
  }
  const isLong = profile.action === 'open_long'
  const instrument =
    kind === 'perp' ? `${symbol}/USDT-PERP` : kind === 'xstock' ? `${symbol} · Jupiter DEX` : `${symbol} · 现货`
  const dirLabel = kind === 'perp' ? (isLong ? '开多' : '开空') : isLong ? '做多' : '做空'
  return (
    <div className="text-xs space-y-1 font-mono text-zinc-300">
      <div>
        <span className="text-zinc-500">标的</span> {instrument}
        <span className="ml-3 text-zinc-500">方向</span>{' '}
        <span className={isLong ? 'text-emerald-400' : 'text-rose-400'}>
          {dirLabel}
        </span>
        <span className="ml-3 text-zinc-500">杠杆</span> {profile.leverage}
        <span className="ml-3 text-zinc-500">仓位</span> {profile.sizePct}%
      </div>
      <div>
        <span className="text-zinc-500">市价</span> {fmtNum(profile.entry)}
        <span className="ml-3 text-zinc-500">限价</span>{' '}
        <span className="text-pink-300">{fmtNum(profile.limit_order)}</span>
        <span className="ml-3 text-zinc-500">止损</span>{' '}
        <span className="text-rose-400">{fmtNum(profile.stop_loss)}</span>
        <span className="ml-3 text-zinc-500">TP1</span>{' '}
        <span className="text-emerald-400">{fmtNum(profile.take_profit_1)}</span>
        <span className="ml-3 text-zinc-500">TP2</span>{' '}
        <span className="text-emerald-400">{fmtNum(profile.take_profit_2)}</span>
      </div>
      {profile.price_plan?.liq_context && (
        <div className="text-[10px] pt-0.5">
          <span className="text-zinc-500">清算带校准</span>{' '}
          <span className="text-zinc-300">
            {profile.price_plan.liq_context.sl_source === 'liq_band' && profile.price_plan.liq_context.sl_band
              ? `止损已避开 ${fmtNum(profile.price_plan.liq_context.sl_band.low)}–${fmtNum(profile.price_plan.liq_context.sl_band.high)} 清算带`
              : '止损按波动率设置，未与清算带重叠'}
          </span>
          {profile.price_plan.liq_context.tp_band && (
            <span className="text-emerald-400">
              {' '}· 止盈对齐 {fmtNum(profile.price_plan.liq_context.tp_band.low)}–{fmtNum(profile.price_plan.liq_context.tp_band.high)} 清算带
            </span>
          )}
          {profile.price_plan.liq_context.liq_conflict && (
            <span className="text-rose-400">
              {' '}· ⚠ 强平价落在清算带内
              {profile.price_plan.liq_context.suggested_lev != null ? `，建议 ≤ ${profile.price_plan.liq_context.suggested_lev}x` : ''}
            </span>
          )}
          {profile.price_plan.liq_context.play && (
            <div className="pt-0.5">
              <span className="text-zinc-500">开仓时机</span>{' '}
              <span
                className={
                  profile.price_plan.liq_context.play.verdict === 'go'
                    ? 'text-emerald-400'
                    : profile.price_plan.liq_context.play.verdict === 'avoid'
                      ? 'text-rose-400'
                      : 'text-amber-300'
                }
              >
                {profile.price_plan.liq_context.play.verdict_label}
              </span>
              {profile.price_plan.liq_context.play.entry_hint && (
                <span className="text-zinc-400">
                  {' '}· {profile.price_plan.liq_context.play.entry_hint.label}（{fmtNum(profile.price_plan.liq_context.play.entry_hint.price)}）
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {kind !== 'perp' && (
        <div className="text-[10px] text-zinc-500 pt-0.5">
          {kind === 'xstock'
            ? '注：xStock 为 24/7 链上现货（Jupiter），杠杆/仓位为策略建议的资金管理参数，非永续合约。'
            : '注：美股现货标的，杠杆/仓位为策略建议的资金管理参数，非永续合约。'}
        </div>
      )}
    </div>
  )
}

// ---- Small presentational helpers for the asset-specific tabs ----
function KV({ label, value, valueClass = '', mono = true, title }: { label: string; value: ReactNode; valueClass?: string; mono?: boolean; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-zinc-500">{label}</span>
      <span className={`text-right ${mono ? 'font-mono' : ''} ${valueClass || 'text-zinc-200'}`} title={title}>{value}</span>
    </div>
  )
}

function shortAddr(a?: string | null): string {
  if (!a) return '—'
  return a.length > 16 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

function premiumColor(sev?: string): string {
  return sev === 'wide' ? 'text-amber-300' : sev === 'watch' ? 'text-sky-300' : sev === 'normal' ? 'text-emerald-300' : 'text-zinc-300'
}

// xStock 概览：发行方 / 底层股票 / 规范链和合约地址 / DEX 报价 / 交易时段
function XStockOverviewTab({ sig }: { sig: any }) {
  const x = sig.xstock ?? {}
  const m = sig.market ?? {}
  const auth = sig.accuracy?.authenticity
  return (
    <div className="grid md:grid-cols-2 gap-x-8 gap-y-1 text-xs max-w-3xl">
      <KV label="发行方（唯一真相）" value={x.issuer ?? 'Backed'} mono={false} valueClass="text-emerald-300" />
      <KV label="底层股票" value={x.underlying ?? '—'} valueClass="text-sky-300" />
      <KV label="行业" value={x.sector ?? '—'} mono={false} />
      <KV label="法律形式" value="1:1 tracker certificate" mono={false} />
      <KV label="规范链" value={x.chain ?? 'Solana'} mono={false} />
      <KV label="Solana mint" value={shortAddr(x.canonical_mint)} title={x.canonical_mint} />
      <KV label="DEX 报价（实际成交价）" value={m.dex_price != null ? `$${fmtPrice(m.dex_price)}` : '暂无法计算'} valueClass="text-emerald-300" />
      <KV label="底层股票参考价" value={m.underlying_price != null ? `$${fmtPrice(m.underlying_price)}` : '暂无法计算'} />
      <KV label="报价来源" value={m.price_source === 'jupiter_dex' ? 'Jupiter DEX · Solana' : (m.exchange_name ?? '—')} mono={false} />
      <KV label="当前交易时段" value={m.session?.label ?? '—'} mono={false} valueClass={m.session?.open ? 'text-emerald-300' : 'text-zinc-400'} />
      <div className="md:col-span-2 mt-1 text-[11px] text-amber-300/80 bg-amber-500/5 border border-amber-500/20 rounded p-2">
        {auth === 'verified' ? '✓ 链上 mint 与 Backed 规范地址一致（官方代币）。' : auth === 'mismatch' ? '⚠ 链上 mint 与规范地址不一致 —— 疑似仿盘，勿交易。' : 'ℹ 无规范 mint 可锚定，已回退依赖 Jupiter 验证列表。'}
        {' '}xStock 24×7 链上交易，与同名股票永续为不同资产，勿混用地址。
      </div>
    </div>
  )
}

// 溢价/折价：DEX 价 vs 底层股票参考价；底层不可用时显示“暂无法计算”，不得用 0 代替
function PremiumTab({ sig }: { sig: any }) {
  const m = sig.market ?? {}
  const dex = m.dex_price
  const under = m.underlying_price
  const prem = m.dex_premium_pct
  const canCompute = dex != null && under != null && Number.isFinite(prem)
  const sev = sig.accuracy?.premium_severity
  return (
    <div className="max-w-md space-y-2 text-xs">
      <KV label="xStock DEX 价格" value={dex != null ? `$${fmtPrice(dex)}` : '暂无法计算'} valueClass="text-emerald-300" />
      <KV label="底层股票参考价" value={under != null ? `$${fmtPrice(under)}` : '暂无法计算'} />
      <KV
        label="溢价 / 折价"
        value={canCompute ? `${prem >= 0 ? '溢价' : '折价'} ${(Math.abs(prem) * 100).toFixed(2)}%` : '暂无法计算'}
        valueClass={canCompute ? premiumColor(sev) : 'text-zinc-500'}
      />
      {sig.accuracy?.premium_label && canCompute && (
        <div className={`text-[11px] ${premiumColor(sev)}`}>{sig.accuracy.premium_label}</div>
      )}
      <div className="text-[11px] text-zinc-500 bg-zinc-900/50 border border-white/5 rounded p-2 mt-1">
        {canCompute
          ? '溢价/折价 = (DEX 价 − 底层股票参考价) / 底层股票参考价。美股休市或链上流动性偏低时偏离会放大，属正常现象；大幅偏离时留意套利与流动性风险。'
          : '底层股票参考价当前不可用（如数据源限流），无法计算溢价/折价 —— 已显示“暂无法计算”，不会用 0 代替以免误导。'}
      </div>
    </div>
  )
}

// 流动性：DEX 流动性 / 24h 成交额 / 持有人 / 近端价格变化
function LiquidityTab({ sig }: { sig: any }) {
  const m = sig.market ?? {}
  const hasAny = m.dex_liquidity_usd != null || m.dex_volume_24h_usd != null || m.dex_holders != null
  if (!hasAny) return <div className="text-xs text-zinc-500">暂无 DEX 流动性数据（可能未在 Jupiter 索引或数据源限流）。</div>
  const chgColor = (v: any) => (v == null ? 'text-zinc-400' : v >= 0 ? 'text-emerald-400' : 'text-rose-400')
  return (
    <div className="max-w-md space-y-1.5 text-xs">
      <KV label="DEX 流动性" value={m.dex_liquidity_usd != null ? fmtUsd(m.dex_liquidity_usd) : '暂无法计算'} valueClass="text-sky-300" />
      <KV label="24h 链上成交额" value={m.dex_volume_24h_usd != null ? fmtUsd(m.dex_volume_24h_usd) : '暂无法计算'} />
      <KV label="持有人数" value={m.dex_holders != null ? m.dex_holders.toLocaleString() : '暂无法计算'} />
      <KV label="1h 价格变化" value={m.dex_change_1h != null ? fmtPct(m.dex_change_1h, 2) : '—'} valueClass={chgColor(m.dex_change_1h)} />
      <KV label="6h 价格变化" value={m.dex_change_6h != null ? fmtPct(m.dex_change_6h, 2) : '—'} valueClass={chgColor(m.dex_change_6h)} />
      <div className="text-[11px] text-zinc-500 mt-1">流动性/成交额过低会放大 DEX 价格与底层股票的偏离，进出场需注意滑点。</div>
    </div>
  )
}

// 足额抵押：储备模型 / 真伪校验 / 发行方去重
function ReserveTab({ sig }: { sig: any }) {
  const x = sig.xstock ?? {}
  const acc = sig.accuracy ?? {}
  const auth = acc.authenticity
  const others = acc.other_issuers ?? []
  return (
    <div className="max-w-2xl space-y-2 text-xs">
      <div className="text-[11px] text-emerald-300/90 bg-emerald-500/5 border border-emerald-500/20 rounded p-2">
        <span className="font-semibold">足额抵押模型：</span>{x.reserve_model ?? '1:1 tracker certificate · Chainlink PoR + 链上供应量核验'}
      </div>
      <KV label="真伪校验" mono={false}
        value={auth === 'verified' ? '✓ 已核验 · Backed 官方代币' : auth === 'mismatch' ? '⚠ mint 不一致 · 疑似仿盘' : 'ℹ 依赖 Jupiter 验证列表'}
        valueClass={auth === 'verified' ? 'text-emerald-300' : auth === 'mismatch' ? 'text-rose-300' : 'text-zinc-400'} />
      <KV label="链上 mint（实际）" value={shortAddr(acc.mint)} title={acc.mint} />
      <KV label="规范 mint（Backed）" value={shortAddr(acc.canonical_mint ?? x.canonical_mint)} title={acc.canonical_mint ?? x.canonical_mint} />
      {acc.copycat && <div className="text-[11px] text-rose-300">⚠ 市值或成交量过低，疑似山寨/仿盘。</div>}
      {others.length > 0 && (
        <div className="text-[11px] text-zinc-500 leading-relaxed">
          <span className="text-zinc-400">发行方去重：</span>Backed ≠ {others.join(' / ')}。同名标的不同发行方，地址与储备不同，勿混用。
        </div>
      )}
      {x.us_restricted && (
        <div className="text-[11px] text-rose-300/80 bg-rose-500/5 border border-rose-500/15 rounded p-2">
          合规限制：禁止美国公民/居民/纳税人持有交易（未按美国证券法注册）。
        </div>
      )}
    </div>
  )
}

// 交易时段：xStock 24/7 链上 vs 美股开市；股票为美股时段
function SessionTab({ sig, kind }: { sig: any; kind: 'perp' | 'xstock' | 'stock' }) {
  const m = sig.market ?? {}
  const s = m.session ?? {}
  return (
    <div className="max-w-md space-y-2 text-xs">
      <KV label="当前时段" mono={false} value={s.label ?? '—'} valueClass={s.open ? 'text-emerald-300' : 'text-amber-300'} />
      <KV label="美股是否开市" mono={false} value={s.open ? '开市中' : '休市'} valueClass={s.open ? 'text-emerald-300' : 'text-zinc-400'} />
      <KV label="报价来源" mono={false} value={m.price_source === 'jupiter_dex' ? 'Jupiter DEX（链上·24/7）' : (m.exchange_name ?? 'US')} />
      <div className="text-[11px] text-zinc-500 bg-zinc-900/50 border border-white/5 rounded p-2 mt-1">
        {kind === 'xstock'
          ? 'xStock 在 Solana 上 24×7 交易，美股休市/盘后时 DEX 价会脱离底层股票独立波动，与真实股价产生基差；策略在非交易时段自动下调信号权重。'
          : '美股常规时段 09:30–16:00（美东），盘前/盘后流动性较低、点差更大；策略在非交易时段自动下调信号权重。'}
      </div>
    </div>
  )
}

// 真实股票·专业分析：趋势 / 相对强度 / 均线 / 动量 / 支撑压力 / RSI / MACD
function StockAnalysisTab({ sig }: { sig: any }) {
  const a = sig.analysis ?? {}
  const se = sig.sentiment ?? {}
  const bench = sig.stock?.benchmark ?? 'SPY'
  const signColor = (v: any) => (v == null ? 'text-zinc-400' : v > 0 ? 'text-emerald-400' : 'text-rose-400')
  const macdHist = se.macd?.macd_hist
  return (
    <div className="grid md:grid-cols-2 gap-x-8 gap-y-1 text-xs max-w-3xl">
      <KV label="趋势" mono={false} value={a.trend?.label ?? '—'} valueClass={a.trend?.strength > 0 ? 'text-emerald-400' : a.trend?.strength < 0 ? 'text-rose-400' : 'text-zinc-300'} />
      <KV label={`相对 ${bench}（20日）`} value={a.rel_strength != null ? `${fmtPct(a.rel_strength, 2)} ${a.rel_strength > 0 ? '领涨' : '落后'}` : '—'} valueClass={signColor(a.rel_strength)} />
      <KV label="SMA50" value={a.sma50 != null ? `$${fmtPrice(a.sma50)}` : '—'} />
      <KV label="SMA200 偏离" value={a.price_vs_sma200 != null ? fmtPct(a.price_vs_sma200, 2) : '—'} valueClass={signColor(a.price_vs_sma200)} />
      <KV label="20日动量" value={a.momentum != null ? fmtPct(a.momentum, 2) : '—'} valueClass={signColor(a.momentum)} />
      <KV label="ATR 波动率" value={a.atr_pct != null ? fmtPct(a.atr_pct, 2) : '—'} />
      <KV label="支撑 / 压力" value={`${a.support != null ? '$' + fmtPrice(a.support) : '—'} / ${a.resistance != null ? '$' + fmtPrice(a.resistance) : '—'}`} />
      <KV label="RSI 短线 / 日线" value={`${se.rsi_15m != null ? se.rsi_15m.toFixed(1) : (se.rsi_1h != null ? se.rsi_1h.toFixed(1) : '—')} / ${se.rsi_1d != null ? se.rsi_1d.toFixed(1) : '—'}`} />
      <KV label="MACD 柱" value={macdHist != null ? macdHist.toFixed(3) : '—'} valueClass={signColor(macdHist)} />
      <KV label="距 52 周高/低" value={`${a.dist_from_high_pct != null ? fmtPct(a.dist_from_high_pct, 1) : '—'} / ${a.dist_from_low_pct != null ? fmtPct(a.dist_from_low_pct, 1) : '—'}`} />
    </div>
  )
}

// Live data-age indicator for the AI guidance header — keeps users confident the
// contract-guidance feed is current. Ticks every second; turns amber when stale.
function DataFreshness({ ts, fetching, down, source }: { ts?: number; fetching: boolean; down: boolean; source?: string }) {
  const [, force] = useState(0)
  useEffect(() => {
    const id = setInterval(() => force((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [])
  if (down) {
    return <div className="text-[10px] text-amber-400 font-semibold">数据源异常 · 重试中</div>
  }
  if (!ts) {
    return <div className="text-[10px] text-zinc-500">连接中…</div>
  }
  const age = Math.max(0, Math.round((Date.now() - ts) / 1000))
  const stale = age > 45
  const color = stale ? 'text-amber-400' : fetching ? 'text-emerald-400' : 'text-zinc-400'
  const isBackup = source === 'okx_backup'
  return (
    <div className="flex items-center gap-1.5">
      {isBackup && (
        <span className="text-[9px] px-1 py-0.5 rounded bg-sky-500/15 text-sky-300 font-semibold border border-sky-500/30">
          OKX 备用源
        </span>
      )}
      <div className={`flex items-center gap-1 text-[10px] font-mono ${color}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${stale ? 'bg-amber-400' : 'bg-emerald-400'} ${fetching ? 'animate-pulse' : ''}`} />
        {stale ? `数据 ${age}s 未更新` : age <= 1 ? '实时' : `${age}s 前 · 实时同步`}
      </div>
    </div>
  )
}

function fmtNum(v: number | null | undefined): string {
  if (v == null) return '—'
  return v >= 1000 ? v.toFixed(1) : v.toFixed(4)
}

function fmtMarkPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const dp = v >= 1000 ? 2 : v >= 1 ? 4 : 8
  return '$' + v.toLocaleString(undefined, { maximumFractionDigits: dp })
}

// Vertical drag handle — sits below the chart, lets the user grow/shrink chart height.
function VerticalResizer({ height, onChange }: { height: number; onChange: (h: number) => void }) {
  const draggingRef = useRef(false)
  const startYRef = useRef(0)
  const startHRef = useRef(height)
  const [hover, setHover] = useState(false)

  useEffect(() => {
    function onMove(e: MouseEvent) {
      if (!draggingRef.current) return
      const dy = e.clientY - startYRef.current
      onChange(startHRef.current + dy)
    }
    function onUp() {
      if (draggingRef.current) {
        draggingRef.current = false
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [onChange])

  function onDown(e: React.MouseEvent) {
    e.preventDefault()
    draggingRef.current = true
    startYRef.current = e.clientY
    startHRef.current = height
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }

  return (
    <div
      onMouseDown={onDown}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className={`group h-2 cursor-row-resize flex items-center justify-center border-t border-white/5 ${
        hover ? 'bg-pink-500/10' : 'bg-zinc-900/40'
      } transition`}
      title="拖动调整 K 线高度"
    >
      <GripHorizontal className={`w-4 h-4 ${hover ? 'text-pink-400' : 'text-zinc-600'}`} />
    </div>
  )
}




