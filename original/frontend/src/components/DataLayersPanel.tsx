import { PitfallFaq, type Pitfall } from './PitfallFaq'
import { Fragment, useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, ChevronDown, ChevronRight, ExternalLink, Copy, Check } from 'lucide-react'
import { api } from '@/lib/api'
import { SOURCES } from './SourceTag'

export type DataHint = { layer: string; source: string; tone: 'bull' | 'bear' | 'neutral'; text: string }
type Layer = {
  key: string
  layer: string
  commands: string[]
  purpose: string
  freq: string
  ttl_s: number
  venue?: string | null
  status: 'ok' | 'empty' | 'error' | 'n/a'
  stale?: boolean
  note?: string
  error?: string
  latency_ms?: number
  fetched_at?: number
  next_at?: number
  summary?: any
  series?: number[][]
  rows?: any[]
  quarters?: any[]
  metrics_hist?: any[]
  cli?: string[]
}
export type DataLayersResp = {
  symbol: string
  base: string
  kind: 'perp' | 'stock' | 'xstock'
  pair: string | null
  exchange: string | null
  interval?: string
  intervals?: string[]
  exchanges?: string[]
  generated_at: number
  layers: Layer[]
  hints: DataHint[]
  pitfalls?: Pitfall[]
}

export const KLINE_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'] as const
const ivQs = (iv: string) => (iv && iv !== '1h' ? `&interval=${iv}` : '')

