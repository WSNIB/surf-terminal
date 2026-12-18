import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import ReactECharts from 'echarts-for-react'
import { SourceLine } from './SourceTag'
import { api } from '@/lib/api'
import { Activity, TrendingUp, TrendingDown, AlertTriangle, CheckCircle2, Info, Layers } from 'lucide-react'

// 股票 OI：美股永续合约（Hyperliquid / Gate / Bitget / Aster）的未平仓量，
// 与真实股票日线对照，判定「价格新高 + OI 回升」。
// 正股与 xStock 共用（xStock 传入对应正股代码）。

type Venue = { venue: string; market: string; oi_usd: number; oi_shares: number; mark: number; funding_8h: number | null; share_pct: number | null }
type Point = { date: string; close: number; oi_shares: number | null; oi_usd: number | null; new_high_20d: boolean; oi_chg_3d_pct: number | null; signal: boolean }
export type StockOiPayload = {
  symbol: string
  available: boolean
  reason?: string
  error?: string
  headline: { key: string; active: boolean; tone: 'bull' | 'warn' | 'neutral'; title: string; text: string }
  price: {
    last_close: number | null
    last_date: string | null
    high_20d: number | null
    high_52w: number | null
    new_high_20d: boolean
    new_high_52w: boolean
    near_high_20d: boolean
    dist_to_high_20d_pct: number | null
    dist_to_high_52w_pct: number | null
    chg_3d_pct: number | null
  }
  oi: {
    total_usd: number | null
    total_shares: number | null
    history_venue: string | null
    chg_24h_pct: number | null
    chg_3d_pct: number | null
    chg_7d_pct: number | null
    rebound_from_low_pct: number | null
    low_10d_days_ago: number | null
    rising: boolean
    rebound: boolean
    up: boolean
  }
  crowding: { lsr_account: number | null; funding_8h_avg: number | null; crowded: boolean }
  quadrant: { key: string; label: string; meaning: string; tone: string } | null
  venues: Venue[]
  series: Point[]
  recent_signals: { date: string; close: number; oi_chg_3d_pct: number | null }[]
  thresholds: { new_high_lookback_days: number; oi_up_3d_pct: number; rebound_pct: number }
}

export function useStockOi(ticker: string) {
  const key = (ticker || '').toUpperCase()
  return useQuery<StockOiPayload>({
    queryKey: ['stock-oi', key],
    queryFn: () => fetch(api(`stock-oi?symbol=${encodeURIComponent(key)}`)).then((r) => r.json()),
    refetchInterval: 60_000,
    retry: 1,
    enabled: !!key,
  })
}

const usd = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`
  return `$${v.toFixed(0)}`
}
const shares = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M 股`
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K 股`
  return `${v.toFixed(0)} 股`
}
const sp = (v?: number | null, dp = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(dp)}%`)
const signColor = (v?: number | null) => (v == null ? 'text-zinc-400' : v >= 0 ? 'text-emerald-400' : 'text-rose-400')

