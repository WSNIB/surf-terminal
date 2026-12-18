import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Flame, Rocket, Unlock, Landmark, ExternalLink, Info } from 'lucide-react'


// 一级市场（发行端）模版：融资 / 热度 / 解锁 / TGE。
// 与二级市场（已上市标的的行情、持仓、爆仓）完全分开，互不混排。

type Fund = {
  id: string
  title: string
  summary?: string | null
  importance?: number | null
  event_at?: number | null
  source_type?: string | null
  source_url?: string | null
  source_name?: string | null
  source_count?: number | null
}
type Hot = {
  rank: number
  symbol: string
  name: string
  logo?: string | null
  heat_score: number
  heat_change?: number | null
  price?: number | null
  change_1h?: number | null
  change_24h?: number | null
  change_7d?: number | null
  volume_24h?: number | null
  open_interest?: number | null
  liq_long_24h?: number | null
  liq_short_24h?: number | null
  state?: string | null
  state_reason?: string | null
  driver?: string | null
  ai_summary?: string | null
}
type UnlockRow = {
  timestamp: number
  unlock_amount?: number | null
  cumulative_unlocked_amount?: number | null
  total_supply?: number | null
  unlocked_percent?: number | null
  allocations?: { name?: string; amount?: number }[] | null
  is_future?: boolean
}
type Tge = {
  status?: string
  exchanges?: string[]
  last_event_time?: number
  project_name?: string
} | null

type Payload = {
  level: 'primary'
  symbol: string
  timestamp: number
  fundraising: Fund[]
  hot_projects: Hot[]
  unlocks: UnlockRow[]
  tge: Tge
  available: boolean
}

const fmtCompact = (v: number | null | undefined) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`
  return `$${v.toFixed(2)}`
}
const fmtNumCompact = (v: number | null | undefined) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `${(v / 1e3).toFixed(2)}K`
  return v.toFixed(2)
}
const dstr = (ts?: number | null) => (ts ? new Date(ts * 1000).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) : '—')
const tstr = (ts?: number | null) => (ts ? new Date(ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—')

const STATE_CN: Record<string, string> = {
  'Short Squeeze Pressure': '空头挤压压力',
  'Long Squeeze Pressure': '多头挤压压力',
  'Momentum Driven': '动能驱动',
  'High Volatility': '高波动',
  'Volume Spike': '成交放量',
}

function Chip({ children, tone = 'zinc' }: { children: React.ReactNode; tone?: 'zinc' | 'rose' | 'emerald' | 'sky' | 'amber' }) {
  const map: Record<string, string> = {
    zinc: 'bg-white/5 text-zinc-300 border-white/10',
    rose: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
    emerald: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
    sky: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
    amber: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  }
  return <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] whitespace-nowrap ${map[tone]}`}>{children}</span>
}

