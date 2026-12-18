import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { PriceChart } from './PriceChart'
import {
  Search, TrendingUp, TrendingDown, Lock, Loader2, LineChart as LineChartIcon,
  BarChart3, KeyRound, Sparkles, X, RefreshCw,
} from 'lucide-react'

// TradingView 内部 timeframe 编码：数字=分钟，D=日，W=周，M=月
const TF_OPTIONS = [
  { value: '5', label: '5分' },
  { value: '15', label: '15分' },
  { value: '60', label: '1小时' },
  { value: '240', label: '4小时' },
  { value: 'D', label: '日线' },
  { value: 'W', label: '周线' },
] as const

type MarketResult = { id: string; symbol: string; exchange: string; description: string; type: string; currency?: string }
type IndicatorResult = { id: string; version: string; name: string; author: string; access: string; image?: string }

function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const dp = Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 4 : 6
  return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: dp })
}
function fmtNum(v: number | null | undefined, dp = 2): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return v.toLocaleString(undefined, { maximumFractionDigits: dp })
}
function pctColor(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'text-zinc-400'
  return v >= 0 ? 'text-emerald-400' : 'text-rose-400'
}

export function TradingViewTerminal() {
  const [symbol, setSymbol] = useState('BINANCE:BTCUSDT')
  const [symbolLabel, setSymbolLabel] = useState('Bitcoin / TetherUS')
  const [timeframe, setTimeframe] = useState<string>('60')

  // 已加载的指标（含策略回测）
  const [indicator, setIndicator] = useState<IndicatorResult | null>(null)

  // ---- 鉴权状态：决定指标 / 私有指标 / 回测是否可用 ----
  const statusQ = useQuery({
    queryKey: ['tv-status'],
    queryFn: () => fetch(api('tv-status')).then((r) => r.json()),
    staleTime: 60_000,
  })
  const authed: boolean = !!statusQ.data?.authed

  // ---- 实时报价（5s 轮询）----
  const quoteQ = useQuery({
    queryKey: ['tv-quote', symbol],
    queryFn: () => fetch(api(`tv-quote?symbol=${encodeURIComponent(symbol)}`)).then((r) => r.json()),
    refetchInterval: 5_000,
    refetchIntervalInBackground: true,
  })
  const quote = quoteQ.data && !quoteQ.data.error ? quoteQ.data : null

  // ---- K 线（15s 轮询）----
  const chartQ = useQuery({
    queryKey: ['tv-chart', symbol, timeframe],
    queryFn: () =>
      fetch(api(`tv-chart?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&range=300`)).then((r) => r.json()),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
  })
  const candles = useMemo(() => {
    const periods = chartQ.data?.periods ?? []
    return periods.map((p: any) => ({
      timestamp: p.time,
      open: p.open,
      high: p.high,
      low: p.low,
      close: p.close,
      volume: p.volume ?? 0,
    }))
  }, [chartQ.data])

  // ---- 指标数据（选中指标后拉取）----
  const indicatorQ = useQuery({
    queryKey: ['tv-indicator', symbol, timeframe, indicator?.id, indicator?.version],
    queryFn: () =>
      fetch(
        api(
          `tv-indicator?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&range=300&id=${encodeURIComponent(
            indicator!.id,
          )}&version=${encodeURIComponent(indicator!.version)}`,
        ),
      ).then((r) => r.json()),
    enabled: !!indicator && authed,
    refetchInterval: 30_000,
  })

  return (
    <div className="flex-1 flex min-h-0">
      {/* 左侧：搜索 + 标的 / 指标列表 */}
      <div className="w-[300px] flex flex-col border-r border-white/5 min-h-0">
        <SearchPanel
          authed={authed}
          onPickMarket={(m) => {
            setSymbol(m.id)
            setSymbolLabel(m.description || m.symbol)
          }}
          onPickIndicator={(i) => setIndicator(i)}
          activeIndicatorId={indicator?.id}
        />
      </div>

      {/* 中间：报价 + K 线 + 指标数据 */}
      <div className="flex-1 flex flex-col min-w-0 border-r border-white/5 min-h-0 overflow-y-auto">
        <QuoteHeader
          symbol={symbol}
          label={symbolLabel}
          quote={quote}
          loading={quoteQ.isLoading}
          fetching={quoteQ.isFetching}
          timeframe={timeframe}
          onTimeframe={setTimeframe}
        />
        <div className="p-2">
          {chartQ.isLoading ? (
            <div className="h-[360px] flex items-center justify-center text-sm text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin mr-2" /> 正在从 TradingView 拉取 K 线…
            </div>
          ) : candles.length ? (
            <PriceChart candles={candles} />
          ) : (
            <div className="h-[360px] flex items-center justify-center text-sm text-zinc-500">
              暂无 K 线数据 · 换个标的试试（例如 BINANCE:ETHUSDT / NASDAQ:AAPL）
            </div>
          )}
        </div>

        {/* 指标结果区 */}
        {indicator && (
          <IndicatorResultPanel
            indicator={indicator}
            authed={authed}
            query={indicatorQ}
            onClose={() => setIndicator(null)}
          />
        )}
      </div>

      {/* 右侧：鉴权状态 + 回测报告 */}
      <div className="w-[340px] flex flex-col min-h-0 overflow-y-auto">
        <AuthBanner status={statusQ.data} loading={statusQ.isLoading} onRetry={() => statusQ.refetch()} />
        <BacktestPanel indicator={indicator} authed={authed} query={indicatorQ} />
      </div>
    </div>
  )
}

