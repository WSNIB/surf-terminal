import { Shield, Target, Flame, TrendingUp, TrendingDown, Copy, Check, Activity, Gauge, Layers } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useStockOi } from './StockOIPanel'
import { SOURCES, reasonSource } from './SourceTag'
import { useDataLayers, DataHintList } from './DataLayersPanel'
import { LiqDistanceCard, LiqPlayBox } from './LiqDistanceCard'
import { api } from '@/lib/api'
import { fmtPrice } from '@/lib/format'
import type { Profile, PricePlan, Analysis, Directions, WinRateMeta } from '@/lib/types'

const ICONS = { shield: Shield, target: Target, flame: Flame } as const
const KEYS = ['conservative', 'balanced', 'aggressive'] as const

export function StrategyPanel({
  symbol,
  kind = 'perp',
  contextTicker,
  profiles,
  selected,
  onSelect,
  overallDirection,
  overallScore,
  confidence,
  winRate,
  analysis,
  directions,
  winRateMeta,
  dataSourceLabel,
}: {
  symbol: string
  kind?: 'perp' | 'xstock' | 'stock'
  contextTicker?: string
  profiles: Record<string, Profile>
  selected: string
  onSelect: (k: string) => void
  overallDirection: 'long' | 'short' | 'neutral'
  overallScore: number
  confidence?: number
  winRate?: number
  analysis?: Analysis | null
  directions?: Directions | null
  winRateMeta?: WinRateMeta | null
  dataSourceLabel?: string | null
}) {
  const active = profiles[selected]

  return (
    <div className="flex flex-col h-full text-sm">
      <div className="px-3 py-2.5 border-b border-white/5 bg-zinc-900/50">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">AI 综合评分方向{directions ? '（仅评分，不是执行建议）' : ''}</div>
        {dataSourceLabel && <div className="text-[10px] text-zinc-600 mb-1">数据：{dataSourceLabel}；在 OKX 下单时价格、资金费会有小幅差异</div>}
        <div className="flex items-center justify-between">
          <div
            className={`text-base font-bold ${
              overallDirection === 'long'
                ? 'text-emerald-400'
                : overallDirection === 'short'
                ? 'text-rose-400'
                : 'text-amber-400'
            }`}
          >
            {overallDirection === 'long' ? '↑ 偏多 LONG' : overallDirection === 'short' ? '↓ 偏空 SHORT' : '· 震荡'}
          </div>
          <div className="text-xs text-zinc-500 font-mono">评分 {Math.round(overallScore)}</div>
        </div>
        <div className="mt-1.5 h-1.5 rounded-full bg-zinc-800 overflow-hidden relative">
          <div className="absolute inset-y-0 left-1/2 w-px bg-white/20" />
          <div
            className={`absolute inset-y-0 transition-all ${
              overallScore >= 0 ? 'bg-emerald-500/70' : 'bg-rose-500/70'
            }`}
            style={{
              left: overallScore >= 0 ? '50%' : `${50 + overallScore / 2}%`,
              width: `${Math.abs(overallScore) / 2}%`,
            }}
          />
        </div>

        {directions && (
          <div className="mt-2 grid grid-cols-3 gap-1 text-[10px]">
            {([
              ['趋势方向', directions.trend],
              ['清算磁吸（模型）', directions.liq_magnet],
              ['执行', directions.execution],
            ] as const).map(([k, d]) => (
              <div key={k} className="rounded bg-white/[0.03] px-1.5 py-1" title={d.basis + (d.reason ? `\n${d.reason}` : '')}>
                <div className="text-zinc-500">{k}</div>
                <div
                  className={`font-semibold ${
                    d.dir === 'up' || d.dir === 'long' ? 'text-emerald-400' : d.dir === 'down' || d.dir === 'short' ? 'text-rose-400' : 'text-amber-300'
                  }`}
                >
                  {d.text}
                </div>
              </div>
            ))}
            {directions.note && <div className="col-span-3 text-zinc-500 leading-snug">{directions.note}</div>}
          </div>
        )}

        {/* Confidence + win-rate + trend strip */}
        {(confidence != null || analysis?.trend) && (
          <div className="mt-2.5 space-y-2">
            {confidence != null && (
              <div>
                <div className="flex items-center justify-between text-[10px] mb-1">
                  <span className="flex items-center gap-1 text-zinc-400">
                    <Gauge className="w-3 h-3" /> 信号置信度
                  </span>
                  <span className="font-mono text-zinc-300">
                    {confidence}
                    {winRate != null && (
                      <span className="text-zinc-500" title={winRateMeta ? `${winRateMeta.formula}\n${winRateMeta.note}` : undefined}>
                        {' '}· 模型评分换算≈{(winRate * 100).toFixed(0)}%{winRateMeta && !winRateMeta.backtested ? '（未回测）' : ''}
                      </span>
                    )}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      confidence >= 60 ? 'bg-emerald-500' : confidence >= 35 ? 'bg-amber-500' : 'bg-zinc-500'
                    }`}
                    style={{ width: `${confidence}%` }}
                  />
                </div>
              </div>
            )}
            {analysis && (
              <div className="flex flex-wrap gap-1.5">
                {analysis.trend && Math.abs(analysis.trend.strength) > 0.05 && (
                  <Chip
                    icon={<Activity className="w-2.5 h-2.5" />}
                    label={analysis.trend.label}
                    tone={analysis.trend.strength > 0.25 ? 'green' : analysis.trend.strength < -0.25 ? 'red' : 'zinc'}
                  />
                )}
                {analysis.atr_pct != null && (
                  <Chip label={`ATR ${(analysis.atr_pct * 100).toFixed(2)}%`} tone="zinc" />
                )}
                {analysis.order_book && Math.abs(analysis.order_book.imbalance) > 0.15 && (
                  <Chip
                    label={`盘口快照${analysis.order_book.as_of ? ` ${new Date(analysis.order_book.as_of).toLocaleTimeString('zh-CN', { hour12: false })}` : ''} ${analysis.order_book.imbalance > 0 ? '买' : '卖'}盘 ${(Math.abs(analysis.order_book.imbalance) * 100).toFixed(0)}% · 辅助`}
                    title={analysis.order_book.note}
                    tone={analysis.order_book.imbalance > 0 ? 'green' : 'red'}
                  />
                )}
                {analysis.volume_4h && analysis.volume_4h.ratio > 1.3 && (
                  <Chip label={`放量 ${analysis.volume_4h.ratio.toFixed(1)}x`} tone="amber" />
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <FiveLayerContext ticker={contextTicker ?? symbol} kind={kind} />
      {kind === 'perp' && <LiqDistanceCard ld={analysis?.liq_distance} symbol={symbol} />}
      <DataLayerHints symbol={symbol} />

      <div className="grid grid-cols-3 border-b border-white/5">
        {KEYS.map((k) => {
          const p = profiles[k]
          if (!p) return <div key={k} />
          const Icon = ICONS[p.icon] ?? Shield
          const isActive = k === selected
          const fired = p.action !== 'wait'
          const biasColor =
            p.bias_direction === 'long' ? 'text-emerald-400' : 'text-rose-400'
          return (
            <button
              key={k}
              onClick={() => onSelect(k)}
              className={`px-2 py-2 text-xs flex flex-col items-center gap-1 border-b-2 transition ${
                isActive ? 'border-pink-500 bg-pink-500/5' : 'border-transparent hover:bg-white/5'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${fired ? biasColor : 'text-zinc-500'}`} />
              <span className="font-semibold text-[11px]">{p.name}</span>
              <span className="text-[9px] text-zinc-500 font-mono">{p.leverage}</span>
            </button>
          )
        })}
      </div>

      {active && <ProfileDetail symbol={symbol} kind={kind} profile={active} />}
    </div>
  )
}

// 「五层分析」的同一份上下文的紧凑版：AI 指导与五层标签页共用一次请求与口径，
// 避免同一个标的在两个面板里各说各话。
// 10 层数据总线给出的提示（每条带来源命令），与「数据源」页签共用缓存
function DataLayerHints({ symbol }: { symbol: string }) {
  const q = useDataLayers(symbol)
  const [open, setOpen] = useState(false)
  const hints = q.data?.hints ?? []
  if (!hints.length) return null
  const ok = q.data?.layers.filter((l) => l.status === 'ok').length ?? 0
  const all = q.data?.layers.filter((l) => l.status !== 'n/a').length ?? 0
  const shown = open ? hints : hints.slice(0, 4)
  return (
    <div className="px-3 py-2 border-b border-white/5">
      <div className="flex items-center gap-1.5 mb-1">
        <span className="text-[10px] uppercase tracking-wider text-zinc-500">数据层提示</span>
        <span className="text-[10px] text-emerald-400/80">{ok}/{all} 层在线</span>
        {hints.length > 4 && (
          <button onClick={() => setOpen((v) => !v)} className="ml-auto text-[10px] text-zinc-500 hover:text-zinc-200">
            {open ? '收起' : `展开全部 ${hints.length} 条`}
          </button>
        )}
      </div>
      <DataHintList hints={shown} compact />
    </div>
  )
}

function FiveLayerContext({ ticker, kind }: { ticker: string; kind: 'perp' | 'xstock' | 'stock' }) {
  const key = (ticker || '').toUpperCase()
  const qk = kind === 'perp' ? 'perp' : kind
  const q = useQuery<any>({
    queryKey: ['equity-layers', key, qk],
    queryFn: () => fetch(api(`equity-layers?symbol=${encodeURIComponent(key)}&kind=${qk}`)).then((r) => r.json()),
    staleTime: 10 * 60_000,
    retry: 1,
    enabled: !!key,
  })
  const oiQ = useStockOi(kind === 'perp' ? '' : key)
  const oi = oiQ.data
  const d = q.data
  if (!key || !d?.available) return null
  const cycle = d.layers?.cycle
  const debt = d.layers?.debt_cycle
  const corr = d.layers?.correlation
  const top = corr?.items?.[0]
  const news = d.layers?.news?.items?.[0]
  const tone = (t?: string) => (t === 'bull' ? 'text-emerald-300' : t === 'bear' ? 'text-rose-300' : 'text-zinc-300')
  return (
    <div className="border-b border-white/5 px-3 py-2 space-y-1 bg-white/[0.015]">
      <div className="flex items-center gap-1.5">
        <Layers className="w-3 h-3 text-violet-300" />
        <span className="text-[10px] uppercase tracking-wider text-zinc-500">五层上下文</span>
        <span className="ml-auto text-[9px] text-zinc-600">与「五层分析」同源</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {cycle?.phase && (
          <span className={`text-[9px] px-1.5 py-0.5 rounded border border-white/10 bg-white/[0.03] ${tone(cycle.tone)}`}>
            周期·{cycle.phase}
          </span>
        )}
        {debt?.phase && (
          <span className={`text-[9px] px-1.5 py-0.5 rounded border border-white/10 bg-white/[0.03] ${tone(debt.tone)}`}>
            {debt.is_crypto ? '收割' : '化债'}·{debt.phase}
          </span>
        )}
        {oi?.available && oi.headline && (
          <span
            title={oi.headline.text}
            className={`text-[9px] px-1.5 py-0.5 rounded border ${
              oi.headline.active && oi.headline.tone === 'bull'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : oi.headline.tone === 'warn'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400'
            }`}
          >
            OI·{oi.headline.active ? oi.headline.title : `${oi.quadrant?.label ?? '未触发'}`}
          </span>
        )}
        {top && top.symbol && typeof top.corr === 'number' && (
          <span className="text-[9px] px-1.5 py-0.5 rounded border border-white/10 bg-white/[0.03] text-zinc-400">
            关联 {top.symbol} r={top.corr.toFixed(2)}
          </span>
        )}
      </div>
      {news?.title && (
        <div className="text-[10px] leading-snug text-zinc-500 truncate" title={news.title}>
          <span className="text-zinc-600">消息·</span>
          {news.title}
        </div>
      )}
    </div>
  )
}

function ProfileDetail({ symbol, kind, profile }: { symbol: string; kind: 'perp' | 'xstock' | 'stock'; profile: Profile }) {
  const isPerp = kind === 'perp'
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])

  // 4 visual states: fired-long, fired-short, weak-long (bias long but below threshold), weak-short
  const isLong = profile.bias_direction === 'long'
  const fired = profile.action !== 'wait'

  const actionLabel = fired
    ? (isLong ? '开多 LONG' : '开空 SHORT')
    : (isLong ? '弱多 · 观察' : '弱空 · 观察')

  const DirIcon = isLong ? TrendingUp : TrendingDown

  const btnBg = fired
    ? (isLong
        ? 'bg-emerald-500 hover:bg-emerald-400 text-black'
        : 'bg-rose-500 hover:bg-rose-400 text-white')
    : (isLong
        ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30'
        : 'bg-rose-500/20 border border-rose-500/40 text-rose-300 hover:bg-rose-500/30')

  const priceAccent = isLong ? 'text-emerald-400' : 'text-rose-400'
  const limitAccent = isLong ? 'text-emerald-300' : 'text-rose-300'

  function copyPlan() {
    const lines = [
      `${symbol} · ${profile.name} · ${actionLabel}`,
      `杠杆: ${profile.leverage}  仓位: ${profile.sizePct}%`,
      profile.entry ? `市价: ${fmtPrice(profile.entry)}` : '',
      profile.limit_order ? `限价单: ${fmtPrice(profile.limit_order)}` : '',
      profile.stop_loss ? `止损: ${fmtPrice(profile.stop_loss)}` : '',
      profile.take_profit_1 ? `TP1: ${fmtPrice(profile.take_profit_1)}` : '',
      profile.take_profit_2 ? `TP2: ${fmtPrice(profile.take_profit_2)}` : '',
      `理由: ${profile.reasons.join('; ')}`,
    ].filter(Boolean).join('\n')
    navigator.clipboard?.writeText(lines).then(() => {
      setCopied(true)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
      <div className="text-[11px] text-zinc-400 leading-snug">{profile.desc}</div>

      <button
        onClick={copyPlan}
        className={`w-full py-2.5 rounded-md font-bold text-sm flex items-center justify-center gap-2 transition ${btnBg}`}
      >
        <DirIcon className="w-4 h-4" />
        {actionLabel}
      </button>

      {!fired && (
        <div className="text-[10px] text-amber-400 -mt-1 leading-tight">
          {profile.liq_blocked
            ? `⚠ 评分已达 ${profile.name} 阈值，但${profile.wait_reason ?? '清算带位置不理想'}；下方价位仅作参考。`
            : `⚠ 信号强度未达 ${profile.name} 阈值 (${Math.abs(profile.threshold)})，下方价位仅作为方向参考；想入场请等评分突破或切换更激进档位。`}
        </div>
      )}

      {isPerp && profile.price_plan?.liq_context?.play && (
        <LiqPlayBox
          play={profile.price_plan.liq_context.play}
          isLong={isLong}
          levCap={profile.price_plan.liq_context.suggested_lev}
          lev={profile.price_plan.sizing?.leverage}
        />
      )}

      {/* Profitability summary */}
      {(profile.expected_value_r != null || profile.confidence != null) && (
        <div className="grid grid-cols-3 gap-1.5">
          <Stat
            label="置信度"
            value={profile.confidence != null ? `${profile.confidence}` : '—'}
            tone={profile.confidence != null && profile.confidence >= 60 ? 'green' : profile.confidence != null && profile.confidence >= 35 ? 'amber' : 'zinc'}
          />
          <Stat
            label="模型胜率≈（未回测）"
            value={profile.win_rate != null ? `${(profile.win_rate * 100).toFixed(0)}%` : '—'}
            tone="zinc"
          />
          <Stat
            label="期望值"
            value={profile.expected_value_r != null ? `${profile.expected_value_r >= 0 ? '+' : ''}${profile.expected_value_r.toFixed(2)}R` : '—'}
            tone={profile.expected_value_r != null && profile.expected_value_r > 0 ? 'green' : 'red'}
          />
          <div className="col-span-3 text-[9.5px] text-zinc-600 leading-snug">
            胜率 = 42% + 置信度 × 0.22，是模型评分的换算值，没有历史回测样本，不代表真实胜率；期望值同样基于这个换算值。
          </div>
        </div>
      )}

      <div className="space-y-2">
        <FieldRow label={isPerp ? '建议杠杆' : '策略杠杆'} value={profile.leverage} />
        <FieldRow label="建议仓位" value={`${profile.sizePct}%`} />
        <Divider />
        <FieldRow label={isLong ? '市价开多' : '市价开空'} value={fmtPrice(profile.entry)} mono accent={priceAccent} />
        <FieldRow label="限价挂单" value={fmtPrice(profile.limit_order)} mono accent={limitAccent} />
        <Divider />
        <FieldRow label="止损 SL" value={fmtPrice(profile.stop_loss)} mono accent="text-rose-400" />
        <FieldRow label="止盈 TP1" value={fmtPrice(profile.take_profit_1)} mono accent="text-emerald-400" />
        <FieldRow label="止盈 TP2" value={fmtPrice(profile.take_profit_2)} mono accent="text-emerald-400" />
      </div>

      {profile.price_plan && <SuggestedPriceZone plan={profile.price_plan} fired={fired} kind={kind} />}

      <button
        onClick={copyPlan}
        className="w-full flex items-center justify-center gap-1.5 text-[11px] text-zinc-400 hover:text-white py-1.5 rounded border border-white/10 hover:border-white/20"
      >
        {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
        {copied ? '已复制订单' : '复制订单计划'}
      </button>

      <div className="border-t border-white/5 pt-2.5">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">触发依据</div>
        <ul className="text-[11px] text-zinc-300 space-y-1">
          {profile.reasons.length === 0 ? (
            <li className="text-zinc-500">指标无明确共振 — 等待信号</li>
          ) : (
            profile.reasons.map((r, i) => {
              const src = reasonSource(r, kind)
              const meta = src ? SOURCES[src] : null
              return (
                <li key={i} className="flex gap-1.5">
                  <span className="text-zinc-600">›</span>
                  <span>
                    {r}
                    {meta && (
                      <span className="ml-1 text-[9px] font-mono text-zinc-600" title={`${meta.layer} · ${meta.purpose}\n命令：${meta.cmd}`}>
                        〔{meta.cmd.split(' / ')[0]}{meta.cmd.includes(' / ') ? ' 等' : ''}〕
                      </span>
                    )}
                  </span>
                </li>
              )
            })
          )}
        </ul>
      </div>
    </div>
  )
}

function FieldRow({
  label,
  value,
  mono = false,
  accent = 'text-zinc-200',
}: {
  label: string
  value: string
  mono?: boolean
  accent?: string
}) {
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="text-zinc-500">{label}</span>
      <span className={`${mono ? 'font-mono' : ''} ${accent}`}>{value}</span>
    </div>
  )
}

function Chip({ label, tone, icon, title }: { label: string; tone: 'green' | 'red' | 'amber' | 'zinc'; icon?: React.ReactNode; title?: string }) {
  const tones = {
    green: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    red: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    amber: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    zinc: 'bg-zinc-700/40 text-zinc-300 border-white/10',
  } as const
  return (
    <span title={title} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-medium ${tones[tone]}`}>
      {icon}
      {label}
    </span>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone: 'green' | 'red' | 'amber' | 'zinc' }) {
  const tones = {
    green: 'text-emerald-400',
    red: 'text-rose-400',
    amber: 'text-amber-400',
    zinc: 'text-zinc-200',
  } as const
  return (
    <div className="rounded-md bg-zinc-800/50 border border-white/5 px-2 py-1.5 text-center">
      <div className="text-[9px] text-zinc-500 mb-0.5">{label}</div>
      <div className={`text-sm font-bold font-mono ${tones[tone]}`}>{value}</div>
    </div>
  )
}

function Divider() {
  return <div className="border-t border-white/5" />
}

function SuggestedPriceZone({ plan, fired, kind = 'perp' }: { plan: PricePlan; fired: boolean; kind?: 'perp' | 'xstock' | 'stock' }) {
  const isPerp = kind === 'perp'
  const isLong = plan.bias === 'long'
  const dirSign = isLong ? 1 : -1
  const mark = plan.key_levels.mark
  // Percent display always relative to mark, sign = profitable direction
  const pctOff = (px: number) => ((px - mark) / mark) * dirSign * 100
  const accent = isLong ? 'text-emerald-300' : 'text-rose-300'
  const opacity = fired ? '' : 'opacity-80'

  return (
    <div className={`border-t border-white/10 pt-3 space-y-3 ${opacity}`}>
      <div className="flex items-center justify-between">
        <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-semibold">
          📊 建议价格区 · {isLong ? '做多' : '做空'}
        </div>
        <div className="flex items-center gap-1.5">
          {plan.stop_mode && (
            <span className="text-[9px] px-1 py-0.5 rounded bg-zinc-700/50 text-zinc-400 border border-white/10">
              {plan.stop_mode === 'atr' ? 'ATR 自适应止损' : '固定止损'}
            </span>
          )}
          {plan.rr_ratio != null && (
            <div className="text-[10px] font-mono text-zinc-400">
              R:R <span className={plan.rr_ratio >= 2 ? 'text-emerald-400 font-bold' : 'text-amber-400'}>
                1:{plan.rr_ratio.toFixed(2)}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Multi-tier entry zone */}
      <div>
        <div className="text-[10px] text-zinc-500 mb-1">▸ 分批入场 (DCA)</div>
        <div className="space-y-1">
          {plan.entry_zone.map((e) => (
            <div key={e.label} className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-400">{e.label}</span>
              <div className="flex items-center gap-2 font-mono">
                <span className="text-zinc-500 text-[10px]">{(e.weight * 100).toFixed(0)}%</span>
                <span className={accent}>{fmtPrice(e.price)}</span>
                <span className="text-zinc-600 text-[10px] w-12 text-right">
                  -{(e.off_pct * 100).toFixed(2)}%
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* TP rungs */}
      <div>
        <div className="text-[10px] text-zinc-500 mb-1">▸ 分批止盈 ({isLong ? '多头' : '空头'})</div>
        <div className="space-y-1">
          {plan.tp_levels.map((t) => (
            <div key={t.label} className="flex items-center justify-between text-[11px]">
              <span className="text-emerald-400 font-semibold">{t.label}</span>
              <div className="flex items-center gap-2 font-mono">
                <span className="text-emerald-300">{fmtPrice(t.price)}</span>
                <span className="text-zinc-500 text-[10px] w-12 text-right">
                  +{pctOff(t.price).toFixed(2)}%
                </span>
                <span className="text-zinc-500 text-[10px] w-14 text-right">
                  +${t.gain_usd.toFixed(0)}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* SL */}
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-rose-400 font-semibold">止损 SL</span>
        <div className="flex items-center gap-2 font-mono">
          <span className="text-rose-300">{fmtPrice(plan.sl.price)}</span>
          <span className="text-zinc-500 text-[10px] w-12 text-right">
            -{(plan.sl.pct * 100).toFixed(2)}%
          </span>
          <span className="text-rose-400 text-[10px] w-14 text-right">
            -${plan.sl.loss_usd.toFixed(0)}
          </span>
        </div>
      </div>

      {/* 清算点校准 */}
      {plan.liq_context && (
        <div className="rounded-md bg-orange-500/[0.06] border border-orange-500/15 px-2.5 py-2 space-y-1">
          <div className="text-[10px] text-orange-300/90">▸ 清算带校准（未触发清算带模型）</div>
          <div className="text-[10.5px] leading-snug text-zinc-400">
            止损：
            {plan.liq_context.sl_source === 'liq_band' && plan.liq_context.sl_band ? (
              <span className="text-amber-300">
                已下移到 {fmtPrice(plan.liq_context.sl_band.low)}–{fmtPrice(plan.liq_context.sl_band.high)} 清算带之外
              </span>
            ) : (
              <span className="text-zinc-300">按 {plan.liq_context.sl_source === 'atr' ? 'ATR' : '固定比例'} 设置，未与清算带重叠</span>
            )}
          </div>
          {plan.liq_context.tp_band && (
            <div className="text-[10.5px] leading-snug text-zinc-400">
              目标：<span className="text-emerald-300">有一档止盈已对齐 {fmtPrice(plan.liq_context.tp_band.low)}–{fmtPrice(plan.liq_context.tp_band.high)} 清算带前缘</span>
            </div>
          )}
          {plan.liq_context.liq_conflict && (
            <div className="text-[10.5px] leading-snug text-rose-300">
              ⚠ {plan.sizing?.leverage ?? ''}x 强平价 {fmtPrice(plan.liq_context.liq_price_at_lev)} 落在清算带{' '}
              {fmtPrice(plan.liq_context.liq_conflict.low)}–{fmtPrice(plan.liq_context.liq_conflict.high)} 内
              {plan.liq_context.suggested_lev != null && plan.liq_context.suggested_lev < (plan.sizing?.leverage ?? 0)
                ? `，建议杠杆 ≤ ${plan.liq_context.suggested_lev}x`
                : ''}
            </div>
          )}
        </div>
      )}

      {/* Position sizing — risk-budgeted */}
      {plan.sizing ? (
        <div className="rounded-md bg-zinc-800/40 border border-white/5 px-2.5 py-2 space-y-1">
          <div className="text-[10px] text-zinc-500 mb-0.5">
            ▸ 仓位 (本金 ${plan.sizing.account_usd.toLocaleString()}){isPerp ? '' : ' · 现货资金管理口径'}
          </div>
          <div className="flex justify-between text-[11px] font-mono">
            <span className="text-zinc-400">头寸规模</span>
            <span className="text-zinc-200">${Math.round(plan.sizing.position_usd).toLocaleString()}</span>
          </div>
          <div className="flex justify-between text-[11px] font-mono">
            <span className="text-zinc-400">{isPerp ? '所需保证金' : '资金占用'}</span>
            <span className="text-zinc-200">${Math.round(plan.sizing.margin_usd).toLocaleString()} ({plan.sizing.leverage}x)</span>
          </div>
          <div className="flex justify-between text-[11px] font-mono">
            <span className="text-zinc-400">单笔风险</span>
            <span className="text-rose-300">${Math.round(plan.sizing.risk_usd).toLocaleString()} ({(plan.sizing.risk_pct * 100).toFixed(1)}%)</span>
          </div>
        </div>
      ) : (
        <div className="text-[10px] text-zinc-500 leading-snug">
          盈亏基于本金 <span className="text-zinc-300 font-mono">${plan.notional_example_usd}</span>{' '}
          · 头寸 <span className="text-zinc-300 font-mono">${plan.position_size_usd.toLocaleString()}</span>
        </div>
      )}

      {!isPerp && (
        <div className="text-[10px] leading-snug text-zinc-500 rounded border border-white/5 bg-white/[0.02] px-2 py-1.5">
          {kind === 'xstock'
            ? 'xStock 为 24/7 链上现货（Jupiter），没有永续强平；杠杆 / 保证金仅为资金管理口径。'
            : '美股正股为现货，没有永续强平；杠杆 / 保证金仅为资金管理口径。'}
        </div>
      )}

      {/* Reference levels */}
      <div className="border-t border-white/5 pt-2">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">参考关键价位</div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] font-mono">
          {plan.key_levels.ema20 != null && <KeyLevel label="EMA20" px={plan.key_levels.ema20} mark={mark} />}
          {plan.key_levels.ema50 != null && <KeyLevel label="EMA50" px={plan.key_levels.ema50} mark={mark} />}
          {plan.key_levels.prev_close != null && <KeyLevel label="昨收" px={plan.key_levels.prev_close} mark={mark} />}
          <KeyLevel label="日内高" px={plan.key_levels.day_high} mark={mark} />
          <KeyLevel label="日内低" px={plan.key_levels.day_low} mark={mark} />
          <KeyLevel label="标记价" px={plan.key_levels.mark} mark={mark} />
          {plan.key_levels.w52_high != null && <KeyLevel label="52w 高" px={plan.key_levels.w52_high} mark={mark} />}
          {plan.key_levels.w52_low != null && <KeyLevel label="52w 低" px={plan.key_levels.w52_low} mark={mark} />}
        </div>
      </div>
    </div>
  )
}

function KeyLevel({ label, px, mark }: { label: string; px: number | null; mark: number }) {
  if (px == null) {
    return (
      <div className="flex justify-between">
        <span className="text-zinc-500">{label}</span>
        <span className="text-zinc-600">—</span>
      </div>
    )
  }
  const delta = ((px - mark) / mark) * 100
  return (
    <div className="flex justify-between gap-1.5">
      <span className="text-zinc-500">{label}</span>
      <span className="flex items-center gap-1">
        <span className="text-zinc-200">{fmtPrice(px)}</span>
        <span className={delta >= 0 ? 'text-emerald-400/70' : 'text-rose-400/70'}>
          ({delta >= 0 ? '+' : ''}
          {delta.toFixed(2)}%)
        </span>
      </span>
    </div>
  )
}
