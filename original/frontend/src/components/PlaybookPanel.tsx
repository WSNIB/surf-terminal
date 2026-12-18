import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { fmtUsd } from '@/lib/format'
import {
  Crosshair,
  TrendingUp,
  TrendingDown,
  Minus,
  Building2,
  Layers,
  Flame,
  Zap,
} from 'lucide-react'

type Side = 'long' | 'short' | 'neutral'
type Layer = '一级' | '二级' | '一二级联动' | '一二级背离'

type Tactic = {
  key: string
  name: string
  market_layer: Layer
  side: Side
  confidence: number
  evidence: string[]
  logic: string
  playbook: string
}
type EtfSummary = {
  latest_flow_usd: number | null
  cum5_usd: number | null
  price_usd: number | null
  top_fund: { ticker: string; flow_usd: number } | null
  days: { t: number | null; flow_usd: number }[]
} | null
type RecentTrade = {
  order_id: string
  exchange: string
  symbol: string
  price: number
  usd_value: number
  usd_label: string
  side: 'long' | 'short'
  timestamp: number
  tag: string
  layer: string
  note: string
}
type PlaybookData = {
  symbol: string
  available: boolean
  reason?: string
  message?: string
  change_24h?: number | null
  dominant?: { key: string; name: string; side: Side; confidence: number } | null
  market_split?: {
    primary_bias: Side
    secondary_bias: Side
    primary_score: number
    secondary_score: number
  }
  tactics?: Tactic[]
  etf?: EtfSummary
  recent_trades?: RecentTrade[]
}