export function StockOIPanel({ ticker, displaySymbol }: { ticker: string; displaySymbol?: string }) {
  const q = useStockOi(ticker)
  const d = q.data
  const label = displaySymbol && displaySymbol.toUpperCase() !== ticker.toUpperCase() ? `${displaySymbol}（对应正股 ${ticker}）` : ticker

  if (!ticker) return <div className="p-6 text-xs text-zinc-500">该标的没有对应的正股代码。</div>
  if (q.isLoading) return <div className="p-6 text-xs text-zinc-500">正在汇总 {label} 的股票永续 OI…</div>
  if (q.error || !d || d.error) return <div className="p-6 text-xs text-zinc-500">股票 OI 数据暂时不可用（交易所接口超时），稍后自动重试。</div>
  if (!d.available) {
    return (
      <div className="p-6 text-xs text-zinc-500 flex items-start gap-2">
        <Info className="w-4 h-4 text-zinc-600 mt-0.5" />
        {d.reason ?? `${ticker} 暂无股票永续 OI。`}
      </div>
    )
  }

  const h = d.headline
  const bannerCls =
    h.active && h.tone === 'bull'
      ? 'border-emerald-500/40 bg-emerald-500/10'
      : h.active
        ? 'border-amber-500/40 bg-amber-500/10'
        : h.tone === 'warn'
          ? 'border-amber-500/25 bg-amber-500/[0.06]'
          : 'border-white/10 bg-zinc-900/40'
  const BannerIcon = h.active ? CheckCircle2 : h.tone === 'warn' ? AlertTriangle : Activity

  return (
    <div className="p-3 space-y-3">
      {/* 信号横幅 */}
      <div className={`rounded-xl border px-3 py-2.5 ${bannerCls}`}>
        <div className="flex items-center gap-2">
          <BannerIcon className={`w-4 h-4 ${h.active ? (h.tone === 'bull' ? 'text-emerald-300' : 'text-amber-300') : h.tone === 'warn' ? 'text-amber-300' : 'text-zinc-400'}`} />
          <span className="text-[10px] uppercase tracking-wider text-zinc-500">价格新高 + OI 回升</span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded border font-semibold ${h.active ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10' : 'border-white/10 text-zinc-400 bg-white/[0.03]'}`}>
            {h.active ? '✓ 已触发' : '未触发'}
          </span>
          <span className="ml-auto text-[10px] text-zinc-500">{label}</span>
        </div>
        <div className="mt-1.5 text-sm font-bold text-zinc-100">{h.title}</div>
        <div className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">{h.text}</div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
          <Check
            ok={d.price.new_high_20d || d.price.new_high_52w}
            title="价格新高"
            detail={
              d.price.new_high_52w
                ? `收盘 ${d.price.last_close?.toFixed(2)} 创 52 周新高`
                : d.price.new_high_20d
                  ? `收盘 ${d.price.last_close?.toFixed(2)} 创 ${d.thresholds.new_high_lookback_days} 日新高`
                  : `距 ${d.thresholds.new_high_lookback_days} 日高 ${d.price.high_20d?.toFixed(2) ?? '—'} 还差 ${sp(d.price.dist_to_high_20d_pct != null ? -d.price.dist_to_high_20d_pct : null)}`
            }
          />
          <Check
            ok={d.oi.up}
            title="OI 回升"
            detail={
              d.oi.rising
                ? `3 日持仓 ${sp(d.oi.chg_3d_pct)}（≥ ${d.thresholds.oi_up_3d_pct}%）`
                : d.oi.rebound
                  ? `自 ${d.oi.low_10d_days_ago} 天前低点回升 ${sp(d.oi.rebound_from_low_pct)}`
                  : `3 日持仓 ${sp(d.oi.chg_3d_pct)}，未达 +${d.thresholds.oi_up_3d_pct}%`
            }
          />
        </div>
      </div>

      {/* KPI */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        <Kpi label="全网股票永续 OI" value={usd(d.oi.total_usd)} sub={shares(d.oi.total_shares)} />
        <Kpi label="OI 24h（股数）" value={sp(d.oi.chg_24h_pct)} valueCls={signColor(d.oi.chg_24h_pct)} sub={`${d.oi.history_venue ?? '—'} 历史`} />
        <Kpi label="OI 3 日（股数）" value={sp(d.oi.chg_3d_pct)} valueCls={signColor(d.oi.chg_3d_pct)} sub={`7 日 ${sp(d.oi.chg_7d_pct)}`} />
        <Kpi label="股价 3 日" value={sp(d.price.chg_3d_pct)} valueCls={signColor(d.price.chg_3d_pct)} sub={d.price.last_date ?? ''} />
        <Kpi
          label="距 52 周高"
          value={sp(d.price.dist_to_high_52w_pct)}
          valueCls={signColor(d.price.dist_to_high_52w_pct)}
          sub={d.price.high_52w != null ? `高点 ${d.price.high_52w.toFixed(2)}` : ''}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        {/* 图：价格与 OI 分开两张图，共享时间轴 */}
        <div className="xl:col-span-2 rounded-xl border border-white/10 bg-zinc-900/35">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-white/5">
            <span className="text-[11px] font-semibold text-zinc-200">股价 与 OI（持仓股数）</span>
            <span className="ml-auto flex items-center gap-1 text-[10px] text-zinc-500">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-zinc-900" />
              价格新高 + OI 回升 当日
            </span>
          </div>
          <OiChart series={d.series} />
          <div className="px-3 pb-2 text-[10px] text-zinc-600">
            上：真实股票日收盘价；下：{d.oi.history_venue ?? 'Gate'} 每日收盘后的持仓股数（按股数而非美元，剔除股价涨跌对 OI 的放大）。
          </div>
        </div>

        <div className="space-y-3">
          {/* 四象限 */}
          {d.quadrant && (
            <div className="rounded-xl border border-white/10 bg-zinc-900/35 px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200">
                <Layers className="w-3.5 h-3.5 text-violet-300" /> 价格 × OI 四象限（3 日）
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-1 text-[10px]">
                {[
                  ['up_up', '价涨 · OI 增', '新多推动'],
                  ['up_down', '价涨 · OI 减', '空头回补'],
                  ['down_up', '价跌 · OI 增', '新空推动'],
                  ['down_down', '价跌 · OI 减', '多头平仓'],
                ].map(([k, t, m]) => {
                  const on = d.quadrant?.key === k
                  return (
                    <div key={k} className={`rounded border px-2 py-1 ${on ? 'border-violet-400/50 bg-violet-500/10 text-zinc-100' : 'border-white/5 bg-white/[0.02] text-zinc-500'}`}>
                      <div className="font-semibold flex items-center gap-1">
                        {k.startsWith('up') ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        {t}
                        {on && <span className="ml-auto text-[9px] text-violet-300">当前</span>}
                      </div>
                      <div>{m}</div>
                    </div>
                  )
                })}
              </div>
              <div className="mt-1.5 text-[10.5px] leading-snug text-zinc-400">{d.quadrant.meaning}</div>
            </div>
          )}

          {/* 拥挤度 */}
          <div className="rounded-xl border border-white/10 bg-zinc-900/35 px-3 py-2 text-[11px] space-y-1">
            <div className="font-semibold text-zinc-200">多头拥挤度</div>
            <Row label="账户多空比（Gate）" value={d.crowding.lsr_account != null ? d.crowding.lsr_account.toFixed(2) : '—'} />
            <Row label="平均资金费率 / 8h" value={d.crowding.funding_8h_avg != null ? `${(d.crowding.funding_8h_avg * 100).toFixed(4)}%` : '—'} />
            <div className={`text-[10.5px] ${d.crowding.crowded ? 'text-amber-300' : 'text-zinc-500'}`}>
              {d.crowding.crowded ? '⚠ 多头偏拥挤：新高 + OI 回升时追高风险更大' : '未见明显拥挤'}
            </div>
          </div>

          {/* 最近触发 */}
          <div className="rounded-xl border border-white/10 bg-zinc-900/35 px-3 py-2 text-[11px]">
            <div className="font-semibold text-zinc-200 mb-1">近 90 日触发记录</div>
            {d.recent_signals.length ? (
              <ul className="space-y-0.5">
                {d.recent_signals.map((r) => (
                  <li key={r.date} className="flex justify-between font-mono text-[10.5px]">
                    <span className="text-zinc-400">{r.date}</span>
                    <span className="text-zinc-300">${r.close.toFixed(2)}</span>
                    <span className="text-emerald-400">OI {sp(r.oi_chg_3d_pct)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="text-[10.5px] text-zinc-500">近 90 日没有出现「价格新高 + OI 回升」。</div>
            )}
          </div>
        </div>
      </div>

      {/* 各交易所 */}
      <div className="rounded-xl border border-white/10 bg-zinc-900/35">
        <div className="px-3 py-2 border-b border-white/5 text-[11px] font-semibold text-zinc-200">各交易所股票永续 OI（实时）</div>
        <table className="w-full text-[11px]">
          <thead>
            <tr className="text-[10px] text-zinc-500 text-left">
              <th className="px-3 py-1.5 font-medium">交易所</th>
              <th className="px-2 py-1.5 font-medium">合约</th>
              <th className="px-2 py-1.5 font-medium text-right">OI（美元）</th>
              <th className="px-2 py-1.5 font-medium text-right">持仓股数</th>
              <th className="px-2 py-1.5 font-medium text-right">占比</th>
              <th className="px-2 py-1.5 font-medium text-right">标记价</th>
              <th className="px-3 py-1.5 font-medium text-right">资金费率/8h</th>
            </tr>
          </thead>
          <tbody>
            {d.venues.map((v) => (
              <tr key={v.venue} className="border-t border-white/5">
                <td className="px-3 py-1.5 text-zinc-200">{v.venue}</td>
                <td className="px-2 py-1.5 font-mono text-zinc-500">{v.market}</td>
                <td className="px-2 py-1.5 font-mono text-right text-zinc-200">{usd(v.oi_usd)}</td>
                <td className="px-2 py-1.5 font-mono text-right text-zinc-400">{shares(v.oi_shares)}</td>
                <td className="px-2 py-1.5 text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    <div className="w-14 h-1.5 rounded-full bg-white/5 overflow-hidden">
                      <div className="h-full bg-sky-400/70 rounded-full" style={{ width: `${Math.max(2, v.share_pct ?? 0)}%` }} />
                    </div>
                    <span className="font-mono text-zinc-400 w-10">{v.share_pct != null ? `${v.share_pct.toFixed(1)}%` : '—'}</span>
                  </div>
                </td>
                <td className="px-2 py-1.5 font-mono text-right text-zinc-300">{v.mark.toFixed(2)}</td>
                <td className={`px-3 py-1.5 font-mono text-right ${signColor(v.funding_8h)}`}>{v.funding_8h != null ? `${(v.funding_8h * 100).toFixed(4)}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <SourceLine keys={[{ k: 'stock_oi' }, { k: 'equity', extra: '日收盘价', freq: '60s' }]} />
      <p className="text-[10px] leading-relaxed text-zinc-600 flex items-start gap-1.5">
        <Info className="w-3 h-3 mt-0.5 flex-shrink-0" />
        判定规则：收盘价 ≥ 前 {d.thresholds.new_high_lookback_days} 个交易日最高价（或 52 周高）视为「价格新高」；
        持仓股数 3 日增幅 ≥ {d.thresholds.oi_up_3d_pct}%，或自近 10 日低点回升 ≥ {d.thresholds.rebound_pct}% 且近 3 日未回落，视为「OI 回升」。
        OI 总量为 Hyperliquid / Gate / Bitget / Aster 实时合计；历史趋势取 Gate（目前唯一公开股票永续 OI 历史的交易所）。仅供参考，不构成投资建议。
      </p>
    </div>
  )
}

function OiChart({ series }: { series: Point[] }) {
  const option = useMemo(() => {
    const dates = series.map((p) => p.date.slice(5))
    const sig = series.map((p, i) => (p.signal ? [i, p.close] : null)).filter(Boolean)
    const axisLabel = { color: '#71717a', fontSize: 10 }
    const splitLine = { lineStyle: { color: 'rgba(255,255,255,0.05)' } }
    return {
      animation: false,
      grid: [
        { left: 52, right: 14, top: 10, height: '52%' },
        { left: 52, right: 14, top: '68%', bottom: 22 },
      ],
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: 'rgba(255,255,255,0.25)' } },
        backgroundColor: 'rgba(15,15,20,0.95)',
        borderColor: 'rgba(255,255,255,0.1)',
        textStyle: { color: '#e4e4e7', fontSize: 11 },
        formatter: (ps: any[]) => {
          const i = ps?.[0]?.dataIndex
          const p = series[i]
          if (!p) return ''
          const oi = p.oi_shares != null ? `${(p.oi_shares / 1e3).toFixed(1)}K 股` : '—'
          const chg = p.oi_chg_3d_pct != null ? `${p.oi_chg_3d_pct >= 0 ? '+' : ''}${p.oi_chg_3d_pct.toFixed(1)}%` : '—'
          return [
            `<b>${p.date}</b>`,
            `收盘 $${p.close.toFixed(2)}${p.new_high_20d ? '（20 日新高）' : ''}`,
            `OI ${oi} · 3 日 ${chg}`,
            p.signal ? '<span style="color:#34d399">● 价格新高 + OI 回升</span>' : '',
          ].filter(Boolean).join('<br/>')
        },
      },
      xAxis: [
        { type: 'category', data: dates, gridIndex: 0, axisLabel: { show: false }, axisLine: { lineStyle: { color: 'rgba(255,255,255,0.08)' } }, axisTick: { show: false } },
        { type: 'category', data: dates, gridIndex: 1, axisLabel, axisLine: { lineStyle: { color: 'rgba(255,255,255,0.08)' } }, axisTick: { show: false } },
      ],
      yAxis: [
        { type: 'value', gridIndex: 0, scale: true, axisLabel, splitLine, splitNumber: 3 },
        {
          type: 'value',
          gridIndex: 1,
          axisLabel: { ...axisLabel, formatter: (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${(v / 1e3).toFixed(0)}K`) },
          splitLine,
          splitNumber: 2,
        },
      ],
      series: [
        {
          name: '股价',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: series.map((p) => p.close),
          showSymbol: false,
          lineStyle: { width: 2, color: '#e4e4e7' },
        },
        {
          name: '价格新高 + OI 回升',
          type: 'scatter',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: sig,
          symbolSize: 9,
          itemStyle: { color: '#34d399', borderColor: '#18181b', borderWidth: 2 },
          z: 5,
        },
        {
          name: 'OI（股数）',
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          barCategoryGap: '25%',
          data: series.map((p) => ({
            value: p.oi_shares,
            itemStyle: { color: p.signal ? '#34d399' : 'rgba(56,189,248,0.65)', borderRadius: [3, 3, 0, 0] },
          })),
        },
      ],
    }
  }, [series])
  if (!series.length) return <div className="px-3 py-8 text-center text-[11px] text-zinc-500">暂无日线数据</div>
  return <ReactECharts option={option} style={{ height: 280, width: '100%' }} lazyUpdate />
}

function Check({ ok, title, detail }: { ok: boolean; title: string; detail: string }) {
  return (
    <div className={`rounded-lg border px-2 py-1.5 ${ok ? 'border-emerald-500/30 bg-emerald-500/[0.07]' : 'border-white/10 bg-white/[0.02]'}`}>
      <div className={`font-semibold flex items-center gap-1 ${ok ? 'text-emerald-300' : 'text-zinc-400'}`}>
        {ok ? <CheckCircle2 className="w-3 h-3" /> : <span className="w-3 h-3 rounded-full border border-zinc-600 inline-block" />}
        {title}
      </div>
      <div className="text-[10.5px] text-zinc-500 mt-0.5">{detail}</div>
    </div>
  )
}

function Kpi({ label, value, sub, valueCls = 'text-zinc-100' }: { label: string; value: string; sub?: string; valueCls?: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-zinc-900/35 px-2.5 py-1.5">
      <div className="text-[10px] text-zinc-500">{label}</div>
      <div className={`text-sm font-bold font-mono ${valueCls}`}>{value}</div>
      {sub && <div className="text-[10px] text-zinc-600 font-mono truncate">{sub}</div>}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <span className="text-zinc-500">{label}</span>
      <span className="font-mono text-zinc-300">{value}</span>
    </div>
  )
}

export default StockOIPanel
