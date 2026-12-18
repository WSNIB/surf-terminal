import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileJson, Copy, Check, RefreshCw, Download, Link2, CheckCircle2, AlertTriangle, Info } from 'lucide-react'
import { api } from '@/lib/api'

type Level = { lo: number; hi: number; usd: number; lev_mix: Record<string, number>; xv?: string | null; xv_venues?: string[]; confirmed?: boolean; book_usd?: number | null; fuel_x_book?: number | null }
type Step = { key: string; title: string; calls: string[]; status: 'pass' | 'warn' | 'na' | 'fail'; result: string }
type Contract = {
  symbol: string
  as_of: string
  spot: { last: number | null; close: number | null; chg_pct: number | null; high: number | null; low: number | null; volume: number | null }
  perp: {
    mark: number | null
    basis_pct: number | null
    basis_vs_close_pct?: number | null
    basis_vs_ext_pct?: number | null
    basis_anchor?: 'last' | 'ext' | 'close' | null
    basis_session?: 'regular' | 'pre' | 'post'
    basis_label?: string
    funding_rate: number | null
    funding_venue?: string | null
    funding_ann_pct: number | null
    oi_usd: number | null
    oi_venue?: string | null
    oi_change?: { oi_venue: string; oi_delta_venue: string; oi_usd: number | null; usd_pct: number | null; qty_pct: number | null; note?: string; [k: string]: unknown } | null
  }
  positioning: {
    lsr: number | null
    account_lsr?: number | null
    account_lsr_venue?: string | null
    position_lsr?: number | null
    density: number | null
    density_reason?: 'long_unavailable' | 'short_unavailable' | null
    density_reason_detail?: string | null
    density_pm10?: number | null
    long_fuel_pm10_usd: number | null
    short_fuel_pm10_usd: number | null
  }
  ladder: { long: Level[]; short: Level[]; long_unavailable?: string | null; short_unavailable?: string | null; long_sum_usd?: number | null; short_sum_usd?: number | null }
  asserts?: { ok: boolean; passed: number; failures: (string | { name: string })[]; invariants?: { checked: boolean; violations: string[] } }
  realized_liq: { today_long_usd: number | null; today_short_usd: number | null; largest: { ex: string; side: string; px: number; usd: number } | null; venue?: string; scope_label?: string; all_market_24h?: { long_usd: number; short_usd: number; total_usd: number; venues_n: number; scope_label: string } | null }
  meta: {
    model: string
    window_days: number | null
    is_estimate: boolean
    confidence: 'high' | 'medium' | 'low'
    confidence_reasons?: string[]
    confidence_by_side?: { long: 'high' | 'medium' | 'low'; short: 'high' | 'medium' | 'low' }
    day_range_label?: string
    oi_venue?: string | null
    oi_sum3_usd?: number | null
    lev_cap?: number | null
    lev_cap_source?: string | null
    oi_delta_venue?: string | null
    funding_interval_h?: number | null
    basis_anchor?: string
    spot_session?: string | null
    ext_hours?: { session: string; last: number; vs_close_pct: number; ts: string } | null
    today_tz?: string
    notes?: string[]
    [k: string]: unknown
  }
}
type Resp = { version: string; contract: Contract; validation: { ok: boolean; errors: string[]; missing: string[] }; pipeline?: Step[]; fields: [string, string, string, string][] }
const CONF_WORD: Record<string, string> = { high: '高', medium: '中', low: '低' }
const STEP: Record<string, { cls: string; word: string }> = {
  pass: { cls: 'bg-emerald-500/15 text-emerald-300', word: '达标' },
  warn: { cls: 'bg-amber-500/15 text-amber-300', word: '注意' },
  na: { cls: 'bg-white/10 text-zinc-400', word: '数据不足' },
  fail: { cls: 'bg-rose-500/15 text-rose-300', word: '失败' },
}

