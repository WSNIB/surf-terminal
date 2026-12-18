import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import ReactECharts from 'echarts-for-react'
import { Sigma, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react'
import { api } from '@/lib/api'
import { SourceTag } from './SourceTag'
import { CliBlock } from './DataLayersPanel'

type Metric = { key: string; label: string; formula: string; value: number | null; display: string; read: string; inputs: string; source: string; anchor?: 'regular' | 'pre' | 'post' }
type CurvePt = { pct: number; price: number; share: number; usd: number }
type Regime = {
  window: string
  price_pct: number | null
  oi_pct: number | null
  funding_rate: number | null
  price_dir: 'up' | 'down' | 'flat' | null
  oi_dir: 'up' | 'down' | 'flat' | null
  funding_sign: 'pos' | 'neg' | 'zero' | null
  rule: string | null
  meaning: string
  tone: string
  oi_venue?: string | null
  confirm?: { venue: string; oi_pct: number; agree: boolean; status?: 'agree' | 'weak' | 'conflict'; text?: string; threshold_pct?: number } | null
}
type Rule = { key: string; price: string; oi: string; funding: string; meaning: string; tone: string; in_table: boolean }
type Venue = { venue: string; market: string; d24: { usd_now: number; usd_ago: number; delta_usd: number; usd_pct: number; qty_pct: number } | null; d4: { usd_pct: number; qty_pct: number } | null }
type Derived = {
  available: boolean
  reason?: string
  base?: string
  pair?: string
  exchange?: string
  mark?: number
  metrics?: Metric[]
  cum_curve?: { long: CurvePt[]; short: CurvePt[] } | null
  regime?: { '24h': Regime; '4h': Regime; rules: Rule[]; thresholds: Record<string, { price: number; oi: number }>; oi_basis: string; price_source: string }
  oi_venues?: Venue[]
  calls?: string[]
  generated_at?: number
}

const ARROW: Record<string, string> = { up: '↑', down: '↓', flat: '→', any: '任意', pos: '+', neg: '−', zero: '0' }
const TONE: Record<string, string> = {
  bull: 'text-emerald-300',
  bear: 'text-rose-300',
  danger: 'text-rose-400 font-semibold',
  warn: 'text-amber-300',
  neutral: 'text-sky-300',
  na: 'text-zinc-400',
}
const sgn = (v: number | null | undefined, d = 2) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`)
const usd = (v: number | null | undefined) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  return a >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : a >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(0)}`
}
const fmtPx = (v: number) => (v >= 1000 ? v.toFixed(1) : v >= 1 ? v.toFixed(3) : v.toPrecision(4))

const SRC_KEY: Record<string, string> = {
  basis: 'perp', funding_ann: 'perp', density: 'liq_ladder', fuel_pm5: 'liq_ladder', cum_at: 'liq_ladder',
  oi_delta_24h: 'okx_oi_hist', lsr: 'lsr', book_imbal: 'depth',
}

