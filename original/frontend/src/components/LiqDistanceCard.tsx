import type { LiqDistance, LiqPlay } from '@/lib/types'
import { fmtPrice } from '@/lib/format'
import { Crosshair } from 'lucide-react'
import { SourceLine } from './SourceTag'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'

type LadderBand = { lo: number; hi: number; usd: number }
// 另一套模型（清算阶梯 newpos_lsr_lev_v2）在同一价格区间的金额，用来让人看到两个模型的差异
function ladderOverlap(bands: LadderBand[] | undefined, low: number, high: number) {
  const hit = (bands ?? []).filter((b) => b.lo < high && b.hi > low)
  return hit.length ? hit.reduce((a, b) => a + (b.usd || 0), 0) : null
}

// AI 合约指导里的「清算距离研判」：上方空头带 / 现价 / 下方多头带 的远近与厚度，以及形态判断。

const usd = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(0)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(0)}K`
  return `$${v.toFixed(0)}`
}

const REGIME_TONE: Record<string, string> = {
  squeeze: 'border-amber-500/30 bg-amber-500/[0.07] text-amber-300',
  magnet: 'border-violet-500/30 bg-violet-500/[0.07] text-violet-300',
  vacuum: 'border-sky-500/30 bg-sky-500/[0.07] text-sky-300',
  balanced: 'border-white/10 bg-white/[0.03] text-zinc-300',
}
const REGIME_LABEL: Record<string, string> = { squeeze: '夹击', magnet: '磁吸', vacuum: '真空', balanced: '均衡' }

export function LiqDistanceCard({ ld, symbol }: { ld?: LiqDistance | null; symbol?: string }) {
  const baseSym = (symbol ?? '').replace(/[-/].*$/, '')
  const contractQ = useQuery<{ contract?: { ladder?: { long?: LadderBand[]; short?: LadderBand[] } } }>({
    queryKey: ['contract', baseSym, 3],
    queryFn: async () => {
      const r = await fetch(api(`contract?symbol=${encodeURIComponent(baseSym)}&levels=3`))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    enabled: !!baseSym && !!ld?.available,
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  if (!ld?.available) return null
  const lad = contractQ.data?.contract?.ladder
  const L = ld.nearest_long
  const S = ld.nearest_short
  const atr = ld.atr_pct ?? 1.5
  const near = ld.near_pct ?? 2
  // 横轴：-max ~ +max（%）
  const maxD = Math.max(near * 1.3, Math.abs(L?.far_pct ?? 0), Math.abs(S?.far_pct ?? 0), 2) * 1.08
  const pos = (d: number) => `${50 + (Math.max(-maxD, Math.min(maxD, d)) / maxD) * 50}%`
  const span = (a: number, b: number) => {
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    return { left: pos(lo), width: `calc(${pos(hi)} - ${pos(lo)})` }
  }
  const up = ld.pull_ratio ?? 1
  const upShare = up / (1 + up)

  return (
    <div className="border-b border-white/5 px-3 py-2 space-y-1.5 bg-white/[0.015]">
      <div className="flex items-center gap-1.5">
        <Crosshair className="w-3 h-3 text-orange-300" />
        <span className="text-[10px] uppercase tracking-wider text-zinc-500">清算距离研判</span>
        <span className="text-[9px] px-1 py-px rounded border border-amber-500/30 text-amber-300/90" title={ld.model_desc}>模型估算 · 非真实挂单</span>
        <span className={`ml-auto text-[9px] px-1.5 py-0.5 rounded border ${REGIME_TONE[ld.regime ?? 'balanced']}`}>
          {REGIME_LABEL[ld.regime ?? 'balanced']}
          {ld.regime === 'magnet' ? (ld.magnet === 'up' ? ' ↑' : ' ↓') : ''}
        </span>
      </div>
      <div className="text-[11px] font-semibold text-zinc-100 leading-snug">{ld.title}</div>

      {/* 距离标尺 */}
      <div className="relative h-7 rounded bg-zinc-800/60 overflow-hidden" title="中间竖线为现价；阴影为近距离区">
        <div className="absolute inset-y-0 bg-white/[0.04]" style={span(-near, near)} />
        {L && <div className="absolute top-1.5 bottom-1.5 rounded-sm bg-emerald-400/70" style={span(L.far_pct, L.dist_pct)} />}
        {S && <div className="absolute top-1.5 bottom-1.5 rounded-sm bg-rose-400/70" style={span(S.dist_pct, S.far_pct)} />}
        <div className="absolute inset-y-0 w-px bg-zinc-100" style={{ left: '50%' }} />
      </div>
      <div className="grid grid-cols-2 gap-2 text-[10px] leading-tight">
        <div>
          <div className="text-emerald-300">下方多头带</div>
          {L ? (
            <div className="text-zinc-400 font-mono">
              {fmtPrice(L.low)}–{fmtPrice(L.high)}
              <div>
                {L.dist_pct.toFixed(1)}% · {(Math.abs(L.dist_pct) / atr).toFixed(1)} ATR · {usd(L.usd)}
              </div>
            </div>
          ) : (
            <div className="text-zinc-600">12% 内无成块清算带</div>
          )}
        </div>
        <div className="text-right">
          <div className="text-rose-300">上方空头带</div>
          {S ? (
            <div className="text-zinc-400 font-mono">
              {fmtPrice(S.low)}–{fmtPrice(S.high)}
              <div>
                +{S.dist_pct.toFixed(1)}% · {(Math.abs(S.dist_pct) / atr).toFixed(1)} ATR · {usd(S.usd)}
              </div>
            </div>
          ) : (
            <div className="text-zinc-600">12% 内无成块清算带</div>
          )}
        </div>
      </div>

      {/* 吸引力对比 */}
      <div>
        <div className="flex justify-between text-[9.5px] text-zinc-500 mb-0.5">
          <span>向下吸引 {((1 - upShare) * 100).toFixed(0)}%</span>
          <span>模型：金额 ÷ 距离</span>
          <span>向上吸引 {(upShare * 100).toFixed(0)}%</span>
        </div>
        <div className="flex h-1.5 rounded-full overflow-hidden bg-zinc-800 gap-px">
          <div className="bg-emerald-400/70" style={{ width: `${(1 - upShare) * 100}%` }} />
          <div className="bg-rose-400/70" style={{ width: `${upShare * 100}%` }} />
        </div>
      </div>

      <div className="text-[10.5px] leading-snug text-zinc-400">{ld.summary}</div>
      {(L || S) && (
        <div className="rounded bg-white/[0.02] px-2 py-1 text-[9.5px] leading-snug text-zinc-500 space-y-0.5">
          <div className="text-zinc-400">两套模型对比（都是估算）</div>
          {L && (() => {
            const o = ladderOverlap(lad?.long, L.low, L.high)
            return (
              <div className="font-mono">
                下方 {fmtPrice(L.low)}–{fmtPrice(L.high)}：{ld.model_name ?? '清算地图'} {usd(L.usd)} / 清算阶梯 {o != null ? usd(o) : contractQ.isLoading ? '加载中' : '该区间未列入'}
                {o != null && L.usd > 0 ? `（相差 ${(Math.max(o, L.usd) / Math.max(1, Math.min(o, L.usd))).toFixed(1)} 倍）` : ''}
              </div>
            )
          })()}
          {S && (() => {
            const o = ladderOverlap(lad?.short, S.low, S.high)
            return (
              <div className="font-mono">
                上方 {fmtPrice(S.low)}–{fmtPrice(S.high)}：{ld.model_name ?? '清算地图'} {usd(S.usd)} / 清算阶梯 {o != null ? usd(o) : contractQ.isLoading ? '加载中' : '该区间未列入'}
                {o != null && S.usd > 0 ? `（相差 ${(Math.max(o, S.usd) / Math.max(1, Math.min(o, S.usd))).toFixed(1)} 倍）` : ''}
              </div>
            )
          })()}
          <div>{ld.disclaimer ?? '模型估算的潜在强平金额，不是真实挂单'}</div>
        </div>
      )}
      <SourceLine keys={[{ k: 'gate_model' }, { k: 'klines', extra: '4h ATR', freq: '15s' }]} />
    </div>
  )
}

const VERDICT_TONE: Record<string, string> = {
  go: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  wait_sweep: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  light: 'border-amber-500/30 bg-amber-500/[0.07] text-amber-200',
  avoid: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
}

export function LiqPlayBox({ play, isLong, levCap, lev }: { play: LiqPlay; isLong: boolean; levCap?: number | null; lev?: number }) {
  return (
    <div className="rounded-md border border-white/10 bg-zinc-900/50 px-2.5 py-2 space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="text-[10px] text-zinc-500">▸ 开{isLong ? '多' : '空'}时机（清算带距离）</span>
        <span className={`ml-auto text-[10px] px-1.5 py-0.5 rounded border font-semibold ${VERDICT_TONE[play.verdict]}`}>{play.verdict_label}</span>
      </div>
      <div className="text-[10.5px] leading-snug text-zinc-300">{play.text}</div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] font-mono">
        {play.space_rr != null && (
          <span className="text-zinc-500">
            清算空间盈亏比{' '}
            <span className={play.space_rr >= 2 ? 'text-emerald-300' : play.space_rr >= 1 ? 'text-zinc-200' : 'text-rose-300'}>{play.space_rr.toFixed(2)}</span>
          </span>
        )}
        {play.entry_hint && (
          <span className="text-zinc-500">
            参考挂单 <span className={isLong ? 'text-emerald-300' : 'text-rose-300'}>{fmtPrice(play.entry_hint.price)}</span>
          </span>
        )}
        {levCap != null && lev != null && levCap < lev && (
          <span className="text-zinc-500">
            杠杆上限 <span className="text-amber-300">{levCap}x</span>
          </span>
        )}
      </div>
    </div>
  )
}
