import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Wallet, Landmark, Coins, Info, ArrowUpRight, ArrowDownRight, ShieldCheck } from 'lucide-react'

// 现货持有量（三类资产各一套口径，互不串用）：
//   crypto — 现货 ETF 的实际持仓与资金流（隐含持币量）
//   stock  — 主要 ETF 最新持仓快照里该股的实际持股与权重
//   xstock — Solana 链上股票化代币的持仓地址与余额
// 所有估算项都在界面上明确标注口径。

type CryptoPayload = {
  available: boolean
  kind: 'crypto'
  symbol: string
  price?: number | null
  holdings_estimate?: { coins: number; basis: string; note: string } | null
  cumulative_flow_usd?: number | null
  flow_30d_usd?: number | null
  flow_latest_usd?: number | null
  positive_days_30d?: number | null
  days?: number | null
  series?: { ts: number; flow_usd: number; cumulative_usd: number; price_usd?: number | null }[]
  etfs?: { ticker: string; flow_usd: number }[]
  latest_date?: number | null
  timestamp: number
}
type StockPayload = {
  available: boolean
  kind: 'stock'
  symbol: string
  price?: number | null
  etfs?: { etf: string; fund_name?: string; as_of?: string; shares: number; market_value: number; weight_pct?: number | null; total_net_assets?: number | null }[]
  total_shares_held?: number | null
  total_market_value?: number | null
  note?: string | null
  timestamp: number
}
type XStockPayload = {
  available: boolean
  kind: 'xstock'
  symbol: string
  underlying?: string | null
  mint?: string | null
  chain?: string | null
  decimals?: number | null
  holders?: { address: string; amount: number; percentage?: number | null; entity_name?: string | null; entity_type?: string | null }[]
  top10_amount?: number | null
  top10_value_usd?: number | null
  underlying_price?: number | null
  note?: string | null
  timestamp: number
}
type Payload = CryptoPayload | StockPayload | XStockPayload

