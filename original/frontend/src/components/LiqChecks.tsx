import { useState } from 'react'
import { CheckCircle2, XCircle, MinusCircle, AlertTriangle, ShieldCheck, ChevronDown, ChevronRight } from 'lucide-react'

type Status = 'pass' | 'warn' | 'fail' | 'na'
type ClosureSide = { sum_usd: number; err_pct: number | null; pass: boolean; buckets: number; raw_usd: number; raw_to_oi: number | null; raw_with_swept_to_oi: number | null }
type ReconSide = { actual_usd: number; model_usd: number; ratio: number | null; model_zero: boolean; corr: number | null; top_hit: number; top_n: number; status: Status; advice: string }
type ReconEvent = { t: number; low: number; high: number; actual_long: number; actual_short: number; model_long: number; model_short: number }
type Ext = { low: number; low_t: number; high: number; high_t: number } | null
type Venue = {
  exchange: string
  available: boolean
  pair?: string
  scale?: number
  last_close?: number
  lag_h?: number
  stale?: boolean
  ext?: Record<string, Ext>
  dev?: Record<string, { low: number | null; high: number | null }>
}
export type LiqChecksData = {
  closure?: { status: Status; tolerance_pct: number; oi_usd: number; long: ClosureSide; short: ClosureSide; note?: string }
  reconcile?: {
    status: Status
    reason?: string
    hours: number
    from?: number
    to?: number
    thresholds?: { hi: number; lo: number }
    actual_scope?: string[]
    model_scope?: string
    scope_note?: string | null
    long?: ReconSide
    short?: ReconSide
    events?: ReconEvent[]
  }
  cross_venue?: {
    status: Status
    confirmed: boolean
    tolerance_pct?: number
    venues_live?: number
    venues?: Venue[]
    model?: (Venue & { interval?: string }) | null
    consensus?: Record<string, { low: number | null; high: number | null }> & { last?: number | null }
    issues?: string[]
    summary?: string
  }
  calibration?: Calibration | null
  levels?: {
    status: Status
    summary?: string
    rule?: string
    live?: number
    venues?: { exchange: string; available: boolean; source: string | null; pair: string | null; oi_usd: number | null; bars: number | null; lsr_points: number | null; reason: string | null }[]
    bias?: Record<string, { per: Record<string, number>; agree: number; of: number; consistent: boolean }>
  }
  all_pass?: boolean
}
type CalSnap = {
  window_days: number
  profile_long: string
  profile_short: string
  name_long: string
  name_short: string
  lev_long: Record<string, number>
  lev_short: Record<string, number>
  ratio_long: number | null
  ratio_short: number | null
}
type Calibration = {
  available: boolean
  applied: boolean
  reason?: string | null
  method?: string
  before?: CalSnap
  after?: CalSnap | null
  profiles?: { key: string; name: string; lev: Record<string, number> }[]
  windows?: number[]
  grid?: { window_days: number; side: 'long' | 'short'; profile: string; ratio: number | null; model_usd: number }[]
}
const levTxt = (lev?: Record<string, number>) =>
  lev ? Object.entries(lev).sort((a, b) => Number(b[0]) - Number(a[0])).map(([l, w]) => `${l}x ${(w * 100).toFixed(0)}%`).join(' / ') : '—'
