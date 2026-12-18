import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { SourceTag } from './SourceTag'
import { api } from '@/lib/api'
import { Download, Copy, Check, Info, Layers } from 'lucide-react'

// 多 / 空清算带（尚未触发的潜在强平位置）
// 后端 /api/liq-map：用 Gate 每小时持仓变化 + K 线推演各价位的未平仓强平价，按杠杆拆分；
// 多空各自归一到全市场 OI（六所逐家求和），两栏同口径。

type Row = {
  low: number
  high: number
  usd: number
  share_pct: number
  cum_pct: number
  dist_pct: number
  composition: { lev: number; pct: number }[]
  swept_today_usd: number
  swept_frac?: number | null
  remaining_usd?: number
  swept: boolean
  cleared: boolean
  major: boolean
}
type Side = {
  total_usd: number
  remaining_usd?: number
  rows_usd?: number
  range_pct?: number
  scale?: number | null
  raw_to_oi?: number | null
  rows: Row[]
  biggest: Row | null
}
type LiqMap = {
  symbol: string
  available: boolean
  reason?: string
  error?: string
  price: number
  day_low: number | null
  day_high: number | null
  day_range_source?: string
  day_range_label?: string
  range_pct?: number
  oi_usd?: number | null
  oi_venue?: string
  step: number
  long: Side
  short: Side
  model: {
    source: string
    hours: number
    from_ts: number | null
    leverages: { lev: number; weight_pct: number }[]
    mmr_pct: number
    gate_oi_usd: number
    market_oi_usd: number | null
    window_days?: number
    high_lev_ttl_h?: number
    oi_source?: 'live' | 'recent' | 'gate_only' | 'none'
    oi_venues?: { venue: string; name: string; usd: number | null; method: string; note?: string }[]
  }
  closure?: { oi_usd: number | null; long_total_usd: number; short_total_usd: number; long_ok: boolean | null; short_ok: boolean | null; symmetric: boolean | null; ok: boolean }
}

