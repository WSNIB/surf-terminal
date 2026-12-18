import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { SourceTag, SourceLine } from './SourceTag'
import { api } from '@/lib/api'
import { LiqMapBoard } from './LiqMapBoard'
import { LiqLadderPanel } from './LiqLadderPanel'
import { Flame, Crosshair, Info, Calculator, ArrowDownRight, ArrowUpRight } from 'lucide-react'

// 爆仓分布（清算地图）
//  • 多/空仓清算段位置：交易所爆仓订单按价格区间聚合出的密集价位（价格段 + 金额 + 笔数 + 距现价）
//  • 强平价格：不同杠杆下的逐仓强平价（基于标记价），以及自定义入场价的强平计算器
// 数据来自 /api/positioning 的 liq_levels 与 leverage_guide。

type Band = { low: number; high: number; center: number; usd: number; count: number }
type LiqLevels = {
  available?: boolean
  window_days?: number
  window_hours?: number
  long_bands?: Band[]
  short_bands?: Band[]
  band_pct?: number | null
  long_usd?: number
  short_usd?: number
  total_usd?: number
  count?: number
  min_usd?: number
  venues?: string[]
  window?: { newest_ts: number; oldest_ts: number } | null
} | null
type LevRow = { lev: number; margin_pct: number; long_liq: number; short_liq: number; long_liq_dist_pct: number; short_liq_dist_pct: number }
type PosData = {
  available: boolean
  hyperliquid?: { mark_px?: number; oracle_px?: number; oi_usd?: number; max_leverage?: number } | null
  liquidation?: {
    windows?: { key: string; label: string; long: number; short: number }[]
    total_24h?: { long: number; short: number; total: number; scope?: string }
  } | null
  liq_levels?: LiqLevels
  leverage_guide?: { entry: number; mmr_pct: number; levels: LevRow[] } | null
}