export function useDataLayers(symbol: string, interval = '1h') {
  const sym = String(symbol || '').trim()
  return useQuery<DataLayersResp>({
    queryKey: ['data-layers', sym, interval],
    queryFn: async () => {
      const r = await fetch(api(`data-layers?symbol=${encodeURIComponent(sym)}${ivQs(interval)}`))
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`)
      return r.json()
    },
    enabled: !!sym,
    // 切换 K 线间隔时保留上一份数据，避免整页闪成"加载中"
    placeholderData: (prev) => (prev?.base && prev.symbol === sym ? prev : undefined),
    // 后端按每层频率缓存（60s / 5min / 1h / 季度），前端每 60s 拉一次即可拿到到期的层
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
}

const fmtUsd = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`
  return `$${v.toFixed(0)}`
}
const fmtP = (v?: number | null, d = 2) => (v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`)
const fmtNum = (v?: number | null, d = 2) => (v == null || !Number.isFinite(v) ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: d }))
const ago = (ms?: number, now = Date.now()) => {
  if (!ms) return '—'
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s}s 前`
  if (s < 3600) return `${Math.floor(s / 60)}m 前`
  if (s < 86400) return `${Math.floor(s / 3600)}h 前`
  return `${Math.floor(s / 86400)}d 前`
}
const until = (ms?: number, now = Date.now()) => {
  if (!ms) return '—'
  const s = Math.round((ms - now) / 1000)
  if (s <= 0) return '即将'
  if (s < 60) return `${s}s 后`
  if (s < 3600) return `${Math.ceil(s / 60)}m 后`
  return `${Math.round(s / 3600)}h 后`
}
const bjTime = (sec?: number | null) =>
  sec ? new Date(sec * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'

const STATUS: Record<string, { label: string; cls: string; dot: string }> = {
  ok: { label: '正常', cls: 'text-emerald-300', dot: 'bg-emerald-400' },
  empty: { label: '无数据', cls: 'text-amber-300', dot: 'bg-amber-400' },
  error: { label: '失败', cls: 'text-rose-300', dot: 'bg-rose-400' },
  'n/a': { label: '不适用', cls: 'text-zinc-500', dot: 'bg-zinc-600' },
}
const TONE: Record<string, string> = {
  bull: 'border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200',
  bear: 'border-rose-500/30 bg-rose-500/[0.06] text-rose-200',
  neutral: 'border-white/10 bg-white/[0.03] text-zinc-300',
}

function keyLine(l: Layer): string {
  const s = l.summary
  if (l.status !== 'ok' || !s) return l.note || l.error || '—'
  switch (l.key) {
    case 'equity': return `${fmtNum(s.price)} ${fmtP(s.change_pct)} · 20 日 ${fmtNum(s.lo20)}–${fmtNum(s.hi20)}`
    case 'perp': return `mark ${fmtNum(s.mark, 4)} · 费率 ${s.funding_8h != null ? (s.funding_8h * 100).toFixed(4) + '%' : '—'} · OI ${fmtUsd(s.oi_usd)}`
    case 'klines': return `${s.bars} 根 ${s.interval ?? '1h'} · ${s.change_span_h >= 23 ? '24h' : `${fmtNum(s.change_span_h, 1)}h`} ${fmtP(s.change_24h)} · ATR ${fmtNum(s.atr_pct ?? s.atr_1h_pct)}%`
    case 'lsr': return `${fmtNum(s.last)}（${fmtNum(s.long_pct, 0)}% 多）· ${s.crowd}`
    case 'funding': return `最新 ${(s.last * 100).toFixed(4)}% · ${s.trend === 'rising' ? '走高' : s.trend === 'falling' ? '走低' : '平稳'}${s.flip ? ` · ${s.flip.periods_ago} 期前${s.flip.to === 'positive' ? '翻正' : '翻负'}` : ''}`
    case 'liq_chart': return `${s.scope_label ?? 'Binance 单所'} · 近 ${s.hours ?? 24}h 多 ${fmtUsd(s.long_24h)} / 空 ${fmtUsd(s.short_24h)}`
    case 'liq_order': return `${s.exchange ?? ''} ${s.count} 笔 ≥$${s.min_amount ?? 500} · 多 ${s.long_n ?? '—'} / 空 ${s.short_n ?? '—'} · 最大 ${s.largest?.side === 'long' ? '多' : '空'} ${fmtUsd(s.largest?.usd)}`
    case 'depth': return `20 档 买 ${fmtUsd(s.bid_usd ?? s.bid_1pct_usd)} / 卖 ${fmtUsd(s.ask_usd ?? s.ask_1pct_usd)} · 失衡 ${fmtP(s.imbalance_pct, 0)}`
    case 'fundamentals': return `${s.fiscal_period ?? ''} 毛利 ${s.gross_margin != null ? (s.gross_margin * 100).toFixed(1) + '%' : '—'} · D/E ${fmtNum(s.debt_to_equity)} · PE ${fmtNum(s.pe, 0)}`
    case 'news': return `${s.count} 条 · ${l.rows?.[0]?.site ?? ''}`
    default: return '—'
  }
}

function Spark({ data, color = '#a1a1aa', h = 56, zero = false }: { data: number[]; color?: string; h?: number; zero?: boolean }) {
  if (data.length < 2) return null
  const mn = Math.min(...data, zero ? 0 : Infinity)
  const mx = Math.max(...data, zero ? 0 : -Infinity)
  const r = mx - mn || 1
  const w = 600
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * w).toFixed(1)},${(h - ((v - mn) / r) * (h - 4) - 2).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full" style={{ height: h }}>
      {zero && mn < 0 && mx > 0 && <line x1="0" x2={w} y1={h - ((0 - mn) / r) * (h - 4) - 2} y2={h - ((0 - mn) / r) * (h - 4) - 2} stroke="#3f3f46" strokeDasharray="3 3" />}
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function Bars({ data, h = 56 }: { data: { up: number; down: number }[]; h?: number }) {
  if (!data.length) return null
  const mx = Math.max(...data.map((d) => Math.max(d.up, d.down)), 1e-12)
  const w = 600
  const bw = w / data.length
  const mid = h / 2
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full" style={{ height: h }}>
      <line x1="0" x2={w} y1={mid} y2={mid} stroke="#3f3f46" />
      {data.map((d, i) => (
        <g key={i}>
          {d.up > 0 && <rect x={i * bw + 1} width={Math.max(1, bw - 2)} y={mid - (d.up / mx) * (mid - 2)} height={(d.up / mx) * (mid - 2)} fill="#fb7185" rx="1" />}
          {d.down > 0 && <rect x={i * bw + 1} width={Math.max(1, bw - 2)} y={mid} height={(d.down / mx) * (mid - 2)} fill="#34d399" rx="1" />}
        </g>
      ))}
    </svg>
  )
}

function KV({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1 text-[11px]">
      {items.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-2 border-b border-white/5 py-0.5">
          <span className="text-zinc-500">{k}</span>
          <span className="font-mono text-zinc-200 text-right">{v}</span>
        </div>
      ))}
    </div>
  )
}

function Detail({ l }: { l: Layer }) {
  const s = l.summary
  if (l.status !== 'ok' || !s) return <div className="text-[11px] text-zinc-500">{l.note || l.error || '暂无数据'}</div>
  switch (l.key) {
    case 'equity':
      return (
        <div className="space-y-2">
          <KV items={[
            ['名称', s.name ?? '—'],
            [s.price_session === 'regular' ? '盘中价' : '官方收盘', s.price_session === 'regular' ? fmtNum(s.price) : `${fmtNum(s.official_close)}${s.official_date ? `（${s.official_date.slice(5)}）` : ''}`],
            ['涨跌（官方口径）', `${fmtP(s.change_pct)}${s.change_quality === 'approx' ? ' 近似' : ''}`],
            [s.ext ? `${s.ext.label}价（单独存）` : '时段', s.ext ? `${fmtNum(s.ext.price)}（${fmtP(s.ext.vs_close_pct)}）` : s.rth_label ?? '—'],
            ['日线 O/H', `${fmtNum(s.last_bar?.o)} / ${fmtNum(s.last_bar?.h)}`], ['日线 L/C', `${fmtNum(s.last_bar?.l)} / ${fmtNum(s.last_bar?.c)}`],
            ['日线量', fmtNum(s.last_bar?.v, 0)], ['量 / 20 日均', s.vol_ratio != null ? `${s.vol_ratio.toFixed(2)}×` : '—'],
          ]} />
          {l.series && <Spark data={l.series.map((x) => x[1])} color="#60a5fa" />}
          <div className="text-[10px] text-zinc-600">近 60 个交易日官方收盘价 · 涨跌口径：{s.change_basis || '—'}{s.meta_mixed ? ` · equity-meta 自带涨跌 ${fmtP(s.meta_change_pct)} 含${s.price_session_label}价，已弃用` : ''}</div>
        </div>
      )
    case 'perp':
      return <KV items={[
        ['交易所', s.exchange], ['合约', s.pair], ['Mark', fmtNum(s.mark, 4)], ['Index', fmtNum(s.index, 4)],
        [`费率/${s.interval_h ?? 8}h`, s.funding_rate != null ? `${(s.funding_rate * 100).toFixed(4)}%` : '—'], ['日成本', s.funding_daily != null ? `${(s.funding_daily * 100).toFixed(3)}%（×${s.interval_h ? 24 / s.interval_h : 3}）` : '—'],
        ['年化', (s.funding_ann ?? s.funding_apr) != null ? `${((s.funding_ann ?? s.funding_apr) * 100).toFixed(1)}%` : '—'],
        ['下次结算', s.next_funding ? new Date(s.next_funding).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) : '—'], [`OI（${s.exchange ?? '单所'}）`, fmtUsd(s.oi_usd)],
        ...((s.oi_venues ?? []).filter((v: any) => v.oi_usd != null).map((v: any) => [`  · ${v.exchange}`, fmtUsd(v.oi_usd)]) as [string, string][]),
        ...(s.fallback ? ([['⚠ 兜底', `mark 来自 ${s.fallback.source}`]] as [string, string][]) : []),
      ]} />
    case 'klines':
      return (
        <div className="space-y-2">
          <KV items={[['K 线根数', `${s.bars}（${s.interval ?? '1h'}）`], ['收盘', fmtNum(s.close, 4)], [s.change_span_h >= 23 ? '24h' : `${fmtNum(s.change_span_h, 1)}h`, fmtP(s.change_24h)], [`${s.interval ?? '1h'} ATR`, `${fmtNum(s.atr_pct ?? s.atr_1h_pct)}%`], ['24h 高', fmtNum(s.high_24h, 4)], ['24h 低', fmtNum(s.low_24h, 4)], ['24h 量', fmtNum(s.vol_24h, 0)], ['最新', bjTime(s.last_ts)]]} />
          {l.series && <Spark data={l.series.map((x) => x[1])} color="#a78bfa" />}
          <div className="text-[10px] text-zinc-600">最近 {s.bars} 根 {s.interval ?? '1h'} 收盘，覆盖约 {fmtNum(s.span_h, 0)} 小时（清算带模型与 ATR 的建模基础）</div>
        </div>
      )
    case 'lsr':
      return (
        <div className="space-y-2">
          <KV items={[['当前', fmtNum(s.last)], ['做多账户', `${fmtNum(s.long_pct, 1)}%`], ['24h 变化', s.change_24h != null ? `${s.change_24h >= 0 ? '+' : ''}${s.change_24h.toFixed(2)}` : '—'], ['48h 均值', fmtNum(s.avg_48h)], ['区间最高', fmtNum(s.max)], ['区间最低', fmtNum(s.min)], ['历史分位', s.pct_rank != null ? `${fmtNum(s.pct_rank, 0)}%` : '—'], ['样本', `${s.points ?? '—'} 小时`]]} />
          {l.series && <Spark data={l.series.map((x) => x[1])} color="#f472b6" />}
          <div className="text-[10px] text-zinc-600">近 {s.points ?? 48} 小时多空账户比 · {s.crowd}</div>
        </div>
      )
    case 'funding':
      return (
        <div className="space-y-2">
          <KV items={[['最新', `${(s.last * 100).toFixed(4)}%`], ['均值', `${(s.avg * 100).toFixed(4)}%`], ['正费率占比', `${(s.positive_share * 100).toFixed(0)}%`], ['最近翻转', s.flip ? `${bjTime(s.flip.t)} ${s.flip.to === 'positive' ? '翻正' : '翻负'}` : '无']]} />
          {l.series && <Bars data={l.series.map((x) => ({ up: x[1] > 0 ? x[1] : 0, down: x[1] < 0 ? -x[1] : 0 }))} />}
          <div className="text-[10px] text-zinc-600">近 {s.periods} 期 · 上方红=正费率（多付空），下方绿=负费率（空付多）</div>
        </div>
      )
    case 'liq_chart':
      return (
        <div className="space-y-2">
          <KV items={[['口径', s.scope_label ?? 'Binance 单所'], [`${s.hours ?? 24}h 多头强平`, fmtUsd(s.long_24h)], [`${s.hours ?? 24}h 空头强平`, fmtUsd(s.short_24h)], ['近 4h 多/空', `${fmtUsd(s.long_4h)} / ${fmtUsd(s.short_4h)}`], ['峰值小时', bjTime(s.peak?.t)]]} />
          {l.series && <Bars data={l.series.map((x) => ({ up: x[1], down: x[2] }))} />}
          <div className="text-[10px] text-zinc-600">每小时：上方红=多头被强平，下方绿=空头被强平 · 统计交易所：{(s.exchanges || []).join(' / ') || '—'}</div>
        </div>
      )
    case 'liq_order':
      return (
        <div className="overflow-x-auto space-y-2">
          <KV items={[['交易所', s.exchange ?? '—'], ['门槛', `≥$${s.min_amount ?? 500}`], ['笔数', `${s.count}${s.has_more ? '+' : ''}`], ['覆盖时长', s.span_h != null ? (s.span_h < 1 ? `${Math.max(1, Math.round(s.span_h * 60))} 分钟` : `${fmtNum(s.span_h, 1)} 小时`) : '—'], ['多单爆（仅本窗口）', `${s.long_n ?? '—'} 笔 · ${fmtUsd(s.long_usd)}`], ['空单爆（仅本窗口）', `${s.short_n ?? '—'} 笔 · ${fmtUsd(s.short_usd)}`], ['最新一笔', bjTime(s.latest?.t)], ['最大一笔', fmtUsd(s.largest?.usd)]]} />
          <table className="w-full text-[11px] font-mono">
            <thead className="text-zinc-500"><tr><th className="text-left font-normal py-0.5">时间</th><th className="text-left font-normal">方向</th><th className="text-right font-normal">价格</th><th className="text-right font-normal">金额</th><th className="text-right font-normal">交易所</th></tr></thead>
            <tbody>
              {(l.rows || []).map((r: any, i: number) => (
                <tr key={i} className="border-t border-white/5">
                  <td className="py-0.5 text-zinc-400">{bjTime(r.t)}</td>
                  <td className={r.side === 'long' ? 'text-rose-300' : 'text-emerald-300'}>{r.side === 'long' ? '多单爆' : '空单爆'}</td>
                  <td className="text-right text-zinc-300">{fmtNum(r.price, 4)}</td>
                  <td className="text-right text-zinc-100">{fmtUsd(r.usd)}</td>
                  <td className="text-right text-zinc-500">{r.exchange}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="text-[10px] text-zinc-600 mt-1">最近 {s.count} 笔中金额最大的 12 笔 · 逐笔数据保留期短，只适合看近期大单</div>
        </div>
      )
    case 'depth':
      return <KV items={[
        ['20 档买盘', `${fmtUsd(s.bid_usd)}${s.bid_depth != null ? ` · ${fmtNum(s.bid_depth)}` : ''}`], ['20 档卖盘', `${fmtUsd(s.ask_usd)}${s.ask_depth != null ? ` · ${fmtNum(s.ask_depth)}` : ''}`], ['档位覆盖', s.range_pct != null ? `±${fmtNum(s.range_pct, 3)}%` : '—'], ['中间价', fmtNum(s.mid, 4)],
        ['±1% 买盘', fmtUsd(s.bid_1pct_usd)], ['±1% 卖盘', fmtUsd(s.ask_1pct_usd)], ['±2% 买盘', fmtUsd(s.bid_2pct_usd)], ['±2% 卖盘', fmtUsd(s.ask_2pct_usd)],
        ['买卖失衡', fmtP(s.imbalance_pct, 0)], ['价差', `${fmtNum(s.spread_pct, 4)}%`], ['最大买墙', s.bid_wall?.price ? `${fmtNum(s.bid_wall.price, 4)} · ${fmtUsd(s.bid_wall.usd)}` : '—'], ['最大卖墙', s.ask_wall?.price ? `${fmtNum(s.ask_wall.price, 4)} · ${fmtUsd(s.ask_wall.usd)}` : '—'],
      ]} />
    case 'fundamentals': {
      const p = (v?: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`)
      return (
        <div className="space-y-2">
          <KV items={[
            ['财季', `${s.fiscal_period ?? '—'}（${s.report_period ?? ''}）`], ['营收', fmtUsd(s.revenue)], ['营收同比', s.revenue_yoy != null ? fmtP(s.revenue_yoy * 100, 0) : '—'], ['净利润', fmtUsd(s.net_income)],
            ['毛利率', p(s.gross_margin)], ['营业利润率', p(s.operating_margin)], ['净利率', p(s.net_margin)], ['自由现金流率', p(s.fcf_margin)],
            ['总负债', `${fmtUsd(s.total_debt)}${s.debt_qoq != null ? `（环比 ${fmtP(s.debt_qoq * 100, 1)}）` : ''}`], ['净负债', fmtUsd(s.net_debt)], ['负债/权益', fmtNum(s.debt_to_equity)], ['流动比率', fmtNum(s.current_ratio)],
            ['市值', fmtUsd(s.market_cap)], ['PE', fmtNum(s.pe, 1)], ['PS', fmtNum(s.ps, 1)], ['EV/EBITDA', fmtNum(s.ev_ebitda, 1)],
          ]} />
          {!!l.quarters?.length && (
            <div className="flex gap-2 text-[10px] font-mono text-zinc-400 flex-wrap">
              {l.quarters.map((q: any) => (
                <span key={q.period} className="rounded bg-white/[0.04] px-1.5 py-0.5">{q.period}: 营收 {fmtUsd(q.revenue)} · 毛利 {q.gross_margin != null ? (q.gross_margin * 100).toFixed(1) + '%' : '—'}</span>
              ))}
            </div>
          )}
          {!!l.metrics_hist?.length && (
            <div className="flex gap-2 text-[10px] font-mono text-zinc-500 flex-wrap">
              {l.metrics_hist.map((m: any, i: number) => (
                <span key={`${m.period}-${i}`} className="rounded bg-white/[0.03] px-1.5 py-0.5">{m.period}: PE {fmtNum(m.pe, 1)} · PS {fmtNum(m.ps, 1)} · D/E {fmtNum(m.debt_to_equity)}</span>
              ))}
            </div>
          )}
        </div>
      )
    }
    case 'news':
      return (
        <ul className="space-y-1.5">
          {(l.rows || []).map((n: any, i: number) => (
            <li key={i} className="text-[11px]">
              <a href={n.url} target="_blank" rel="noreferrer" className="text-zinc-200 hover:text-pink-300 inline-flex items-center gap-1">
                {n.title} <ExternalLink className="h-3 w-3 opacity-60" />
              </a>
              <div className="text-zinc-500 line-clamp-1">{n.site} · {n.description}</div>
            </li>
          ))}
        </ul>
      )
    default:
      return null
  }
}

// 照抄的调用方式：可复制到终端直接复现
export function CliBlock({ lines }: { lines: string[] }) {
  const [copied, setCopied] = useState<number | null>(null)
  if (!lines?.length) return null
  const copy = async (i: number, t: string) => {
    try {
      await navigator.clipboard.writeText(t)
      setCopied(i)
      setTimeout(() => setCopied(null), 1200)
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }
  return (
    <div className="mb-2 space-y-1">
      <div className="text-[10px] text-zinc-500">调用方式（实际执行的参数）</div>
      {lines.map((t, i) => (
        <div key={i} className="group flex items-start gap-2 rounded bg-black/40 border border-white/5 px-2 py-1">
          <code className="flex-1 font-mono text-[10.5px] text-emerald-200/90 break-all">{t}</code>
          <button
            onClick={(e) => { e.stopPropagation(); copy(i, t) }}
            className="shrink-0 text-zinc-500 hover:text-zinc-200"
            title="复制命令"
          >
            {copied === i ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          </button>
        </div>
      ))}
    </div>
  )
}

// 1.1 正股实时：批量（最多 20 个）
function EquityBatch({ defaultSymbols }: { defaultSymbols: string }) {
  const LS = 'dl-equity-batch'
  const [input, setInput] = useState(() => {
    try { return localStorage.getItem(LS) || defaultSymbols } catch { return defaultSymbols }
  })
  const [list, setList] = useState(input)
  const syms = list.split(/[\s,，]+/).map((x) => x.trim().toUpperCase()).filter(Boolean).slice(0, 20)
  const q = useQuery<{ data: { symbol: string; name: string | null; price: number | null; day_change_percent: number | null; price_timestamp: number | null }[]; cli: string | null; rth?: { label: string } }>({
    queryKey: ['equity-batch', syms.join(',')],
    queryFn: () => fetch(api(`data-layers/equity-batch?symbols=${encodeURIComponent(syms.join(','))}`)).then((r) => r.json()),
    enabled: syms.length > 0,
    refetchInterval: 60_000,
  })
  const apply = () => {
    setList(input)
    try { localStorage.setItem(LS, input) } catch { /* ignore */ }
  }
  return (
    <div className="rounded border border-white/5 p-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-[11px] text-zinc-300">正股批量实时（equity-meta，最多 20 个）</div>
        {q.data?.rth?.label && <span className="text-[10px] text-zinc-500">{q.data.rth.label}</span>}
        <form className="ml-auto flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); apply() }}>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="SNDK,MU,WDC"
            className="w-56 rounded border border-white/10 bg-black/30 px-2 py-0.5 text-[11px] font-mono text-zinc-200 outline-none focus:border-pink-400/40"
          />
          <button type="submit" className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-white/5">查询</button>
        </form>
      </div>
      {q.data?.cli && <CliBlock lines={[q.data.cli]} />}
      {q.isLoading ? (
        <div className="text-[11px] text-zinc-500">查询中…</div>
      ) : q.data?.data?.length ? (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-5 gap-1.5">
          {q.data.data.map((r) => (
            <div key={r.symbol} className="rounded bg-white/[0.03] px-2 py-1">
              <div className="flex items-baseline justify-between gap-1">
                <span className="font-mono text-[11px] text-zinc-100">{r.symbol}</span>
                <span className={`font-mono text-[11px] ${r.day_change_percent == null ? 'text-zinc-500' : r.day_change_percent >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{fmtP(r.day_change_percent)}</span>
              </div>
              <div className="font-mono text-[12px] text-zinc-200">{fmtNum(r.price)}</div>
              <div className="text-[10px] text-zinc-600 truncate" title={r.name ?? ''}>{r.name ?? '—'} · {bjTime(r.price_timestamp)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[11px] text-zinc-500">没有查到这些代码的正股行情</div>
      )}
      <div className="text-[10px] text-zinc-600">现价含盘前/盘后；涨跌幅相对"官方收盘"。</div>
    </div>
  )
}

export function DataHintList({ hints, compact = false }: { hints: DataHint[]; compact?: boolean }) {
  if (!hints?.length) return null
  return (
    <ul className={compact ? 'space-y-1' : 'grid md:grid-cols-2 gap-1.5'}>
      {hints.map((h, i) => (
        <li key={i} className={`rounded border px-2 py-1 text-[11px] ${TONE[h.tone] ?? TONE.neutral}`}>
          <div>{h.text}</div>
          <div className="mt-0.5 text-[10px] font-mono text-zinc-500">来源 {h.source} · {h.layer}</div>
        </li>
      ))}
    </ul>
  )
}

export function DataLayersPanel({ symbol }: { symbol: string }) {
  const [interval, setIv] = useState<string>(() => {
    try { return localStorage.getItem('dl-kline-iv') || '1h' } catch { return '1h' }
  })
  const q = useDataLayers(symbol, interval)
  const qc = useQueryClient()
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(t)
  }, [])

  const refresh = async (which: string) => {
    setBusy(which)
    try {
      const r = await fetch(api(`data-layers?symbol=${encodeURIComponent(symbol)}&refresh=${which}${ivQs(interval)}`))
      if (r.ok) qc.setQueryData(['data-layers', String(symbol).trim(), interval], await r.json())
    } finally {
      setBusy(null)
    }
  }

  const pickIv = (iv: string) => {
    setIv(iv)
    try { localStorage.setItem('dl-kline-iv', iv) } catch { /* ignore */ }
  }

  if (q.isLoading) return <div className="text-xs text-zinc-500">正在拉取 10 层数据源…</div>
  if (q.error || !q.data) return <div className="text-xs text-rose-300">数据源加载失败：{String((q.error as any)?.message ?? '未知错误')}</div>
  const d = q.data
  const okCount = d.layers.filter((l) => l.status === 'ok').length
  const applicable = d.layers.filter((l) => l.status !== 'n/a').length

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-sm font-semibold text-zinc-100">数据源 · {d.base}</div>
        <span className="text-[11px] rounded bg-emerald-500/10 text-emerald-300 px-1.5 py-0.5">{okCount}/{applicable} 层在线</span>
        {d.pair && <span className="text-[11px] text-zinc-500 font-mono">永续 {d.exchange} · {d.pair}</span>}
        <span className="text-[11px] text-zinc-600">每层按各自频率刷新，本页每 60 秒检查一次</span>
        <button onClick={() => refresh('all')} disabled={!!busy} className="ml-auto inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-white/5 disabled:opacity-50">
          <RefreshCw className={`h-3 w-3 ${busy === 'all' ? 'animate-spin' : ''}`} /> 全部立即刷新
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-zinc-500">永续 K 线间隔</span>
        {(d.intervals ?? KLINE_INTERVALS).map((iv) => (
          <button
            key={iv}
            onClick={() => pickIv(iv)}
            className={`rounded px-1.5 py-0.5 font-mono ${iv === (d.interval ?? interval) ? 'bg-pink-500/20 text-pink-200' : 'text-zinc-400 hover:bg-white/5'}`}
          >
            {iv}
          </button>
        ))}
        {q.isFetching && <RefreshCw className="h-3 w-3 animate-spin text-zinc-500" />}
        {!!d.exchanges?.length && <span className="ml-auto text-[10px] text-zinc-600 font-mono">交易所查找顺序：{d.exchanges.join(' → ')}</span>}
      </div>

      <div>
        <div className="text-[11px] text-zinc-400 mb-1">▸ 数据层提示（每条都标注来源命令）</div>
        <DataHintList hints={d.hints} />
      </div>

      <PitfallFaq items={d.pitfalls} base={d.base} />

      <div className="overflow-x-auto rounded border border-white/5">
        <table className="w-full text-[11px]">
          <thead className="bg-white/[0.03] text-zinc-500">
            <tr>
              <th className="text-left font-normal px-2 py-1">层</th>
              <th className="text-left font-normal px-2">命令</th>
              <th className="text-left font-normal px-2">用途</th>
              <th className="text-left font-normal px-2">频率</th>
              <th className="text-left font-normal px-2">状态</th>
              <th className="text-left font-normal px-2">更新</th>
              <th className="text-left font-normal px-2">关键数据</th>
            </tr>
          </thead>
          <tbody>
            {d.layers.map((l) => {
              const st = STATUS[l.status] ?? STATUS['n/a']
              const isOpen = !!open[l.key]
              return (
                <Fragment key={l.key}>
                  <tr
                    onClick={() => setOpen((o) => ({ ...o, [l.key]: !o[l.key] }))}
                    className={`border-t border-white/5 cursor-pointer hover:bg-white/[0.02] ${l.status === 'n/a' ? 'opacity-50' : ''}`}
                  >
                    <td className="px-2 py-1.5 text-zinc-200 whitespace-nowrap">
                      {isOpen ? <ChevronDown className="inline h-3 w-3 mr-1" /> : <ChevronRight className="inline h-3 w-3 mr-1" />}
                      {l.layer}
                    </td>
                    <td className="px-2 font-mono text-pink-300/90">{l.commands.join(' / ')}</td>
                    <td className="px-2 text-zinc-400 whitespace-nowrap">{l.purpose}</td>
                    <td className="px-2 text-zinc-400 whitespace-nowrap">{l.freq}</td>
                    <td className={`px-2 whitespace-nowrap ${st.cls}`}>
                      <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1 ${st.dot}`} />
                      {st.label}{l.stale ? '（旧值）' : ''}
                    </td>
                    <td className="px-2 text-zinc-500 whitespace-nowrap" title={l.next_at ? `下次刷新 ${until(l.next_at, now)}` : ''}>
                      {l.status === 'n/a' ? '—' : ago(l.fetched_at, now)}
                      {l.status !== 'n/a' && l.next_at ? <span className="text-zinc-600"> · {until(l.next_at, now)}</span> : null}
                    </td>
                    <td className="px-2 text-zinc-300 font-mono">{keyLine(l)}</td>
                  </tr>
                  {isOpen && (
                    <tr className="bg-black/20">
                      <td colSpan={7} className="px-3 py-2">
                        <div className="flex items-center gap-2 mb-1.5 text-[10px] text-zinc-500">
                          <span>{SOURCES[l.key]?.cmd}</span>
                          {l.venue && <span>· {l.venue}</span>}
                          {l.latency_ms != null && <span>· 耗时 {l.latency_ms}ms</span>}
                          {l.status !== 'n/a' && (
                            <button
                              onClick={(e) => { e.stopPropagation(); refresh(l.key) }}
                              disabled={!!busy}
                              className="ml-auto inline-flex items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-zinc-300 hover:bg-white/5 disabled:opacity-50"
                            >
                              <RefreshCw className={`h-3 w-3 ${busy === l.key ? 'animate-spin' : ''}`} /> {l.key === 'news' ? '按需搜索最新' : '立即刷新'}
                            </button>
                          )}
                        </div>
                        <CliBlock lines={l.cli ?? []} />
                        <Detail l={l} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      {d.kind !== 'perp' && <EquityBatch defaultSymbols={d.base} />}

      <div className="text-[10px] text-zinc-600">
        正股行情在美股常规交易时段（RTH）每 60 秒刷新，休市时放慢到 15 分钟；永续数据取自该标的流动性最好的 USDT 永续；清算数据为全网聚合；基本面按季度财报更新（每 12 小时检查一次）；新闻按需搜索（30 分钟内复用）。
      </div>
    </div>
  )
}