export function PrimaryMarketPanel({ symbol, kind = 'perp' }: { symbol: string; kind?: 'perp' | 'stock' | 'xstock' }) {
  const q = useQuery<Payload>({
    queryKey: ['primary-market', symbol],
    queryFn: () => fetch(api(`primary-market?symbol=${encodeURIComponent(symbol)}`)).then((r) => r.json()),
    refetchInterval: 120_000,
    retry: 2,
  })

  if (q.isLoading) return <div className="p-8 text-xs text-zinc-500">正在加载一级市场数据…</div>
  if (q.error || !q.data?.available) {
    return (
      <div className="p-8 text-xs text-zinc-500 flex items-start gap-2">
        <Info className="w-4 h-4 text-zinc-600 mt-0.5" />
        一级市场数据暂时不可用（上游接口超时）。稍后会自动重试。
      </div>
    )
  }

  const d = q.data
  const nextUnlock = d.unlocks.find((u) => u.is_future) ?? d.unlocks[0]
  const topHot = d.hot_projects[0]
  const fund24h = d.fundraising.filter((f) => f.event_at && Date.now() / 1000 - f.event_at < 86400).length

  return (
    <div className="p-4 space-y-4">
      {/* 模版头 —— 一级市场与二级市场是两套完全不同的分析框架 */}
      <div className="rounded-xl border border-white/10 bg-gradient-to-br from-indigo-500/12 via-zinc-900/40 to-transparent px-4 py-3">
        <div className="flex items-center gap-2">
          <Rocket className="w-4 h-4 text-indigo-300" />
          <h2 className="text-sm font-bold text-zinc-100">一级市场 · 发行端</h2>
          <Chip tone="sky">模板 A</Chip>
          <span className="ml-auto text-[10px] text-zinc-500">更新 {new Date(d.timestamp).toLocaleTimeString('zh-CN')}</span>
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
          关注「还没进入自由流通」的价值：融资、TGE、代币解锁、市场热度。
          与二级市场的行情/持仓/爆仓是两套独立模板，避免把发行端事件当成交易信号。
        </p>
      </div>

      {kind !== 'perp' && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[10.5px] text-amber-200/90">
          <Info className="w-3.5 h-3.5 text-amber-300 mt-0.5 flex-shrink-0" />
          <span className="leading-relaxed">
            当前标的是{kind === 'stock' ? '美股正股' : 'xStocks 代币'}。一级市场（融资 / 解锁 / TGE）属于加密发行端，
            与股票的基本面发行无关；下方展示的是全市场发行事件，当前标的的解锁表通常为空属正常。
            股票自身的发行与资本结构请看「五层分析」。
          </span>
        </div>
      )}

      {/* KPI */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Kpi icon={<Landmark className="w-3.5 h-3.5 text-indigo-300" />} label="24h 融资/发行事件" value={`${fund24h} 条`} sub={`近记录 ${d.fundraising.length} 条`} />
        <Kpi icon={<Flame className="w-3.5 h-3.5 text-orange-300" />} label="热度榜首" value={topHot ? `${topHot.symbol}` : '—'} sub={topHot ? `热度 ${topHot.heat_score.toFixed(1)}` : '—'} />
        <Kpi icon={<Unlock className="w-3.5 h-3.5 text-amber-300" />} label="最近解锁" value={nextUnlock ? fmtNumCompact(nextUnlock.unlock_amount) : '—'} sub={nextUnlock ? `${dstr(nextUnlock.timestamp)}${nextUnlock.is_future ? ' · 待发生' : ' · 已发生'}` : '—'} />
        <Kpi icon={<Rocket className="w-3.5 h-3.5 text-emerald-300" />} label={`${d.symbol} TGE 状态`} value={d.tge?.status === 'post' ? '已上线' : d.tge?.status === 'pre' ? '未上线' : '—'} sub={d.tge?.exchanges?.length ? `${d.tge.exchanges.length} 家交易所` : '—'} />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* 融资 / 发行事件 */}
        <section className="xl:col-span-2 rounded-xl border border-white/10 bg-zinc-900/35">
          <SectionTitle icon={<Landmark className="w-3.5 h-3.5 text-indigo-300" />} title="融资 / 发行事件" note="来自新闻与官方公告，按时间倒序" />
          <ul className="divide-y divide-white/5 max-h-[420px] overflow-y-auto">
            {d.fundraising.map((f) => (
              <li key={f.id} className="px-3 py-2 hover:bg-white/[0.03]">
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-semibold text-zinc-200 leading-snug">{f.title}</span>
                      {f.importance != null && f.importance >= 4 && <Chip tone="rose">高重要度</Chip>}
                      {f.event_at && Date.now() / 1000 - f.event_at < 86400 && <Chip tone="emerald">24h 内</Chip>}
                    </div>
                    {f.summary && <p className="mt-0.5 text-[10.5px] leading-relaxed text-zinc-500 line-clamp-2">{f.summary}</p>}
                    <div className="mt-1 flex items-center gap-2 text-[10px] text-zinc-600">
                      <span className="font-mono">{tstr(f.event_at)}</span>
                      {f.source_name && <span>· {f.source_name}</span>}
                      {f.source_count != null && f.source_count > 1 && <span>· {f.source_count} 源</span>}
                    </div>
                  </div>
                  {f.source_url && (
                    <a href={f.source_url} target="_blank" rel="noreferrer" className="text-zinc-600 hover:text-indigo-300 mt-0.5" title="查看原文">
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </li>
            ))}
            {!d.fundraising.length && <li className="px-3 py-6 text-center text-[11px] text-zinc-500">暂无融资事件</li>}
          </ul>
        </section>

        {/* 解锁日历 */}
        <section className="rounded-xl border border-white/10 bg-zinc-900/35">
          <SectionTitle icon={<Unlock className="w-3.5 h-3.5 text-amber-300" />} title={`${d.symbol} 代币解锁`} note="未来与近期历史，按时间排序" />
          <ul className="divide-y divide-white/5 max-h-[420px] overflow-y-auto">
            {d.unlocks.map((u, i) => {
              const pct = u.total_supply ? (u.unlock_amount ?? 0) / u.total_supply * 100 : null
              return (
                <li key={i} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-zinc-300">{dstr(u.timestamp)}</span>
                    <Chip tone={u.is_future ? 'amber' : 'zinc'}>{u.is_future ? '待解锁' : '已解锁'}</Chip>
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <span className="text-sm font-bold text-zinc-100">{fmtNumCompact(u.unlock_amount)}</span>
                    <span className="text-[10px] text-zinc-500">
                      {pct != null ? `占总供应 ${pct.toFixed(2)}%` : `累计 ${fmtNumCompact(u.cumulative_unlocked_amount)}`}
                    </span>
                  </div>
                  {u.allocations?.length ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {u.allocations.slice(0, 3).map((a, j) => (
                        <Chip key={j}>{a.name ?? '未标注'} {fmtNumCompact(a.amount)}</Chip>
                      ))}
                    </div>
                  ) : null}
                </li>
              )
            })}
            {!d.unlocks.length && <li className="px-3 py-6 text-center text-[11px] text-zinc-500">该标的暂无解锁表</li>}
          </ul>
        </section>
      </div>

      {/* 热度项目 */}
      <section className="rounded-xl border border-white/10 bg-zinc-900/35">
        <SectionTitle icon={<Flame className="w-3.5 h-3.5 text-orange-300" />} title="市场热度榜" note="综合热度、资金费率、爆仓与成交的横截面排名" />
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="text-zinc-500 border-b border-white/5">
              <tr className="text-left">
                <th className="px-2 py-1.5 font-medium">#</th>
                <th className="px-2 py-1.5 font-medium">标的</th>
                <th className="px-2 py-1.5 font-medium text-right">热度</th>
                <th className="px-2 py-1.5 font-medium text-right">24h</th>
                <th className="px-2 py-1.5 font-medium text-right">7d</th>
                <th className="px-2 py-1.5 font-medium text-right">成交额</th>
                <th className="px-2 py-1.5 font-medium text-right">持仓量</th>
                <th className="px-2 py-1.5 font-medium">状态 / 驱动</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {d.hot_projects.slice(0, 14).map((h) => (
                <tr key={h.symbol} className="hover:bg-white/[0.03]">
                  <td className="px-2 py-1.5 text-zinc-600 font-mono">{h.rank}</td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1.5">
                      {h.logo ? <img src={h.logo} alt="" className="w-4 h-4 rounded-full" loading="lazy" /> : null}
                      <span className="font-semibold text-zinc-200">{h.symbol}</span>
                      <span className="text-[10px] text-zinc-500 truncate max-w-[110px]">{h.name}</span>
                    </div>
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono text-orange-300">{h.heat_score.toFixed(1)}</td>
                  <td className={`px-2 py-1.5 text-right font-mono ${chg(h.change_24h)}`}>{fmtSigned(h.change_24h)}</td>
                  <td className={`px-2 py-1.5 text-right font-mono ${chg(h.change_7d)}`}>{fmtSigned(h.change_7d)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-400">{fmtCompact(h.volume_24h)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-400">{fmtCompact(h.open_interest)}</td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1 flex-wrap">
                      {h.state && <Chip tone={h.state.includes('Short') ? 'emerald' : h.state.includes('Long') ? 'rose' : 'zinc'}>{STATE_CN[h.state] ?? h.state}</Chip>}
                      {h.driver && <span className="text-[10px] text-zinc-500">{STATE_CN[h.driver] ?? h.driver}</span>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className="text-[10px] leading-relaxed text-zinc-600 flex items-start gap-1.5">
        <Info className="w-3 h-3 mt-0.5 flex-shrink-0" />
        一级市场数据来自 Surf 数据接口（融资事件、热度评分、代币经济与 TGE 事件）。解锁进度按「本次解锁量 ÷ 总供应」计算；
        热度为横截面相对分，不应单独作为买卖依据。
      </p>
    </div>
  )
}

function fmtSigned(v?: number | null) {
  if (v == null || !Number.isFinite(v)) return '—'
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
}

function chg(v?: number | null) {
  if (v == null || !Number.isFinite(v)) return 'text-zinc-500'
  return v >= 0 ? 'text-emerald-400' : 'text-rose-400'
}

function Kpi({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-zinc-900/35 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[10px] text-zinc-500">{icon}{label}</div>
      <div className="mt-1 text-base font-bold text-zinc-100 leading-none">{value}</div>
      <div className="mt-1 text-[10px] text-zinc-500 truncate">{sub}</div>
    </div>
  )
}

function SectionTitle({ icon, title, note }: { icon: React.ReactNode; title: string; note?: string }) {
  return (
    <div className="flex items-center gap-1.5 px-3 py-2 border-b border-white/5">
      {icon}
      <span className="text-[11px] font-semibold text-zinc-200">{title}</span>
      {note && <span className="ml-auto text-[10px] text-zinc-600">{note}</span>}
    </div>
  )
}

export default PrimaryMarketPanel
