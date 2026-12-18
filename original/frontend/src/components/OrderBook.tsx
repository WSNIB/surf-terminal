import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { api } from '@/lib/api'

type Level = { price: number; amount: number }

export function OrderBook({ pair, markPrice }: { pair: string; markPrice: number | null }) {
  const q = useQuery({
    queryKey: ['depth', pair],
    queryFn: () => fetch(api(`depth?pair=${encodeURIComponent(pair)}&limit=20`)).then((r) => r.json()),
    refetchInterval: 4_000,
  })

  const { asks, bids, maxTotal, spread, spreadPct } = useMemo(() => {
    const rawBids: Level[] = q.data?.bids ?? []
    const rawAsks: Level[] = q.data?.asks ?? []
    const top = 14
    const b = rawBids.slice(0, top)
    const a = rawAsks.slice(0, top).reverse()

    const acc = (arr: Level[]) => {
      let sum = 0
      return arr.map((l) => {
        sum += l.price * l.amount
        return { ...l, total: sum }
      })
    }
    const accBids = acc(b)
    const accAsks = acc([...a].reverse()).reverse()
    const max = Math.max(
      ...accBids.map((l) => l.total),
      ...accAsks.map((l) => l.total),
      1,
    )
    const bestBid = b[0]?.price ?? null
    const bestAsk = rawAsks[0]?.price ?? null
    const sp = bestBid && bestAsk ? bestAsk - bestBid : null
    const spPct = sp && bestAsk ? sp / bestAsk : null
    return { asks: accAsks, bids: accBids, maxTotal: max, spread: sp, spreadPct: spPct }
  }, [q.data])

  const fmtPrice = (v: number) =>
    v >= 1000 ? v.toFixed(1) : v >= 1 ? v.toFixed(4) : v.toFixed(6)
  const fmtUsd = (v: number) =>
    v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0)

  // Track tick direction to colour the centre price ↑/↓
  const prevPriceRef = useRef<number | null>(null)
  const [tick, setTick] = useState<'up' | 'down' | null>(null)
  useEffect(() => {
    if (markPrice == null) return
    const prev = prevPriceRef.current
    if (prev != null && prev !== markPrice) {
      setTick(markPrice > prev ? 'up' : 'down')
    }
    prevPriceRef.current = markPrice
  }, [markPrice])

  const tickColor =
    tick === 'up' ? 'text-emerald-400' : tick === 'down' ? 'text-rose-400' : 'text-zinc-200'
  const TickIcon = tick === 'up' ? ArrowUp : tick === 'down' ? ArrowDown : null

  return (
    <div className="flex flex-col h-full">
      <div className="grid grid-cols-3 text-[10px] text-zinc-500 px-2 py-1.5 border-b border-white/5">
        <div>价格</div>
        <div className="text-right">数量 (USD)</div>
        <div className="text-right">总额 (USD)</div>
      </div>
      <div className="flex-1 overflow-y-auto font-mono text-[11px]">
        {asks.map((l, i) => (
          <Row key={`a${i}`} level={l} max={maxTotal} side="ask" fmtPrice={fmtPrice} fmtUsd={fmtUsd} />
        ))}

        {/* Center: live mark price with tick direction */}
        <div className="grid grid-cols-[1fr_auto] items-center px-2 py-2 bg-zinc-800/60 border-y border-white/10">
          <div className="flex items-center gap-1.5">
            <span className={`font-mono font-bold text-base ${tickColor}`}>
              {markPrice != null ? fmtPrice(markPrice) : '—'}
            </span>
            {TickIcon && <TickIcon className={`w-3.5 h-3.5 ${tickColor}`} />}
            <span className="text-[10px] text-zinc-500">标记</span>
          </div>
          <div className="text-right text-[10px] text-zinc-400 leading-tight">
            <div>
              价差 <span className="font-mono text-zinc-200">{spread != null ? fmtPrice(spread) : '—'}</span>
            </div>
            <div className="text-zinc-500">
              {spreadPct != null ? `${(spreadPct * 100).toFixed(4)}%` : '—'}
            </div>
          </div>
        </div>

        {bids.map((l, i) => (
          <Row key={`b${i}`} level={l} max={maxTotal} side="bid" fmtPrice={fmtPrice} fmtUsd={fmtUsd} />
        ))}
      </div>
    </div>
  )
}

function Row({
  level,
  max,
  side,
  fmtPrice,
  fmtUsd,
}: {
  level: { price: number; amount: number; total: number }
  max: number
  side: 'bid' | 'ask'
  fmtPrice: (v: number) => string
  fmtUsd: (v: number) => string
}) {
  const w = Math.min(100, (level.total / max) * 100)
  const usd = level.price * level.amount
  const bar = side === 'bid' ? 'bg-emerald-500/10' : 'bg-rose-500/10'
  const price = side === 'bid' ? 'text-emerald-400' : 'text-rose-400'
  return (
    <div className="relative grid grid-cols-3 px-2 py-[3px] hover:bg-white/5">
      <div className={`absolute right-0 top-0 bottom-0 ${bar}`} style={{ width: `${w}%` }} />
      <div className={`relative z-10 ${price}`}>{fmtPrice(level.price)}</div>
      <div className="relative z-10 text-right text-zinc-200">{fmtUsd(usd)}</div>
      <div className="relative z-10 text-right text-zinc-400">{fmtUsd(level.total)}</div>
    </div>
  )
}
