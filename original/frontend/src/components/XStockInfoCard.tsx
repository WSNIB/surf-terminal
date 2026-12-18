import { ExternalLink, Info, ShieldCheck, ShieldAlert, HelpCircle, Ban } from 'lucide-react'

type XStockMeta = {
  symbol: string
  name: string
  underlying: string
  sector: string
  issuer?: string
  issuer_short?: string
  reserve_model?: string
  chain?: string
  decimals_sol?: number
  decimals_evm?: number
  canonical_mint?: string | null
  canonical_evm?: string | null
  product_url?: string
  us_restricted?: boolean
}

type Accuracy = {
  authenticity?: 'verified' | 'mismatch' | 'unverified'
  copycat?: boolean
  mint?: string | null
  canonical_mint?: string | null
  premium_label?: string | null
  premium_severity?: 'na' | 'normal' | 'watch' | 'wide'
  reserve_model?: string
  other_issuers?: string[]
  notes?: string[]
} | null

type MarketLite = {
  price_source?: string
  session?: { open?: boolean; label?: string } | null
  dex_price?: number | null
  underlying_price?: number | null
} | null

function shortAddr(a?: string | null): string {
  if (!a) return '—'
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

export function XStockInfoCard({ x, accuracy = null, market = null, compact = false }: {
  x: XStockMeta
  accuracy?: Accuracy
  market?: MarketLite
  compact?: boolean
}) {
  if (compact) {
    const auth = accuracy?.authenticity
    const sev = accuracy?.premium_severity
    return (
      <div className="p-3 space-y-3 text-xs">
        <div className="flex items-center gap-2">
          <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-sky-500 to-indigo-700 flex items-center justify-center text-base font-bold">
            {x.symbol.replace(/x$/i, '').slice(0, 3)}
          </div>
          <div className="min-w-0">
            <div className="font-bold flex items-center gap-1.5 truncate">
              {x.symbol}
              <span className="text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-sky-500/20 text-sky-300">xStock</span>
            </div>
            <div className="text-zinc-500 truncate">{x.name}</div>
          </div>
        </div>

        {/* 真伪校验徽章（准确性核心）*/}
        {auth && (
          <div className={`flex items-start gap-1.5 rounded p-2 border text-[11px] ${
            auth === 'verified' ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-300'
              : auth === 'mismatch' ? 'bg-rose-500/8 border-rose-500/30 text-rose-300'
              : 'bg-zinc-500/5 border-white/10 text-zinc-400'
          }`}>
            {auth === 'verified' ? <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
              : auth === 'mismatch' ? <ShieldAlert className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
              : <HelpCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />}
            <div>
              {auth === 'verified' ? '链上 mint 已核验 · Backed 官方代币'
                : auth === 'mismatch' ? 'mint 与规范地址不一致 · 疑似仿盘，勿交易'
                : '无规范 mint 可锚定 · 依赖 Jupiter 验证列表'}
              {accuracy?.copycat && <span className="block text-rose-300 mt-0.5">⚠ 市值/成交量过低，疑似山寨</span>}
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          <Row label="对标股票" value={x.underlying} mono />
          <Row label="行业" value={x.sector} />
          <Row label="发行方" value={x.issuer_short ?? 'Backed'} />
          <Row label="法律形式" value="1:1 tracker certificate" />
          <Row label="底层链" value={x.chain ?? 'Solana'} />
          {x.decimals_sol != null && <Row label="精度" value={`Solana ${x.decimals_sol} · EVM ${x.decimals_evm ?? 18}`} />}
          {x.canonical_mint && <Row label="Solana mint" value={shortAddr(x.canonical_mint)} mono title={x.canonical_mint} />}
          {x.canonical_evm && <Row label="EVM 通用地址" value={shortAddr(x.canonical_evm)} mono title={x.canonical_evm} />}
          <Row label="二级市场" value="Jupiter / Kamino / Raydium" />
        </div>

        {/* 溢价/折价（以真实股价为锚）*/}
        {accuracy?.premium_label && (
          <div className="space-y-1 rounded p-2 border border-white/5 bg-zinc-900/50">
            <div className="flex justify-between items-baseline">
              <span className="text-zinc-500">DEX 溢价/折价</span>
              <span className={
                sev === 'wide' ? 'text-amber-300 font-semibold'
                  : sev === 'watch' ? 'text-sky-300'
                  : 'text-emerald-300'
              }>{accuracy.premium_label}</span>
            </div>
            {market?.dex_price != null && market?.underlying_price != null && (
              <div className="flex justify-between text-[10px] text-zinc-500 font-mono">
                <span>DEX ${fmt(market.dex_price)}</span>
                <span>真实股价 ${fmt(market.underlying_price)}</span>
              </div>
            )}
          </div>
        )}

        {/* 足额抵押 / 储备模型 */}
        <div className="flex gap-2 items-start text-[11px] text-emerald-300/90 bg-emerald-500/5 border border-emerald-500/20 rounded p-2">
          <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          <div>
            <span className="font-semibold">足额抵押核验</span>：{x.reserve_model ?? '1:1 tracker certificate · Chainlink PoR + 链上供应量'}
          </div>
        </div>

        <div className="flex gap-2 items-start text-[11px] text-amber-300 bg-amber-500/5 border border-amber-500/20 rounded p-2">
          <Info className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          <div>
            策略基于真实 <span className="text-sky-300 font-semibold">{x.underlying}</span> 股价 (Yahoo Finance) 计算；
            xStock 24×7 链上交易，美股休市/盘后 DEX 价会独立偏离。
            {market?.session?.label && <span className="block mt-0.5 text-amber-200/80">当前：{market.session.label}</span>}
          </div>
        </div>

        {/* 发行方去重 */}
        {accuracy?.other_issuers && accuracy.other_issuers.length > 0 && (
          <div className="text-[10px] text-zinc-500 leading-relaxed">
            <span className="text-zinc-400">发行方去重：</span>Backed ≠ {accuracy.other_issuers.join(' / ')}。同名标的不同发行方，地址与储备不同，勿混用。
          </div>
        )}

        {/* 合规边界 */}
        {x.us_restricted && (
          <div className="flex gap-1.5 items-start text-[10px] text-rose-300/80 bg-rose-500/5 border border-rose-500/15 rounded p-1.5">
            <Ban className="w-3 h-3 mt-0.5 flex-shrink-0" />
            <span>合规限制：禁止美国公民/居民/纳税人持有交易（未按美国证券法注册）。</span>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <a
            href={`https://jup.ag/swap/USDC-${x.symbol}`}
            target="_blank"
            rel="noreferrer"
            className="px-2.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-center font-semibold flex items-center justify-center gap-1"
          >
            在 Jupiter 兑换 <ExternalLink className="w-3 h-3" />
          </a>
          <a
            href={x.product_url ?? 'https://app.backed.fi/explore'}
            target="_blank"
            rel="noreferrer"
            className="px-2.5 py-1.5 rounded bg-white/5 hover:bg-white/10 text-center flex items-center justify-center gap-1"
          >
            Backed.fi 产品页（发行方真相） <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>
    )
  }

  // Full-page card (kept for backward compat, not used now)
  return (
    <div className="h-full flex items-center justify-center p-6">
      <div className="max-w-xl w-full bg-zinc-900/70 border border-sky-500/30 rounded-xl p-6 shadow-2xl">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-sky-500 to-indigo-700 flex items-center justify-center text-lg font-bold">
            {x.symbol.replace(/x$/i, '').slice(0, 3)}
          </div>
          <div>
            <div className="text-xl font-bold flex items-center gap-2">
              {x.symbol}
              <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 font-semibold">
                xStock
              </span>
            </div>
            <div className="text-sm text-zinc-400">{x.name}</div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 mb-4 text-sm">
          <div className="bg-zinc-950/50 rounded-lg p-3 border border-white/5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">对标股票</div>
            <div className="text-base font-semibold text-sky-300 font-mono">{x.underlying}</div>
          </div>
          <div className="bg-zinc-950/50 rounded-lg p-3 border border-white/5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">行业</div>
            <div className="text-sm font-semibold">{x.sector}</div>
          </div>
        </div>
      </div>
    </div>
  )
}

function Row({ label, value, mono = false, title }: { label: string; value: string; mono?: boolean; title?: string }) {
  return (
    <div className="flex justify-between items-baseline gap-2">
      <span className="text-zinc-500">{label}</span>
      <span className={`text-zinc-200 text-right ${mono ? 'font-mono' : ''}`} title={title}>{value}</span>
    </div>
  )
}

function fmt(v: number): string {
  return v >= 1000 ? v.toFixed(1) : v.toFixed(2)
}