// ============ 搜索面板（标的 + 指标 + 私有指标）============
function SearchPanel({
  authed,
  onPickMarket,
  onPickIndicator,
  activeIndicatorId,
}: {
  authed: boolean
  onPickMarket: (m: MarketResult) => void
  onPickIndicator: (i: IndicatorResult) => void
  activeIndicatorId?: string
}) {
  const [mode, setMode] = useState<'market' | 'indicator' | 'private'>('market')
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 350)
    return () => clearTimeout(t)
  }, [q])

  const searchQ = useQuery({
    queryKey: ['tv-search', mode, debounced],
    queryFn: () =>
      fetch(api(`tv-search?q=${encodeURIComponent(debounced)}&type=${mode}`)).then((r) => r.json()),
    enabled: (mode === 'market' || mode === 'indicator') && debounced.length >= 1,
  })

  const privateQ = useQuery({
    queryKey: ['tv-private'],
    queryFn: () => fetch(api('tv-private')).then((r) => r.json()),
    enabled: mode === 'private' && authed,
  })

  return (
    <>
      <div className="flex items-center gap-1 px-2 pt-2">
        <TabBtn active={mode === 'market'} onClick={() => setMode('market')} icon={<LineChartIcon className="w-3.5 h-3.5" />}>
          标的
        </TabBtn>
        <TabBtn active={mode === 'indicator'} onClick={() => setMode('indicator')} icon={<Sparkles className="w-3.5 h-3.5" />}>
          指标
        </TabBtn>
        <TabBtn active={mode === 'private'} onClick={() => setMode('private')} icon={<Lock className="w-3.5 h-3.5" />}>
          私有
        </TabBtn>
      </div>

      {mode !== 'private' && (
        <div className="p-2">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={mode === 'market' ? '搜索标的 如 BTC / AAPL / EURUSD' : '搜索指标 如 RSI / MACD / Supertrend'}
              className="w-full bg-zinc-900 border border-white/10 rounded pl-8 pr-2 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-pink-500/50"
            />
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-2 pb-2 min-h-0">
        {mode === 'market' && (
          <ResultList
            loading={searchQ.isFetching}
            empty={debounced.length < 1 ? '输入关键词开始搜索' : '无结果'}
            items={searchQ.data?.results ?? []}
            render={(m: MarketResult) => (
              <button
                key={m.id}
                onClick={() => onPickMarket(m)}
                className="w-full text-left px-2 py-1.5 rounded hover:bg-white/5 group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-100">{m.symbol}</span>
                  <span className="text-[9px] px-1 py-0.5 rounded bg-zinc-800 text-zinc-400">{m.type}</span>
                </div>
                <div className="text-[10px] text-zinc-500 truncate">{m.exchange} · {m.description}</div>
              </button>
            )}
          />
        )}

        {mode === 'indicator' && (
          <ResultList
            loading={searchQ.isFetching}
            empty={debounced.length < 1 ? '输入关键词搜索指标' : '无结果'}
            items={searchQ.data?.results ?? []}
            render={(i: IndicatorResult) => (
              <button
                key={`${i.id}@${i.version}`}
                onClick={() => onPickIndicator(i)}
                className={`w-full text-left px-2 py-1.5 rounded hover:bg-white/5 ${activeIndicatorId === i.id ? 'bg-pink-500/10 ring-1 ring-pink-500/40' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-100 truncate">{i.name}</span>
                  <AccessBadge access={i.access} />
                </div>
                <div className="text-[10px] text-zinc-500 truncate">{i.author?.replace(/@/g, '') || '—'}</div>
              </button>
            )}
          />
        )}

        {mode === 'private' && (
          !authed ? (
            <div className="text-[11px] text-amber-300/80 bg-amber-500/5 border border-amber-500/20 rounded p-2 mt-1">
              私有 / 邀请制指标需要登录 TradingView。请在环境变量设置 <span className="font-mono">TV_SESSION</span> 与 <span className="font-mono">TV_SIGNATURE</span> 后重试。
            </div>
          ) : (
            <ResultList
              loading={privateQ.isFetching}
              empty={privateQ.data?.error ? String(privateQ.data.error) : '账号下暂无私有 / 邀请制指标'}
              items={privateQ.data?.results ?? privateQ.data ?? []}
              render={(i: IndicatorResult) => (
                <button
                  key={`${i.id}@${i.version}`}
                  onClick={() => onPickIndicator(i)}
                  className={`w-full text-left px-2 py-1.5 rounded hover:bg-white/5 ${activeIndicatorId === i.id ? 'bg-pink-500/10 ring-1 ring-pink-500/40' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-100 truncate">{i.name}</span>
                    <span className="text-[9px] px-1 py-0.5 rounded bg-purple-500/20 text-purple-300 flex items-center gap-0.5">
                      <Lock className="w-2.5 h-2.5" /> 私有
                    </span>
                  </div>
                </button>
              )}
            />
          )
        )}
      </div>
    </>
  )
}

function TabBtn({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] rounded ${
        active ? 'bg-pink-500/15 text-pink-300 font-semibold' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
      }`}
    >
      {icon}
      {children}
    </button>
  )
}

function AccessBadge({ access }: { access?: string }) {
  const isOpen = access === 'open_source'
  const isClosed = access === 'closed_source'
  const label = isOpen ? '开源' : isClosed ? '闭源' : access === 'invite_only' ? '邀请制' : (access ?? '—')
  const cls = isOpen
    ? 'bg-emerald-500/15 text-emerald-300'
    : access === 'invite_only'
    ? 'bg-purple-500/20 text-purple-300'
    : 'bg-zinc-800 text-zinc-400'
  return <span className={`text-[9px] px-1 py-0.5 rounded whitespace-nowrap ${cls}`}>{label}</span>
}

function ResultList<T>({
  loading,
  empty,
  items,
  render,
}: {
  loading: boolean
  empty: string
  items: T[]
  render: (item: T) => React.ReactNode
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-zinc-500 px-2 py-3">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> 搜索中…
      </div>
    )
  }
  if (!items?.length) {
    return <div className="text-[11px] text-zinc-600 px-2 py-3">{empty}</div>
  }
  return <div className="space-y-0.5">{items.map(render)}</div>
}

// ============ 报价头 + 时间周期 ============
function QuoteHeader({
  symbol,
  label,
  quote,
  loading,
  fetching,
  timeframe,
  onTimeframe,
}: {
  symbol: string
  label: string
  quote: any
  loading: boolean
  fetching: boolean
  timeframe: string
  onTimeframe: (v: string) => void
}) {
  const up = quote?.changePct != null && quote.changePct >= 0
  return (
    <div className="border-b border-white/5 px-3 py-2">
      <div className="flex items-center gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-zinc-100 font-mono">{symbol}</span>
            <span className={`flex items-center gap-1 text-[10px] ${fetching ? 'text-emerald-400' : 'text-zinc-600'}`}>
              <span className={`w-1.5 h-1.5 rounded-full bg-emerald-400 ${fetching ? 'animate-pulse' : 'opacity-40'}`} />
              TradingView 实时
            </span>
          </div>
          <div className="text-[10px] text-zinc-500 truncate max-w-[280px]">{label}</div>
        </div>

        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin text-zinc-500" />
        ) : quote ? (
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono text-zinc-50">{fmtPrice(quote.last)}</span>
            <span className={`flex items-center gap-1 text-sm font-mono ${pctColor(quote.changePct)}`}>
              {up ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
              {quote.change != null ? `${quote.change >= 0 ? '+' : ''}${fmtPrice(quote.change)}` : '—'}
              {quote.changePct != null ? ` (${quote.changePct >= 0 ? '+' : ''}${quote.changePct.toFixed(2)}%)` : ''}
            </span>
            {quote.currency && <span className="text-[10px] text-zinc-500">{quote.currency}</span>}
          </div>
        ) : (
          <span className="text-xs text-zinc-500">报价加载中…</span>
        )}

        <div className="ml-auto flex items-center gap-0.5">
          {TF_OPTIONS.map((tf) => (
            <button
              key={tf.value}
              onClick={() => onTimeframe(tf.value)}
              className={`px-2 py-1 text-[11px] rounded ${
                timeframe === tf.value ? 'bg-pink-500/20 text-pink-300 font-semibold' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>
      </div>

      {quote && (
        <div className="flex items-center gap-4 mt-1.5 text-[10px] text-zinc-500 font-mono flex-wrap">
          <span>开 <span className="text-zinc-300">{fmtPrice(quote.open)}</span></span>
          <span>高 <span className="text-emerald-400">{fmtPrice(quote.high)}</span></span>
          <span>低 <span className="text-rose-400">{fmtPrice(quote.low)}</span></span>
          <span>昨收 <span className="text-zinc-300">{fmtPrice(quote.prevClose)}</span></span>
          <span>量 <span className="text-zinc-300">{fmtNum(quote.volume, 2)}</span></span>
          {quote.exchange && <span className="text-zinc-600">{quote.exchange}</span>}
        </div>
      )}
    </div>
  )
}

// ============ 指标结果（绘图值）============
function IndicatorResultPanel({
  indicator,
  authed,
  query,
  onClose,
}: {
  indicator: IndicatorResult
  authed: boolean
  query: ReturnType<typeof useQuery<any>>
  onClose: () => void
}) {
  const data = query.data
  const needAuth = !authed || data?.needAuth
  return (
    <div className="border-t border-white/5">
      <div className="flex items-center gap-2 px-3 py-2 bg-zinc-900/40">
        <Sparkles className="w-3.5 h-3.5 text-pink-400" />
        <span className="text-xs font-semibold text-zinc-100 truncate">{indicator.name}</span>
        <AccessBadge access={indicator.access} />
        <button onClick={onClose} className="ml-auto p-1 rounded hover:bg-white/10 text-zinc-500 hover:text-zinc-200">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="px-3 py-2">
        {needAuth ? (
          <div className="text-[11px] text-amber-300/80 bg-amber-500/5 border border-amber-500/20 rounded p-2">
            <KeyRound className="w-3.5 h-3.5 inline mr-1" />
            加载指标数据需要登录 TradingView。请设置 <span className="font-mono">TV_SESSION</span> / <span className="font-mono">TV_SIGNATURE</span> 环境变量。
          </div>
        ) : query.isFetching ? (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> 计算指标中…
          </div>
        ) : data?.error ? (
          <div className="text-[11px] text-rose-300 bg-rose-500/5 border border-rose-500/20 rounded p-2">{String(data.error)}</div>
        ) : (
          <IndicatorPlots plots={data?.plots ?? []} isStrategy={data?.isStrategy} />
        )}
      </div>
    </div>
  )
}

function IndicatorPlots({ plots, isStrategy }: { plots: any[]; isStrategy?: boolean }) {
  const last = plots.length ? plots[plots.length - 1] : null
  if (!last) return <div className="text-[11px] text-zinc-500">指标暂无输出值。</div>
  // last 形如 { $time, 0: v0, 1: v1, ... } — 展示最新一根的各绘图值
  const keys = Object.keys(last).filter((k) => k !== '$time' && k !== 'time' && Number.isFinite(Number(last[k])))
  return (
    <div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {keys.map((k) => (
          <div key={k} className="flex items-center justify-between gap-2">
            <span className="text-zinc-500">plot {k}</span>
            <span className="font-mono text-zinc-200">{fmtNum(Number(last[k]), 4)}</span>
          </div>
        ))}
      </div>
      <div className="text-[10px] text-zinc-600 mt-1.5">
        已计算 {plots.length} 根 K 线的指标输出 · 显示最新值{isStrategy ? ' · 该脚本为策略（见右侧回测报告）' : ''}
      </div>
    </div>
  )
}

// ============ 鉴权状态横幅 ============
function AuthBanner({ status, loading, onRetry }: { status: any; loading: boolean; onRetry: () => void }) {
  const authed = !!status?.authed
  return (
    <div className={`px-3 py-2.5 border-b border-white/5 ${authed ? 'bg-emerald-500/5' : 'bg-amber-500/5'}`}>
      <div className="flex items-center gap-2">
        <KeyRound className={`w-4 h-4 ${authed ? 'text-emerald-400' : 'text-amber-400'}`} />
        <span className={`text-xs font-semibold ${authed ? 'text-emerald-300' : 'text-amber-300'}`}>
          {loading ? '检查 TradingView 登录状态…' : authed ? '已登录 TradingView · 全功能解锁' : '匿名模式 · 行情与搜索可用'}
        </span>
        <button onClick={onRetry} className="ml-auto p-1 rounded hover:bg-white/10 text-zinc-500 hover:text-zinc-200">
          <RefreshCw className="w-3 h-3" />
        </button>
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px]">
        <Feat ok label="实时行情" on={status?.features?.quotes} />
        <Feat ok label="标的/指标搜索" on={status?.features?.search} />
        <Feat label="指标数据" on={status?.features?.indicators} />
        <Feat label="私有/邀请制指标" on={status?.features?.privateIndicators} />
        <Feat label="策略回测" on={status?.features?.backtest} />
      </div>
      {!authed && (
        <div className="mt-1.5 text-[10px] text-amber-200/70 leading-relaxed">
          设置环境变量 <span className="font-mono text-amber-200">TV_SESSION</span>（sessionid cookie）与{' '}
          <span className="font-mono text-amber-200">TV_SIGNATURE</span>（sessionid_sign cookie）即可解锁指标、私有指标与硬核回测。
        </div>
      )}
    </div>
  )
}

function Feat({ label, on, ok }: { label: string; on?: boolean; ok?: boolean }) {
  const active = on ?? ok
  return (
    <div className="flex items-center gap-1">
      <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
      <span className={active ? 'text-zinc-300' : 'text-zinc-600'}>{label}</span>
    </div>
  )
}

// ============ 回测 / 策略报告 ============
function BacktestPanel({
  indicator,
  authed,
  query,
}: {
  indicator: IndicatorResult | null
  authed: boolean
  query: ReturnType<typeof useQuery<any>>
}) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-white/5 sticky top-0 bg-zinc-950/90 backdrop-blur">
        <BarChart3 className="w-4 h-4 text-pink-400" />
        <span className="text-xs font-semibold text-zinc-100">硬核回测报告</span>
      </div>
      <div className="p-3">
        {!indicator ? (
          <div className="text-[11px] text-zinc-500">
            在左侧「指标」中搜索并选择一个 <span className="text-zinc-300">策略脚本</span>（Strategy），这里会显示净利润、最大回撤、胜率、盈亏比、夏普/索提诺等完整回测指标。
          </div>
        ) : !authed ? (
          <div className="text-[11px] text-amber-300/80">回测需要登录 TradingView（设置 TV_SESSION / TV_SIGNATURE）。</div>
        ) : query.isFetching ? (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> 运行回测中…
          </div>
        ) : (
          <BacktestReport report={query.data?.strategyReport} isStrategy={query.data?.isStrategy} />
        )}
      </div>
    </div>
  )
}

