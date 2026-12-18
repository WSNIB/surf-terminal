import { useQuery } from '@tanstack/react-query'
import { SourceTag } from './SourceTag'
import { api } from '@/lib/api'
import { fmtUsd, fmtPct, accentByBand } from '@/lib/format'
import { TrendingUp, TrendingDown, Layers, Store, Flame, Scale } from 'lucide-react'

type Flow = {
  bid_usd: number
  ask_usd: number
  bid_share: number | null
  ask_share: number | null
  imbalance: number | null
  band_pct?: number | null
  mid_price?: number | null
  levels: number
  pair: string
}
type PerpPositions = {
  oi_usd: number
  oi_venue?: string
  long_short_ratio: number
  long_usd: number
  short_usd: number
  long_share: number
  short_share: number
  funding_rate: number | null
  volume_24h_usd: number | null
  account_lsr: number | null
}
type Liquidation = {
  long_usd: number
  short_usd: number
  total_usd: number
  long_share: number | null
  short_share: number | null
  venues: { exchange: string; long_usd: number; short_usd: number; total_usd: number }[]
}
type LongShortData = {
  symbol: string
  available: boolean
  reason?: string
  message?: string
  spot?: Flow | null
  perp_positions?: PerpPositions | null
  perp_book?: Flow | null
  liquidation?: Liquidation | null
}

const IMBAL_BAND = { hi: 0.15, lo: -0.15, invert: true } as const

export function LongShortPanel({ symbol }: { symbol: string }) {
  const { data, isLoading } = useQuery<LongShortData>({
    queryKey: ['longshort', symbol],
    queryFn: () => fetch(api(`longshort?symbol=${encodeURIComponent(symbol)}`)).then((r) => r.json()),
    refetchInterval: 20_000,
    staleTime: 10_000,
  })

  if (isLoading && !data) {
    return <div className="text-xs text-zinc-500">正在加载全网多空数据…</div>
  }
  if (!data || data.available === false) {
    return (
      <div className="text-xs text-zinc-500 leading-relaxed max-w-xl">
        {data?.message ?? '暂无全网多空数据。'}
      </div>
    )
  }

  const { perp_positions: perp, spot, perp_book: book, liquidation: liq } = data
  const flows = [
    { key: 'spot', icon: <Store className="w-3.5 h-3.5 text-sky-400" />, title: '一级市场 · 现货盘口', flow: spot },
    { key: 'perp', icon: <Scale className="w-3.5 h-3.5 text-violet-400" />, title: '二级市场 · 永续盘口', flow: book },
  ].filter((f) => f.flow) as { key: string; icon: React.ReactNode; title: string; flow: Flow }[]

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-4 gap-3">
      {/* 二级市场：全网永续合约持仓（核心） */}
      {perp && (
        <Section
          icon={<Layers className="w-3.5 h-3.5 text-pink-400" />}
          title="二级市场 · 全网永续持仓"
          src={{ k: 'futures_board', freq: '20s', extra: 'OKX 兜底' }}
          sub={`全网未平仓 ${fmtUsd(perp.oi_usd)}（${perp.oi_venue ?? '各所 USD 持仓相加'}） · 多空比 ${perp.long_short_ratio.toFixed(3)}`}
        >
          <DualAmount
            longUsd={perp.long_usd}
            shortUsd={perp.short_usd}
            longShare={perp.long_share}
            longLabel="多单持仓额"
            shortLabel="空单持仓额"
          />
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-zinc-500">
            <KV k="资金费率" v={fmtPct(perp.funding_rate)} accent={(perp.funding_rate ?? 0) > 0 ? 'text-rose-300' : 'text-emerald-300'} />
            <KV k="24h 成交额" v={fmtUsd(perp.volume_24h_usd)} />
            {perp.account_lsr != null && <KV k="大户账户多空比" v={perp.account_lsr.toFixed(2)} />}
            <KV k="净持仓方向" v={perp.long_usd >= perp.short_usd ? '偏多' : '偏空'} accent={perp.long_usd >= perp.short_usd ? 'text-emerald-300' : 'text-rose-300'} />
          </div>
        </Section>
      )}

      {/* 一级/二级市场盘口：现货 + 永续订单簿买卖盘（±2% 盘口深度） */}
      {flows.map((f) => (
        <Section key={f.key} icon={f.icon} title={f.title} src={{ k: 'depth', freq: '20s', extra: f.key === 'spot' ? '现货盘口' : '永续盘口' }} sub={`${f.flow.pair} · 中间价 ±${((f.flow.band_pct ?? 0.02) * 100).toFixed(0)}% 有效挂单`}>
          <DualAmount
            longUsd={f.flow.bid_usd}
            shortUsd={f.flow.ask_usd}
            longShare={f.flow.bid_share ?? 0}
            longLabel="买盘(多)挂单"
            shortLabel="卖盘(空)挂单"
          />
          <div className="mt-2 text-[10px] text-zinc-500">
            买卖失衡{' '}
            <span className={accentByBand(f.flow.imbalance, IMBAL_BAND)}>
              {f.flow.imbalance != null ? `${f.flow.imbalance >= 0 ? '+' : ''}${(f.flow.imbalance * 100).toFixed(1)}%` : '—'}
            </span>
            <span className="ml-1">{imbalNote(f.flow.imbalance)}</span>
          </div>
        </Section>
      ))}

      {/* 全网强平多空 24h */}
      {liq && liq.total_usd > 0 && (
        <Section
          icon={<Flame className="w-3.5 h-3.5 text-orange-400" />}
          title="全网强平多空 · 24h"
          src={{ k: 'liq_exchange', freq: '20s' }}
          sub={`总爆仓 ${fmtUsd(liq.total_usd)}`}
        >
          <DualAmount
            longUsd={liq.long_usd}
            shortUsd={liq.short_usd}
            longShare={liq.long_share ?? 0}
            longLabel="多单爆仓额"
            shortLabel="空单爆仓额"
          />
          <div className="mt-2 space-y-0.5">
            {liq.venues.slice(0, 5).map((v) => (
              <div key={v.exchange} className="flex items-center justify-between text-[10px] font-mono">
                <span className="text-zinc-500 w-16 truncate">{v.exchange}</span>
                <span className="text-emerald-400/80">{fmtUsd(v.long_usd)}</span>
                <span className="text-zinc-600">/</span>
                <span className="text-rose-400/80">{fmtUsd(v.short_usd)}</span>
              </div>
            ))}
            <div className="text-[9px] text-zinc-600 pt-0.5">交易所 · 多单爆仓 / 空单爆仓</div>
          </div>
        </Section>
      )}
    </div>
  )
}