const usd = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e8) return `$${(v / 1e6).toFixed(0)}M`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(0)}K`
  return `$${v.toFixed(0)}`
}

function makeFmt(step: number) {
  const dec = (String(step).split('.')[1] || '').length
  return (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })
}

const compText = (r: Row) => r.composition.map((c) => `${c.lev}x ${c.pct.toFixed(0)}%`).join(' / ')

export function LiqMapBoard({ symbol }: { symbol: string }) {
  const sym = (symbol || '').toUpperCase()
  const q = useQuery<LiqMap>({
    queryKey: ['liq-map', sym],
    queryFn: () => fetch(api(`liq-map?symbol=${encodeURIComponent(sym)}`)).then((r) => r.json()),
    refetchInterval: 5 * 60_000,
    retry: 1,
    enabled: !!sym,
  })
  const d = q.data

  if (q.isLoading) return <div className="text-xs text-zinc-500 py-3">正在推算 {sym} 的多 / 空清算带…</div>
  if (q.isError || !d || d.error) return <div className="text-xs text-zinc-500 py-3">清算带数据暂时不可用，稍后自动重试。</div>
  if (!d.available) return <div className="text-xs text-zinc-500 py-3">{d.reason}</div>

  const fmt = makeFmt(d.step)
  const big = (s: Side) => s.biggest
  const longBig = big(d.long)
  const shortBig = big(d.short)

  return (
    <section className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Layers className="w-3.5 h-3.5 text-orange-300" />
        <span className="text-xs font-semibold text-zinc-100">多 / 空清算带</span>
        <span className="text-[10px] text-zinc-500">
          现价 <span className="font-mono text-zinc-300">{fmt(d.price)}</span>
          {d.day_low != null && d.day_high != null && (
            <>
              {' · '}{d.day_range_label ?? '今日高低'} <span className="font-mono text-zinc-400">{fmt(d.day_low)}</span> –{' '}
              <span className="font-mono text-zinc-400">{fmt(d.day_high)}</span>
            </>
          )}
        </span>
        <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-300">模型估算 · 未触发仓位</span>
        <SourceTag k="gate_model" />
      </div>

      {/* 一句话结论 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
        <div className="rounded-md border border-white/10 bg-white/[0.02] px-2.5 py-1.5">
          <div className="text-zinc-500 text-[10px]">下方最大多头清算带</div>
          {longBig ? (
            <div className="text-zinc-200">
              <span className="font-mono font-semibold">
                {fmt(longBig.low)}–{fmt(longBig.high)}
              </span>{' '}
              · {usd(longBig.remaining_usd ?? longBig.usd)} · 距现价 {longBig.dist_pct.toFixed(1)}%
            </div>
          ) : (
            <div className="text-zinc-500">—</div>
          )}
        </div>
        <div className="rounded-md border border-white/10 bg-white/[0.02] px-2.5 py-1.5">
          <div className="text-zinc-500 text-[10px]">上方最大空头清算带</div>
          {shortBig ? (
            <div className="text-zinc-200">
              <span className="font-mono font-semibold">
                {fmt(shortBig.low)}–{fmt(shortBig.high)}
              </span>{' '}
              · {usd(shortBig.remaining_usd ?? shortBig.usd)} · 距现价 +{shortBig.dist_pct.toFixed(1)}%
            </div>
          ) : (
            <div className="text-zinc-500">—</div>
          )}
        </div>
      </div>

      <OiBreakdown d={d} />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <SideTable title="多头（下方）" side="long" data={d.long} fmt={fmt} dayExtreme={d.day_low} symbol={d.symbol} />
        <SideTable title="空头（上方）" side="short" data={d.short} fmt={fmt} dayExtreme={d.day_high} symbol={d.symbol} />
      </div>

      <div className="flex items-start gap-1.5 text-[10px] leading-relaxed text-zinc-600">
        <Info className="w-3 h-3 mt-0.5 flex-shrink-0" />
        <span>
          推算方法：用 {d.model.source}（滚动 {d.model.window_days ?? Math.round(d.model.hours / 24)} 天）逐小时追踪新增持仓，在当时价格按杠杆分布（
          {d.model.leverages.map((l) => `${l.lev}x ${l.weight_pct.toFixed(0)}%`).join(' / ')}，50x 仓位 {d.model.high_lev_ttl_h ?? 24} 小时后视为已平）计算逐仓强平价（维持保证金率 {d.model.mmr_pct.toFixed(2)}%），
          价格扫过即移除，持仓减少按比例平仓；最后多空两侧各自归一到全市场 OI {usd(d.model.market_oi_usd)}（永续里多头名义 = 空头名义 = OI，所以两栏合计必然相等）。
          今日极值只扫过某档一部分时，按档内价格比例折算已扫金额。
          「占比 / 累计」为该方向全部未触发清算额的比例，累计从现价向外累加。杠杆分布为模型假设，金额是估算量级，不是交易所公布的真实挂单。
        </span>
      </div>
    </section>
  )
}

const OI_SRC: Record<string, string> = {
  live: '实时逐所求和',
  recent: '取数失败，沿用 24h 内最近一次逐所求和',
  gate_only: '其它交易所取不到，仅 Gate 单所口径（偏低）',
  none: '取不到 OI，金额未归一',
}

// 全市场 OI 构成 + 总和校验：燃料是持仓子集，任一侧合计 > OI 即报警
function OiBreakdown({ d }: { d: LiqMap }) {
  const vs = d.model.oi_venues ?? []
  const c = d.closure
  return (
    <div className="rounded-md border border-white/10 bg-white/[0.02] px-3 py-2 text-[11px] space-y-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-zinc-400">全市场 OI</span>
        <span className="font-mono font-semibold text-zinc-100">{usd(d.model.market_oi_usd)}</span>
        <span className="text-[10px] text-zinc-500">{OI_SRC[d.model.oi_source ?? 'none']}</span>
        {c && (
          <span
            className={`ml-auto text-[10px] px-1.5 py-0.5 rounded ring-1 ${
              c.ok ? 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/30' : 'bg-rose-500/10 text-rose-300 ring-rose-500/30'
            }`}
          >
            {c.ok
              ? `总和校验通过：多 ${usd(c.long_total_usd)} ≤ OI，空 ${usd(c.short_total_usd)} ≤ OI`
              : `总和校验失败：多 ${usd(c.long_total_usd)} / 空 ${usd(c.short_total_usd)} / OI ${usd(c.oi_usd)}`}
          </span>
        )}
      </div>
      {vs.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-zinc-500">
          {vs.map((v) => (
            <span key={v.venue}>
              {v.name} <span className="font-mono text-zinc-300">{v.usd != null ? usd(v.usd) : v.note ?? '—'}</span>
              {v.method === 'amount×mark' && <span className="text-zinc-600">（币数×标记价）</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function SideTable({
  title,
  side,
  data,
  fmt,
  dayExtreme,
  symbol,
}: {
  title: string
  side: 'long' | 'short'
  data: Side
  fmt: (v: number) => string
  dayExtreme: number | null
  symbol: string
}) {
  const [copied, setCopied] = useState(false)
  const rows = data.rows
  const sweptNote = (r: Row) =>
    dayExtreme != null ? `今日 ${fmt(dayExtreme)} ${side === 'long' ? '低点' : '高点'}扫完` : '今日已被扫过'

  const toCsv = () => {
    const head = ['强平带', '占比', '剩余金额(USD)', '累计', '距现价', '构成', '今日已清(USD)']
    const lines = rows.map((r) => [
      `${fmt(r.low)}-${fmt(r.high)}`,
      `${r.share_pct.toFixed(1)}%`,
      Math.round(r.remaining_usd ?? r.usd),
      `${r.cum_pct.toFixed(1)}%`,
      `${r.dist_pct.toFixed(1)}%`,
      r.cleared ? sweptNote(r) : compText(r),
      Math.round(r.swept_today_usd),
    ])
    return [head, ...lines].map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
  }
  const download = () => {
    const blob = new Blob(['﻿' + toCsv()], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${symbol}-${side === 'long' ? '多头' : '空头'}清算带.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const copy = async () => {
    const text = [
      `${symbol} ${title}`,
      ...rows.map(
        (r) =>
          `${fmt(r.low)}–${fmt(r.high)}  ${r.share_pct.toFixed(1)}%  ${r.cleared ? '已全清' : usd(r.remaining_usd ?? r.usd)}  累计 ${r.cum_pct.toFixed(1)}%  ${r.cleared ? sweptNote(r) : compText(r)}`,
      ),
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable */
    }
  }

  const barCls = side === 'long' ? 'bg-emerald-400/60' : 'bg-rose-400/60'
  const maxShare = Math.max(1, ...rows.map((r) => r.share_pct))

  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5">
        <span className={`text-sm font-bold ${side === 'long' ? 'text-emerald-300' : 'text-rose-300'}`}>{title}</span>
        <span className="text-[10px] text-zinc-500">
          ±{data.range_pct ?? 10}% 内剩余 <span className="font-mono text-zinc-300">{usd(data.remaining_usd ?? data.total_usd)}</span>
          {data.raw_to_oi != null && <span className="text-zinc-600"> · 模型/OI {data.raw_to_oi.toFixed(2)}</span>}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button onClick={download} className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-zinc-500 hover:text-zinc-200 hover:bg-white/5">
            <Download className="w-3 h-3" /> CSV
          </button>
          <button onClick={copy} className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-zinc-500 hover:text-zinc-200 hover:bg-white/5">
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-md border border-white/10">
        <table className="w-full text-[11.5px] tabular-nums">
          <thead>
            <tr className="bg-white/[0.04] text-zinc-400 text-left">
              <th className="px-2.5 py-1.5 font-semibold">强平带</th>
              <th className="px-2 py-1.5 font-semibold">占比</th>
              <th className="px-2 py-1.5 font-semibold">剩余金额</th>
              <th className="px-2 py-1.5 font-semibold">累计</th>
              <th className="px-2.5 py-1.5 font-semibold">构成</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const strong = r.major
              const txt = strong ? 'text-zinc-50 font-bold' : 'text-zinc-300'
              return (
                <tr key={r.low} className={`border-t border-white/5 ${strong ? 'bg-white/[0.03]' : ''}`}>
                  <td className={`px-2.5 py-1.5 font-mono whitespace-nowrap ${txt}`}>
                    {fmt(r.low)}–{fmt(r.high)}
                    <div className="text-[9.5px] font-normal text-zinc-600">
                      {r.dist_pct >= 0 ? '+' : ''}
                      {r.dist_pct.toFixed(1)}%
                    </div>
                  </td>
                  <td className={`px-2 py-1.5 ${txt}`}>
                    <div>{r.share_pct.toFixed(1)}%</div>
                    <div className="mt-0.5 h-1 w-12 rounded-full bg-white/5 overflow-hidden">
                      <div className={`h-full rounded-full ${barCls}`} style={{ width: `${(r.share_pct / maxShare) * 100}%` }} />
                    </div>
                  </td>
                  <td className={`px-2 py-1.5 font-mono ${txt}`}>{r.cleared ? <span className="text-zinc-400">已全清</span> : usd(r.remaining_usd ?? r.usd)}</td>
                  <td className={`px-2 py-1.5 ${r.cleared ? 'text-zinc-600' : txt}`}>{r.cleared ? '—' : `${r.cum_pct.toFixed(1)}%`}</td>
                  <td className={`px-2.5 py-1.5 ${strong ? 'text-zinc-100 font-semibold' : 'text-zinc-400'}`}>
                    {r.cleared ? (
                      <span className="text-zinc-400">
                        {sweptNote(r)} · 已清 {usd(r.swept_today_usd)}
                      </span>
                    ) : (
                      <>
                        {compText(r) || '—'}
                        {r.swept && (
                          <div className="text-[9.5px] font-normal text-amber-400/80">
                            {r.swept_frac != null && dayExtreme != null
                              ? `今日${side === 'long' ? '低点' : '高点'} ${fmt(dayExtreme)} 扫过本档 ${(r.swept_frac * 100).toFixed(0)}% ≈ ${usd(r.swept_today_usd)}，金额列为剩余`
                              : `今日已扫 ${usd(r.swept_today_usd)}，剩余未触发`}
                          </div>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default LiqMapBoard
