type Option = { value: string; label?: string }

export function SegmentedPicker({
  options,
  value,
  onChange,
  size = 'md',
}: {
  options: Option[] | readonly string[]
  value: string
  onChange: (v: string) => void
  size?: 'sm' | 'md'
}) {
  const items: Option[] = (options as any[]).map((o) =>
    typeof o === 'string' ? { value: o, label: o } : o,
  )
  const text = size === 'sm' ? 'text-[10px] px-2 py-0.5' : 'text-[11px] px-2.5 py-1'
  return (
    <div className="flex gap-1 p-1 rounded-md bg-zinc-900 border border-white/5">
      {items.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`${text} rounded font-mono font-semibold transition ${
            value === o.value
              ? size === 'sm'
                ? 'bg-white/15 text-white'
                : 'bg-pink-500 text-white'
              : 'text-zinc-400 hover:text-white hover:bg-white/5'
          }`}
        >
          {o.label ?? o.value}
        </button>
      ))}
    </div>
  )
}
