// Technical-analysis helpers shared by the crypto + xStock signal engines.
// All functions are pure and defensive — they accept possibly-short/empty
// arrays and return null when there isn't enough data, so callers can treat a
// missing indicator as "no signal" rather than crashing.

function ema(values, period) {
  if (!Array.isArray(values) || values.length < period) return null
  const k = 2 / (period + 1)
  // seed with SMA of the first `period` values
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k)
  }
  return prev
}

// Full EMA series (same length as input, leading values null until seeded)
function emaSeries(values, period) {
  if (!Array.isArray(values) || values.length < period) return []
  const k = 2 / (period + 1)
  const out = new Array(values.length).fill(null)
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period
  out[period - 1] = prev
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k)
    out[i] = prev
  }
  return out
}

// Average True Range — volatility in absolute price units.
function atr(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) return null
  const trs = []
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]
    const p = candles[i - 1]
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close)
    )
    trs.push(tr)
  }
  // Wilder's smoothing
  let prev = trs.slice(0, period).reduce((a, b) => a + b, 0) / period
  for (let i = period; i < trs.length; i++) {
    prev = (prev * (period - 1) + trs[i]) / period
  }
  return prev
}

// Trend regime from EMA stack + price location. Returns a signed strength
// in [-1, 1] plus a label.
function trendRegime(closes) {
  if (!Array.isArray(closes) || closes.length < 50) {
    return { strength: 0, label: '数据不足', ema20: null, ema50: null, slopePct: null }
  }
  const ema20 = ema(closes, 20)
  const ema50 = ema(closes, 50)
  const px = closes[closes.length - 1]
  const e20s = emaSeries(closes, 20)
  // slope of ema20 over last ~6 bars, normalised to %
  const back = e20s[e20s.length - 7] ?? null
  const slopePct = back && ema20 ? (ema20 - back) / back : null

  let strength = 0
  if (ema20 != null && ema50 != null) {
    if (ema20 > ema50) strength += 0.4
    else strength -= 0.4
    if (px > ema20) strength += 0.3
    else strength -= 0.3
  }
  if (slopePct != null) {
    strength += Math.max(-0.3, Math.min(0.3, slopePct * 30))
  }
  strength = Math.max(-1, Math.min(1, strength))

  let label
  const a = Math.abs(strength)
  if (a < 0.25) label = '震荡/无趋势'
  else if (strength > 0) label = a > 0.7 ? '强势上行' : '温和上行'
  else label = a > 0.7 ? '强势下行' : '温和下行'

  return { strength, label, ema20, ema50, slopePct }
}

// Volume confirmation: last bar volume vs recent average.
function volumeConfirm(candles, lookback = 20) {
  if (!Array.isArray(candles) || candles.length < lookback + 1) return null
  const vols = candles.map((c) => c.volume || 0)
  const last = vols[vols.length - 1]
  const avg = vols.slice(-lookback - 1, -1).reduce((a, b) => a + b, 0) / lookback
  if (!avg) return null
  return { last, avg, ratio: last / avg }
}

// Order-book imbalance near the mid price. Positive = bid-heavy (support).
function orderBookImbalance(bids, asks, depthPct = 0.01) {
  if (!Array.isArray(bids) || !Array.isArray(asks) || !bids.length || !asks.length) return null
  const bestBid = bids[0].price
  const bestAsk = asks[0].price
  const mid = (bestBid + bestAsk) / 2
  const lo = mid * (1 - depthPct)
  const hi = mid * (1 + depthPct)
  let bidVol = 0
  let askVol = 0
  for (const b of bids) {
    if (b.price >= lo) bidVol += (b.amount || 0) * b.price
  }
  for (const a of asks) {
    if (a.price <= hi) askVol += (a.amount || 0) * a.price
  }
  const total = bidVol + askVol
  if (!total) return null
  return {
    bid_usd: bidVol,
    ask_usd: askVol,
    imbalance: (bidVol - askVol) / total, // [-1, 1]
    spread_bps: ((bestAsk - bestBid) / mid) * 10000,
    // 快照覆盖：接口只返回有限档位时，±1% 并没有被完整覆盖，失衡读数不可靠
    levels_bid: bids.length,
    levels_ask: asks.length,
    covered_bid_pct: ((mid - bids[bids.length - 1].price) / mid) * 100,
    covered_ask_pct: ((asks[asks.length - 1].price - mid) / mid) * 100,
    window_pct: depthPct * 100,
    partial: (mid - bids[bids.length - 1].price) / mid < depthPct * 0.9 || (asks[asks.length - 1].price - mid) / mid < depthPct * 0.9,
  }
}

// Funding-rate trend over a recent window. Returns avg + slope sign.
function fundingTrend(history) {
  if (!Array.isArray(history) || history.length < 3) return null
  const rates = history.map((h) => h.funding_rate).filter((r) => typeof r === 'number')
  if (rates.length < 3) return null
  const avg = rates.reduce((a, b) => a + b, 0) / rates.length
  const half = Math.floor(rates.length / 2)
  const firstAvg = rates.slice(0, half).reduce((a, b) => a + b, 0) / half
  const lastAvg = rates.slice(-half).reduce((a, b) => a + b, 0) / half
  return { avg, rising: lastAvg > firstAvg, last: rates[rates.length - 1], delta: lastAvg - firstAvg }
}

module.exports = { ema, emaSeries, atr, trendRegime, volumeConfirm, orderBookImbalance, fundingTrend }
