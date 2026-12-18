export type Direction = 'long' | 'short' | 'neutral'
export type Action = 'open_long' | 'open_short' | 'wait'

export type EntryZone = {
  label: string
  price: number
  off_pct: number
  weight: number
}

export type TpLevel = {
  label: string
  price: number
  pct: number
  gain_usd: number
  r_multiple?: number
  exit_weight?: number
}

export type Sizing = {
  account_usd: number
  risk_pct: number
  risk_usd: number
  position_usd: number
  margin_usd: number
  leverage: number
}

export type PricePlan = {
  bias: 'long' | 'short'
  stop_mode?: 'atr' | 'fixed'
  atr_pct?: number | null
  entry_zone: EntryZone[]
  tp_levels: TpLevel[]
  sl: { price: number; pct: number; loss_usd: number }
  rr_ratio: number | null
  key_levels: {
    prev_close?: number | null
    day_high: number | null
    day_low: number | null
    w52_high?: number | null
    w52_low?: number | null
    ema20?: number | null
    ema50?: number | null
    mark: number
  }
  sizing?: Sizing
  notional_example_usd: number
  position_size_usd: number
  /** 清算点校准：止损/止盈/杠杆是否参考了爆仓密集价位 */
  liq_context?: {
    mmr_pct: number
    sl_source: 'atr' | 'fixed' | 'liq_band'
    sl_band: { low: number; high: number; usd: number } | null
    sl_shifted: boolean
    tp_band: { low: number; high: number; usd: number } | null
    liq_price_at_lev: number
    liq_conflict: { low: number; high: number } | null
    suggested_lev: number | null
    /** 清算距离研判给出的开仓时机（按本档偏向方向） */
    play?: LiqPlay | null
  } | null
}

export type LiqPlay = {
  verdict: 'go' | 'wait_sweep' | 'light' | 'avoid'
  verdict_label: string
  text: string
  entry_hint: { price: number; label: string } | null
  space_rr: number | null
}

export type LiqBand = {
  low: number
  high: number
  usd: number
  share_pct: number
  dist_pct: number
  far_pct: number
  comp: string
}

export type LiqDistance = {
  available: boolean
  price?: number
  atr_pct?: number
  near_pct?: number
  far_pct?: number
  regime?: 'squeeze' | 'magnet' | 'vacuum' | 'balanced'
  magnet?: 'up' | 'down' | 'none'
  strength?: number
  title?: string
  summary?: string
  nearest_long?: LiqBand | null
  nearest_short?: LiqBand | null
  biggest_long?: LiqBand | null
  biggest_short?: LiqBand | null
  pull_ratio?: number
  fuel_down_usd?: number
  fuel_up_usd?: number
  swept_today?: { long_usd: number; short_usd: number }
  exhausted?: 'up' | 'down' | null
  play?: { long: LiqPlay & { risk_band?: LiqBand | null; target_band?: LiqBand | null }; short: LiqPlay & { risk_band?: LiqBand | null; target_band?: LiqBand | null } }
  is_estimate?: boolean
  model_name?: string
  model_desc?: string
  disclaimer?: string
}

export type DirLayer = { dir: string | null; text: string; basis: string; label?: string; score?: number | null; reason?: string | null; is_estimate?: boolean }
export type Directions = { trend: DirLayer; liq_magnet: DirLayer; composite: DirLayer; execution: DirLayer; note?: string | null }
export type WinRateMeta = { kind: string; backtested: boolean; sample_n: number; formula: string; note: string }

export type TrendInfo = {
  label: string
  strength: number
  ema20: number | null
  ema50: number | null
  slope_pct: number | null
}

export type Analysis = {
  trend: TrendInfo | null
  atr: number | null
  atr_pct: number | null
  volume_4h: { last: number; avg: number; ratio: number } | null
  order_book: { bid_usd: number; ask_usd: number; imbalance: number; spread_bps: number; venue?: string; as_of?: number; refresh_sec?: number; role?: string; note?: string; levels_bid?: number; covered_bid_pct?: number; covered_ask_pct?: number; window_pct?: number; partial?: boolean } | null
  funding_trend: { avg: number; rising: boolean; last: number; delta: number } | null
  liq_distance?: LiqDistance
}

export type Profile = {
  key: string
  name: string
  icon: 'shield' | 'target' | 'flame'
  desc: string
  threshold: number
  leverage: string
  slPct: number
  tpPct: number
  sizePct: number
  score: number
  direction: Direction
  bias_direction: 'long' | 'short'
  action: Action
  passes: boolean
  confidence?: number
  win_rate?: number
  expected_value_r?: number | null
  entry: number | null
  limit_order: number | null
  stop_loss: number | null
  take_profit_1: number | null
  take_profit_2: number | null
  reasons: string[]
  price_plan?: PricePlan | null
  wait_reason?: string | null
  liq_blocked?: boolean
}
