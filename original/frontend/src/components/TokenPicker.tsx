import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Search } from 'lucide-react'
import { api } from '@/lib/api'

type Token = {
  symbol: string
  name: string
  logo?: string | null
  kind?: 'crypto' | 'xstock' | 'perp' | 'stock'
  underlying?: string
  sector?: string
  asset_class?: string
  open_interest_usd?: number | null
  volume_24h_usd?: number | null
  funding_rate?: number | null
}

function fmtCompactUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(1)}M`
  if (abs >= 1e3) return `$${(n / 1e3).toFixed(0)}K`
  return `$${n.toFixed(0)}`
}

export function TokenPicker({ symbol, onChange }: { symbol: string; onChange: (s: string) => void }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Token[]>([])
  const [loading, setLoading] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  useEffect(() => {
    if (!open) return
    setLoading(true)
    const t = setTimeout(() => {
      fetch(api(`search?q=${encodeURIComponent(q)}`))
        .then((r) => r.json())
        .then((arr) => (Array.isArray(arr) ? setResults(arr) : setResults([])))
        .catch(() => setResults([]))
        .finally(() => setLoading(false))
    }, 200)
    return () => clearTimeout(t)
  }, [q, open])

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50)
  }, [open])

  // Preserve xStock symbol casing (e.g. "SPCXx") — only uppercase plain crypto/perp/stock.
  function pick(s: string, kind?: 'crypto' | 'xstock' | 'perp' | 'stock') {
    onChange(kind === 'xstock' ? s : s.toUpperCase())
    setOpen(false)
    setQ('')
  }

  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && q.trim()) {
      pick(q.trim())
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  const groups = useMemo(() => {
    const perps = results.filter((t) => t.kind === 'perp')
    const stocks = results.filter((t) => t.kind === 'stock')
    const cryptos = results.filter((t) => t.kind === 'crypto' || (t.kind !== 'perp' && t.kind !== 'xstock' && t.kind !== 'stock'))
    const xstocks = results.filter((t) => t.kind === 'xstock')
    return { perps, stocks, cryptos, xstocks }
  }, [results])

  const displayLabel = symbol.endsWith('x') ? symbol : `${symbol}/USD`

  return (
    <div ref={rootRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-white/5 transition"
      >
        <TokenLogo symbol={symbol} />
        <div className="text-left">
          <div className="text-base font-bold leading-tight">{displayLabel}</div>
        </div>
        <ChevronDown className="w-4 h-4 text-zinc-400" />
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 w-[440px] bg-zinc-900 border border-white/10 rounded-md shadow-2xl z-50 overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-white/5">
            <Search className="w-4 h-4 text-zinc-500" />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKey}
              placeholder='搜索合约/代币 (试试 "PEPE"、"AAPL"、"合约"、"stock")'
              className="flex-1 bg-transparent outline-none text-sm placeholder:text-zinc-600"
            />
          </div>
          <div className="max-h-[480px] overflow-y-auto">
            {loading && <div className="px-3 py-3 text-xs text-zinc-500">搜索中…</div>}
            {!loading && results.length === 0 && (
              <div className="px-3 py-3 text-xs text-zinc-500">
                未找到 "{q}" — 按回车强制选择
              </div>
            )}

            {groups.perps.length > 0 && (
              <SectionHeader label={q ? '永续合约 · Binance' : '🔥 热门合约 · OI/Vol 排序'} />
            )}
            {groups.perps.map((t) => (
              <PerpRow key={`p-${t.symbol}`} token={t} active={t.symbol === symbol} onPick={pick} />
            ))}

            {groups.stocks.length > 0 && (
              <SectionHeader label="🏦 美股 / ETF · 实时行情" />
            )}
            {groups.stocks.map((t) => (
              <button
                key={`s-${t.symbol}`}
                onClick={() => pick(t.symbol, 'stock')}
                className={`w-full px-3 py-2 flex items-center gap-2 hover:bg-white/5 text-left ${
                  t.symbol === symbol ? 'bg-pink-500/10' : ''
                }`}
              >
                <StockLogo symbol={t.symbol} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold truncate">{t.symbol}</div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {t.name}
                    {t.sector ? ` · ${t.sector}` : ''}
                  </div>
                </div>
                <span className={`text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded font-semibold ${
                  t.asset_class === 'etf' ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'
                }`}>
                  {t.asset_class === 'etf' ? 'ETF' : '美股'}
                </span>
              </button>
            ))}

            {groups.cryptos.length > 0 && (
              <SectionHeader label="加密项目 · 暂无 Binance 永续" />
            )}
            {groups.cryptos.map((t) => (
              <button
                key={`c-${t.symbol}`}
                onClick={() => pick(t.symbol, 'crypto')}
                className={`w-full px-3 py-2 flex items-center gap-2 hover:bg-white/5 text-left ${
                  t.symbol === symbol ? 'bg-pink-500/10' : ''
                }`}
              >
                <TokenLogo symbol={t.symbol} url={t.logo} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold truncate">{t.symbol}</div>
                  <div className="text-[11px] text-zinc-500 truncate">{t.name}</div>
                </div>
                <span className="text-[10px] text-zinc-600 font-mono">现货</span>
              </button>
            ))}

            {groups.xstocks.length > 0 && (
              <SectionHeader label="📈 股票化代币 (xStocks · Solana)" />
            )}
            {groups.xstocks.map((t) => (
              <button
                key={`x-${t.symbol}`}
                onClick={() => pick(t.symbol, 'xstock')}
                className={`w-full px-3 py-2 flex items-center gap-2 hover:bg-white/5 text-left ${
                  t.symbol === symbol ? 'bg-pink-500/10' : ''
                }`}
              >
                <XStockLogo symbol={t.symbol} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold truncate flex items-center gap-1.5">
                    {t.symbol}
                    {t.underlying && (
                      <span className="text-[10px] text-zinc-500 font-normal">
                        · 对标 {t.underlying}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {t.name}
                    {t.sector ? ` · ${t.sector}` : ''}
                  </div>
                </div>
                <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 font-semibold">
                  xStock
                </span>
              </button>
            ))}
          </div>
          <div className="px-3 py-1.5 border-t border-white/5 text-[10px] text-zinc-600 flex items-center justify-between">
            <span>↵ 回车强制选择 · Esc 关闭</span>
            <span className="text-zinc-500">数据 · Surf market-futures</span>
          </div>
        </div>
      )}
    </div>
  )
}

function PerpRow({
  token,
  active,
  onPick,
}: {
  token: Token
  active: boolean
  onPick: (s: string, kind?: 'crypto' | 'xstock' | 'perp' | 'stock') => void
}) {
  const fr = token.funding_rate
  const frColor = fr == null ? 'text-zinc-500' : fr >= 0 ? 'text-emerald-400' : 'text-rose-400'
  return (
    <button
      onClick={() => onPick(token.symbol, 'perp')}
      className={`w-full px-3 py-2 flex items-center gap-2.5 hover:bg-white/5 text-left ${
        active ? 'bg-pink-500/10' : ''
      }`}
    >
      <TokenLogo symbol={token.symbol} url={token.logo} />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold truncate flex items-center gap-1.5">
          {token.symbol}
          <span className="text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-semibold">
            PERP
          </span>
        </div>
        <div className="text-[10px] text-zinc-500 truncate flex gap-2 font-mono">
          <span>OI {fmtCompactUsd(token.open_interest_usd)}</span>
          <span>·</span>
          <span>24h Vol {fmtCompactUsd(token.volume_24h_usd)}</span>
        </div>
      </div>
      {fr != null && (
        <div className="flex flex-col items-end font-mono">
          <span className="text-[9px] uppercase tracking-wider text-zinc-600">资金费率</span>
          <span className={`text-[10px] ${frColor}`}>
            {(fr * 100).toFixed(4)}%
          </span>
        </div>
      )}
    </button>
  )
}

function SectionHeader({ label }: { label: string }) {
  return (
    <div className="px-3 pt-3 pb-1 text-[10px] uppercase tracking-wider text-zinc-600 sticky top-0 bg-zinc-900/95 backdrop-blur">
      {label}
    </div>
  )
}

function XStockLogo({ symbol }: { symbol: string }) {
  const initial = symbol.replace(/x$/i, '').slice(0, 3)
  return (
    <div className="w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold text-sky-100 bg-gradient-to-br from-sky-600 to-indigo-700">
      {initial}
    </div>
  )
}

function StockLogo({ symbol }: { symbol: string }) {
  return (
    <div className="w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold text-emerald-50 bg-gradient-to-br from-emerald-600 to-teal-700">
      {symbol.slice(0, 3)}
    </div>
  )
}

function TokenLogo({ symbol, url }: { symbol: string; url?: string | null }) {
  const [err, setErr] = useState(false)
  if (url && !err) {
    return (
      <img
        src={url}
        alt={symbol}
        onError={() => setErr(true)}
        className="w-6 h-6 rounded-full bg-zinc-800"
      />
    )
  }
  if (symbol.endsWith('x')) return <XStockLogo symbol={symbol} />
  const colors = ['#f59e0b', '#10b981', '#ec4899', '#3b82f6', '#8b5cf6', '#ef4444']
  const hash = symbol.split('').reduce((a, c) => a + c.charCodeAt(0), 0)
  const bg = colors[hash % colors.length]
  return (
    <div
      className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold text-white"
      style={{ background: bg }}
    >
      {symbol.slice(0, 2)}
    </div>
  )
}