export function DerivedPanel({ symbol }: { symbol: string }) {
  const sym = symbol.replace(/[-/].*$/, '').toUpperCase()
  const q = useQuery<Derived>({
    queryKey: ['derived', sym],
    queryFn: async () => {
      const r = await fetch(api(`derived?symbol=${encodeURIComponent(sym)}`))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  const d = q.data

  if (q.isLoading) return <div className="text-xs text-zinc-500">计算派生指标中…（需要清算阶梯 + OI 历史，首次约 5–20 秒）</div>
  if (q.isError || !d) return <div className="text-xs text-rose-300">派生指标暂时拿不到，稍后自动重试</div>
  if (!d.available) return <div className="text-xs text-zinc-400">{d.reason ?? '该标的暂无派生指标'}</div>

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs text-zinc-400">
        <Sigma className="h-3.5 w-3.5 text-violet-300" />
        <span>
          {d.base} · {d.exchange} {d.pair} · 标记价 {d.mark != null ? fmtPx(d.mark) : '—'}
        </span>
        <button onClick={() => q.refetch()} className="ml-auto inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-200">
          <RefreshCw className={`h-3 w-3 ${q.isFetching ? 'animate-spin' : ''}`} /> 刷新
        </button>
      </div>

      {d.regime && <RegimeBlock r={d.regime} venues={d.oi_venues ?? []} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(d.metrics ?? []).map((m) => (
          <div key={m.key} className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5 space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs text-zinc-300">
                {m.label}
                {(m.anchor === 'pre' || m.anchor === 'post') && <span className="ml-1.5 rounded bg-amber-500/15 px-1 text-[10px] text-amber-300">{m.anchor === 'pre' ? '盘前' : '盘后'} · 无套利锚定期</span>}
              </span>
              <span className="font-mono text-sm text-zinc-100 tabular-nums">{m.display}</span>
            </div>
            <div className="font-mono text-[10px] text-violet-300/80">{m.formula}</div>
            <div className="text-[11px] text-zinc-300">{m.read}</div>
            <div className="text-[10px] text-zinc-500 break-words">{m.inputs}</div>
            <SourceTag k={SRC_KEY[m.key] ?? 'derived'} extra={m.source} />
          </div>
        ))}
      </div>

      {d.cum_curve && d.mark != null && <CumBlock curve={d.cum_curve} mark={d.mark} />}

      <details className="text-xs">
        <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">本页用到的调用（可照抄）</summary>
        <div className="mt-2">
          <CliBlock lines={d.calls ?? []} />
          <div className="mt-1 text-[10px] text-zinc-500">
            另外复用「数据源」页签里的 exchange-perp / exchange-long-short-ratio / exchange-depth 与「多空清算带」的清算阶梯结果。
          </div>
        </div>
      </details>
    </div>
  )
}

function RegimeBlock({ r, venues }: { r: NonNullable<Derived['regime']>; venues: Venue[] }) {
  const active: Record<string, string[]> = {}
  for (const w of ['24h', '4h'] as const) {
    const k = r[w]?.rule
    if (k) (active[k] ??= []).push(w)
  }
  return (
    <div className="rounded-lg border border-violet-400/20 bg-violet-500/[0.04] p-3 space-y-3">
      <div className="text-xs font-medium text-zinc-200">四读数组合判读（价格 × OI × 费率）</div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(['24h', '4h'] as const).map((w) => {
          const x = r[w]
          if (!x) return null
          return (
            <div key={w} className="rounded-md border border-white/10 bg-black/20 p-2 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-zinc-400">{w === '24h' ? '近 24 小时（主）' : '近 4 小时（辅）'}</span>
                <span className="font-mono text-zinc-300">
                  价 {ARROW[x.price_dir ?? ''] ?? '?'}
                  {sgn(x.price_pct)} · OI {ARROW[x.oi_dir ?? ''] ?? '?'}
                  {sgn(x.oi_pct)}{x.oi_venue ? <span className="text-zinc-500">（{x.oi_venue.toUpperCase()} 持仓数量）</span> : null} · 费 {ARROW[x.funding_sign ?? ''] ?? '?'}
                </span>
              </div>
              <div className={`text-sm ${TONE[x.tone] ?? 'text-zinc-300'}`}>{x.meaning}</div>
              {x.confirm && (
                <div className={`flex items-center gap-1 text-[10px] ${x.confirm.agree ? 'text-emerald-400/80' : x.confirm.status === 'weak' ? 'text-zinc-400' : 'text-amber-300/90'}`}>
                  {x.confirm.agree ? <CheckCircle2 className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
                  {x.oi_venue} 为主；{x.confirm.venue} 持仓数量 {sgn(x.confirm.oi_pct)} → {x.confirm.text ?? (x.confirm.agree ? '方向一致' : '方向相反，结论打折')}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-zinc-500 border-b border-white/10">
            <th className="text-left font-normal py-1">价格</th>
            <th className="text-left font-normal">OI</th>
            <th className="text-left font-normal">费率</th>
            <th className="text-left font-normal">含义</th>
            <th className="text-right font-normal">当前</th>
          </tr>
        </thead>
        <tbody>
          {r.rules.map((x) => {
            const on = active[x.key]
            return (
              <tr key={x.key} className={`border-b border-white/5 ${on ? 'bg-violet-500/15' : ''} ${x.in_table ? '' : 'text-zinc-500 italic'}`}>
                <td className="py-1 font-mono">{ARROW[x.price]}</td>
                <td className="font-mono">{ARROW[x.oi]}</td>
                <td className="font-mono">{ARROW[x.funding]}</td>
                <td className={on ? TONE[x.tone] : ''}>{x.meaning}</td>
                <td className="text-right text-violet-200">{on ? on.join(' / ') : ''}</td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <div className="text-[10px] text-zinc-500 space-y-0.5">
        <div>
          持平阈值：24h 价格 ±{r.thresholds['24h']?.price}% / OI ±{r.thresholds['24h']?.oi}%；4h 价格 ±{r.thresholds['4h']?.price}% / OI ±{r.thresholds['4h']?.oi}%。未过阈值不硬套规则。
        </div>
        <div>{r.oi_basis}。价格取 {r.price_source}，费率取当前一期。</div>
        {venues.length > 0 && (
          <div>
            OI 历史：
            {venues
              .map((v) => `${v.venue} ${v.market} 24h 美元 ${sgn(v.d24?.usd_pct)} / 数量 ${sgn(v.d24?.qty_pct)}（${usd(v.d24?.usd_ago)} → ${usd(v.d24?.usd_now)}）`)
              .join('；')}
          </div>
        )}
        <div className="flex flex-wrap gap-1 pt-0.5">
          <SourceTag k="klines" extra="1h" />
          <SourceTag k="okx_oi_hist" />
          <SourceTag k="perp" extra="资金费率" />
        </div>
      </div>
    </div>
  )
}

// cum_at(P)：跌到 P 时多头已清算比例 / 涨到 P 时空头已清算比例
function interp(pts: CurvePt[], pct: number): CurvePt | null {
  if (!pts.length) return null
  const s = [...pts].sort((a, b) => Math.abs(a.pct) - Math.abs(b.pct))
  const ap = Math.abs(pct)
  if (ap >= Math.abs(s[s.length - 1].pct)) return s[s.length - 1]
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1]
    const b = s[i]
    if (ap <= Math.abs(b.pct)) {
      const f = (ap - Math.abs(a.pct)) / (Math.abs(b.pct) - Math.abs(a.pct) || 1)
      return { pct, price: 0, share: a.share + f * (b.share - a.share), usd: a.usd + f * (b.usd - a.usd) }
    }
  }
  return s[0]
}

function CumBlock({ curve, mark }: { curve: { long: CurvePt[]; short: CurvePt[] }; mark: number }) {
  const [input, setInput] = useState('')
  const P = Number(input)
  const res = useMemo(() => {
    if (!input || !Number.isFinite(P) || P <= 0) return null
    const pct = (P / mark - 1) * 100
    const side = pct < 0 ? 'long' : 'short'
    const pt = interp(curve[side], pct)
    return pt ? { pct, side, share: pt.share, usd: pt.usd } : null
  }, [input, P, mark, curve])

  const option = useMemo(() => {
    const longPts = [...curve.long].sort((a, b) => a.price - b.price).map((p) => [p.price, +(p.share * 100).toFixed(2), p.pct, p.usd])
    const shortPts = [...curve.short].sort((a, b) => a.price - b.price).map((p) => [p.price, +(p.share * 100).toFixed(2), p.pct, p.usd])
    return {
      backgroundColor: 'transparent',
      grid: { left: 40, right: 12, top: 24, bottom: 28 },
      legend: { top: 0, right: 0, textStyle: { color: '#a1a1aa', fontSize: 10 }, itemWidth: 12, itemHeight: 2 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#18181b',
        borderColor: '#3f3f46',
        textStyle: { color: '#e4e4e7', fontSize: 11 },
        formatter: (ps: { seriesName: string; data: number[] }[]) =>
          ps
            .map((p) => `${p.seriesName}<br/>价格 ${fmtPx(p.data[0])}（${sgn(p.data[2], 1)}）<br/>已清算 ${p.data[1].toFixed(1)}% · ${usd(p.data[3])}`)
            .join('<br/>'),
      },
      xAxis: {
        type: 'value',
        min: 'dataMin',
        max: 'dataMax',
        axisLabel: { color: '#71717a', fontSize: 10, formatter: (v: number) => fmtPx(v) },
        splitLine: { show: false },
        axisLine: { lineStyle: { color: '#3f3f46' } },
      },
      yAxis: {
        type: 'value',
        max: 100,
        axisLabel: { color: '#71717a', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: '#27272a' } },
      },
      series: [
        { name: '下跌 → 多头已清算', type: 'line', data: longPts, showSymbol: false, lineStyle: { width: 2, color: '#f43f5e' }, itemStyle: { color: '#f43f5e' }, areaStyle: { color: 'rgba(244,63,94,0.08)' } },
        { name: '上涨 → 空头已清算', type: 'line', data: shortPts, showSymbol: false, lineStyle: { width: 2, color: '#10b981' }, itemStyle: { color: '#10b981' }, areaStyle: { color: 'rgba(16,185,129,0.08)' } },
        {
          name: '现价',
          type: 'line',
          data: [],
          markLine: { symbol: 'none', silent: true, label: { color: '#a1a1aa', fontSize: 10, formatter: '现价' }, lineStyle: { color: '#71717a', type: 'dashed' }, data: [{ xAxis: mark }] },
        },
      ],
    }
  }, [curve, mark])

  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-zinc-200">cum_at(P) 累计清算曲线</span>
        <span className="text-zinc-500">输入目标价：</span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value.trim())}
          placeholder={fmtPx(mark)}
          inputMode="decimal"
          className="w-28 rounded border border-white/10 bg-black/30 px-2 py-0.5 font-mono text-zinc-100 outline-none focus:border-violet-400/50"
        />
        {res && (
          <span className="text-zinc-300">
            {res.side === 'long' ? '跌' : '涨'}到 {fmtPx(P)}（{sgn(res.pct, 2)}）→ {res.side === 'long' ? '多头' : '空头'}已清算{' '}
            <b className={res.side === 'long' ? 'text-rose-300' : 'text-emerald-300'}>{(res.share * 100).toFixed(1)}%</b>（约 {usd(res.usd)}）
          </span>
        )}
      </div>
      <ReactECharts option={option} style={{ height: 200 }} notMerge />
      <div className="text-[10px] text-zinc-500">
        估算值：来自「多空清算带」的清算阶梯（覆盖现价 ±30%），比例分母是该侧全部存活燃料。
      </div>
    </div>
  )
}
