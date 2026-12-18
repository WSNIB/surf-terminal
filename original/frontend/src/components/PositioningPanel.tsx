import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Activity, Flame, Gauge, TrendingUp, TrendingDown, Compass } from 'lucide-react'

type HL = {
  name?: string
  max_leverage?: number
  oracle_px?: number
  mark_px?: number
  mid_px?: number
  oi_coins?: number
  oi_usd?: number
  funding?: number
  premium?: number
  volume_24h_usd?: number
  prev_day_px?: number
  change_24h_pct?: number
  listed?: boolean
}
type Network = {
  source?: 'surf' | 'okx'
  oi_usd?: number
  lsr?: number
  long_usd?: number
  short_usd?: number
  long_share?: number
  short_share?: number
  funding_rate?: number
  volume_24h_usd?: number
} | null
type FlowRow = {
  key: string
  label: string
  available: boolean
  long_delta?: number
  short_delta?: number
  oi_delta?: number
  age_sec?: number
  source?: 'sampler' | 'okx_history'
}
type Signal = { key: string; label: string; value: string; note: string; tone: 'bull' | 'bear' | 'neutral' }
type TakerFlow = { buy_share_1h?: number | null; buy_share_4h?: number | null; buy_1h?: number; sell_1h?: number } | null
type LiqShift = {
  long_shift_pct?: number | null
  short_shift_pct?: number | null
  w1?: { long?: number | null; short?: number | null }
  w7?: { long?: number | null; short?: number | null }
} | null
type LiqWin = { key: string; label: string; long: number; short: number; scope?: string }
type Liquidation = {
  windows?: LiqWin[]
  total_24h?: { long: number; short: number; total: number; scope?: string }
  scope_note?: string
  venues?: { exchange?: string; long_usd?: number; short_usd?: number; liquidation_usd?: number }[]
  has_chart?: boolean
} | null
type LevRow = { lev: number; margin_pct: number; long_liq: number; short_liq: number; long_liq_dist_pct: number; short_liq_dist_pct: number }
type LiqBand = { low: number; high: number; center: number; usd: number; count: number }
type LiqLevels = {
  available?: boolean
  window_days?: number
  window_hours?: number
  span_hours?: number | null
  sample_note?: string
  partial?: boolean
  partial_note?: string | null
  long_bands?: LiqBand[]
  short_bands?: LiqBand[]
  band_pct?: number | null
  long_usd?: number
  short_usd?: number
  total_usd?: number
  count?: number
  min_usd?: number
  venues?: string[]
  window?: { newest_ts: number; oldest_ts: number } | null
} | null
type PosData = {
  symbol: string
  available: boolean
  reason?: string
  message?: string
  hyperliquid?: HL
  network?: Network
  oi_flow?: FlowRow[]
  oi_flow_source?: 'okx_history' | 'sampler' | null
  liquidation?: Liquidation
  liq_levels?: LiqLevels
  liq_shift?: LiqShift
  liq_window?: number
  taker_flow?: TakerFlow
  signals?: Signal[]
  key_levels?: KeyLevels | null
  risk_plan?: RiskPlan | null
  leverage_guide?: { entry: number; mmr_pct: number; levels: LevRow[] } | null
  data_updated_at?: { hyperliquid?: number | null; network?: number | null; candles_last?: number | null } | null
}
type KeyLevels = {
  price?: number
  high_24h?: number
  low_24h?: number
  high_7d?: number
  low_7d?: number
  atr_1h?: number | null
  atr_pct?: number | null
  candles?: number
}
type RiskRow = {
  atr_mult: number
  stop_pct: number
  stop_price_long: number
  stop_price_short: number
  lev: number
  notional_pct: number
  margin_pct: number
  feasible: boolean
}
type RiskPlan = { risk_pct: number; atr_1h: number; plans: RiskRow[] }

