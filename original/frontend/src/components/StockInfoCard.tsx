import { ExternalLink, Info, TrendingUp, TrendingDown, Activity, BarChart3 } from 'lucide-react'

type StockMeta = {
  symbol: string
  name: string
  sector?: string | null
  asset_class?: string
  exchange_name?: string
  currency?: string
  benchmark?: string
}

type MarketLite = {
  mark_price?: number | null
  change_24h?: number | null
  high_24h?: number | null
  low_24h?: number | null
  w52_high?: number | null
  w52_low?: number | null
  prev_close?: number | null
  price_source?: string | null
  session?: { open?: boolean; label?: string } | null
} | null

type AnalysisLite = {
  sma50?: number | null
  sma200?: number | null
  price_vs_sma200?: number | null
  rel_strength?: number | null
  momentum?: number | null
  support?: number | null
  resistance?: number | null
  gap?: number | null
  dist_from_high_pct?: number | null
  dist_from_low_pct?: number | null
  atr_pct?: number | null
} | null

function fmt(v?: number | null): string {
  if (v == null || !isFinite(v)) return '—'
  return v >= 1000 ? v.toFixed(1) : v.toFixed(2)
}
function pct(v?: number | null): string {
  if (v == null || !isFinite(v)) return '—'
  const s = v > 0 ? '+' : ''
  return `${s}${(v * 100).toFixed(2)}%`
}

function sourceLabel(src?: string | null): string {
  if (!src) return '—'
  if (src.includes('yahoo') && src.includes('nasdaq')) return 'Yahoo + Nasdaq'
  if (src.includes('yahoo')) return 'Yahoo Finance'
  if (src.includes('nasdaq')) return 'Nasdaq'
  return src
}

