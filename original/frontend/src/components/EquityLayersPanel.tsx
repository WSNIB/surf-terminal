import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { SourceLine } from './SourceTag'
import { useDataLayers } from './DataLayersPanel'
import {
  Newspaper, Building2, Network, RefreshCw, Landmark, ExternalLink, Info, TrendingUp, TrendingDown,
} from 'lucide-react'

// 每只美股（正股或 xStock 对应的正股）固定的五层分析：
//   1. 消息层     —— 最近新闻 / 事件
//   2. 背景版     —— 公司画像（股票）/ 资产画像与链上结构（加密）
//   3. 关联性     —— 与板块 ETF / 同业的相关系数与 beta
//   4. 周期循环   —— 相对 52 周区间的位置、均线、回撤、各周期涨跌
//   5. 循环化债收割期 —— 债务压力评分与所处资本周期阶段
// 五层都是「该股票自己的数据」，不掺入加密合约指标。

type NewsItem = {
  id?: string
  title: string
  summary?: string | null
  source?: string | null
  url?: string | null
  published_at?: number | null
  project_name?: string | null
}
type Background = {
  name?: string | null
  symbol?: string | null
  is_crypto?: boolean
  token?: {
    total_supply?: number | null
    circulating?: number | null
    market_cap?: number | null
    listed_exchanges?: string[]
    etf_tickers?: string[]
    etf_flow_30d_usd?: number | null
    open_interest_usd?: number | null
    funding_rate?: number | null
    next_unlock_at?: number | null
    next_unlock_amount?: number | null
  } | null
  exchange?: string | null
  sector?: string | null
  industry?: string | null
  sic_sector?: string | null
  employees?: number | null
  listing_date?: string | null
  location?: string | null
  website?: string | null
  description?: string | null
  logo?: string | null
  price?: number | null
  day_change_pct?: number | null
  is_etf?: boolean
}
type CorrItem = { symbol: string; corr: number; beta: number; points: number }
type Cycle = {
  phase: string
  tone: 'bull' | 'bear' | 'neutral'
  price?: number | null
  high_52w?: number | null
  low_52w?: number | null
  range_pos_pct?: number | null
  drawdown_from_high_pct?: number | null
  ma50?: number | null
  ma200?: number | null
  above_ma50?: boolean
  above_ma200?: boolean
  ret_1m_pct?: number | null
  ret_3m_pct?: number | null
  ret_6m_pct?: number | null
  ret_1y_pct?: number | null
}
type DebtCycle = {
  is_crypto?: boolean
  funding_rate?: number | null
  funding_annual_pct?: number | null
  open_interest_usd?: number | null
  etf_flow_30d_usd?: number | null
  above_ma50?: boolean | null
  above_ma200?: boolean | null
  drawdown_from_high_pct?: number | null
  phase: string
  tone: 'bull' | 'bear' | 'neutral'
  note?: string | null
  pressure_score?: number | null
  debt_to_equity?: number | null
  interest_coverage?: number | null
  net_debt?: number | null
  free_cash_flow_margin?: number | null
  free_cash_flow_yield?: number | null
  revenue_growth?: number | null
  ebitda_growth?: number | null
  payout_ratio?: number | null
  current_ratio?: number | null
}
type Financials = {
  market_cap?: number | null
  enterprise_value?: number | null
  pe?: number | null
  ps?: number | null
  pb?: number | null
  ev_ebitda?: number | null
  revenue_growth?: number | null
  earnings_growth?: number | null
  gross_margin?: number | null
  operating_margin?: number | null
  net_margin?: number | null
  ebitda_margin?: number | null
  fcf_margin?: number | null
  roe?: number | null
  roa?: number | null
}
type Payload = {
  symbol: string
  timestamp: number
  available: boolean
  layers: {
    news: { items: NewsItem[]; count: number }
    background: Background
    correlation: { benchmark?: string | null; items: CorrItem[]; is_crypto?: boolean }
    cycle: Cycle
    debt_cycle: DebtCycle
  }
  financials: Financials
}