const usd = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`
  return `$${v.toFixed(0)}`
}
const px = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 1 })
  if (a >= 1) return v.toFixed(2)
  return v.toFixed(5)
}
const distPct = (target?: number | null, ref?: number | null) =>
  target != null && ref != null && ref !== 0 ? ((target - ref) / ref) * 100 : null

export function LiquidationTab({ symbol, markPrice }: { symbol: string; markPrice?: number | null }) {
  const [win, setWin] = useState<'24h' | '7d'>('24h')
  const q = useQuery<PosData>({
    queryKey: ['liquidation-tab', symbol, win],
    queryFn: async () => {
      const r = await fetch(api(`positioning?symbol=${encodeURIComponent(symbol)}&liq_window=${win}`))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    refetchInterval: 30_000,
  })

  const data = q.data
  const ll = data?.liq_levels
  const lev = data?.leverage_guide
  const ref = data?.hyperliquid?.mark_px ?? markPrice ?? lev?.entry ?? null
  const total = data?.liquidation?.total_24h
  const w1h = data?.liquidation?.windows?.find((w) => w.key === '1h')

  if (q.isLoading) return <div className="text-xs text-zinc-500 py-3">正在加载爆仓分布…</div>
  if (q.isError) return <div className="text-xs text-zinc-500 py-3">爆仓数据暂时不可用，稍后自动重试。</div>

  const longBands = ll?.long_bands ?? []
  const shortBands = ll?.short_bands ?? []
  const sideTotalLong = ll?.long_usd ?? longBands.reduce((s, b) => s + b.usd, 0)
  const sideTotalShort = ll?.short_usd ?? shortBands.reduce((s, b) => s + b.usd, 0)

  return (
    <div className="space-y-3">
      {/* 头部 */}
      <div className="flex items-center gap-2 flex-wrap">
        <Flame className="w-4 h-4 text-orange-400" />
        <span className="text-xs font-semibold text-zinc-100">清算带 · 爆仓分布</span>
        <SourceLine keys={[{ k: 'gate_model' }, { k: 'futures_board', extra: '全网 OI 换算' }, { k: 'liq_order', freq: '30s' }]} />
        <span className="text-[10px] text-zinc-500">
          标记价 <span className="text-zinc-300 font-mono">{px(ref)}</span>
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          {(['24h', '7d'] as const).map((w) => (
            <button
              key={w}
              onClick={() => setWin(w)}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                win === w ? 'bg-orange-500/20 text-orange-300' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
              }`}
            >
              {w === '24h' ? '近 24 小时' : '近 7 天'}
            </button>
          ))}
        </div>
      </div>

      {/* 多 / 空清算带（未触发的潜在强平位置） */}
      <LiqMapBoard symbol={symbol} />

      {/* 清算阶梯（估算）：成交量 × 多空账户比 × 杠杆分布假设 */}
      <LiqLadderPanel symbol={symbol} />

      {/* 概览：已发生的爆仓 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-1.5">
        <MiniStat label="24h 多单爆仓（全市场）" value={usd(total?.long)} tone="down" sub={total ? `占 ${((total.long / (total.total || 1)) * 100).toFixed(0)}%` : undefined} />
        <MiniStat label="24h 空单爆仓（全市场）" value={usd(total?.short)} tone="up" sub={total ? `占 ${((total.short / (total.total || 1)) * 100).toFixed(0)}%` : undefined} />
        <MiniStat label={`24h 合计（${total?.scope ?? '全市场'}）`} value={usd(total?.total)} sub={w1h ? `近 1h ${usd(w1h.long + w1h.short)}（Binance 单所）` : undefined} />
        <MiniStat
          label={`清算段（${ll?.window_hours ?? 24}h 聚合）`}
          value={`${longBands.length + shortBands.length} 段`}
          sub={`多 ${usd(sideTotalLong)} / 空 ${usd(sideTotalShort)}`}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        {/* 清算段位置 */}
        <section className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] text-orange-300 mb-2">
            <Crosshair className="w-3 h-3" /> 已发生爆仓聚集段
            <span className="ml-auto text-[10px] text-zinc-600">
              按 {((ll?.band_pct ?? 0.004) * 100).toFixed(1)}% 价位带聚合
            </span>
            <SourceTag k="liq_order" freq="30s" className="ml-1" />
          </div>
          {!ll?.available ? (
            <div className="text-[11px] text-zinc-600 py-3">该周期暂无大额爆仓数据。</div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <BandColumn title="多单清算段（跌破触发）" bands={longBands} refPrice={ref} side="long" total={sideTotalLong} />
              <BandColumn title="空单清算段（突破触发）" bands={shortBands} refPrice={ref} side="short" total={sideTotalShort} />
            </div>
          )}
          <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-600">
            <span>数据源：{ll?.venues?.length ? ll.venues.join(' / ') : '交易所爆仓流'}</span>
            {ll?.window?.oldest_ts ? (
              <span className="ml-auto font-mono">
                {new Date(ll.window.oldest_ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                {' → '}
                {new Date(ll.window.newest_ts * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
              </span>
            ) : null}
          </div>
        </section>

        {/* 强平价格 */}
        <section className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] text-violet-300 mb-2">
            <Calculator className="w-3 h-3" /> 强平价格（逐仓估算）
            {lev?.entry ? <span className="text-zinc-600">· 基准价 {px(lev.entry)}</span> : null}
          </div>
          {lev?.levels?.length ? (
            <div className="overflow-hidden rounded-md border border-white/5">
              <table className="w-full text-[11px] tabular-nums">
                <thead>
                  <tr className="bg-white/[0.04] text-zinc-500">
                    <th className="text-left font-medium px-2 py-1">杠杆</th>
                    <th className="text-right font-medium px-2 py-1">保证金率</th>
                    <th className="text-right font-medium px-2 py-1">多单强平价</th>
                    <th className="text-right font-medium px-2 py-1">空单强平价</th>
                  </tr>
                </thead>
                <tbody>
                  {lev.levels.map((l) => (
                    <tr key={l.lev} className="border-t border-white/5">
                      <td className="px-2 py-1 text-zinc-200 font-semibold">{l.lev}x</td>
                      <td className="px-2 py-1 text-right text-zinc-500">{l.margin_pct.toFixed(0)}%</td>
                      <td className="px-2 py-1 text-right text-emerald-400">
                        {px(l.long_liq)} <span className="text-zinc-600">(−{l.long_liq_dist_pct.toFixed(1)}%)</span>
                      </td>
                      <td className="px-2 py-1 text-right text-rose-400">
                        {px(l.short_liq)} <span className="text-zinc-600">(+{l.short_liq_dist_pct.toFixed(1)}%)</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-[11px] text-zinc-600 py-3">暂无参考价，无法估算强平价。</div>
          )}

          <LiquidationCalculator markPrice={ref} mmr={lev?.mmr_pct ?? 0.5} />

          <div className="text-[10px] text-zinc-600 mt-2 leading-relaxed">
            逐仓公式：多单 ≈ 入场 × (1 − 1/杠杆 + 维持保证金率)，空单 ≈ 入场 × (1 + 1/杠杆 − 维持保证金率)。
            未计手续费、资金费与阶梯维持保证金差异，实际强平价以交易所为准。
          </div>
        </section>
      </div>

      <div className="flex items-start gap-1.5 text-[10px] text-zinc-600">
        <Info className="w-3 h-3 mt-0.5 flex-shrink-0" />
        清算段 = 该价位带内实际发生的爆仓订单金额聚合，越靠上（金额越大）越容易被扫；密集段常成为插针目标，但不是保证会被触及。
      </div>
    </div>
  )
}

function BandColumn({
  title, bands, refPrice, side, total,
}: { title: string; bands: Band[]; refPrice?: number | null; side: 'long' | 'short'; total: number }) {
  const max = Math.max(1, ...bands.map((b) => b.usd))
  const txt = side === 'long' ? 'text-emerald-400' : 'text-rose-400'
  const bar = side === 'long' ? 'bg-emerald-500/60' : 'bg-rose-500/60'
  return (
    <div>
      <div className={`text-[10px] font-semibold mb-1 ${txt}`}>{title}</div>
      {!bands.length ? (
        <div className="text-[10px] text-zinc-600 py-2">暂无密集价位</div>
      ) : (
        <div className="space-y-1.5">
          {bands.map((b) => {
            const d = distPct(b.center, refPrice)
            const share = total > 0 ? (b.usd / total) * 100 : null
            return (
              <div key={`${side}-${b.low}`} className="text-[10px] tabular-nums">
                <div className="flex items-baseline gap-1">
                  <span className="text-zinc-200 font-mono">{px(b.low)}–{px(b.high)}</span>
                  {d != null && (
                    <span className={d >= 0 ? 'text-emerald-400/80' : 'text-rose-400/80'}>
                      {d >= 0 ? <ArrowUpRight className="inline w-2.5 h-2.5" /> : <ArrowDownRight className="inline w-2.5 h-2.5" />}
                      {Math.abs(d).toFixed(2)}%
                    </span>
                  )}
                </div>
                <div className="flex items-baseline gap-1 text-zinc-500">
                  <span className={`font-medium ${txt}`}>{usd(b.usd)}</span>
                  <span>{b.count} 笔</span>
                  {share != null && <span>· 占 {share.toFixed(1)}%</span>}
                </div>
                <div className="mt-0.5 h-1.5 w-full rounded-full bg-white/5 overflow-hidden">
                  <div className={`h-full ${bar}`} style={{ width: `${Math.max(4, (b.usd / max) * 100)}%` }} />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function LiquidationCalculator({ markPrice, mmr }: { markPrice?: number | null; mmr: number }) {
  const [side, setSide] = useState<'long' | 'short'>('long')
  const [entry, setEntry] = useState<string>('')
  const [lev, setLev] = useState<number>(10)
  const entryNum = Number(entry) > 0 ? Number(entry) : markPrice ?? null

  const liq = useMemo(() => {
    if (!entryNum) return null
    const m = mmr / 100
    return side === 'long' ? entryNum * (1 - 1 / lev + m) : entryNum * (1 + 1 / lev - m)
  }, [entryNum, lev, side, mmr])

  const dVsMark = distPct(liq, markPrice ?? null)
  const dVsEntry = distPct(liq, entryNum)

  return (
    <div className="mt-2 rounded-md border border-white/5 bg-white/[0.02] p-2">
      <div className="text-[10px] font-semibold text-zinc-400 mb-1.5">按你的入场价/杠杆算强平价</div>
      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <div className="flex items-center rounded border border-white/10 overflow-hidden">
          {(['long', 'short'] as const).map((s) => (
            <button
              key={s}
              onClick={() => setSide(s)}
              className={`px-2 py-0.5 font-semibold ${
                side === s ? (s === 'long' ? 'bg-emerald-500/25 text-emerald-300' : 'bg-rose-500/25 text-rose-300') : 'text-zinc-500 hover:bg-white/5'
              }`}
            >
              {s === 'long' ? '做多' : '做空'}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1 text-zinc-500">
          入场价
          <input
            value={entry}
            onChange={(e) => setEntry(e.target.value.replace(/[^\d.]/g, ''))}
            placeholder={markPrice != null ? px(markPrice) : '现价'}
            inputMode="decimal"
            className="w-24 rounded border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200 outline-none focus:border-violet-400/50"
          />
        </label>
        <label className="flex items-center gap-1 text-zinc-500">
          杠杆
          <select
            value={lev}
            onChange={(e) => setLev(Number(e.target.value))}
            className="rounded border border-white/10 bg-black/30 px-1 py-0.5 font-mono text-[11px] text-zinc-200 outline-none"
          >
            {[2, 3, 5, 10, 20, 25, 50, 75, 100].map((v) => (
              <option key={v} value={v}>{v}x</option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[11px]">
        <span className="text-zinc-500">强平价</span>
        <span className={`font-mono font-bold ${side === 'long' ? 'text-emerald-300' : 'text-rose-300'}`}>{px(liq)}</span>
        {dVsMark != null && (
          <span className="text-[10px] text-zinc-500">
            距现价 <span className={dVsMark >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{dVsMark >= 0 ? '+' : ''}{dVsMark.toFixed(2)}%</span>
          </span>
        )}
        {dVsEntry != null && entry ? (
          <span className="text-[10px] text-zinc-500">
            距入场 <span className={dVsEntry >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{dVsEntry >= 0 ? '+' : ''}{dVsEntry.toFixed(2)}%</span>
          </span>
        ) : null}
      </div>
      {entry && Number(entry) > 0 && markPrice != null && (
        <div className="mt-1 text-[10px] text-zinc-600">
          意味着价格从现价反向走 {dVsMark != null ? Math.abs(dVsMark).toFixed(2) : '—'}% 即触发强平。
        </div>
      )}
    </div>
  )
}

function MiniStat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'up' | 'down' }) {
  const vc = tone === 'up' ? 'text-rose-300' : tone === 'down' ? 'text-emerald-300' : 'text-zinc-100'
  return (
    <div className="rounded-md bg-white/[0.03] border border-white/5 px-2.5 py-1.5">
      <div className="text-[10px] text-zinc-500">{label}</div>
      <div className={`text-[13px] font-semibold tabular-nums ${vc}`}>{value}</div>
      {sub && <div className="text-[10px] text-zinc-500 tabular-nums">{sub}</div>}
    </div>
  )
}

export default LiquidationTab
