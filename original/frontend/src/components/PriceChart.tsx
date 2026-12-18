import { useMemo } from 'react'
import ReactECharts from 'echarts-for-react'
import type { Direction } from '@/lib/types'

type Candle = { timestamp: number; open: number; high: number; low: number; close: number; volume: number }

const volumeColor = (params: any) =>
  params.data[2] > 0 ? 'rgba(34,197,94,0.55)' : 'rgba(239,68,68,0.55)'

const CANDLE_STYLE = {
  color: '#22c55e',
  color0: '#ef4444',
  borderColor: '#22c55e',
  borderColor0: '#ef4444',
}

export function PriceChart({
  candles,
  entry,
  sl,
  tp1,
  tp2,
  direction,
}: {
  candles: Candle[]
  entry?: number | null
  sl?: number | null
  tp1?: number | null
  tp2?: number | null
  direction?: Direction
}) {
  const option = useMemo(() => {
    if (!candles?.length) return null

    const data = candles.map((c) => [c.timestamp * 1000, c.open, c.close, c.low, c.high])
    const volumes = candles.map((c) => [
      c.timestamp * 1000,
      c.volume,
      c.close >= c.open ? 1 : -1,
    ])

    const markLines: any[] = []
    const push = (val: number | null | undefined, label: string, color: string, style: 'solid' | 'dashed' = 'dashed') => {
      if (val == null || !Number.isFinite(val)) return
      markLines.push({
        yAxis: val,
        label: { formatter: `${label} ${val.toFixed(val > 1000 ? 1 : 4)}`, color, position: 'insideEndTop' },
        lineStyle: { color, type: style, width: 1.4 },
      })
    }
    push(entry, direction === 'long' ? '做多 ▲' : direction === 'short' ? '做空 ▼' : '入场', '#ff2882', 'solid')
    push(sl, '止损', '#ef4444')
    push(tp1, 'TP1', '#22c55e')
    push(tp2, 'TP2', '#22c55e')

    return {
      backgroundColor: 'transparent',
      animation: false,
      grid: [
        { left: 50, right: 24, top: 12, height: '64%' },
        { left: 50, right: 24, top: '76%', height: '18%' },
      ],
      xAxis: [
        { type: 'time', axisLine: { lineStyle: { color: '#444' } }, axisLabel: { color: '#999' } },
        { type: 'time', gridIndex: 1, axisLine: { lineStyle: { color: '#444' } }, axisLabel: { color: '#999' } },
      ],
      yAxis: [
        { scale: true, axisLine: { lineStyle: { color: '#444' } }, splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } }, axisLabel: { color: '#999' } },
        { scale: true, gridIndex: 1, splitNumber: 2, axisLine: { lineStyle: { color: '#444' } }, splitLine: { show: false }, axisLabel: { color: '#999' } },
      ],
      tooltip: { trigger: 'axis', backgroundColor: 'rgba(20,20,20,0.9)', borderColor: '#333', textStyle: { color: '#fff' } },
      series: [
        {
          type: 'candlestick',
          data,
          itemStyle: CANDLE_STYLE,
          markLine: markLines.length ? { symbol: 'none', silent: true, data: markLines } : undefined,
        },
        {
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: volumes,
          itemStyle: { color: volumeColor },
        },
      ],
    }
  }, [candles, entry, sl, tp1, tp2, direction])

  if (!option) {
    return <div className="h-[320px] flex items-center justify-center text-sm text-muted-foreground">加载K线...</div>
  }
  return <ReactECharts option={option} style={{ height: 360, width: '100%' }} lazyUpdate />
}