function BacktestReport({ report, isStrategy }: { report: any; isStrategy?: boolean }) {
  if (!report || (!report.performance && !report.trades)) {
    return (
      <div className="text-[11px] text-zinc-500">
        {isStrategy === false
          ? '该脚本是普通指标，不含回测。选择带「Strategy」的策略脚本可查看回测报告。'
          : '此脚本未返回回测数据。'}
      </div>
    )
  }
  const perf = report.performance ?? {}
  const all = perf.all ?? {}
  const totalTrades = all.totalTrades ?? all.numberOfTrades ?? report.tradesCount ?? (report.trades?.length ?? 0)
  const wins = all.numberOfWiningTrades ?? all.numberOfWinningTrades
  const winRate = wins != null && totalTrades ? (wins / totalTrades) * 100 : all.percentProfitable != null ? all.percentProfitable * 100 : null

  const metrics: { label: string; value: string; cls?: string }[] = [
    { label: '净利润', value: money(perf.netProfit ?? all.netProfit), cls: pctColor(perf.netProfit ?? all.netProfit) },
    { label: '净利润 %', value: pctStr(perf.netProfitPercent ?? all.netProfitPercent), cls: pctColor(perf.netProfitPercent ?? all.netProfitPercent) },
    { label: '最大回撤', value: money(perf.maxDrawDown ?? perf.maxDrawdown), cls: 'text-rose-400' },
    { label: '最大回撤 %', value: pctStr(perf.maxDrawDownPercent ?? perf.maxDrawdownPercent), cls: 'text-rose-400' },
    { label: '总交易数', value: fmtNum(totalTrades, 0) },
    { label: '胜率', value: winRate != null ? `${winRate.toFixed(1)}%` : '—', cls: winRate != null && winRate >= 50 ? 'text-emerald-400' : 'text-zinc-300' },
    { label: '盈利因子', value: fmtNum(all.profitFactor, 2) },
    { label: '夏普比率', value: fmtNum(perf.sharpeRatio, 2) },
    { label: '索提诺比率', value: fmtNum(perf.sortinoRatio, 2) },
    { label: '买入持有回报', value: money(perf.buyHoldReturn), cls: pctColor(perf.buyHoldReturn) },
    { label: '平均盈利', value: money(all.avgWinningTrade ?? all.avgWinTrade) },
    { label: '平均亏损', value: money(all.avgLosingTrade ?? all.avgLossTrade) },
  ]

  const trades: any[] = report.trades ?? []

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
        {metrics.map((m) => (
          <div key={m.label} className="flex items-center justify-between gap-2">
            <span className="text-zinc-500">{m.label}</span>
            <span className={`font-mono ${m.cls ?? 'text-zinc-200'}`}>{m.value}</span>
          </div>
        ))}
      </div>

      {report.settings?.dateRange && (
        <div className="text-[10px] text-zinc-600">
          回测区间：{fmtDate(report.settings.dateRange.from ?? report.settings.dateRange.backtest?.from)} —{' '}
          {fmtDate(report.settings.dateRange.to ?? report.settings.dateRange.backtest?.to)}
        </div>
      )}

      {trades.length > 0 && (
        <div>
          <div className="text-[11px] text-zinc-400 font-semibold mb-1">最近成交（{Math.min(trades.length, 12)} / {report.tradesCount ?? trades.length}）</div>
          <div className="space-y-0.5">
            {trades.slice(0, 12).map((t, i) => {
              const pl = t.profit?.value ?? t.profit ?? t.pnl
              const entry = t.entry ?? {}
              const exit = t.exit ?? {}
              return (
                <div key={i} className="flex items-center justify-between gap-2 text-[10px] font-mono py-0.5 border-b border-white/5">
                  <span className={entry.type === 'long' || t.type === 'long' ? 'text-emerald-400' : 'text-rose-400'}>
                    {(entry.type ?? t.type ?? '—').toUpperCase()}
                  </span>
                  <span className="text-zinc-500 truncate flex-1 text-center">
                    {fmtPrice(entry.price)} → {fmtPrice(exit.price)}
                  </span>
                  <span className={pctColor(pl)}>{pl != null ? money(pl) : '—'}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function money(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const sign = v < 0 ? '-' : ''
  return `${sign}$${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
}
function pctStr(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  // TradingView 有时给小数比例（0.12），有时给百分数（12）
  const pct = Math.abs(v) <= 1 ? v * 100 : v
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`
}
function fmtDate(v: any): string {
  if (v == null) return '—'
  const d = new Date(typeof v === 'number' ? (v > 1e12 ? v : v * 1000) : v)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString()
}
