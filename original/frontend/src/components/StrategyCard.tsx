import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Shield, Target, Flame, TrendingUp, TrendingDown, Pause, Copy, Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { fmtPrice } from '@/lib/format'
import type { Profile } from '@/lib/types'

const ICONS = { shield: Shield, target: Target, flame: Flame } as const

export function StrategyCard({
  profile,
  selected,
  onSelect,
  symbol,
}: {
  profile: Profile
  selected: boolean
  onSelect: () => void
  symbol: string
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])
  const Icon = ICONS[profile.icon] ?? Shield

  const dirColor =
    profile.action === 'open_long'
      ? 'text-emerald-400'
      : profile.action === 'open_short'
      ? 'text-rose-400'
      : 'text-amber-400'

  const dirBg =
    profile.action === 'open_long'
      ? 'bg-emerald-500/10 border-emerald-500/40'
      : profile.action === 'open_short'
      ? 'bg-rose-500/10 border-rose-500/40'
      : 'bg-amber-500/10 border-amber-500/40'

  const DirIcon =
    profile.action === 'open_long' ? TrendingUp : profile.action === 'open_short' ? TrendingDown : Pause

  const actionLabel =
    profile.action === 'open_long' ? '开多 LONG' : profile.action === 'open_short' ? '开空 SHORT' : '观望 WAIT'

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

  const rows: [string, number | null, string?][] = [
    ['入场', profile.entry],
    ['限价单', profile.limit_order, 'text-pink-300'],
    ['止损 SL', profile.stop_loss, 'text-rose-400'],
    ['止盈 TP1', profile.take_profit_1, 'text-emerald-400'],
    ['止盈 TP2', profile.take_profit_2, 'text-emerald-400'],
  ]

  return (
    <Card
      onClick={onSelect}
      className={`cursor-pointer transition-all border ${
        selected ? 'border-pink-500/60 ring-2 ring-pink-500/20' : 'border-white/10'
      } bg-zinc-900/60 backdrop-blur p-4 flex flex-col gap-3 hover:border-white/20`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-md bg-white/5">
            <Icon className="w-4 h-4" />
          </div>
          <div>
            <div className="text-sm font-semibold">{profile.name}</div>
            <div className="text-[11px] text-zinc-400 max-w-[180px] leading-tight">{profile.desc}</div>
          </div>
        </div>
        <Badge variant="outline" className="text-[10px] font-mono">
          {profile.leverage}
        </Badge>
      </div>

      <div className={`flex items-center justify-between rounded-md border px-3 py-2 ${dirBg}`}>
        <div className={`flex items-center gap-2 font-bold text-sm ${dirColor}`}>
          <DirIcon className="w-4 h-4" />
          {actionLabel}
        </div>
        <div className="text-[10px] text-zinc-400">
          强度 <span className="font-mono text-white">{profile.score}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] font-mono">
        {rows.map(([label, val, cls]) => (
          <Row key={label} label={label} value={fmtPrice(val)} accent={cls} />
        ))}
        <div className="text-zinc-500">建议仓位</div>
        <div className="text-right">{profile.sizePct}%</div>
      </div>

      <div className="border-t border-white/5 pt-2">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">触发依据</div>
        <ul className="text-[11px] text-zinc-300 space-y-1 max-h-24 overflow-auto">
          {profile.reasons.length === 0 ? (
            <li className="text-zinc-500">指标无明确共振</li>
          ) : (
            profile.reasons.map((r, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="text-zinc-600">›</span>
                <span>{r}</span>
              </li>
            ))
          )}
        </ul>
      </div>

      <Button
        size="sm"
        variant="outline"
        onClick={(e) => {
          e.stopPropagation()
          copyPlan()
        }}
        disabled={profile.action === 'wait'}
        className="h-7 text-[11px] gap-1.5"
      >
        {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
        {copied ? '已复制订单' : '复制订单计划'}
      </Button>
    </Card>
  )
}

function Row({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <>
      <div className="text-zinc-500">{label}</div>
      <div className={`text-right ${accent ?? ''}`}>{value}</div>
    </>
  )
}