function usd(n?: number | null, dp = 2): string {
  if (n == null || !isFinite(n)) return '—'
  const a = Math.abs(n)
  if (a >= 1e9) return `$${(n / 1e9).toFixed(dp)}B`
  if (a >= 1e6) return `$${(n / 1e6).toFixed(dp)}M`
  if (a >= 1e3) return `$${(n / 1e3).toFixed(dp)}K`
  return `$${n.toFixed(dp)}`
}
function px(n?: number | null): string {
  if (n == null || !isFinite(n)) return '—'
  const dp = n >= 1000 ? 1 : n >= 1 ? 3 : 5
  return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
}
function pct(n?: number | null, dp = 2): string {
  if (n == null || !isFinite(n)) return '—'
  return `${n >= 0 ? '+' : ''}${n.toFixed(dp)}%`
}
function clock(secOrMs?: number | null): string {
  if (!secOrMs || !isFinite(secOrMs)) return '—'
  const ms = secOrMs > 1e12 ? secOrMs : secOrMs * 1000
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
    d.getSeconds(),
  ).padStart(2, '0')}`
}
function signUsd(n?: number | null): string {
  if (n == null || !isFinite(n)) return '—'
  return `${n >= 0 ? '+' : '−'}${usd(Math.abs(n)).slice(1)}`
}

function BandList({
  bands,
  refPrice,
  side,
}: {
  bands: LiqBand[]
  refPrice?: number | null
  side: 'long' | 'short'
}) {
  const max = Math.max(1, ...bands.map((b) => b.usd))
  const barCls = side === 'long' ? 'bg-emerald-500/60' : 'bg-rose-500/60'
  const txtCls = side === 'long' ? 'text-emerald-400' : 'text-rose-400'
  if (!bands.length) return <div className="text-[11px] text-zinc-600 px-1 py-2">暂无明显密集价位。</div>
  return (
    <div className="space-y-1">
      {bands.map((b) => {
        const dist = refPrice ? ((b.center - refPrice) / refPrice) * 100 : null
        return (
          <div key={`${side}-${b.low}`} className="text-[11px] tabular-nums">
            <div className="flex items-baseline gap-1">
              <span className="text-zinc-300">{px(b.low)}–{px(b.high)}</span>
              {dist != null && (
                <span className="text-zinc-600">{dist >= 0 ? '+' : ''}{dist.toFixed(1)}%</span>
              )}
              <span className={`ml-auto font-medium ${txtCls}`}>{usd(b.usd)}</span>
            </div>
            <div className="mt-0.5 h-1.5 w-full rounded-full bg-white/5 overflow-hidden">
              <div className={`h-full ${barCls}`} style={{ width: `${Math.max(4, (b.usd / max) * 100)}%` }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'up' | 'down' | 'muted' }) {
  const vc = tone === 'up' ? 'text-emerald-400' : tone === 'down' ? 'text-rose-400' : 'text-zinc-100'
  return (
    <div className="px-2.5 py-1.5 rounded-md bg-white/[0.03]">
      <div className="text-[10px] text-zinc-500">{label}</div>
      <div className={`text-[13px] font-semibold tabular-nums ${vc}`}>{value}</div>
      {sub && <div className="text-[10px] text-zinc-500 tabular-nums">{sub}</div>}
    </div>
  )
}

export function PositioningPanel({ symbol }: { symbol: string; kind?: 'perp' | 'xstock' | 'stock' }) {
  const [liqWindow, setLiqWindow] = useState<'24h' | '7d'>('24h')
  const [riskPct, setRiskPct] = useState(1)
  const { data, isLoading, isError, error } = useQuery<PosData>({
    queryKey: ['positioning', symbol, liqWindow, riskPct],
    queryFn: async () => {
      const r = await fetch(
        api(`positioning?symbol=${encodeURIComponent(symbol)}&liq_window=${liqWindow}&risk_pct=${riskPct}`),
      )
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    refetchInterval: 15_000,
    staleTime: 10_000,
  })

  const hl = data?.hyperliquid
  const net = data?.network
  const flow = data?.oi_flow ?? []
  const liq = data?.liquidation
  const lev = data?.leverage_guide
  const ll = data?.liq_levels
  const liqShift = data?.liq_shift
  const kl = data?.key_levels
  const rp = data?.risk_plan
  const refPrice = hl?.listed ? hl?.mark_px : lev?.entry

  if (isError && !data) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs gap-1">
        <Activity className="w-5 h-5 text-zinc-600" />
        <div>数据加载失败，正在自动重试…</div>
        <div className="text-[10px] text-zinc-600">{error instanceof Error ? error.message : ''}</div>
      </div>
    )
  }

  if (data && data.available === false) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs gap-1">
        <Activity className="w-5 h-5 text-zinc-600" />
        <div>{data.message ?? '该标的无加密永续持仓数据。'}</div>
      </div>
    )
  }

  const chg = hl?.change_24h_pct
  const fundingPct = (hl?.funding ?? net?.funding_rate)
  const longShare = net?.long_share ?? 0
  const shortShare = net?.short_share ?? 0

  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-white/5 shrink-0">
        <Activity className="w-3.5 h-3.5 text-cyan-400" />
        <span className="text-xs font-semibold text-zinc-200">持仓情报</span>
        <span className="text-[11px] text-zinc-500">· {symbol} Hyperliquid 行情 · 全网持仓/爆仓 · 杠杆指导</span>
        {isLoading && !data && <span className="text-[10px] text-zinc-600 ml-1">加载中…</span>}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-3">
        {/* 0. 交易解读（全部由已测数据推导，无模型生成） */}
        {!!data?.signals?.length && (
          <section>
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-300 mb-1.5">
              <Compass className="w-3 h-3 text-cyan-400" /> 交易解读
              <span className="text-zinc-600">· 由下方实测数据按固定规则推导</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {data.signals.map((s) => {
                const cls =
                  s.tone === 'bull'
                    ? 'border-emerald-500/25 bg-emerald-500/[0.06]'
                    : s.tone === 'bear'
                      ? 'border-rose-500/25 bg-rose-500/[0.06]'
                      : 'border-white/8 bg-white/[0.03]'
                const vc = s.tone === 'bull' ? 'text-emerald-400' : s.tone === 'bear' ? 'text-rose-400' : 'text-zinc-200'
                return (
                  <div key={s.key} className={`rounded-md border px-2 py-1.5 ${cls}`}>
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[10px] text-zinc-400">{s.label}</span>
                      <span className={`ml-auto text-[11px] font-semibold tabular-nums ${vc}`}>{s.value}</span>
                    </div>
                    <div className="text-[10px] text-zinc-500 leading-snug mt-0.5">{s.note}</div>
                  </div>
                )
              })}
            </div>
          </section>
        )}

        {/* 1. Hyperliquid 行情指数 + 仓位 */}
        <section>
          <div className="flex items-center gap-1.5 text-[11px] text-cyan-300/90 mb-1.5">
            <Gauge className="w-3 h-3" /> Hyperliquid 行情指数 & 仓位
            {hl?.max_leverage ? <span className="text-zinc-600">· 最高 {hl.max_leverage}x</span> : null}
          </div>
          {hl?.listed ? (
            <div className="grid grid-cols-3 gap-1.5">
              <Stat label="标记价格" value={px(hl?.mark_px)} tone={chg != null && chg >= 0 ? 'up' : 'down'} sub={`24h ${pct(chg)}`} />
              <Stat label="指数/预言机价" value={px(hl?.oracle_px)} sub={hl?.mid_px ? `中间价 ${px(hl.mid_px)}` : undefined} />
              <Stat label="资金费率" value={pct((fundingPct ?? 0) * 100, 4)} tone={(fundingPct ?? 0) >= 0 ? 'up' : 'down'} sub="每小时" />
              <Stat label="HL 持仓量 (OI)" value={usd(hl?.oi_usd)} sub={hl?.oi_coins ? `${px(hl.oi_coins)} ${hl?.name ?? ''}` : undefined} />
              <Stat label="HL 24h 成交" value={usd(hl?.volume_24h_usd)} />
              <Stat label="溢价 premium" value={pct((hl?.premium ?? 0) * 100, 4)} tone={(hl?.premium ?? 0) >= 0 ? 'up' : 'down'} />
            </div>
          ) : net || lev?.entry ? (
            <div className="grid grid-cols-3 gap-1.5">
              <Stat label="参考现价" value={px(lev?.entry)} sub="非 HL 标的 · 取最新成交" />
              <Stat label="全网 24h 成交" value={usd(net?.volume_24h_usd)} />
              <Stat
                label="资金费率"
                value={pct((net?.funding_rate ?? 0) * 100, 4)}
                tone={(net?.funding_rate ?? 0) >= 0 ? 'up' : 'down'}
                sub="每小时"
              />
            </div>
          ) : (
            <div className="text-[11px] text-zinc-600 px-1 py-2">该标的暂无行情数据。</div>
          )}
        </section>

        {/* 2a. 全网持仓 long/short */}
        <section>
          <div className="flex items-center gap-1.5 text-[11px] text-amber-300/90 mb-1.5">
            <Activity className="w-3 h-3" />{' '}
            {net?.source === 'okx' ? 'OKX 持仓（全网接口降级中）' : '全网持仓 (一级 + 二级市场)'}
            {net?.lsr ? <span className="text-zinc-600">· 持仓多空比 {net.lsr.toFixed(3)}（按持仓金额，非账户数）</span> : null}
          </div>
          {net ? (
            <>
              <div className="grid grid-cols-3 gap-1.5">
                <Stat label="全网持仓 (OI)" value={usd(net?.oi_usd)} sub="各所 USD 持仓相加" />
                <Stat label="多头持仓" value={usd(net?.long_usd)} tone="up" sub={pct(longShare * 100, 1)} />
                <Stat label="空头持仓" value={usd(net?.short_usd)} tone="down" sub={pct(shortShare * 100, 1)} />
              </div>
              <div className="mt-1.5 h-2 w-full rounded-full overflow-hidden flex bg-white/5">
                <div className="bg-emerald-500/70 h-full" style={{ width: `${longShare * 100}%` }} />
                <div className="bg-rose-500/70 h-full" style={{ width: `${shortShare * 100}%` }} />
              </div>
              <div className="text-[10px] text-zinc-600 mt-1">
                多空持仓由全网账户多空比拆分（近似值，非按名义金额统计）；资金费率为 8 小时口径。
                {net?.source === 'okx' ? ' 全网接口暂不可用，当前显示 OKX 单所数据。' : ''}
              </div>
            </>
          ) : (
            <div className="text-[11px] text-zinc-600 px-1 py-2">全网持仓数据暂不可用。</div>
          )}
        </section>

        {/* 2b. 全网爆仓量 */}
        <section>
          <div className="flex items-center gap-1.5 text-[11px] text-rose-300/90 mb-1.5">
            <Flame className="w-3 h-3" /> 已发生爆仓量
          </div>
          {liq?.scope_note && <div className="text-[10px] text-zinc-600 mb-1">{liq.scope_note}</div>}
          <div className="grid grid-cols-3 gap-1.5">
            {(liq?.windows ?? []).map((w) => (
              <div key={w.key} className="px-2.5 py-1.5 rounded-md bg-white/[0.03]">
                <div className="text-[10px] text-zinc-500">{w.label}{w.scope ? <span className="text-zinc-600"> · {w.scope}</span> : null}</div>
                <div className="text-[11px] tabular-nums text-emerald-400 flex items-center gap-1">
                  <TrendingUp className="w-2.5 h-2.5" />多 {usd(w.long)}
                </div>
                <div className="text-[11px] tabular-nums text-rose-400 flex items-center gap-1">
                  <TrendingDown className="w-2.5 h-2.5" />空 {usd(w.short)}
                </div>
              </div>
            ))}
            {(!liq?.windows || liq.windows.length === 0) && (
              <div className="text-[11px] text-zinc-600 px-1 py-2 col-span-3">爆仓数据暂不可用。</div>
            )}
          </div>
        </section>

        {/* 2c. 爆仓价位密集区 */}
        <section>
          <div className="flex items-center gap-1.5 text-[11px] text-orange-300/90 mb-1.5">
            <Flame className="w-3 h-3" /> 爆仓价位密集区
            <div className="ml-auto flex items-center gap-0.5">
              {(['24h', '7d'] as const).map((w) => (
                <button
                  key={w}
                  onClick={() => setLiqWindow(w)}
                  className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                    liqWindow === w ? 'bg-orange-500/20 text-orange-300' : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  {w === '24h' ? '24 小时' : '7 天'}
                </button>
              ))}
            </div>
          </div>
          <div className="text-[10px] text-zinc-600 mb-1">
            近 {ll?.window_hours ?? 24} 小时、单笔 &gt;{usd(ll?.min_usd ?? 10000, 0)} 的大额爆仓
            {ll?.count ? ` · ${ll.count} 笔 / ${usd(ll.total_usd)}` : ''}
            {ll?.span_hours != null ? ` · 实际覆盖 ${ll.span_hours}h` : ''}
            {ll?.sample_note ? <div className="text-zinc-700">{ll.sample_note}</div> : null}
            {ll?.partial && ll.partial_note ? <div className="text-amber-500">⚠ {ll.partial_note}</div> : null}
          </div>
          {ll?.available ? (
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-md bg-white/[0.03] p-2">
                <div className="text-[10px] text-emerald-400/90 mb-1 flex items-center gap-1">
                  <TrendingUp className="w-2.5 h-2.5" /> 多头爆仓集中价位（下方支撑失效区）
                </div>
                <BandList bands={ll.long_bands ?? []} refPrice={refPrice} side="long" />
              </div>
              <div className="rounded-md bg-white/[0.03] p-2">
                <div className="text-[10px] text-rose-400/90 mb-1 flex items-center gap-1">
                  <TrendingDown className="w-2.5 h-2.5" /> 空头爆仓集中价位（上方挤压区）
                </div>
                <BandList bands={ll.short_bands ?? []} refPrice={refPrice} side="short" />
              </div>
            </div>
          ) : (
            <div className="text-[11px] text-zinc-600 px-1 py-2">暂无大额爆仓数据。</div>
          )}
          {liqWindow === '7d' && liqShift?.long_shift_pct != null && (
            <div className="mt-1.5 rounded-md bg-white/[0.03] px-2 py-1 text-[10px] text-zinc-400">
              集群位移（24h 对比 7 天加权中心）：多头清算带{' '}
              <span className={liqShift.long_shift_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {liqShift.long_shift_pct >= 0 ? '上移' : '下移'} {Math.abs(liqShift.long_shift_pct).toFixed(2)}%
              </span>
              ，空头清算带{' '}
              <span className={liqShift.short_shift_pct != null && liqShift.short_shift_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {(liqShift.short_shift_pct ?? 0) >= 0 ? '上移' : '下移'} {Math.abs(liqShift.short_shift_pct ?? 0).toFixed(2)}%
              </span>
            </div>
          )}
          {ll?.venues?.length ? (
            <div className="text-[10px] text-zinc-600 mt-1">
              来源：{ll.venues.join(' / ')} · 按 {((ll.band_pct ?? 0.004) * 100).toFixed(1)}% 价格区间聚合（按金额排序取前 6）
            </div>
          ) : null}
        </section>

        {/* 2d. 新增开仓量 (OI deltas) */}
        <section>
          <div className="flex items-center gap-1.5 text-[11px] text-sky-300/90 mb-1.5">
            <Activity className="w-3 h-3" /> 新增开仓量 (全网持仓变化)
          </div>
          <div className="overflow-hidden rounded-md border border-white/5">
            <table className="w-full text-[11px] tabular-nums">
              <thead>
                <tr className="bg-white/[0.04] text-zinc-500">
                  <th className="text-left font-medium px-2 py-1">周期</th>
                  <th className="text-right font-medium px-2 py-1">新增多头开仓</th>
                  <th className="text-right font-medium px-2 py-1">新增空头开仓</th>
                </tr>
              </thead>
              <tbody>
                {flow.map((f) => (
                  <tr key={f.key} className="border-t border-white/5">
                    <td className="px-2 py-1 text-zinc-400">{f.label}</td>
                    {f.available ? (
                      <>
                        <td className={`px-2 py-1 text-right ${(f.long_delta ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {signUsd(f.long_delta)}
                        </td>
                        <td className={`px-2 py-1 text-right ${(f.short_delta ?? 0) >= 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                          {signUsd(f.short_delta)}
                        </td>
                      </>
                    ) : (
                      <td className="px-2 py-1 text-right text-zinc-600" colSpan={2}>
                        积累中…
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="text-[10px] text-zinc-600 mt-1">
            正值 = 新增开仓（加仓），负值 = 减仓/平仓。
            {data?.oi_flow_source === 'okx_history'
              ? '5 分钟以上周期的变化量来自 OKX 单所 5m 持仓与多空比历史（仅 OKX，按比例折算，不与全网 OI 混算）。'
              : '当前为自采样数据，5 分钟以上周期会随采样逐步补全。'}
          </div>
        </section>

        {/* 3. 杠杆开仓指导价 */}
        <section>
          <div className="flex items-center gap-1.5 text-[11px] text-violet-300/90 mb-1.5">
            <Gauge className="w-3 h-3" /> 开仓指导价 · 爆仓参考
            {lev?.entry ? <span className="text-zinc-600">· 参考价 {px(lev.entry)}</span> : null}
          </div>
          {lev?.levels?.length ? (
            <div className="overflow-hidden rounded-md border border-white/5">
              <table className="w-full text-[11px] tabular-nums">
                <thead>
                  <tr className="bg-white/[0.04] text-zinc-500">
                    <th className="text-left font-medium px-2 py-1">杠杆</th>
                    <th className="text-right font-medium px-2 py-1">保证金</th>
                    <th className="text-right font-medium px-2 py-1">做多爆仓价</th>
                    <th className="text-right font-medium px-2 py-1">做空爆仓价</th>
                  </tr>
                </thead>
                <tbody>
                  {lev.levels.map((l) => (
                    <tr key={l.lev} className="border-t border-white/5">
                      <td className="px-2 py-1 text-zinc-200 font-semibold">{l.lev}x</td>
                      <td className="px-2 py-1 text-right text-zinc-400">{l.margin_pct.toFixed(0)}%</td>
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
            <div className="text-[11px] text-zinc-600 px-1 py-2">暂无参考价。</div>
          )}
          <div className="text-[10px] text-zinc-600 mt-1">
            逐仓估算（维持保证金率 {lev?.mmr_pct ?? 0.5}%，未计手续费/资金费）。仅供参考，非投资建议。
          </div>
        </section>

        {/* 4. 关键价位 */}
        {kl?.price != null && (
          <section>
            <div className="flex items-center gap-1.5 text-[11px] text-teal-300/90 mb-1.5">
              <Compass className="w-3 h-3" /> 关键价位（1 小时 K 线实测）
              {kl?.atr_pct != null && <span className="text-zinc-600">· ATR {kl.atr_pct.toFixed(2)}%</span>}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              <Stat label="24h 最高" value={px(kl?.high_24h)} tone="down" />
              <Stat label="24h 最低" value={px(kl?.low_24h)} tone="up" />
              <Stat label="7 日最高" value={px(kl?.high_7d)} />
              <Stat label="7 日最低" value={px(kl?.low_7d)} />
            </div>
            <div className="text-[10px] text-zinc-600 mt-1">
              1 小时 ATR ≈ {px(kl?.atr_1h)}（约 {kl?.atr_pct != null ? kl.atr_pct.toFixed(2) : '—'}%），
              代表近 14 小时的平均单根波动幅度。
            </div>
          </section>
        )}

        {/* 5. 风险测算（波动止损 + 固定风险比例） */}
        {rp?.plans?.length ? (
          <section>
            <div className="flex items-center gap-1.5 text-[11px] text-indigo-300/90 mb-1.5">
              <Gauge className="w-3 h-3" /> 风险测算
              <span className="text-zinc-600">· 止损 = k × ATR</span>
              <div className="ml-auto flex items-center gap-0.5">
                <span className="text-[10px] text-zinc-600 mr-0.5">单笔风险</span>
                {[0.5, 1, 2].map((r) => (
                  <button
                    key={r}
                    onClick={() => setRiskPct(r)}
                    className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                      riskPct === r ? 'bg-indigo-500/20 text-indigo-300' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {r}%
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-hidden rounded-md border border-white/5">
              <table className="w-full text-[11px] tabular-nums">
                <thead>
                  <tr className="bg-white/[0.04] text-zinc-500">
                    <th className="text-left font-medium px-2 py-1">止损</th>
                    <th className="text-right font-medium px-2 py-1">止损幅度</th>
                    <th className="text-right font-medium px-2 py-1">名义仓位</th>
                    <th className="text-right font-medium px-2 py-1">杠杆</th>
                    <th className="text-right font-medium px-2 py-1">占用保证金</th>
                  </tr>
                </thead>
                <tbody>
                  {rp.plans.map((r) => (
                    <tr key={`${r.atr_mult}-${r.lev}`} className="border-t border-white/5">
                      <td className="px-2 py-1 text-zinc-400">
                        {r.atr_mult}×ATR
                        <span className="text-zinc-600"> · 多 {px(r.stop_price_long)} / 空 {px(r.stop_price_short)}</span>
                      </td>
                      <td className="px-2 py-1 text-right text-zinc-300">{r.stop_pct.toFixed(2)}%</td>
                      <td className="px-2 py-1 text-right text-zinc-200">{r.notional_pct.toFixed(0)}%</td>
                      <td className="px-2 py-1 text-right text-zinc-400">{r.lev}x</td>
                      <td className={`px-2 py-1 text-right ${r.feasible ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {r.margin_pct.toFixed(1)}%{r.feasible ? '' : ' ✕'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-[10px] text-zinc-600 mt-1">
              按单笔风险 {rp.risk_pct}% 账户净值计算；名义仓位与保证金均以账户净值的百分比表示。保证金超过 100% 的组合（标 ✕）在该杠杆下不可执行。
              止损价按当前价 ± k×ATR 计算，仅为波动参考，不代表方向判断。
            </div>
          </section>
        ) : null}

        {/* data freshness */}
        <div className="text-[10px] text-zinc-600 px-0.5 border-t border-white/5 pt-1.5">
          数据时间 · 行情 {clock(data?.data_updated_at?.hyperliquid)} · 全网持仓{' '}
          {clock(data?.data_updated_at?.network)} · 最近 K 线 {clock(data?.data_updated_at?.candles_last)}
          {data?.oi_flow_source === 'okx_history' ? ' · 持仓历史源 OKX 5m' : ''}
        </div>
      </div>
    </div>
  )
}