const pct1 = (v?: number | null) => (v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`)
const ratio = (v?: number | null, dp = 2) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(dp))
const money = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  return `$${v.toFixed(2)}`
}
const fmtAmount = (v: number) => {
  const a = Math.abs(v)
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `${(v / 1e3).toFixed(2)}K`
  return v.toFixed(2)
}
const when = (ts?: number | null) => (ts ? new Date(ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')

function toneText(tone?: string) {
  return tone === 'bull' ? 'text-emerald-300' : tone === 'bear' ? 'text-rose-300' : 'text-zinc-300'
}
function toneBg(tone?: string) {
  return tone === 'bull'
    ? 'border-emerald-500/25 bg-emerald-500/8'
    : tone === 'bear'
      ? 'border-rose-500/25 bg-rose-500/8'
      : 'border-white/10 bg-zinc-900/35'
}

export function EquityLayersPanel({ ticker, displaySymbol, kind = 'stock' }: { ticker: string; displaySymbol?: string; kind?: 'perp' | 'stock' | 'xstock' }) {
  const key = (ticker || '').toUpperCase()
  const qk = kind === 'perp' ? 'perp' : kind
  const q = useQuery<Payload>({
    queryKey: ['equity-layers', key, qk],
    queryFn: () => fetch(api(`equity-layers?symbol=${encodeURIComponent(key)}&kind=${qk}`)).then((r) => r.json()),
    refetchInterval: 10 * 60_000,
    retry: 2,
    enabled: !!key,
  })
  // 10 层数据总线（与「数据源」页签共用缓存）：新闻 search-web、基本面三表
  const dl = useDataLayers(displaySymbol ?? key)
  const webNews = dl.data?.layers.find((l) => l.key === 'news')
  const fund = dl.data?.layers.find((l) => l.key === 'fundamentals')

  if (!key) return <div className="p-6 text-xs text-zinc-500">该标的不对应具体股票（如指数 / ETF 组合），无五层分析。</div>
  if (q.isLoading) return <div className="p-6 text-xs text-zinc-500">正在加载 {displaySymbol ?? key} 五层分析…</div>
  if (q.error || !q.data?.available) {
    return (
      <div className="p-6 text-xs text-zinc-500 flex items-start gap-2">
        <Info className="w-4 h-4 text-zinc-600 mt-0.5" />
        {displaySymbol ?? key} 的五层数据暂时不可用（上游接口返回空）。请稍后重试。
      </div>
    )
  }

  const { layers, financials } = q.data
  const bg = layers.background ?? {}
  const cycle = layers.cycle
  const debt = layers.debt_cycle
  const corr = layers.correlation

  return (
    <div className="p-3 space-y-3">
      {/* 标的头 */}
      <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-gradient-to-r from-emerald-500/10 via-zinc-900/40 to-transparent px-3 py-2">
        {bg.logo ? <img src={bg.logo} alt="" className="w-8 h-8 rounded bg-white/5 object-contain" /> : <Building2 className="w-6 h-6 text-zinc-500" />}
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-zinc-100">{displaySymbol ?? key}</span>
            <span className="text-[11px] text-zinc-400 truncate">{bg.name}</span>
            {bg.is_etf && <span className="px-1.5 py-0.5 rounded border border-sky-500/25 bg-sky-500/10 text-[10px] text-sky-300">ETF</span>}
            {bg.is_crypto && <span className="px-1.5 py-0.5 rounded border border-amber-500/25 bg-amber-500/10 text-[10px] text-amber-300">加密资产</span>}
          </div>
          <div className="text-[10px] text-zinc-500">
            {[bg.exchange, bg.industry, bg.location].filter(Boolean).join(' · ') || '—'}
          </div>
        </div>
        <div className="ml-auto text-right">
          <div className="text-sm font-bold font-mono text-zinc-100">{bg.price != null ? `$${bg.price.toFixed(2)}` : '—'}</div>
          <div className={`text-[10px] font-mono ${(bg.day_change_pct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{pct1(bg.day_change_pct)}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {/* 1. 消息层 */}
        <LayerCard index="1" icon={<Newspaper className="w-3.5 h-3.5 text-sky-300" />} title="消息层" subtitle={`最近 ${layers.news?.count ?? 0} 条相关事件`} sources={[{ k: 'search_news' }, { k: 'news', freq: '按需 · 30min' }]}>
          <ul className="divide-y divide-white/5 max-h-[260px] overflow-y-auto -mx-3">
            {(layers.news?.items ?? []).map((n, i) => (
              <li key={n.id ?? i} className="px-3 py-1.5 hover:bg-white/[0.03]">
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-[11px] text-zinc-200 leading-snug">{n.title}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-600">
                      {n.source && <span>{n.source}</span>}
                      {n.published_at ? <span className="font-mono">· {when(n.published_at)}</span> : null}
                      {n.project_name && <span>· {n.project_name}</span>}
                    </div>
                  </div>
                  {n.url && (
                    <a href={n.url} target="_blank" rel="noreferrer" className="text-zinc-600 hover:text-sky-300 mt-0.5"><ExternalLink className="w-3 h-3" /></a>
                  )}
                </div>
              </li>
            ))}
            {!layers.news?.items?.length && <li className="px-3 py-5 text-center text-[11px] text-zinc-500">近期没有可识别的事件（不代表没有基本面变化）</li>}
          </ul>
          {webNews?.status === 'ok' && !!webNews.rows?.length && (
            <div className="mt-2 border-t border-white/5 pt-1.5">
              <div className="text-[10px] text-zinc-500 mb-1">网页催化剂 / 事件（search-web）</div>
              <ul className="space-y-1">
                {webNews.rows.slice(0, 4).map((n: any, i: number) => (
                  <li key={i} className="text-[11px] leading-snug">
                    <a href={n.url} target="_blank" rel="noreferrer" className="text-zinc-300 hover:text-sky-300">{n.title}</a>
                    <span className="text-[10px] text-zinc-600"> · {n.site}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </LayerCard>

        {/* 2. 背景版 */}
        <LayerCard index="2" icon={<Building2 className="w-3.5 h-3.5 text-indigo-300" />} title="背景版" subtitle={bg.is_crypto ? '资产画像与链上结构' : '公司画像与业务结构'} sources={[{ k: bg.is_crypto ? 'crypto_profile' : 'equity_profile' }]}>
          {bg.is_crypto ? (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
              <KV label="分类" value={bg.sector} />
              <KV label="市值（估算）" value={bg.token?.market_cap != null ? money(bg.token.market_cap) : null} />
              <KV label="总供应" value={bg.token?.total_supply != null ? fmtAmount(bg.token.total_supply) : null} />
              <KV label="已流通" value={bg.token?.circulating != null ? fmtAmount(bg.token.circulating) : null} />
              <KV label="全网合约持仓" value={bg.token?.open_interest_usd != null ? money(bg.token.open_interest_usd) : null} />
              <KV label="现货 ETF 30日" value={bg.token?.etf_flow_30d_usd != null ? money(bg.token.etf_flow_30d_usd) : '无 ETF'} />
              <KV label="上线交易所" value={bg.token?.listed_exchanges?.length ? `${bg.token.listed_exchanges.length} 家` : null} />
              <KV label="下次解锁" value={bg.token?.next_unlock_at ? new Date(bg.token.next_unlock_at * 1000).toLocaleDateString('zh-CN') : '无'} />
            </div>
          ) : (
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
            <KV label="板块" value={bg.sector} />
            <KV label="行业" value={bg.industry} />
            <KV label="上市地" value={bg.exchange} />
            <KV label="SIC 大类" value={bg.sic_sector} />
            <KV label="员工数" value={bg.employees != null ? bg.employees.toLocaleString() : null} />
            <KV label="上市日期" value={bg.listing_date} />
            <KV label="总部" value={bg.location} />
            <KV label="官网" value={bg.website ? '有' : null} />
          </div>
          )}
          {bg.description && <p className="mt-2 text-[10.5px] leading-relaxed text-zinc-500 line-clamp-5">{bg.description}</p>}
          {bg.website && (
            <a href={bg.website} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[10px] text-sky-400 hover:underline">
              公司官网 <ExternalLink className="w-2.5 h-2.5" />
            </a>
          )}
        </LayerCard>

        {/* 3. 关联性 */}
        <LayerCard index="3" icon={<Network className="w-3.5 h-3.5 text-cyan-300" />} title="关联性" sources={[{ k: corr?.is_crypto ? 'okx_daily' : 'equity_candles' }]} subtitle={corr?.is_crypto ? '与 BTC / ETH / 同类的日收益相关性' : `与同业/基准近一年日收益相关性${corr?.benchmark ? ` · 基准 ${corr.benchmark}` : ''}`}>
          <ul className="space-y-1">
            {(corr?.items ?? []).map((c) => (
              <li key={c.symbol} className="flex items-center gap-2">
                <span className="w-14 text-[11px] font-mono text-zinc-300">{c.symbol}</span>
                <div className="flex-1 h-1.5 rounded-full bg-white/5 overflow-hidden">
                  <div className={`h-full ${c.corr >= 0 ? 'bg-cyan-400/70' : 'bg-rose-400/70'}`} style={{ width: `${Math.min(100, Math.abs(c.corr) * 100)}%` }} />
                </div>
                <span className="w-12 text-right text-[10px] font-mono text-zinc-400">r={c.corr.toFixed(2)}</span>
                <span className="w-14 text-right text-[10px] font-mono text-zinc-500">β={c.beta.toFixed(2)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[10px] text-zinc-600">r 越接近 1 越同步；β &gt; 1 表示波动放大。样本 {corr?.items?.[0]?.points ?? 0} 个交易日。</p>
        </LayerCard>

        {/* 4. 周期循环 */}
        <LayerCard index="4" icon={<RefreshCw className="w-3.5 h-3.5 text-violet-300" />} title="周期循环" subtitle={cycle?.phase ?? '—'} sources={[{ k: bg.is_crypto ? 'okx_daily' : 'equity_candles' }]}>
          <div className={`rounded-lg border px-2.5 py-1.5 ${toneBg(cycle?.tone)}`}>
            <div className={`text-[11px] font-semibold ${toneText(cycle?.tone)}`}>{cycle?.phase ?? '—'}</div>
            <div className="mt-0.5 text-[10px] text-zinc-500">
              52周区间位置 {cycle?.range_pos_pct != null ? `${cycle.range_pos_pct.toFixed(1)}%` : '—'} · 距高点 {pct1(cycle?.drawdown_from_high_pct)}
            </div>
          </div>
          <div className="mt-1.5 h-1.5 rounded-full bg-white/5 relative overflow-hidden">
            <div className="absolute inset-y-0 left-0 bg-gradient-to-r from-violet-500/40 to-violet-400/70" style={{ width: `${Math.max(0, Math.min(100, cycle?.range_pos_pct ?? 0))}%` }} />
          </div>
          <div className="mt-1 flex justify-between text-[9px] text-zinc-600 font-mono">
            <span>{cycle?.low_52w != null ? `$${cycle.low_52w.toFixed(2)}` : '—'} 低</span>
            <span>{cycle?.high_52w != null ? `$${cycle.high_52w.toFixed(2)}` : '—'} 高</span>
          </div>
          <div className="mt-2 grid grid-cols-4 gap-1 text-center">
            {([
              ['1M', cycle?.ret_1m_pct],
              ['3M', cycle?.ret_3m_pct],
              ['6M', cycle?.ret_6m_pct],
              ['1Y', cycle?.ret_1y_pct],
            ] as const).map(([k, v]) => (
              <div key={k} className="rounded border border-white/5 bg-white/[0.02] py-1">
                <div className="text-[9px] text-zinc-600">{k}</div>
                <div className={`text-[10px] font-mono ${(v ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{pct1(v)}</div>
              </div>
            ))}
          </div>
          <div className="mt-1.5 flex items-center gap-3 text-[10px] text-zinc-500">
            <span className="flex items-center gap-0.5">{cycle?.above_ma50 ? <TrendingUp className="w-3 h-3 text-emerald-400" /> : <TrendingDown className="w-3 h-3 text-rose-400" />} MA50 {ratio(cycle?.ma50)}</span>
            <span className="flex items-center gap-0.5">{cycle?.above_ma200 ? <TrendingUp className="w-3 h-3 text-emerald-400" /> : <TrendingDown className="w-3 h-3 text-rose-400" />} MA200 {ratio(cycle?.ma200)}</span>
          </div>
        </LayerCard>

        {/* 5. 循环化债收割期 */}
        <LayerCard index="5" icon={<Landmark className="w-3.5 h-3.5 text-amber-300" />} title="循环化债收割期" sources={debt?.is_crypto ? [{ k: 'crypto_leverage' }] : [{ k: 'equity_metrics' }, { k: 'fundamentals', freq: '季度 · 12h 检查' }]} subtitle={`${debt?.is_crypto ? '杠杆热度' : '债务压力评分'} ${debt?.pressure_score != null ? `${debt.pressure_score}/100` : '—'}`} className="lg:col-span-2">
          <div className={`rounded-lg border px-2.5 py-1.5 ${toneBg(debt?.tone)}`}>
            <div className={`text-[11px] font-semibold ${toneText(debt?.tone)}`}>{debt?.phase ?? '不适用'}</div>
            <div className="mt-0.5 text-[10px] leading-relaxed text-zinc-500">
              {debt?.note ?? '该标的为 ETF（或缺少公司财报数据），没有资产负债与现金流口径，因此不做化债阶段判定。'}
            </div>
          </div>
          <div className="mt-1.5 h-1.5 rounded-full bg-white/5 relative overflow-hidden">
            <div className={`absolute inset-y-0 left-0 ${(debt?.pressure_score ?? 0) >= 60 ? 'bg-rose-400/70' : (debt?.pressure_score ?? 0) >= 30 ? 'bg-amber-400/70' : 'bg-emerald-400/70'}`} style={{ width: `${Math.max(3, Math.min(100, debt?.pressure_score ?? 0))}%` }} />
          </div>
          {debt?.is_crypto ? (
          <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-1 text-[11px]">
            <KV label="资金费率（年化）" value={debt?.funding_annual_pct != null ? `${debt.funding_annual_pct >= 0 ? '+' : ''}${debt.funding_annual_pct.toFixed(1)}%` : null} />
            <KV label="全网合约持仓" value={debt?.open_interest_usd != null ? money(debt.open_interest_usd) : null} />
            <KV label="现货 ETF 30日" value={debt?.etf_flow_30d_usd != null ? money(debt.etf_flow_30d_usd) : null} />
            <KV label="距 52 周高点" value={debt?.drawdown_from_high_pct != null ? `${debt.drawdown_from_high_pct.toFixed(1)}%` : null} />
            <KV label="MA50" value={debt?.above_ma50 == null ? null : debt.above_ma50 ? '价格在上方' : '价格在下方'} />
            <KV label="MA200" value={debt?.above_ma200 == null ? null : debt.above_ma200 ? '价格在上方' : '价格在下方'} />
          </div>
          ) : (
          <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-1 text-[11px]">
            <KV label="债务/权益" value={debt?.debt_to_equity != null ? `${(debt.debt_to_equity * 100).toFixed(1)}%` : null} />
            <KV label="利息覆盖" value={debt?.interest_coverage != null ? `${debt.interest_coverage.toFixed(1)}x` : null} />
            <KV label="净债务" value={debt?.net_debt != null ? money(debt.net_debt) : null} />
            <KV label="流动比率" value={ratio(debt?.current_ratio)} />
            <KV label="自由现金流利润率" value={debt?.free_cash_flow_margin != null ? `${(debt.free_cash_flow_margin * 100).toFixed(1)}%` : null} />
            <KV label="FCF 收益率" value={debt?.free_cash_flow_yield != null ? `${(debt.free_cash_flow_yield * 100).toFixed(2)}%` : null} />
            <KV label="营收增速" value={debt?.revenue_growth != null ? pct1(debt.revenue_growth * 100) : null} />
            <KV label="分红比例" value={debt?.payout_ratio != null ? `${(debt.payout_ratio * 100).toFixed(1)}%` : null} />
          </div>
          )}
          <p className="mt-1.5 text-[10px] text-zinc-600">
            {debt?.is_crypto
              ? '热度越高代表杠杆越拥挤（0 = 资金费率与流向都中性；100 = 高资金费率/资金流出叠加，容易被反向收割）。'
              : '评分越高代表偿债压力越大（0 = 现金充沛、可回购/分红/并购；100 = 需要变卖资产或再融资化债）。'}
          </p>
          {!debt?.is_crypto && fund?.status === 'ok' && fund.summary && (
            <div className="mt-2 border-t border-white/5 pt-1.5">
              <div className="text-[10px] text-zinc-500 mb-1">最新季报快照 · {fund.summary.fiscal_period ?? '—'}（利润表 + 资产负债表 + 财务指标）</div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-1 text-[11px]">
                <KV label="毛利率" value={fund.summary.gross_margin != null ? `${(fund.summary.gross_margin * 100).toFixed(1)}%` : null} />
                <KV label="营收同比" value={fund.summary.revenue_yoy != null ? pct1(fund.summary.revenue_yoy * 100) : null} />
                <KV label="净利率" value={fund.summary.net_margin != null ? `${(fund.summary.net_margin * 100).toFixed(1)}%` : null} />
                <KV label="总负债" value={fund.summary.total_debt != null ? money(fund.summary.total_debt) : null} />
                <KV label="净负债" value={fund.summary.net_debt != null ? money(fund.summary.net_debt) : null} />
                <KV label="现金" value={fund.summary.cash != null ? money(fund.summary.cash) : null} />
                <KV label="PE" value={fund.summary.pe != null ? fund.summary.pe.toFixed(1) : null} />
                <KV label="EV/EBITDA" value={fund.summary.ev_ebitda != null ? fund.summary.ev_ebitda.toFixed(1) : null} />
              </div>
            </div>
          )}
        </LayerCard>
      </div>

      {/* 财务快照（仅股票有） */}
      {!bg.is_crypto && (
      <div className="rounded-xl border border-white/10 bg-zinc-900/35">
        <div className="flex items-center gap-1.5 px-3 py-2 border-b border-white/5">
          <Landmark className="w-3.5 h-3.5 text-zinc-400" />
          <span className="text-[11px] font-semibold text-zinc-200">财务快照</span>
          <span className="ml-auto text-[10px] text-zinc-600">最近一期财报</span>
        </div>
        {!financials && (
          <div className="px-3 py-2 text-[10.5px] text-zinc-500">该标的没有可用的公司财务指标（ETF / 指数类标的通常如此）。</div>
        )}
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-x-3 gap-y-1.5 px-3 py-2 text-[11px]">
          <KV label="市值" value={money(financials?.market_cap)} />
          <KV label="企业价值" value={money(financials?.enterprise_value)} />
          <KV label="PE" value={ratio(financials?.pe)} />
          <KV label="PS" value={ratio(financials?.ps)} />
          <KV label="PB" value={ratio(financials?.pb)} />
          <KV label="EV/EBITDA" value={ratio(financials?.ev_ebitda)} />
          <KV label="ROE" value={financials?.roe != null ? `${(financials.roe * 100).toFixed(1)}%` : null} />
          <KV label="营收增速" value={financials?.revenue_growth != null ? pct1(financials.revenue_growth * 100) : null} />
          <KV label="净利增速" value={financials?.earnings_growth != null ? pct1(financials.earnings_growth * 100) : null} />
          <KV label="毛利率" value={financials?.gross_margin != null ? `${(financials.gross_margin * 100).toFixed(1)}%` : null} />
          <KV label="营业利润率" value={financials?.operating_margin != null ? `${(financials.operating_margin * 100).toFixed(1)}%` : null} />
          <KV label="净利率" value={financials?.net_margin != null ? `${(financials.net_margin * 100).toFixed(1)}%` : null} />
          <KV label="FCF 利润率" value={financials?.fcf_margin != null ? `${(financials.fcf_margin * 100).toFixed(1)}%` : null} />
        </div>
      </div>
      )}

      <p className="text-[10px] leading-relaxed text-zinc-600 flex items-start gap-1.5">
        <Info className="w-3 h-3 mt-0.5 flex-shrink-0" />
        五层数据按资产类别取对应口径：美股用公司画像、日线与财务指标；加密用新闻、日线、资金费率、全网持仓、ETF 资金流与代币供应。
        周期阶段与化债/收割阶段为规则判定（均线、52 周区间、资金费率阈值），用于建立框架，不构成投资建议。
      </p>
    </div>
  )
}

function LayerCard({
  index, icon, title, subtitle, children, className = '', sources,
}: { index: string; icon: React.ReactNode; title: string; subtitle?: string; children: React.ReactNode; className?: string; sources?: { k: string; freq?: string; extra?: string }[] }) {
  return (
    <section className={`rounded-xl border border-white/10 bg-zinc-900/35 ${className}`}>
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-white/5">
        <span className="w-4 h-4 rounded bg-white/5 grid place-items-center text-[9px] font-bold text-zinc-400">{index}</span>
        {icon}
        <span className="text-[11px] font-semibold text-zinc-200">{title}</span>
        {subtitle && <span className="ml-auto text-[10px] text-zinc-600 truncate max-w-[55%]">{subtitle}</span>}
      </div>
      <div className="px-3 py-2">{children}</div>
      {sources?.length ? <SourceLine keys={sources} className="px-3 pb-2" /> : null}
    </section>
  )
}

function KV({ label, value }: { label: string; value?: string | number | null }) {
  return (
    <div className="flex items-baseline justify-between gap-2 min-w-0">
      <span className="text-[10px] text-zinc-600 whitespace-nowrap">{label}</span>
      <span className="text-[11px] text-zinc-300 font-mono truncate">{value == null || value === '' ? '—' : value}</span>
    </div>
  )
}

export default EquityLayersPanel