const nf = (v: number, dp = 0) => v.toLocaleString('en-US', { maximumFractionDigits: dp })
const money = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`
  return `$${v.toFixed(2)}`
}
const shortAddr = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a)

export function SpotHoldingsPanel({ symbol, kind }: { symbol: string; kind: 'perp' | 'xstock' | 'stock' }) {
  const k = kind === 'perp' ? 'crypto' : kind
  const q = useQuery<Payload>({
    queryKey: ['holdings', symbol, k],
    queryFn: () => fetch(api(`holdings?symbol=${encodeURIComponent(symbol)}&kind=${k}`)).then((r) => r.json()),
    refetchInterval: 10 * 60_000,
    retry: 2,
  })

  if (q.isLoading) return <div className="p-6 text-xs text-zinc-500">正在加载现货持有量…</div>
  if (q.error || !q.data?.available) {
    const msg =
      k === 'crypto'
        ? `${symbol} 目前没有可统计的现货 ETF，因此没有「ETF 口径」的持有量。这不是故障——该币种的现货主要持有在交易所与链上。`
        : k === 'stock'
          ? `${symbol} 没有出现在主要股票 ETF 的成分持仓中（它本身可能就是 ETF，或尚未被这些 ETF 纳入）。`
          : `${symbol} 的链上持仓数据暂时不可用（上游接口返回空）。稍后会自动重试。`
    return (
      <div className="p-6 text-xs text-zinc-500 flex items-start gap-2">
        <Info className="w-4 h-4 text-zinc-600 mt-0.5 flex-shrink-0" />
        <span className="leading-relaxed">{msg}</span>
      </div>
    )
  }

  const d = q.data
  const title = kind === 'perp' ? '加密货币现货持有量' : kind === 'stock' ? '美股现货持有量' : 'xStocks 现货持有量'

  return (
    <div className="p-4 space-y-3">
      <div className="rounded-xl border border-white/10 bg-gradient-to-r from-teal-500/10 via-zinc-900/40 to-transparent px-3 py-2">
        <div className="flex items-center gap-2">
          <Wallet className="w-4 h-4 text-teal-300" />
          <h3 className="text-sm font-bold text-zinc-100">{title}</h3>
          <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/5 text-[10px] text-zinc-400">
            {kind === 'perp' ? 'ETF 持仓口径' : kind === 'stock' ? '13F / N-PORT 口径' : '链上地址口径'}
          </span>
          <span className="ml-auto text-[10px] text-zinc-500">{new Date(d.timestamp).toLocaleTimeString('zh-CN')}</span>
        </div>
        <p className="mt-1 text-[10.5px] leading-relaxed text-zinc-400">
          {kind === 'perp'
            ? '用现货 ETF 的每日净流入 ÷ 当日价格，累加得到「被 ETF 实际吸收的币量」，比单看资金流更接近真实持有量。'
            : kind === 'stock'
              ? '主要宽基 / 行业 ETF 最新一期持仓快照中，该股票被持有的股数、市值与组合权重。'
              : '该 xStock 在 Solana 上的规范合约地址持仓；金额 = 余额 × 对应正股现价。'}
        </p>
      </div>

      {d.kind === 'crypto' && <CryptoBody d={d} />}
      {d.kind === 'stock' && <StockBody d={d} />}
      {d.kind === 'xstock' && <XStockBody d={d} />}

      <p className="text-[10px] leading-relaxed text-zinc-600 flex items-start gap-1.5">
        <Info className="w-3 h-3 mt-0.5 flex-shrink-0" />
        {'note' in d && d.note ? d.note : '数据来自 Surf 数据接口的公开持仓/资金流数据，非交易所内部账本。'}
      </p>
    </div>
  )
}

function CryptoBody({ d }: { d: CryptoPayload }) {
  const est = d.holdings_estimate
  const series = d.series ?? []
  const flowPos = (d.flow_30d_usd ?? 0) >= 0
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Stat icon={<Coins className="w-3.5 h-3.5 text-teal-300" />} label="隐含持币量" value={est ? `${nf(est.coins)} ${d.symbol}` : '—'} sub={est ? money(est.coins * (d.price ?? 0)) : '—'} />
        <Stat icon={<Landmark className="w-3.5 h-3.5 text-sky-300" />} label="累计净流入" value={money(d.cumulative_flow_usd)} sub={`统计 ${d.days ?? 0} 个交易日`} />
        <Stat
          icon={flowPos ? <ArrowUpRight className="w-3.5 h-3.5 text-emerald-300" /> : <ArrowDownRight className="w-3.5 h-3.5 text-rose-300" />}
          label="近 30 日净流入"
          value={money(d.flow_30d_usd)}
          valueClass={flowPos ? 'text-emerald-300' : 'text-rose-300'}
          sub={`${d.positive_days_30d ?? 0} 天净流入`}
        />
        <Stat icon={<Wallet className="w-3.5 h-3.5 text-zinc-300" />} label="最新单日" value={money(d.flow_latest_usd)} valueClass={(d.flow_latest_usd ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'} sub={d.latest_date ? new Date(d.latest_date * 1000).toLocaleDateString('zh-CN') : '—'} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-xl border border-white/10 bg-zinc-900/35 p-3">
          <div className="text-[11px] font-semibold text-zinc-200 mb-2">近 90 日累计净流入（USD）</div>
          <Sparkline points={series.map((s) => ({ t: s.ts, v: s.cumulative_usd }))} color="#2dd4bf" />
          <div className="mt-1 flex justify-between text-[9px] text-zinc-600 font-mono">
            <span>{series[0] ? new Date(series[0].ts * 1000).toLocaleDateString('zh-CN') : '—'}</span>
            <span>{series.length ? new Date(series[series.length - 1].ts * 1000).toLocaleDateString('zh-CN') : '—'}</span>
          </div>
        </div>
        <div className="rounded-xl border border-white/10 bg-zinc-900/35">
          <div className="px-3 py-2 text-[11px] font-semibold text-zinc-200 border-b border-white/5">各现货 ETF 近 30 日净流入</div>
          <ul className="divide-y divide-white/5 max-h-[220px] overflow-y-auto">
            {(d.etfs ?? []).map((e) => (
              <li key={e.ticker} className="flex items-center justify-between px-3 py-1 text-[11px]">
                <span className="font-mono text-zinc-300">{e.ticker}</span>
                <span className={`font-mono ${e.flow_usd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{money(e.flow_usd)}</span>
              </li>
            ))}
            {!d.etfs?.length && <li className="px-3 py-4 text-center text-[11px] text-zinc-500">暂无 ETF 明细</li>}
          </ul>
        </div>
      </div>
    </>
  )
}