function Section({ icon, title, sub, children, src }: { icon: React.ReactNode; title: string; sub: string; children: React.ReactNode; src?: { k: string; freq?: string; extra?: string } }) {
  return (
    <div className="rounded-lg border border-white/10 bg-zinc-900/50 p-3">
      <div className="flex items-center gap-1.5 mb-0.5">
        {icon}
        <span className="text-xs font-semibold text-zinc-200">{title}</span>
      </div>
      <div className="text-[10px] text-zinc-500 mb-2 font-mono">{sub}</div>
      {children}
      {src && <SourceTag k={src.k} freq={src.freq} extra={src.extra} className="mt-2" />}
    </div>
  )
}

// 多单金额(绿) / 空单金额(红) + 占比条
function DualAmount({
  longUsd, shortUsd, longShare, longLabel, shortLabel,
}: {
  longUsd: number; shortUsd: number; longShare: number; longLabel: string; shortLabel: string
}) {
  const lp = Math.max(0, Math.min(100, longShare * 100))
  const sp = 100 - lp
  return (
    <div>
      <div className="flex items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[10px] text-emerald-400/90">
            <TrendingUp className="w-3 h-3" />{longLabel}
          </div>
          <div className="text-sm font-mono font-semibold text-emerald-400">{fmtUsd(longUsd)}</div>
        </div>
        <div className="min-w-0 text-right">
          <div className="flex items-center justify-end gap-1 text-[10px] text-rose-400/90">
            {shortLabel}<TrendingDown className="w-3 h-3" />
          </div>
          <div className="text-sm font-mono font-semibold text-rose-400">{fmtUsd(shortUsd)}</div>
        </div>
      </div>
      <div className="mt-1.5 h-2 rounded-full overflow-hidden bg-zinc-800 flex">
        <div className="bg-emerald-500/70" style={{ width: `${lp}%` }} />
        <div className="bg-rose-500/70" style={{ width: `${sp}%` }} />
      </div>
      <div className="flex justify-between text-[9px] text-zinc-500 mt-0.5 font-mono">
        <span>多 {lp.toFixed(0)}%</span>
        <span>空 {sp.toFixed(0)}%</span>
      </div>
    </div>
  )
}

function KV({ k, v, accent = 'text-zinc-300' }: { k: string; v: string; accent?: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-zinc-500">{k}</span>
      <span className={`font-mono ${accent}`}>{v}</span>
    </div>
  )
}

function imbalNote(v: number | null | undefined): string {
  if (v == null) return ''
  if (v > 0.15) return '· 买盘占优'
  if (v < -0.15) return '· 卖盘占优'
  return '· 多空均衡'
}
