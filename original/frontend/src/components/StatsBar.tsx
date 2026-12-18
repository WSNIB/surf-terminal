import { useEffect, useState } from 'react'
import { fmtPct, fmtUsd } from '@/lib/format'
import { SourceTag } from './SourceTag'

export function StatsBar({
  symbol,
  pair,
  market,
  exchange,
}: {
  symbol: string
  pair: string
  exchange?: string
  market: {
    mark_price: number | null
    index_price: number | null
    change_24h: number | null
    volume_24h_usd: number | null
    open_interest_usd: number | null
    funding_rate: number | null
    next_funding: string | null
    high_24h: number | null
    low_24h: number | null
    session?: { open: boolean; label: string } | null
    exchange_name?: string | null
    price_source?: 'jupiter_dex' | 'yahoo' | null
    dex_price?: number | null
    underlying_price?: number | null
    dex_premium_pct?: number | null
    dex_liquidity_usd?: number | null
    dex_volume_24h_usd?: number | null
    dex_holders?: number | null
    dex_change_1h?: number | null
    dex_change_6h?: number | null
  }
}) {
  const change = market.change_24h
  const changeColor = change == null ? 'text-zinc-300' : change >= 0 ? 'text-emerald-400' : 'text-rose-400'
  const fundingColor =
    market.funding_rate == null
      ? 'text-zinc-300'
      : market.funding_rate >= 0
      ? 'text-emerald-400'
      : 'text-rose-400'
  const countdown = useCountdown(market.next_funding)
  const isStock = !!market.session
  const isDex = market.price_source === 'jupiter_dex'
  const premium = market.dex_premium_pct
  const premColor = premium == null ? 'text-zinc-400' : premium > 0 ? 'text-amber-400' : 'text-sky-300'

  // The user said the price wasn't showing — make the mark price unmissable
  return (
    <div className="flex items-stretch gap-6 px-4 py-1.5 flex-wrap">
      <div className="min-w-[160px] flex flex-col justify-center">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500">
          {isDex ? '链上 DEX 实时价' : isStock ? `实时股价 · ${market.exchange_name ?? 'NYSE/NASDAQ'}` : '标记价格'}
        </div>
        <div className={`font-mono font-bold text-xl leading-tight ${changeColor}`}>
          {fmtPriceStr(market.mark_price)}
        </div>
        {isDex && market.underlying_price != null && (
          <div className="text-[10px] text-zinc-500 font-mono mt-0.5">
            底层 {fmtPriceStr(market.underlying_price)}
            {premium != null && (
              <span className={`ml-1.5 ${premColor}`}>
                ({premium >= 0 ? '+' : ''}
                {(premium * 100).toFixed(2)}%)
              </span>
            )}
          </div>
        )}
      </div>
      {!isStock && <Stat label="预言机" value={fmtPriceStr(market.index_price, false)} />}
      <Stat label={`${symbol} 24h涨跌`} value={fmtPct(change, 2)} valueClass={changeColor + ' font-semibold'} />
      <Stat label="24h 成交量" value={fmtUsd(market.volume_24h_usd)} />
      {!isStock && <Stat label={`未平仓 OI（${(exchange ? exchange.replace(/^./, (c) => c.toUpperCase()) : '主所')} 单所）`} value={fmtUsd(market.open_interest_usd)} />}
      {isDex && <Stat label="DEX 流动性" value={fmtUsd(market.dex_liquidity_usd)} />}
      {isDex && market.dex_holders != null && (
        <Stat label="持仓地址" value={market.dex_holders.toLocaleString()} />
      )}
      <Stat
        label="24h 高 / 低"
        value={`${fmtPriceStr(market.high_24h, false)} / ${fmtPriceStr(market.low_24h, false)}`}
      />
      {isStock ? (
        <div className="min-w-[140px] flex flex-col justify-center">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">市场状态</div>
          <div className={`font-mono text-sm ${market.session?.open ? 'text-emerald-400' : 'text-amber-400'}`}>
            <span className="inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle"
                  style={{ background: market.session?.open ? '#34d399' : '#fbbf24' }} />
            {market.session?.label ?? '—'}
          </div>
          {isDex && market.dex_change_1h != null && (
            <div className="text-[10px] text-zinc-500 mt-0.5">
              链上 1h <span className={market.dex_change_1h >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {market.dex_change_1h >= 0 ? '+' : ''}{(market.dex_change_1h * 100).toFixed(2)}%
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="min-w-[140px] flex flex-col justify-center">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">资金费率 / 倒计时</div>
          <div className={`font-mono text-sm ${fundingColor}`}>
            {fmtPct(market.funding_rate, 4)} <span className="text-zinc-400 ml-1">{countdown}</span>
          </div>
        </div>
      )}
      {market.mark_price == null && (
        <div className="text-[11px] text-amber-400 self-center">
          {symbol} 数据暂未拉取到 ({pair})
        </div>
      )}
      <div className="self-center ml-auto hidden xl:block">
        {isDex ? (
          <SourceTag k="equity" freq="15s" extra="Jupiter DEX 实时价" />
        ) : isStock ? (
          <SourceTag k="equity" freq="15s" />
        ) : (
          <SourceTag k="perp" freq="15s" extra="24h 统计 exchange-klines" />
        )}
      </div>
    </div>
  )
}

function fmtPriceStr(v: number | null, withDollar = true): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const dp = v >= 1000 ? 2 : v >= 1 ? 4 : 8
  const s = v.toLocaleString(undefined, { maximumFractionDigits: dp, minimumFractionDigits: v < 1 ? 6 : 2 })
  return withDollar ? `$${s}` : s
}

function Stat({
  label,
  value,
  valueClass = 'text-zinc-100',
}: {
  label: string
  value: string
  valueClass?: string
}) {
  return (
    <div className="min-w-[100px] flex flex-col justify-center">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`font-mono text-sm ${valueClass}`}>{value}</div>
    </div>
  )
}

function useCountdown(iso: string | null): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])
  if (!iso) return ''
  let diff = Math.max(0, new Date(iso).getTime() - now)
  const h = Math.floor(diff / 3600000)
  diff -= h * 3600000
  const m = Math.floor(diff / 60000)
  diff -= m * 60000
  const s = Math.floor(diff / 1000)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