function Pipeline({ steps }: { steps: Step[] }) {
  const ok = steps.filter((x) => x.status === 'pass').length
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5">
      <div className="mb-1.5 flex items-center gap-2 text-xs">
        <span className="text-zinc-200">生成流程（按规范逐步执行）</span>
        <span className="text-[10px] text-zinc-500">{ok}/{steps.length} 步达标</span>
      </div>
      <ol className="space-y-1.5">
        {steps.map((st, i) => {
          const m = STEP[st.status] ?? STEP.na
          return (
            <li key={st.key} className="flex gap-2 text-[11px]">
              <span className="mt-0.5 h-4 w-4 shrink-0 rounded-full bg-white/10 text-center text-[10px] leading-4 text-zinc-300">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-zinc-200">{st.title}</span>
                  <span className={`rounded px-1 text-[10px] ${m.cls}`}>{m.word}</span>
                  {st.calls.map((c) => (
                    <span key={c} className="rounded bg-violet-500/10 px-1 font-mono text-[10px] text-violet-300/90">{c}</span>
                  ))}
                </div>
                <div className="text-zinc-400 break-words">{st.result}</div>
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

const usd = (v: number | null | undefined) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  const s = v < 0 ? '−' : ''
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${s}$${(a / 1e3).toFixed(1)}K` : `${s}$${a.toFixed(0)}`
}
const pct = (v: number | null | undefined) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`)
const px = (v: number | null | undefined) => (v == null ? '—' : v >= 1 ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : v.toPrecision(4))
const CONF: Record<string, { label: string; cls: string }> = {
  high: { label: '高', cls: 'bg-emerald-500/15 text-emerald-300' },
  medium: { label: '中', cls: 'bg-amber-500/15 text-amber-300' },
  low: { label: '低', cls: 'bg-rose-500/15 text-rose-300' },
}
const SESSION: Record<string, string> = { pre: '盘前', regular: '盘中', post: '盘后', closed: '休市', '24/7': '24/7' }
const CORE_META = ['model', 'window_days', 'is_estimate', 'confidence']

// 契约 JSON：先输出核心字段（与约定一致），meta 扩展字段放在后面
function coreOnly(c: Contract) {
  const meta = Object.fromEntries(CORE_META.map((k) => [k, c.meta[k as keyof Contract['meta']]]))
  return { ...c, meta }
}

function CopyBtn({ text, label }: { text: string; label: string }) {
  const [ok, setOk] = useState(false)
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setOk(true)
          setTimeout(() => setOk(false), 1500)
        } catch {}
      }}
      className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/5"
    >
      {ok ? <Check className="h-3 w-3 text-emerald-300" /> : <Copy className="h-3 w-3" />} {ok ? '已复制' : label}
    </button>
  )
}

function Cell({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 py-0.5">
      <span className="text-[11px] text-zinc-500">{k}</span>
      <span className="font-mono text-xs tabular-nums text-zinc-100">
        {v}
        {sub && <span className="ml-1 text-[10px] text-zinc-500">{sub}</span>}
      </span>
    </div>
  )
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5">
      <div className="mb-1 font-mono text-[11px] text-violet-300">{title}</div>
      {children}
    </div>
  )
}