const sideMeta: Record<Side, { label: string; cls: string; icon: React.JSX.Element }> = {
  long: { label: '偏多', cls: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30', icon: <TrendingUp className="w-3 h-3" /> },
  short: { label: '偏空', cls: 'text-rose-400 bg-rose-500/10 border-rose-500/30', icon: <TrendingDown className="w-3 h-3" /> },
  neutral: { label: '中性', cls: 'text-zinc-400 bg-zinc-500/10 border-zinc-500/30', icon: <Minus className="w-3 h-3" /> },
}

const layerCls: Record<Layer, string> = {
  '一级': 'text-sky-300 bg-sky-500/10 border-sky-500/30',
  '二级': 'text-violet-300 bg-violet-500/10 border-violet-500/30',
  '一二级联动': 'text-amber-300 bg-amber-500/10 border-amber-500/30',
  '一二级背离': 'text-orange-300 bg-orange-500/10 border-orange-500/30',
}

function confColor(c: number) {
  if (c >= 75) return 'bg-emerald-500'
  if (c >= 50) return 'bg-amber-500'
  return 'bg-zinc-500'
}

function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium ${className}`}>
      {children}
    </span>
  )
}

function BiasChip({ title, bias, icon }: { title: string; bias: Side; icon: React.ReactNode }) {
  const m = sideMeta[bias]
  return (
    <div className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
      <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 mb-1">
        {icon}
        <span>{title}</span>
      </div>
      <Badge className={m.cls}>
        {m.icon}
        {m.label}
      </Badge>
    </div>
  )
}

function fmtTime(sec: number) {
  const d = new Date(sec * 1000)
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function PlaybookPanel({ symbol }: { symbol: string }) {
  const { data, isLoading } = useQuery<PlaybookData>({
    queryKey: ['playbook', symbol],
    queryFn: () => fetch(api(`playbook?symbol=${encodeURIComponent(symbol)}`)).then((r) => r.json()),
    refetchInterval: 20_000,
    staleTime: 10_000,
  })

  if (isLoading && !data) {
    return <div className="text-xs text-zinc-500">正在识别主力套路…</div>
  }
  if (!data || data.available === false) {
    return (
      <div className="text-xs text-zinc-500 leading-relaxed max-w-xl">
        {data?.message ?? '暂无主力套路数据。'}
      </div>
    )
  }

  const tactics = data.tactics ?? []
  const split = data.market_split
  const etf = data.etf
  const trades = data.recent_trades ?? []
  const dom = data.dominant

  return (
    <div className="space-y-4">
      {/* 主力判定 + 一级/二级偏向 */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5">
        <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-zinc-500 mb-2">
          <Crosshair className="w-3.5 h-3.5 text-pink-400" />
          主力当前套路
        </div>
        {dom ? (
          <div className="flex items-center flex-wrap gap-2 mb-3">
            <span className="text-base font-semibold text-zinc-100">{dom.name}</span>
            <Badge className={sideMeta[dom.side].cls}>
              {sideMeta[dom.side].icon}
              {sideMeta[dom.side].label}
            </Badge>
            <span className="text-[11px] text-zinc-500">置信度 {Math.round(dom.confidence)}</span>
          </div>
        ) : (
          <div className="text-xs text-zinc-500 mb-3">当前无显著套路信号，盘面均衡。</div>
        )}
        {split && (
          <div className="flex gap-2">
            <BiasChip title="一级市场（现货 + ETF 机构流）" bias={split.primary_bias} icon={<Building2 className="w-3.5 h-3.5 text-sky-400" />} />
            <BiasChip title="二级市场（永续 · 杠杆 · 强平）" bias={split.secondary_bias} icon={<Layers className="w-3.5 h-3.5 text-violet-400" />} />
          </div>
        )}
      </div>

      {/* 机构现货流 (微策略视角) — 仅 BTC/ETH */}
      {etf && (
        <div className="rounded-xl border border-sky-500/20 bg-sky-500/[0.04] p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-sky-300/80 mb-2">
            <Building2 className="w-3.5 h-3.5" />
            一级市场 · 现货 ETF 机构流（微策略式囤币视角）
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
            <div>
              <div className="text-[10px] text-zinc-500">单日净流入</div>
              <div className={`font-semibold ${(etf.latest_flow_usd ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {fmtUsd(etf.latest_flow_usd)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-zinc-500">近 5 日累计</div>
              <div className={`font-semibold ${(etf.cum5_usd ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {fmtUsd(etf.cum5_usd)}
              </div>
            </div>
            {etf.top_fund && (
              <div>
                <div className="text-[10px] text-zinc-500">主力买盘</div>
                <div className="font-semibold text-zinc-200">
                  {etf.top_fund.ticker} <span className="text-emerald-400">{fmtUsd(etf.top_fund.flow_usd)}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 套路卡片 */}
      {tactics.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {tactics.map((t) => (
            <div key={t.key} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center flex-wrap gap-1.5">
                  <span className="text-sm font-semibold text-zinc-100">{t.name}</span>
                  <Badge className={layerCls[t.market_layer]}>{t.market_layer}</Badge>
                  <Badge className={sideMeta[t.side].cls}>
                    {sideMeta[t.side].icon}
                    {sideMeta[t.side].label}
                  </Badge>
                </div>
              </div>
              {/* 置信度条 */}
              <div>
                <div className="flex items-center justify-between text-[10px] text-zinc-500 mb-1">
                  <span>置信度</span>
                  <span>{Math.round(t.confidence)}</span>
                </div>
                <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div className={`h-full ${confColor(t.confidence)}`} style={{ width: `${Math.min(100, Math.max(4, t.confidence))}%` }} />
                </div>
              </div>
              {/* 证据 */}
              {t.evidence?.length > 0 && (
                <ul className="space-y-1">
                  {t.evidence.map((e, i) => (
                    <li key={i} className="flex items-start gap-1.5 text-[11px] text-zinc-400">
                      <span className="mt-1 w-1 h-1 rounded-full bg-zinc-600 shrink-0" />
                      <span>{e}</span>
                    </li>
                  ))}
                </ul>
              )}
              {/* 逻辑 */}
              <div className="text-[11px] leading-relaxed text-zinc-400 border-l-2 border-zinc-700 pl-2">
                <span className="text-zinc-500">背后逻辑：</span>
                {t.logic}
              </div>
              {/* 操作建议 */}
              <div className="text-[11px] leading-relaxed text-amber-200/80 bg-amber-500/[0.05] rounded px-2 py-1.5">
                <span className="text-amber-400/80">应对：</span>
                {t.playbook}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-zinc-500">当前盘面均衡，未识别出显著套路。</div>
      )}

      {/* 每笔交易 · 大额强平逐笔 */}
      {trades.length > 0 && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-zinc-500 mb-2.5">
            <Flame className="w-3.5 h-3.5 text-orange-400" />
            每笔交易 · 大额强平逐笔解读（二级市场）
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-zinc-500 text-left border-b border-zinc-800">
                  <th className="pb-1.5 pr-2 font-normal">时间</th>
                  <th className="pb-1.5 pr-2 font-normal">交易所</th>
                  <th className="pb-1.5 pr-2 font-normal">方向</th>
                  <th className="pb-1.5 pr-2 font-normal text-right">金额</th>
                  <th className="pb-1.5 font-normal">套路解读</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((tr) => (
                  <tr key={tr.order_id} className="border-b border-zinc-800/50 last:border-0">
                    <td className="py-1.5 pr-2 text-zinc-500 tabular-nums">{fmtTime(tr.timestamp)}</td>
                    <td className="py-1.5 pr-2 text-zinc-400">{tr.exchange}</td>
                    <td className="py-1.5 pr-2">
                      <span className={tr.side === 'long' ? 'text-rose-400' : 'text-emerald-400'}>
                        {tr.side === 'long' ? '多单强平' : '空单强平'}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-zinc-200">{tr.usd_label}</td>
                    <td className="py-1.5 text-zinc-400">
                      <span className="inline-flex items-center gap-1">
                        <Zap className="w-3 h-3 text-orange-400/70" />
                        <span className="text-orange-300/90">{tr.tag}</span>
                        <span className="text-zinc-600">·</span>
                        {tr.note}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