const rTxt = (r?: number | null) => (r == null ? '—' : `${r.toFixed(2)}×`)
const rCls = (r?: number | null) => (r == null ? 'text-zinc-500' : r >= 1 / 3 && r <= 3 ? 'text-emerald-300' : 'text-amber-300')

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
  if (a >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (a >= 1) return v.toFixed(2)
  return v.toPrecision(4)
}
const hour = (sec?: number) =>
  sec ? new Date(sec * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' }) : '—'
const NAME: Record<string, string> = { binance: 'Binance', okx: 'OKX', bybit: 'Bybit', bitget: 'Bitget', htx: 'HTX', hyperliquid: 'Hyperliquid' }

const META: Record<Status, { cls: string; icon: typeof CheckCircle2; word: string }> = {
  pass: { cls: 'border-emerald-500/30 bg-emerald-500/[0.07] text-emerald-200', icon: CheckCircle2, word: '通过' },
  warn: { cls: 'border-amber-500/30 bg-amber-500/[0.07] text-amber-200', icon: AlertTriangle, word: '需注意' },
  fail: { cls: 'border-rose-500/30 bg-rose-500/[0.07] text-rose-200', icon: XCircle, word: '未通过' },
  na: { cls: 'border-white/10 bg-white/[0.03] text-zinc-400', icon: MinusCircle, word: '数据不足' },
}

function Badge({ s, title, detail }: { s: Status; title: string; detail: string }) {
  const m = META[s] ?? META.na
  const I = m.icon
  return (
    <div className={`rounded border px-2 py-1 ${m.cls}`}>
      <div className="flex items-center gap-1 text-[10.5px] font-semibold">
        <I className="h-3 w-3" /> {title} · {m.word}
      </div>
      <div className="text-[10px] text-zinc-300/90 leading-snug">{detail}</div>
    </div>
  )
}

const ratioTxt = (r?: ReconSide) => (!r ? '—' : r.model_zero ? '模型为 0' : r.ratio == null ? '—' : `${r.ratio.toFixed(2)}×`)

export function LiqChecks({ c, base }: { c?: LiqChecksData; base: string }) {
  const [open, setOpen] = useState(false)
  if (!c) return null
  const cl = c.closure
  const rc = c.reconcile
  const xv = c.cross_venue
  const maxErr = cl ? Math.max(Math.abs(cl.long.err_pct ?? 0), Math.abs(cl.short.err_pct ?? 0)) : null

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-400">
        <ShieldCheck className={`h-3.5 w-3.5 ${c.all_pass ? 'text-emerald-300' : 'text-amber-300'}`} />
        <span className="font-semibold text-zinc-200">{c.levels ? '四项校验' : '三项校验'}</span>
        <span>{c.all_pass ? '全部通过' : '有项目需注意，结论请结合下方说明使用'}</span>
        <button onClick={() => setOpen((v) => !v)} className="ml-auto flex items-center gap-0.5 text-zinc-500 hover:text-zinc-200">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} {open ? '收起明细' : '展开明细'}
        </button>
      </div>
      <div className={`grid grid-cols-1 gap-1.5 ${c.levels ? 'md:grid-cols-2 xl:grid-cols-4' : 'md:grid-cols-3'}`}>
        {cl && (
          <Badge
            s={cl.status}
            title="① 总量闭合"
            detail={`多头阶梯合计 ${usd(cl.long.sum_usd)}、空头 ${usd(cl.short.sum_usd)}，对 OI ${usd(cl.oi_usd)} 误差 ${maxErr != null ? maxErr.toFixed(2) : '—'}%（要求 < ${cl.tolerance_pct}%）`}
          />
        )}
        {rc && (
          <Badge
            s={rc.status}
            title="② 与真实清算对账"
            detail={
              rc.status === 'na' && !rc.long
                ? rc.reason ?? '真实清算数据不足'
                : `近 ${rc.hours} 小时 实际 / 模型：多头 ${ratioTxt(rc.long)}、空头 ${ratioTxt(rc.short)}${c.calibration?.applied && c.calibration.before ? `（校准前 ${rTxt(c.calibration.before.ratio_long)} / ${rTxt(c.calibration.before.ratio_short)}）` : ''}；时间吻合度 ${rc.long?.corr != null ? rc.long.corr.toFixed(2) : '—'} / ${rc.short?.corr != null ? rc.short.corr.toFixed(2) : '—'}`
            }
          />
        )}
        {xv && <Badge s={xv.status} title="③ 跨所对齐低点 / 高点" detail={xv.summary ?? '—'} />}
        {c.levels && (
          <Badge
            s={c.levels.status}
            title="④ 点位三所校验"
            detail={`${c.levels.summary ?? '—'}${(() => {
              const b = c.levels.bias?.['10%']
              if (!b || b.of < 2) return ''
              return `；±10% 偏向 ${b.consistent ? `三所一致` : `不一致（${Object.entries(b.per).map(([k, v]) => `${k} ${v >= 0 ? '+' : ''}${(v * 100).toFixed(0)}%`).join(' / ')}）`}`
            })()}`}
          />
        )}
      </div>

      {open && (
        <div className="space-y-2.5 rounded border border-white/5 bg-black/20 p-2 text-[10.5px] text-zinc-400">
          {/* ① 总量闭合 */}
          {cl && (
            <div className="space-y-1">
              <div className="text-zinc-200 font-semibold">① 总量闭合：阶梯合计 ≈ 持仓量 OI（误差 &lt; {cl.tolerance_pct}%）</div>
              <table className="w-full">
                <thead className="text-zinc-500">
                  <tr>
                    <th className="text-left font-normal">方向</th>
                    <th className="text-right font-normal">阶梯合计</th>
                    <th className="text-right font-normal">OI</th>
                    <th className="text-right font-normal">误差</th>
                    <th className="text-right font-normal">档数</th>
                    <th className="text-right font-normal">换算前存活燃料 / OI</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-zinc-300">
                  {(['long', 'short'] as const).map((k) => {
                    const s = cl[k]
                    return (
                      <tr key={k} className="border-t border-white/5">
                        <td className="font-sans">{k === 'long' ? '多头（下方）' : '空头（上方）'}</td>
                        <td className="text-right">{usd(s.sum_usd)}</td>
                        <td className="text-right">{usd(cl.oi_usd)}</td>
                        <td className={`text-right ${s.pass ? 'text-emerald-300' : 'text-rose-300'}`}>{s.err_pct != null ? `${s.err_pct.toFixed(2)}%` : '—'}</td>
                        <td className="text-right">{s.buckets}</td>
                        <td className="text-right">{s.raw_to_oi != null ? `${s.raw_to_oi.toFixed(1)}×` : '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <div className="text-zinc-500">
                最右列：模型按成交量推出的"还活着"的燃料，原始规模是 OI 的几倍（不剔除被扫仓位时多头会是 {cl.long.raw_with_swept_to_oi?.toFixed(1) ?? '—'}×、空头 {cl.short.raw_with_swept_to_oi?.toFixed(1) ?? '—'}×），最终统一压回 OI，所以只看各档的相对大小。
              </div>
            </div>
          )}

          {/* ② 对账 */}
          {rc && (
            <div className="space-y-1">
              <div className="text-zinc-200 font-semibold">② 对账：模型"这一小时该被扫掉的燃料" vs 真实清算（market-liquidation-chart）</div>
              {rc.long && rc.short ? (
                <>
                  <table className="w-full">
                    <thead className="text-zinc-500">
                      <tr>
                        <th className="text-left font-normal">方向</th>
                        <th className="text-right font-normal">真实清算</th>
                        <th className="text-right font-normal">模型预测</th>
                        <th className="text-right font-normal">实际 / 模型</th>
                        <th className="text-right font-normal">逐小时相关</th>
                        <th className="text-right font-normal">最大 5 小时命中</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono text-zinc-300">
                      {(['long', 'short'] as const).map((k) => {
                        const s = rc[k]!
                        return (
                          <tr key={k} className="border-t border-white/5">
                            <td className="font-sans">{k === 'long' ? '多头爆仓' : '空头爆仓'}</td>
                            <td className="text-right">{usd(s.actual_usd)}</td>
                            <td className="text-right">{usd(s.model_usd)}</td>
                            <td className={`text-right ${s.status === 'pass' ? 'text-emerald-300' : s.status === 'warn' ? 'text-amber-300' : ''}`}>{ratioTxt(s)}</td>
                            <td className="text-right">{s.corr != null ? s.corr.toFixed(2) : '—'}</td>
                            <td className="text-right">{s.top_hit}/{s.top_n}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                  <ul className="list-disc pl-4 space-y-0.5">
                    <li className={rc.long.status === 'warn' ? 'text-amber-200/90' : ''}>多头：{rc.long.advice}</li>
                    <li className={rc.short.status === 'warn' ? 'text-amber-200/90' : ''}>空头：{rc.short.advice}</li>
                    <li className="text-zinc-500">
                      判定：实际 / 模型 &gt; {rc.thresholds?.hi ?? 3}× 为"实际远大于模型"（调高杠杆权重或缩小窗口）；&lt; {((rc.thresholds?.lo ?? 1 / 3) * 100).toFixed(0)}% 为模型高估。
                      口径：实际 = {rc.actual_scope?.join(' / ') || '—'}；模型 = {rc.model_scope}。{rc.scope_note ?? ''}
                    </li>
                  </ul>
                  {!!rc.events?.length && (
                    <table className="w-full">
                      <thead className="text-zinc-500">
                        <tr>
                          <th className="text-left font-normal">小时（北京时间）</th>
                          <th className="text-right font-normal">该小时价格区间</th>
                          <th className="text-right font-normal">真实 多 / 空</th>
                          <th className="text-right font-normal">模型 多 / 空</th>
                        </tr>
                      </thead>
                      <tbody className="font-mono text-zinc-300">
                        {rc.events.map((e) => (
                          <tr key={e.t} className="border-t border-white/5">
                            <td>{hour(e.t)}</td>
                            <td className="text-right">{px(e.low)}–{px(e.high)}</td>
                            <td className="text-right">{usd(e.actual_long)} / {usd(e.actual_short)}</td>
                            <td className="text-right text-zinc-400">{usd(e.model_long)} / {usd(e.model_short)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </>
              ) : (
                <div>{rc.reason ?? '真实清算数据不足'}</div>
              )}
            </div>
          )}

          {/* 校准 */}
          {c.calibration && <CalibBlock cal={c.calibration} />}

          {/* ③ 跨所 */}
          {xv && (
            <div className="space-y-1">
              <div className="text-zinc-200 font-semibold">③ 跨所校验：低点 / 高点先用 Binance + OKX + Bybit 对齐（偏离三所中位 &gt; {xv.tolerance_pct ?? 0.5}% 标黄）</div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px]">
                  <thead className="text-zinc-500">
                    <tr>
                      <th className="text-left font-normal">来源</th>
                      <th className="text-right font-normal">24h 低 / 高</th>
                      <th className="text-right font-normal">7 天 低 / 高</th>
                      <th className="text-right font-normal">30 天 低 / 高</th>
                      <th className="text-right font-normal">最新</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono text-zinc-300">
                    {[...(xv.venues ?? []), ...(xv.model ? [{ ...xv.model, available: true, isModel: true }] : [])].map((v) => {
                      const isModel = 'isModel' in v
                      const tol = xv.tolerance_pct ?? 0.5
                      const cell = (w: string, side: 'low' | 'high') => {
                        const val = v.ext?.[w]?.[side]
                        const dv = v.dev?.[w]?.[side]
                        const bad = dv != null && Math.abs(dv) > tol
                        return <span className={bad ? 'text-amber-300' : ''} title={dv != null ? `偏离三所中位 ${dv.toFixed(2)}%` : undefined}>{px(val)}</span>
                      }
                      return (
                        <tr key={isModel ? 'model' : v.exchange} className={`border-t border-white/5 ${isModel ? 'bg-violet-500/[0.05]' : ''}`}>
                          <td className="font-sans whitespace-nowrap">
                            {isModel ? `模型数据源（${NAME[v.exchange] ?? v.exchange} 1h）` : NAME[v.exchange] ?? v.exchange}
                            {!isModel && v.available && v.pair && <span className="text-zinc-500"> {v.pair}{v.scale && v.scale !== 1 ? ` ×${v.scale}` : ''}</span>}
                            {v.stale && <span className="ml-1 text-rose-300">不同步</span>}
                          </td>
                          {v.available ? (
                            <>
                              {(['24h', '7d', '30d'] as const).map((w) => (
                                <td key={w} className="text-right whitespace-nowrap">{cell(w, 'low')} / {cell(w, 'high')}</td>
                              ))}
                              <td className="text-right">{px(v.last_close)}</td>
                            </>
                          ) : (
                            <td colSpan={4} className="text-right font-sans text-zinc-500">该交易所没有这个合约</td>
                          )}
                        </tr>
                      )
                    })}
                    {xv.consensus && (
                      <tr className="border-t border-white/10 text-zinc-100">
                        <td className="font-sans">三所中位（可引用）</td>
                        {(['24h', '7d', '30d'] as const).map((w) => (
                          <td key={w} className="text-right whitespace-nowrap">{px(xv.consensus?.[w]?.low)} / {px(xv.consensus?.[w]?.high)}</td>
                        ))}
                        <td className="text-right">{px(xv.consensus.last)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {xv.issues?.length ? (
                <ul className="list-disc pl-4 space-y-0.5 text-amber-200/90">
                  {xv.issues.map((x) => <li key={x}>{x}</li>)}
                </ul>
              ) : (
                <div className="text-emerald-300/90">三所与模型数据源的低点 / 高点全部对齐，{base} 的低点 / 高点结论可以直接引用上面的中位值。</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function CalibBlock({ cal }: { cal: Calibration }) {
  const profs = cal.profiles ?? []
  const wins = cal.windows ?? []
  const cellOf = (side: 'long' | 'short', w: number, p: string) => cal.grid?.find((g) => g.side === side && g.window_days === w && g.profile === p)
  const chosen = (side: 'long' | 'short', w: number, p: string) =>
    !!cal.after && cal.after.window_days === w && (side === 'long' ? cal.after.profile_long : cal.after.profile_short) === p
  const orig = (w: number, p: string) => !!cal.before && cal.before.window_days === w && cal.before.profile_long === p
  return (
    <div className="space-y-1">
      <div className="text-zinc-200 font-semibold">按真实清算校准参数（让 实际 / 模型 接近 1×）</div>
      {!cal.available ? (
        <div>{cal.reason ?? '样本不足，沿用原始参数'}</div>
      ) : (
        <>
          <table className="w-full">
            <thead className="text-zinc-500">
              <tr>
                <th className="text-left font-normal"></th>
                <th className="text-left font-normal">窗口</th>
                <th className="text-left font-normal">多头杠杆分布</th>
                <th className="text-left font-normal">空头杠杆分布</th>
                <th className="text-right font-normal">实际 / 模型（多 · 空）</th>
              </tr>
            </thead>
            <tbody className="text-zinc-300">
              {([['原始（2.1）', cal.before], ['校准后', cal.after]] as const).map(([label, sn]) =>
                sn ? (
                  <tr key={label} className="border-t border-white/5 align-top">
                    <td className="whitespace-nowrap pr-2">
                      {label}
                      {label === '校准后' && cal.applied && <span className="ml-1 rounded bg-violet-500/20 px-1 text-[9.5px] text-violet-200">使用中</span>}
                      {label !== '校准后' && !cal.applied && <span className="ml-1 rounded bg-violet-500/20 px-1 text-[9.5px] text-violet-200">使用中</span>}
                    </td>
                    <td className="font-mono">{sn.window_days} 天</td>
                    <td>{sn.name_long} <span className="font-mono text-zinc-500">{levTxt(sn.lev_long)}</span></td>
                    <td>{sn.name_short} <span className="font-mono text-zinc-500">{levTxt(sn.lev_short)}</span></td>
                    <td className="text-right font-mono whitespace-nowrap">
                      <span className={rCls(sn.ratio_long)}>{rTxt(sn.ratio_long)}</span> · <span className={rCls(sn.ratio_short)}>{rTxt(sn.ratio_short)}</span>
                    </td>
                  </tr>
                ) : null,
              )}
            </tbody>
          </table>
          <div className="text-zinc-500">{cal.method}。绿色 = 在 1/3×–3× 之间（通过）。</div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
            {(['long', 'short'] as const).map((side) => (
              <div key={side} className="overflow-x-auto">
                <div className="text-zinc-400 mb-0.5">{side === 'long' ? '多头' : '空头'}：每种组合的 实际 / 模型</div>
                <table className="w-full">
                  <thead className="text-zinc-500">
                    <tr>
                      <th className="text-left font-normal">杠杆分布 \ 窗口</th>
                      {wins.map((w) => <th key={w} className="text-right font-normal">{w} 天</th>)}
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {profs.map((p) => (
                      <tr key={p.key} className="border-t border-white/5">
                        <td className="font-sans text-zinc-300 whitespace-nowrap" title={levTxt(p.lev)}>{p.name}</td>
                        {wins.map((w) => {
                          const g = cellOf(side, w, p.key)
                          const isC = chosen(side, w, p.key)
                          return (
                            <td key={w} className={`text-right ${rCls(g?.ratio)}`}>
                              <span className={`px-1 rounded ${isC ? 'ring-1 ring-violet-300/80 bg-violet-500/15' : orig(w, p.key) ? 'ring-1 ring-zinc-500/60' : ''}`}>{rTxt(g?.ratio)}</span>
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
          <div className="text-zinc-500">紫框 = 选中的组合；灰框 = 原始参数。悬停杠杆分布名称可看具体权重。</div>
        </>
      )}
    </div>
  )
}