function LevelRows({ rows, side, unavailable }: { rows: Level[]; side: 'long' | 'short'; unavailable?: string | null }) {
  if (unavailable) return <div className="text-[11px] text-amber-300">本侧不发布：{unavailable}</div>
  if (!rows.length) return <div className="text-[11px] text-zinc-500">±10% 内没有强平档</div>
  return (
    <>
      {rows.map((x) => {
        const [lev, sh] = Object.entries(x.lev_mix)[0] ?? []
        return (
          <div key={`${x.lo}`} className="flex items-baseline justify-between gap-2 py-0.5 font-mono text-xs tabular-nums">
            <span className={side === 'long' ? 'text-rose-300' : 'text-emerald-300'}>
              {px(x.lo)}–{px(x.hi)}
            </span>
            <span className="text-zinc-100">{usd(x.usd)}</span>
            <span className="text-[10px] text-zinc-500">{lev ? `${lev} 占 ${(sh * 100).toFixed(0)}%` : ''}</span>
            {x.xv && (
              <span title={`确认交易所：${(x.xv_venues ?? []).join(' / ') || '无'}${x.fuel_x_book != null ? `；燃料 / 可见挂单 ${x.fuel_x_book}×` : ''}`} className={`rounded px-1 text-[10px] ${x.confirmed ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                {x.xv} 所{x.confirmed ? '' : ' · 未确认'}
              </span>
            )}
          </div>
        )
      })}
    </>
  )
}

export function ContractPanel({ symbol }: { symbol: string }) {
  const sym = symbol.replace(/[-/].*$/, '').toUpperCase()
  const [levels, setLevels] = useState(2)
  const [full, setFull] = useState(false)
  const q = useQuery<Resp>({
    queryKey: ['contract', sym, levels],
    queryFn: async () => {
      const r = await fetch(api(`contract?symbol=${encodeURIComponent(sym)}&levels=${levels}`))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  const d = q.data

  if (q.isLoading) return <div className="text-xs text-zinc-500">生成输出契约中…（10 层数据 + 清算阶梯 + 三所逐档校验 + 盘口，首次约 10–40 秒）</div>
  if (q.isError || !d?.contract) return <div className="text-xs text-rose-300">输出契约暂时生成失败，稍后自动重试</div>

  const c = d.contract
  if ((c as { available?: boolean }).available === false)
    return <div className="text-xs text-amber-400">⚠ {(c as { unavailable_reason?: string }).unavailable_reason ?? '该标的没有可用数据'}</div>
  const m = c.meta
  const conf = CONF[m.confidence] ?? CONF.low
  const json = JSON.stringify(full ? c : coreOnly(c), null, 2)
  const rawUrl = new URL(api(`contract?symbol=${sym}&raw=1&levels=${levels}`), window.location.href).toString()

  return (
    <div className="space-y-4">
      {/* 头部 */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
        <FileJson className="h-3.5 w-3.5 text-violet-300" />
        <span className="text-zinc-200">{c.symbol}</span>
        <span>as_of {c.as_of.replace('T', ' ').replace('Z', ' UTC')}</span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] ${conf.cls}`}>置信度 {conf.label}</span>
        {d.validation.ok ? (
          <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300">
            <CheckCircle2 className="h-3 w-3" /> 契约校验通过{d.validation.missing.length ? `（${d.validation.missing.length} 个字段为 null）` : ''}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10px] text-rose-300">
            <AlertTriangle className="h-3 w-3" /> 校验失败 {d.validation.errors.length} 项
          </span>
        )}
        <button onClick={() => q.refetch()} className="ml-auto inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-200">
          <RefreshCw className={`h-3 w-3 ${q.isFetching ? 'animate-spin' : ''}`} /> 刷新
        </button>
      </div>

      {d.pipeline?.length ? <Pipeline steps={d.pipeline} /> : null}

      {/* 人能读的版本 */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Card title="spot">
          <Cell k="last" v={px(c.spot.last)} sub={m.spot_session ? SESSION[m.spot_session] ?? m.spot_session : undefined} />
          <Cell k="close（官方收盘）" v={px(c.spot.close)} />
          <Cell k="chg_pct" v={pct(c.spot.chg_pct)} />
          <Cell k="high / low（现货）" v={`${px(c.spot.high)} / ${px(c.spot.low)}`} sub={m.day_range_label ? '非永续' : undefined} />
          <Cell k="volume" v={c.spot.volume != null ? c.spot.volume.toLocaleString('en-US') : '—'} />
          {m.ext_hours && <Cell k={`${SESSION[m.ext_hours.session] ?? m.ext_hours.session}价`} v={px(m.ext_hours.last)} sub={`较收盘 ${pct(m.ext_hours.vs_close_pct)}`} />}
        </Card>
        <Card title="perp">
          <Cell k="mark" v={px(c.perp.mark)} />
          <Cell k={`基差 ${c.perp.basis_label ?? ''}`} v={pct(c.perp.basis_pct)} sub={c.perp.basis_session === 'regular' ? '盘中' : c.perp.basis_session === 'pre' ? '盘前' : '盘后 / 休市'} />
          {c.perp.basis_vs_close_pct != null && <Cell k="基差 vs 官方收盘" v={pct(c.perp.basis_vs_close_pct)} />}
          {c.perp.basis_session !== 'regular' && c.perp.basis_vs_ext_pct != null && <Cell k="基差 vs 盘后价" v={pct(c.perp.basis_vs_ext_pct)} />}
          <Cell k="funding_rate" v={c.perp.funding_rate != null ? `${(c.perp.funding_rate * 100).toFixed(4)}%` : '—'} sub={`${c.perp.funding_venue ?? ''}${m.funding_interval_h ? ` /${m.funding_interval_h}h` : ''}`} />
          <Cell k="funding_ann_pct" v={pct(c.perp.funding_ann_pct)} sub={c.perp.funding_venue ?? undefined} />
          <Cell k="全网 OI" v={usd(c.perp.oi_usd)} sub={c.perp.oi_venue ?? undefined} />
          {c.perp.oi_change && (
            <Cell
              k={`${c.perp.oi_change.oi_venue.toUpperCase()} OI 24h 变化`}
              v={usd((c.perp.oi_change[`oi_delta_24h_${c.perp.oi_change.oi_venue}`] as number | null) ?? null)}
              sub={`仅 ${c.perp.oi_change.oi_venue.toUpperCase()}（OI ${usd(c.perp.oi_change.oi_usd)}，数量 ${pct(c.perp.oi_change.qty_pct)}）`}
            />
          )}
        </Card>
        <Card title="positioning（估算）">
          <Cell k="账户数比 account_lsr" v={(c.positioning.account_lsr ?? c.positioning.lsr)?.toFixed(2) ?? '—'} sub={c.positioning.account_lsr_venue ?? '按人头'} />
          <Cell k="持仓额比 position_lsr" v={c.positioning.position_lsr?.toFixed(2) ?? '—'} sub="按金额" />
          <Cell
            k="density = 下方多头档合计 ÷ 空头档合计"
            v={c.positioning.density?.toFixed(2) ?? '—'}
            sub={
              c.positioning.density == null
                ? `${c.positioning.density_reason === 'long_unavailable' ? '多头' : '空头'}阶梯为空：${c.positioning.density_reason_detail ?? '原因未知'}`
                : `${usd(c.ladder.long_sum_usd)} ÷ ${usd(c.ladder.short_sum_usd)}${c.positioning.density_pm10 != null ? ` · ±10% 全部档 ${c.positioning.density_pm10.toFixed(2)}` : ''}`
            }
          />
          <Cell k="±10% 多头燃料" v={usd(c.positioning.long_fuel_pm10_usd)} />
          <Cell k="±10% 空头燃料" v={usd(c.positioning.short_fuel_pm10_usd)} />
        </Card>
        <Card title="ladder.short（上方 · 空头爆仓）">
          <LevelRows rows={c.ladder.short} side="short" unavailable={c.ladder.short_unavailable} />
        </Card>
        <Card title="ladder.long（下方 · 多头爆仓）">
          <LevelRows rows={c.ladder.long} side="long" unavailable={c.ladder.long_unavailable} />
        </Card>
        <Card title="realized_liq">
          <Cell k="今日多头爆仓（Binance）" v={usd(c.realized_liq.today_long_usd)} sub={c.realized_liq.scope_label ?? 'Binance 单所'} />
          <Cell k="今日空头爆仓（Binance）" v={usd(c.realized_liq.today_short_usd)} sub={c.realized_liq.scope_label ?? 'Binance 单所'} />
          <Cell
            k="全市场 24h 爆仓"
            v={c.realized_liq.all_market_24h ? usd(c.realized_liq.all_market_24h.total_usd) : '—'}
            sub={c.realized_liq.all_market_24h ? `多 ${usd(c.realized_liq.all_market_24h.long_usd)} / 空 ${usd(c.realized_liq.all_market_24h.short_usd)} · ${c.realized_liq.all_market_24h.scope_label}` : '本次未取到'}
          />
          <Cell
            k="最大一笔"
            v={c.realized_liq.largest ? `${usd(c.realized_liq.largest.usd)} @ ${px(c.realized_liq.largest.px)}` : '—'}
            sub={c.realized_liq.largest ? `${c.realized_liq.largest.ex} ${c.realized_liq.largest.side === 'long' ? '多' : '空'}` : undefined}
          />
          <div className="mt-1 text-[10px] text-zinc-500">今日起点：{m.today_tz === 'UTC' ? 'UTC 00:00' : '美东 00:00（交易日）'}</div>
        </Card>
      </div>

      {/* 置信度 & 说明 */}
      <div className="space-y-1 rounded-lg border border-white/10 bg-white/[0.02] p-2.5 text-[11px]">
        <div className="text-zinc-300">
          meta：{m.model} · 回看 {m.window_days ?? '—'} 天 · {m.is_estimate ? '模型估算' : '实测'}{m.lev_cap ? ` · 杠杆上限 ${m.lev_cap}x` : ''} · 置信度 {conf.label}
          {m.confidence_by_side ? `（多头 ${CONF_WORD[m.confidence_by_side.long]} / 空头 ${CONF_WORD[m.confidence_by_side.short]}）` : ''}
        </div>
        {(m.confidence_reasons ?? []).map((r) => (
          <div key={r} className="text-zinc-400">· {r}</div>
        ))}
        {c.asserts && (
          <div className={c.asserts.ok ? 'text-emerald-300' : 'text-rose-300'}>
            {c.asserts.ok ? `数据自检通过（${c.asserts.passed} 项 + ${c.asserts.invariants?.checked ? '9 条一致性规则' : ''}：两侧合计 ≤ OI、表头 = 各档之和、OI = 各所之和、OI 变化同一交易所、基差可复算、density 可复算、档位在 ±10% 内、档位杠杆 ≤ 上限）` : `数据自检未通过：${c.asserts.failures.map((f) => (typeof f === 'string' ? f : f.name)).join('；')}`}
          </div>
        )}
        {(m.notes ?? []).map((n) => (
          <div key={n} className="flex gap-1 text-zinc-400">
            <Info className="mt-0.5 h-3 w-3 shrink-0 text-sky-300" /> {n}
          </div>
        ))}
        {d.validation.errors.map((e) => (
          <div key={e} className="text-rose-300">✗ {e}</div>
        ))}
      </div>

      {/* JSON 本体 */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-300">契约 JSON</span>
          <div className="inline-flex overflow-hidden rounded border border-white/10 text-[11px]">
            <button onClick={() => setFull(false)} className={`px-2 py-1 ${!full ? 'bg-white/10 text-zinc-100' : 'text-zinc-400'}`}>核心字段</button>
            <button onClick={() => setFull(true)} className={`px-2 py-1 ${full ? 'bg-white/10 text-zinc-100' : 'text-zinc-400'}`}>含扩展 meta</button>
          </div>
          <label className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
            每侧档数
            <select value={levels} onChange={(e) => setLevels(Number(e.target.value))} className="rounded border border-white/10 bg-transparent px-1 py-0.5 text-zinc-200">
              {[1, 2, 3, 5].map((n) => (
                <option key={n} value={n} className="bg-zinc-900">{n}</option>
              ))}
            </select>
          </label>
          <div className="ml-auto flex gap-1.5">
            <CopyBtn text={json} label="复制 JSON" />
            <CopyBtn text={rawUrl} label="复制接口地址" />
            <button
              onClick={() => {
                const a = document.createElement('a')
                a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
                a.download = `${c.symbol}_${c.as_of.replace(/[:]/g, '')}.json`
                a.click()
              }}
              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/5"
            >
              <Download className="h-3 w-3" /> 下载
            </button>
          </div>
        </div>
        <pre className="max-h-[420px] overflow-auto rounded-lg border border-white/10 bg-black/40 p-3 font-mono text-[11px] leading-relaxed text-zinc-200">{json}</pre>
        <div className="flex items-center gap-1 text-[10px] text-zinc-500">
          <Link2 className="h-3 w-3" /> 程序直接拉取：GET /api/contract?symbol={sym}&amp;raw=1&amp;levels={levels}（每次实时生成）
        </div>
      </div>

      {/* 字段口径 */}
      <details className="text-xs" open>
        <summary className="cursor-pointer text-zinc-400 hover:text-zinc-200">字段口径（单位 / 定义 / 数据来源）</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="text-zinc-500">
              <tr className="border-b border-white/10">
                <th className="py-1 pr-2 font-normal">字段</th>
                <th className="py-1 pr-2 font-normal">单位</th>
                <th className="py-1 pr-2 font-normal">定义</th>
                <th className="py-1 font-normal">来源</th>
              </tr>
            </thead>
            <tbody>
              {d.fields.map(([f, u, def, src]) => (
                <tr key={f} className="border-b border-white/5 align-top">
                  <td className="py-1 pr-2 font-mono text-violet-300 whitespace-nowrap">{f}</td>
                  <td className="py-1 pr-2 text-zinc-400 whitespace-nowrap">{u}</td>
                  <td className="py-1 pr-2 text-zinc-300">{def}</td>
                  <td className="py-1 text-zinc-500">{src}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}
