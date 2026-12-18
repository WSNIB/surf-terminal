import { Card } from '@/components/ui/card'
import { accentByBand, fmtPct, fmtUsd } from '@/lib/format'

export function MarketStrip({
  symbol,
  market,
  sentiment,
  onchain,
}: {
  symbol: string
  market: {
    mark_price: number | null
    funding_rate: number | null
    next_funding: string | null
    funding_interval: string | null
    open_interest_usd: number | null
  }
  sentiment: {
    rsi_1h: number | null
    rsi_4h: number | null
    fear_greed: { value?: number; classification?: string } | null
    long_short_ratio: { long_short_ratio: number | null }[]
    liquidation_24h: { longUsd: number; shortUsd: number; totalUsd: number; scope?: string; scope_label?: string; binance_usd?: number | null }
  }
  onchain: { mvrv: number | null }
}) {
  const lsr = sentiment.long_short_ratio
  const lastLsr = lsr?.[lsr.length - 1]?.long_short_ratio ?? null
  const longShare = lastLsr ? lastLsr / (lastLsr + 1) : null
  const fg = sentiment.fear_greed
  const liq = sentiment.liquidation_24h
  const longLiqShare = liq.totalUsd > 0 ? liq.longUsd / liq.totalUsd : null

  const nextFundingLabel = market.next_funding
    ? new Date(market.next_funding).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '—'

  const worseRsi =
    sentiment.rsi_1h != null && sentiment.rsi_4h != null
      ? (sentiment.rsi_1h < 50 ? Math.min : Math.max)(sentiment.rsi_1h, sentiment.rsi_4h)
      : sentiment.rsi_1h ?? sentiment.rsi_4h

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
      <Cell
        label={`${symbol} 标记价`}
        value={
          market.mark_price != null
            ? `$${market.mark_price.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
            : '—'
        }
        accent="text-white"
      />
      <Cell
        label={`资金费 (${market.funding_interval ?? '8h'})`}
        value={fmtPct(market.funding_rate)}
        sub={`下次 ${nextFundingLabel}`}
        accent={accentByBand(market.funding_rate, { hi: 0.0003, lo: -0.0001, invert: false })}
      />
      <Cell label="未平仓 OI（主所单所）" value={fmtUsd(market.open_interest_usd)} />
      <Cell
        label="多空比 (Binance)"
        value={lastLsr != null ? lastLsr.toFixed(2) : '—'}
        sub={
          longShare != null
            ? `多 ${(longShare * 100).toFixed(0)}% / 空 ${((1 - longShare) * 100).toFixed(0)}%`
            : '—'
        }
        accent={accentByBand(lastLsr, { hi: 2.3, lo: 0.9 })}
      />
      <Cell
        label="RSI 1h / 4h"
        value={`${sentiment.rsi_1h?.toFixed(0) ?? '—'} / ${sentiment.rsi_4h?.toFixed(0) ?? '—'}`}
        accent={accentByBand(worseRsi, { hi: 70, lo: 30, invert: false })}
      />
      <Cell
        label="恐惧贪婪"
        value={fg?.value != null ? String(fg.value) : '—'}
        sub={fg?.classification ?? '—'}
        accent={accentByBand(fg?.value, { hi: 75, lo: 25, invert: false })}
      />
      <Cell
        label={`24h 爆仓 · ${liq.scope_label ?? '口径未知'}`}
        value={fmtUsd(liq.totalUsd)}
        sub={
          (longLiqShare != null
            ? `多 ${(longLiqShare * 100).toFixed(0)}% / 空 ${((1 - longLiqShare) * 100).toFixed(0)}%`
            : '—') + (liq.scope === 'all' && liq.binance_usd ? ` · 其中 Binance ${fmtUsd(liq.binance_usd)}` : '')
        }
      />
      <Cell
        label="链上 MVRV"
        value={onchain.mvrv != null ? onchain.mvrv.toFixed(2) : '仅 BTC/ETH'}
        sub={
          onchain.mvrv != null
            ? onchain.mvrv < 1
              ? '低估区'
              : onchain.mvrv > 3
              ? '过热区'
              : '中性'
            : ''
        }
        accent={
          onchain.mvrv != null
            ? accentByBand(onchain.mvrv, { hi: 3, lo: 1 })
            : 'text-zinc-500'
        }
      />
    </div>
  )
}

function Cell({
  label,
  value,
  sub,
  accent = 'text-white',
}: {
  label: string
  value: string
  sub?: string
  accent?: string
}) {
  return (
    <Card className="p-2.5 bg-zinc-900/60 border-white/10">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`text-base font-mono font-semibold ${accent}`}>{value}</div>
      {sub && <div className="text-[10px] text-zinc-500 mt-0.5">{sub}</div>}
    </Card>
  )
}