function StockBody({ d }: { d: StockPayload }) {
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Stat icon={<Landmark className="w-3.5 h-3.5 text-emerald-300" />} label="ETF 合计持股" value={d.total_shares_held != null ? `${nf(d.total_shares_held)} 股` : '—'} sub={`覆盖 ${d.etfs?.length ?? 0} 只 ETF`} />
        <Stat icon={<Wallet className="w-3.5 h-3.5 text-teal-300" />} label="ETF 合计市值" value={money(d.total_market_value)} sub="按最新持仓快照" />
        <Stat icon={<ShieldCheck className="w-3.5 h-3.5 text-sky-300" />} label="参考现价" value={d.price != null ? `$${d.price.toFixed(2)}` : '—'} sub="用于市值换算" />
        <Stat icon={<Coins className="w-3.5 h-3.5 text-zinc-300" />} label="最大持仓 ETF" value={d.etfs?.[0]?.etf ?? '—'} sub={d.etfs?.[0]?.weight_pct != null ? `权重 ${d.etfs[0].weight_pct.toFixed(2)}%` : '—'} />
      </div>

      <div className="rounded-xl border border-white/10 bg-zinc-900/35">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-white/5">
          <span className="text-[11px] font-semibold text-zinc-200">ETF 持仓明细</span>
          <span className="ml-auto text-[10px] text-zinc-600">按持仓市值降序</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="text-zinc-500 border-b border-white/5">
              <tr className="text-left">
                <th className="px-2 py-1.5 font-medium">ETF</th>
                <th className="px-2 py-1.5 font-medium">基金</th>
                <th className="px-2 py-1.5 font-medium text-right">持股数</th>
                <th className="px-2 py-1.5 font-medium text-right">市值</th>
                <th className="px-2 py-1.5 font-medium text-right">权重</th>
                <th className="px-2 py-1.5 font-medium text-right">持仓日期</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {(d.etfs ?? []).map((e) => (
                <tr key={e.etf} className="hover:bg-white/[0.03]">
                  <td className="px-2 py-1.5 font-mono font-semibold text-zinc-200">{e.etf}</td>
                  <td className="px-2 py-1.5 text-zinc-500 truncate max-w-[240px]">{e.fund_name ?? '—'}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-300">{nf(e.shares)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-300">{money(e.market_value)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-400">{e.weight_pct != null ? `${e.weight_pct.toFixed(2)}%` : '—'}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-600">{e.as_of ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

function XStockBody({ d }: { d: XStockPayload }) {
  const holders = d.holders ?? []
  const maxAmt = Math.max(...holders.map((h) => h.amount), 1)
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Stat icon={<Coins className="w-3.5 h-3.5 text-teal-300" />} label="前 10 大持仓量" value={d.top10_amount != null ? `${nf(d.top10_amount, 2)} 枚` : '—'} sub={`对应正股 ${d.underlying ?? '—'}`} />
        <Stat icon={<Wallet className="w-3.5 h-3.5 text-sky-300" />} label="前 10 大市值" value={money(d.top10_value_usd)} sub={d.underlying_price != null ? `正股 $${d.underlying_price.toFixed(2)}` : '—'} />
        <Stat icon={<ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />} label="链" value={d.chain ? d.chain.toUpperCase() : '—'} sub={d.decimals != null ? `${d.decimals} 位精度` : '—'} />
        <Stat icon={<Landmark className="w-3.5 h-3.5 text-zinc-300" />} label="规范合约" value={d.mint ? shortAddr(d.mint) : '—'} sub="非仿盘地址" mono />
      </div>

      <div className="rounded-xl border border-white/10 bg-zinc-900/35">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-white/5">
          <span className="text-[11px] font-semibold text-zinc-200">链上持仓地址</span>
          <span className="ml-auto text-[10px] text-zinc-600">按余额降序 · 未做实体聚类</span>
        </div>
        <ul className="divide-y divide-white/5 max-h-[300px] overflow-y-auto">
          {holders.map((h, i) => (
            <li key={h.address} className="px-3 py-1.5">
              <div className="flex items-center gap-2">
                <span className="w-4 text-[10px] font-mono text-zinc-600">{i + 1}</span>
                <span className="font-mono text-[11px] text-zinc-300">{shortAddr(h.address)}</span>
                {h.entity_name && (
                  <span className="px-1.5 py-0.5 rounded border border-teal-500/25 bg-teal-500/10 text-[9px] text-teal-300">{h.entity_name}</span>
                )}
                <span className="ml-auto text-[11px] font-mono text-zinc-200">{nf(h.amount, 2)}</span>
                <span className="w-20 text-right text-[10px] font-mono text-zinc-500">
                  {d.underlying_price != null ? money(h.amount * d.underlying_price) : '—'}
                </span>
              </div>
              <div className="mt-1 ml-6 h-1 rounded-full bg-white/5 overflow-hidden">
                <div className="h-full bg-teal-400/50" style={{ width: `${Math.max(2, (h.amount / maxAmt) * 100)}%` }} />
              </div>
            </li>
          ))}
          {!holders.length && <li className="px-3 py-6 text-center text-[11px] text-zinc-500">该代币暂无链上持仓记录</li>}
        </ul>
      </div>
    </>
  )
}

function Stat({ icon, label, value, sub, valueClass = 'text-zinc-100', mono = false }: { icon: React.ReactNode; label: string; value: string; sub?: string; valueClass?: string; mono?: boolean }) {
  return (
    <div className="rounded-lg border border-white/10 bg-zinc-900/35 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[10px] text-zinc-500">{icon}{label}</div>
      <div className={`mt-1 text-sm font-bold leading-none truncate ${valueClass} ${mono ? 'font-mono' : ''}`}>{value}</div>
      {sub && <div className="mt-1 text-[10px] text-zinc-500 truncate">{sub}</div>}
    </div>
  )
}

function Sparkline({ points, color }: { points: { t: number; v: number }[]; color: string }) {
  if (points.length < 2) return <div className="h-[90px] grid place-items-center text-[11px] text-zinc-600">数据不足</div>
  const vs = points.map((p) => p.v)
  const mn = Math.min(...vs)
  const mx = Math.max(...vs)
  const range = mx - mn || 1
  const w = 400
  const h = 90
  const path = points.map((p, i) => `${(i / (points.length - 1)) * w},${h - ((p.v - mn) / range) * h}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[90px]" preserveAspectRatio="none">
      <polyline points={path} fill="none" stroke={color} strokeWidth="1.5" />
      <polyline points={`0,${h} ${path} ${w},${h}`} fill={`${color}18`} stroke="none" />
    </svg>
  )
}

export default SpotHoldingsPanel
