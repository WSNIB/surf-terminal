import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Layers, AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { SourceTag } from './SourceTag'
import { CliBlock } from './DataLayersPanel'
import { LiqChecks, type LiqChecksData } from './LiqChecks'

type Rung = {
  low: number; high: number; price: number; usd: number; share: number; dist_pct: number; side: 'long' | 'short'
  xv?: { confirmed_by: number; of: number; status: string; confirmed: boolean; venues: string[] }
  book?: { book_usd: number | null; visible_usd: number; covered: boolean; fuel_x_book: number | null; note: string } | null
}
const xvTxt = (r?: Rung | null) => (r?.xv ? (r.xv.of < 2 ? ' · 三所校验数据不足' : ` · ${r.xv.confirmed_by}/${r.xv.of} 所确认${r.xv.confirmed ? '' : '（未确认）'}`) : '')
type Ladder = {
  available: boolean
  reason?: string
  label?: string
  base: string
  pair?: string
  exchange?: string
  mark?: number
  oi_usd?: number
  calibrated?: boolean
  params?: { window_days: number; lev: Record<string, number>; lev_long?: Record<string, number>; lev_short?: Record<string, number>; profile_long?: string; profile_short?: string; original?: { window_days: number; lev: Record<string, number> }; mm: number; open_share?: number; bucket: number; near_bucket: number; near_range_pct: number; oi_assumption: string }
  coverage?: { bars: number; from: number; to: number; lsr_points: number; lsr_coverage_pct: number; lsr_from: number | null; survived_long_pct: number | null; survived_short_pct: number | null }
  long_ladder?: Rung[]
  short_ladder?: Rung[]
  long_near?: Rung[]
  short_near?: Rung[]
  cum?: Record<string, { long: number; short: number }>
  top_long?: Rung[]
  top_short?: Rung[]
  nearest_long?: Rung | null
  nearest_short?: Rung | null
  skew_5pct?: number
  skew_10pct?: number
  bias?: string
  calls?: string[]
  rationale?: { key: string; param: string; value: string; reason: string; effect: string }[]
  generated_at?: number
  checks?: LiqChecksData
}

