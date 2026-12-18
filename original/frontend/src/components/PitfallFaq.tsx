import { useState } from 'react'
import { AlertTriangle, CheckCircle2, MinusCircle, ChevronDown, ChevronRight, BookOpen } from 'lucide-react'

export type Pitfall = {
  key: string
  title: string
  scope: 'stock' | 'all'
  symptom: string
  handling: string
  status: 'triggered' | 'handled' | 'na'
  text: string
}

const ST = {
  triggered: { icon: AlertTriangle, cls: 'text-amber-300', label: '此刻命中 · 已绕开' },
  handled: { icon: CheckCircle2, cls: 'text-emerald-400', label: '规则生效 · 未触发' },
  na: { icon: MinusCircle, cls: 'text-zinc-500', label: '不适用' },
} as const

// 4. 已知坑 FAQ —— 现象 / 处理照抄；最后一列是本标的此刻的实时检测
export function PitfallFaq({ items, base }: { items?: Pitfall[]; base: string }) {
  const [open, setOpen] = useState(true)
  if (!items?.length) return null
  const hit = items.filter((x) => x.status === 'triggered').length
  return (
    <div className="rounded border border-amber-400/20 bg-amber-500/[0.03]">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left">
        {open ? <ChevronDown className="h-3.5 w-3.5 text-zinc-500" /> : <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />}
        <BookOpen className="h-3.5 w-3.5 text-amber-300" />
        <span className="text-xs font-medium text-zinc-200">已知坑 FAQ</span>
        <span className="text-[11px] text-zinc-500">
          共 {items.length} 条 · {base} 此刻命中 <b className="text-amber-300">{hit}</b> 条（均已按处理规则绕开）
        </span>
      </button>
      {open && (
        <div className="overflow-x-auto border-t border-white/5">
          <table className="w-full text-[11px]">
            <thead className="text-zinc-500 bg-white/[0.02]">
              <tr>
                <th className="text-left font-normal px-2 py-1 w-[120px]">坑</th>
                <th className="text-left font-normal px-2 w-[22%]">现象</th>
                <th className="text-left font-normal px-2 w-[22%]">处理</th>
                <th className="text-left font-normal px-2">{base} 此刻</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => {
                const s = ST[p.status] ?? ST.na
                const Icon = s.icon
                return (
                  <tr key={p.key} className={`border-t border-white/5 align-top ${p.status === 'na' ? 'opacity-60' : ''}`}>
                    <td className="px-2 py-1.5 text-zinc-200">
                      {p.title}
                      {p.scope === 'stock' && <span className="ml-1 rounded bg-sky-500/10 px-1 text-[9px] text-sky-300">美股</span>}
                    </td>
                    <td className="px-2 py-1.5 text-zinc-400">{p.symptom}</td>
                    <td className="px-2 py-1.5 text-zinc-300">{p.handling}</td>
                    <td className="px-2 py-1.5">
                      <div className={`flex items-center gap-1 ${s.cls}`}>
                        <Icon className="h-3 w-3 shrink-0" />
                        <span className="text-[10px]">{s.label}</span>
                      </div>
                      <div className="text-zinc-300 mt-0.5">{p.text}</div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