export function StockInfoCard({
  stock,
  market = null,
  analysis = null,
  source = null,
  stale = false,
}: {
  stock: StockMeta
  market?: MarketLite
  analysis?: AnalysisLite
  source?: string | null
  stale?: boolean
}) {
  const isEtf = stock.asset_class === 'etf'
  const rel = analysis?.rel_strength
  const vs200 = analysis?.price_vs_sma200
  const sessionOpen = market?.session?.open

  return (
    <div className="p-3 space-y-3 text-xs">
      <div className="flex items-center gap-2">
        <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center text-base font-bold">
          {stock.symbol.slice(0, 3)}
        </div>
        <div className="min-w-0">
          <div className="font-bold flex items-center gap-1.5 truncate">
            {stock.symbol}
            <span className={`text-[9px] uppercase tracking-wider px-1 py-0.5 rounded ${isEtf ? 'bg-amber-500/20 text-amber-300' : 'bg-emerald-500/20 text-emerald-300'}`}>
              {isEtf ? 'ETF' : '美股'}
            </span>
          </div>
          <div className="text-zinc-500 truncate">{stock.name}</div>
        </div>
      </div>

      {/* Session + data source */}
      <div className={`flex items-center gap-1.5 rounded p-2 border text-[11px] ${
        sessionOpen ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-300' : 'bg-zinc-500/5 border-white/10 text-zinc-400'
      }`}>
        <Activity className="w-3.5 h-3.5 flex-shrink-0" />
        <span>{market?.session?.label ?? '—'}</span>
        <span className="ml-auto text-zinc-500">数据源 {sourceLabel(source)}</span>
      </div>

      {/* Core meta */}
      <div className="space-y-1.5">
        <Row label="交易所" value={stock.exchange_name ?? 'US'} />
        {stock.sector && <Row label="行业" value={stock.sector} />}
        <Row label="计价货币" value={stock.currency ?? 'USD'} />
        <Row label="昨收" value={market?.prev_close != null ? `$${fmt(market.prev_close)}` : '—'} mono />
        <Row label="今日区间" value={market?.low_24h != null && market?.high_24h != null ? `$${fmt(market.low_24h)} – $${fmt(market.high_24h)}` : '—'} mono />
        <Row label="52 周区间" value={market?.w52_low != null && market?.w52_high != null ? `$${fmt(market.w52_low)} – $${fmt(market.w52_high)}` : '—'} mono />
      </div>

      {/* Professional analysis block */}
      <div className="space-y-1.5 rounded p-2 border border-white/5 bg-zinc-900/50">
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
          <BarChart3 className="w-3 h-3" /> 专业分析
        </div>
        {/* Relative strength vs benchmark — the leadership read */}
        <div className="flex justify-between items-baseline gap-2">
          <span className="text-zinc-500">相对 {stock.benchmark ?? 'SPY'}（20日）</span>
          <span className={`font-mono flex items-center gap-1 ${rel == null ? 'text-zinc-400' : rel > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
            {rel != null && (rel > 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />)}
            {pct(rel)} {rel != null && (rel > 0 ? '领涨' : '落后')}
          </span>
        </div>
        <Row label="SMA50" value={analysis?.sma50 != null ? `$${fmt(analysis.sma50)}` : '—'} mono />
        <div className="flex justify-between items-baseline gap-2">
          <span className="text-zinc-500">SMA200 / 偏离</span>
          <span className={`font-mono ${vs200 == null ? 'text-zinc-400' : vs200 > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
            {analysis?.sma200 != null ? `$${fmt(analysis.sma200)}` : '—'} ({pct(vs200)})
          </span>
        </div>
        <Row label="20日动量" value={pct(analysis?.momentum)} mono
          valueClass={analysis?.momentum == null ? '' : analysis.momentum > 0 ? 'text-emerald-300' : 'text-rose-300'} />
        <Row label="支撑 / 压力" value={`${analysis?.support != null ? '$' + fmt(analysis.support) : '—'} / ${analysis?.resistance != null ? '$' + fmt(analysis.resistance) : '—'}`} mono />
        {analysis?.gap != null && Math.abs(analysis.gap) > 0.005 && (
          <Row label="隔夜跳空" value={pct(analysis.gap)} mono
            valueClass={analysis.gap > 0 ? 'text-emerald-300' : 'text-rose-300'} />
        )}
        <Row label="ATR 波动率" value={analysis?.atr_pct != null ? pct(analysis.atr_pct) : '—'} mono />
      </div>

      {stale && (
        <div className="flex gap-1.5 items-start text-[10px] text-amber-300/80 bg-amber-500/5 border border-amber-500/15 rounded p-1.5">
          <Info className="w-3 h-3 mt-0.5 flex-shrink-0" />
          <span>行情源临时限流，当前使用近端缓存快照，价格可能有数分钟延迟。</span>
        </div>
      )}

      <div className="flex gap-2 items-start text-[11px] text-emerald-300/90 bg-emerald-500/5 border border-emerald-500/20 rounded p-2">
        <Info className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
        <div>
          策略基于真实 <span className="font-semibold">{stock.symbol}</span> 日线/日内 OHLCV
          （趋势·相对强度·动量·波动率多维共振），与顶级专业交易员同框架。美股非交易时段信号权重自动下调。
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <a
          href={`https://finance.yahoo.com/quote/${stock.symbol}`}
          target="_blank"
          rel="noreferrer"
          className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-center font-semibold flex items-center justify-center gap-1"
        >
          Yahoo Finance 行情 <ExternalLink className="w-3 h-3" />
        </a>
        <a
          href={`https://www.tradingview.com/symbols/${stock.symbol}/`}
          target="_blank"
          rel="noreferrer"
          className="px-2.5 py-1.5 rounded bg-white/5 hover:bg-white/10 text-center flex items-center justify-center gap-1"
        >
          TradingView 图表 <ExternalLink className="w-3 h-3" />
        </a>
      </div>
    </div>
  )
}

function Row({ label, value, mono = false, valueClass = '', title }: { label: string; value: string; mono?: boolean; valueClass?: string; title?: string }) {
  return (
    <div className="flex justify-between items-baseline gap-2">
      <span className="text-zinc-500">{label}</span>
      <span className={`text-right ${mono ? 'font-mono' : ''} ${valueClass || 'text-zinc-200'}`} title={title}>{value}</span>
    </div>
  )
}