const LONG = '#fb7185' // 多头强平燃料（价格下方，跌破触发）
const SHORT = '#34d399' // 空头强平燃料（价格上方，涨破触发）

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
  return v.toPrecision(4)
}
const pc = (v?: number | null, d = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`)
const levTxt = (lev: Record<string, number>) => Object.entries(lev).sort((a, b) => Number(b[0]) - Number(a[0])).map(([l, w]) => `${l}x ${(w * 100).toFixed(0)}%`).join(' · ')
const day = (sec?: number | null) => (sec ? new Date(sec * 1000).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai' }) : '—')

export function LiqLadderPanel({ symbol }: { symbol: string }) {
  const sym = String(symbol || '').trim()
  const [mode, setMode] = useState<'near' | 'full'>('near')
  const [hover, setHover] = useState<Rung | null>(null)
  const [showModel, setShowModel] = useState(false)
  const [calib, setCalibState] = useState<boolean>(() => localStorage.getItem('liq-ladder-calib') !== '0')
  const setCalib = (v: boolean) => {
    setCalibState(v)
    localStorage.setItem('liq-ladder-calib', v ? '1' : '0')
  }
  const q = useQuery<Ladder>({
    queryKey: ['liq-ladder', sym, calib],
    placeholderData: (prev) => (prev?.base && sym.toUpperCase().includes(prev.base) ? prev : undefined),
    queryFn: async () => {
      const r = await fetch(api(`liq-ladder?symbol=${encodeURIComponent(sym)}${calib ? '' : '&calib=0'}`))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    enabled: !!sym,
    refetchInterval: 5 * 60_000, // 与 K 线层频率一致
    staleTime: 60_000,
  })
  const d = q.data

  const rows = useMemo(() => {
    if (!d?.available) return []
    const L = (mode === 'near' ? d.long_near : d.long_ladder) ?? []
    const S = (mode === 'near' ? d.short_near : d.short_ladder) ?? []
    return [...S, ...L].sort((a, b) => b.price - a.price || (a.side === 'short' ? -1 : 1))
  }, [d, mode])
  const maxUsd = Math.max(1, ...rows.map((r) => r.usd))
  // 现价标记插在第一根"中点低于现价"的档位之前
  const markIdx = d?.mark != null ? rows.findIndex((r) => r.price < d.mark!) : -1

  return (
    <section className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Layers className="h-3.5 w-3.5 text-violet-300" />
        <span className="text-xs font-semibold text-zinc-100">清算阶梯</span>
        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-[1px] text-[10px] text-amber-300">
          <AlertTriangle className="h-3 w-3" /> 估算 · 非交易所数据
        </span>
        <SourceTag k="liq_ladder" />
        <div className="ml-auto flex items-center gap-0.5">
          {q.isFetching && <RefreshCw className="h-3 w-3 animate-spin text-zinc-500 mr-1" />}
          <div className="mr-1.5 flex items-center gap-0.5 rounded border border-white/10 p-[1px]">
            {([[true, '按真实清算校准'], [false, '原始参数（2.1）']] as const).map(([v, label]) => (
              <button
                key={label}
                onClick={() => setCalib(v)}
                className={`px-1.5 py-0.5 rounded text-[10px] ${calib === v ? 'bg-white/10 text-zinc-100' : 'text-zinc-500 hover:text-zinc-200'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {(['near', 'full'] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${mode === m ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'}`}
            >
              {m === 'near' ? `近场 ±${d?.params?.near_range_pct ?? 10}% · 档宽 ${d?.params?.near_bucket ?? '—'}` : `全场 · 档宽 ${d?.params?.bucket ?? '—'}`}
            </button>
          ))}
        </div>
      </div>

      {q.isLoading ? (
        <div className="text-[11px] text-zinc-500 py-3">正在用近 30 天小时 K 线 × 多空账户比建模…</div>
      ) : q.isError || !d ? (
        <div className="text-[11px] text-zinc-500 py-3">清算阶梯暂时算不出来，稍后自动重试。</div>
      ) : !d.available ? (
        <div className="text-[11px] text-zinc-500 py-3">{d.reason ?? '数据不足，无法建模'}</div>
      ) : (
        <>
          {/* 结论 */}
          <div className={`rounded border px-2 py-1.5 text-[11px] ${(d.skew_10pct ?? 0) >= 0.2 ? 'border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200' : (d.skew_10pct ?? 0) <= -0.2 ? 'border-rose-500/30 bg-rose-500/[0.06] text-rose-200' : 'border-white/10 bg-white/[0.03] text-zinc-300'}`}>
            {d.bias}
            <div className="mt-0.5 text-[10px] text-zinc-500">
              现价 {px(d.mark)} · {d.exchange} {d.pair} · 持仓 OI {usd(d.oi_usd)}（视为单边名义） · 参数：{d.params?.window_days} 天窗口，多「{d.params?.profile_long ?? '原始'}」/ 空「{d.params?.profile_short ?? '原始'}」{d.calibrated ? '（已按真实清算校准）' : calib ? '（清算样本不足，沿用原始参数）' : '（原始参数）'}
            </div>
          </div>

          {/* 2.3 三项校验 */}
          <LiqChecks c={d.checks} base={d.base} />

          {/* 关键数字 */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-1.5 text-[11px]">
            <Stat label="下方最近大档（多头燃料）" value={d.nearest_long ? `${px(d.nearest_long.low)}–${px(d.nearest_long.high)}` : '—'} sub={d.nearest_long ? `${pc(d.nearest_long.dist_pct)} · ${usd(d.nearest_long.usd)}${xvTxt(d.nearest_long)}` : '下方没有存活的多头燃料'} color={LONG} />
            <Stat label="上方最近大档（空头燃料）" value={d.nearest_short ? `${px(d.nearest_short.low)}–${px(d.nearest_short.high)}` : '—'} sub={d.nearest_short ? `${pc(d.nearest_short.dist_pct)} · ${usd(d.nearest_short.usd)}${xvTxt(d.nearest_short)}` : '上方没有存活的空头燃料'} color={SHORT} />
            {(['2%', '5%', '10%'] as const).map((k) => {
              const c = d.cum?.[k]
              return (
                <Stat
                  key={k}
                  label={`±${k} 内燃料（下多 / 上空）`}
                  value={`${usd(c?.long)} / ${usd(c?.short)}`}
                  sub={c && c.long + c.short > 0 ? `${c.short >= c.long ? '上方空头' : '下方多头'}占 ${((Math.max(c.long, c.short) / (c.long + c.short)) * 100).toFixed(0)}%` : '该范围内没有燃料'}
                />
              )
            })}
          </div>

          {/* 图例 + 悬停读数 */}
          <div className="flex flex-wrap items-center gap-3 text-[10px] text-zinc-400">
            <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-3 rounded-sm" style={{ background: SHORT }} /> 空头强平燃料（上方，涨破触发）</span>
            <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-3 rounded-sm" style={{ background: LONG }} /> 多头强平燃料（下方，跌破触发）</span>
            <span className="ml-auto font-mono text-zinc-300 min-h-[14px]">
              {hover
                ? `${px(hover.low)}–${px(hover.high)} · ${hover.side === 'long' ? '多头燃料' : '空头燃料'} ${usd(hover.usd)} · 占本侧 ${(hover.share * 100).toFixed(1)}% · 距现价 ${pc(hover.dist_pct)}${xvTxt(hover)}${hover.book?.fuel_x_book != null ? ` · 燃料/可见挂单 ${hover.book.fuel_x_book}×` : ''}`
                : '把鼠标移到档位上查看明细'}
            </span>
          </div>

          {/* 阶梯 */}
          {rows.length === 0 ? (
            <div className="text-[11px] text-zinc-500 py-3">该范围内没有存活的强平燃料（都已被价格扫过）。可切到「全场」查看。</div>
          ) : (
            <div className={`${mode === 'full' ? 'max-h-[440px] overflow-y-auto' : ''} pr-1`} onMouseLeave={() => setHover(null)}>
              {rows.map((r, i) => (
                <div key={`${r.side}-${r.low}`}>
                  {i === markIdx && <MarkRow mark={d.mark!} />}
                  <div
                    onMouseEnter={() => setHover(r)}
                    className={`grid grid-cols-[110px_1fr_120px] items-center gap-2 py-[2px] rounded ${hover === r ? 'bg-white/[0.05]' : ''}`}
                  >
                    <span className="font-mono text-[10px] text-zinc-400 text-right">{px(r.low)}–{px(r.high)}</span>
                    <div className="h-3 relative">
                      <div
                        className="absolute left-0 top-0 h-3"
                        style={{
                          width: `${Math.max(0.6, (r.usd / maxUsd) * 100)}%`,
                          background: r.side === 'long' ? LONG : SHORT,
                          opacity: hover && hover !== r ? 0.55 : 0.9,
                          borderRadius: '0 4px 4px 0',
                        }}
                      />
                    </div>
                    <span className="font-mono text-[10px] text-zinc-300 text-right whitespace-nowrap">
                      {usd(r.usd)} <span className="text-zinc-500">{pc(r.dist_pct)}</span>
                    </span>
                  </div>
                </div>
              ))}
              {markIdx === -1 && d.mark != null && <MarkRow mark={d.mark} />}
            </div>
          )}

          {/* 模型说明（可展开） */}
          <button onClick={() => setShowModel((v) => !v)} className="flex items-center gap-1 text-[10px] text-zinc-500 hover:text-zinc-300">
            {showModel ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} 模型参数、取值理由与调用（2.1 伪代码 / 2.2 参数 / 2.3 校验命令）
          </button>
          {showModel && d.params && d.coverage && (
            <div className="space-y-2 text-[10.5px] text-zinc-400">
              {!!d.rationale?.length && (
                <div className="overflow-x-auto rounded border border-white/5">
                  <div className="px-2 py-1 text-[10px] text-zinc-400 bg-white/[0.03]">参数为什么这么取（右列是本标的的实时影响）</div>
                  <table className="w-full text-[10.5px]">
                    <thead className="text-zinc-500">
                      <tr className="border-t border-white/5">
                        <th className="text-left font-normal px-2 py-1 whitespace-nowrap">参数</th>
                        <th className="text-left font-normal px-2 whitespace-nowrap">取值</th>
                        <th className="text-left font-normal px-2">理由</th>
                        <th className="text-left font-normal px-2">对 {d.base} 的影响</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.rationale.map((r) => (
                        <tr key={r.key} className="border-t border-white/5 align-top">
                          <td className="px-2 py-1 text-zinc-200 whitespace-nowrap">{r.param}</td>
                          <td className="px-2 py-1 font-mono text-violet-200/90">{r.value}</td>
                          <td className="px-2 py-1 text-zinc-400">{r.reason}</td>
                          <td className="px-2 py-1 text-zinc-300">{r.effect}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1">
                <KV k="窗口" v={`${d.params.window_days} 天 · ${d.coverage.bars} 根 1h（${day(d.coverage.from)} → ${day(d.coverage.to)}）`} />
                <KV k="杠杆权重（多）" v={levTxt(d.params.lev_long ?? d.params.lev)} />
                <KV k="杠杆权重（空）" v={levTxt(d.params.lev_short ?? d.params.lev)} />
                <KV k="维持保证金率" v={`${(d.params.mm * 100).toFixed(1)}%`} />
                <KV k="档宽（全场 / 近场）" v={`${d.params.bucket} / ${d.params.near_bucket}`} />
                <KV k="多空比覆盖" v={`${d.coverage.lsr_coverage_pct.toFixed(0)}%（${d.coverage.lsr_points} 条，自 ${day(d.coverage.lsr_from)}）`} />
                <KV k="存活比例（多 / 空）" v={`${d.coverage.survived_long_pct?.toFixed(0) ?? '—'}% / ${d.coverage.survived_short_pct?.toFixed(0) ?? '—'}%`} />
                <KV k="美元换算" v={d.params.oi_assumption} />
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-zinc-500">
                <li>每根小时 K 线的典型价 (H+L+C)/3 当作建仓价，成交量的 {((d.params.open_share ?? 0.5) * 100).toFixed(0)}% 视为开仓，再按当时多空账户比分给多 / 空。</li>
                <li>按杠杆权重（原始 25x / 20x / 10x / 5x / 3x，校准后见上）算出强平价：多 = 价 ×(1 − 1/杠杆 + 维持率)，空 = 价 ×(1 + 1/杠杆 − 维持率)。</li>
                <li>之后价格已经碰到过的强平价视为"已被扫掉"并剔除，只保留还活着的燃料，再按档宽分桶、按 OI 换算成美元。</li>
                <li>校准：用近 7 天真实清算，在 6 种杠杆分布 × 5 种窗口里挑 实际 / 模型 最接近 1 的组合（多空各挑一组），可在右上角切回原始参数。</li>
                <li>多空账户比只保留近 500 小时；更早的 K 线用最早一条代替（覆盖率见上）。</li>
              </ul>
              <CliBlock lines={d.calls ?? []} />
            </div>
          )}
        </>
      )}
    </section>
  )
}

function MarkRow({ mark }: { mark: number }) {
  return (
    <div className="grid grid-cols-[110px_1fr_120px] items-center gap-2 py-[3px]">
      <span className="font-mono text-[10px] text-zinc-100 text-right">现价 {px(mark)}</span>
      <div className="h-px bg-zinc-300/60" />
      <span />
    </div>
  )
}

function Stat({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="rounded border border-white/5 bg-white/[0.02] px-2 py-1">
      <div className="flex items-center gap-1 text-[10px] text-zinc-500">
        {color && <i className="inline-block h-2 w-2 rounded-sm" style={{ background: color }} />}
        {label}
      </div>
      <div className="font-mono text-zinc-100">{value}</div>
      {sub && <div className="text-[10px] text-zinc-500">{sub}</div>}
    </div>
  )
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-2 border-b border-white/5 py-0.5">
      <span className="text-zinc-500 whitespace-nowrap">{k}</span>
      <span className="font-mono text-zinc-300 text-right">{v}</span>
    </div>
  )
}
