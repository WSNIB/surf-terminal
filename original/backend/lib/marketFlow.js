// Shared market-microstructure helpers used by the 全网多空 (longshort) and
// 主力套路 (playbook) routes. Keeps the futures board cached once and normalizes
// order-book depth + liquidation aggregates into buy/sell (多/空) USD notionals.
const { dataApi } = require('@surf-ai/sdk/server')
const { safe, safeTimeout } = require('./pair')

const EXCHANGE_ALL = 'all'

// Order-book levels come as {price, amount} objects or [price, amount] tuples.
function lvlPrice(l) {
  return Number(l?.price ?? (Array.isArray(l) ? l[0] : 0)) || 0
}
function lvlAmount(l) {
  return Number(l?.amount ?? (Array.isArray(l) ? l[1] : 0)) || 0
}

// Best (top-of-book) price on a side, ignoring zero/blank rows.
function bestPrice(levels) {
  if (!Array.isArray(levels)) return 0
  for (const l of levels) {
    const p = lvlPrice(l)
    if (p > 0) return p
  }
  return 0
}

// Sum notional USD, optionally only counting levels within `band` of mid price.
// Summing ALL 50 raw levels lets a single wall parked several % away from price
// dominate the total and produce a wildly lopsided (and misleading) 多空 reading.
// Restricting to the actionable band around mid is what exchanges report as
// "depth within X%" and gives a realistic buy/sell pressure picture.
function sumDepthUsd(levels, mid, band) {
  if (!Array.isArray(levels)) return 0
  const lo = mid && band ? mid * (1 - band) : -Infinity
  const hi = mid && band ? mid * (1 + band) : Infinity
  return levels.reduce((acc, l) => {
    const price = lvlPrice(l)
    if (price < lo || price > hi) return acc
    return acc + price * lvlAmount(l)
  }, 0)
}

// Largest single resting order on each side (USD) — used to flag spoof/iceberg walls.
function biggestWall(levels) {
  if (!Array.isArray(levels)) return 0
  let max = 0
  for (const l of levels) {
    const usd = lvlPrice(l) * lvlAmount(l)
    if (usd > max) max = usd
  }
  return max
}

// Depth band around mid used for the 多空 imbalance (±2%). Distant walls beyond
// this are reported separately as walls, not folded into the sentiment number.
const DEPTH_BAND = 0.02

// Normalize an order book into buy(long) vs sell(short) notional USD.
function buildFlow(book, pair, levels) {
  if (!book) return null
  const bestBid = bestPrice(book.bids)
  const bestAsk = bestPrice(book.asks)
  const mid = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : bestBid || bestAsk || 0
  const bidUsd = sumDepthUsd(book.bids, mid, DEPTH_BAND)
  const askUsd = sumDepthUsd(book.asks, mid, DEPTH_BAND)
  const total = bidUsd + askUsd
  return {
    bid_usd: bidUsd,
    ask_usd: askUsd,
    bid_share: total > 0 ? bidUsd / total : null,
    ask_share: total > 0 ? askUsd / total : null,
    imbalance: total > 0 ? (bidUsd - askUsd) / total : null,
    top_bid_wall_usd: biggestWall(book.bids),
    top_ask_wall_usd: biggestWall(book.asks),
    band_pct: DEPTH_BAND,
    mid_price: mid || null,
    levels,
    pair,
  }
}

// The futures board is the whole market (1000+ symbols) — cache it briefly so a
// frequent client poll doesn't re-pull megabytes every time just to pick rows.
let futuresCache = { at: 0, data: null }
const FUTURES_TTL_MS = 30_000
async function getFuturesBoard() {
  if (futuresCache.data && Date.now() - futuresCache.at < FUTURES_TTL_MS) return futuresCache.data
  const r = await safeTimeout(dataApi.market.futures({ sort_by: 'open_interest', order: 'desc' }), 4000)
  const data = r?.data ?? null
  if (data) futuresCache = { at: Date.now(), data }
  // 偶发超时：10 分钟内的上一份全市场快照仍可用，避免下游口径忽高忽低
  if (!data && futuresCache.data && Date.now() - futuresCache.at < 10 * 60_000) return futuresCache.data
  return data
}

function getFuturesRow(futuresArr, symbol) {
  const up = symbol.toUpperCase()
  return (futuresArr ?? []).find((f) => (f?.symbol || '').toUpperCase() === up) ?? null
}

// Aggregate the 24h liquidation-by-exchange list into All + per-venue long/short USD.
function buildLiquidation24h(liqArr) {
  const arr = liqArr ?? []
  const venues = arr
    .filter((x) => (x?.exchange || '').toLowerCase() !== EXCHANGE_ALL)
    .map((x) => ({
      exchange: x.exchange,
      long_usd: x.long_liquidation_usd ?? 0,
      short_usd: x.short_liquidation_usd ?? 0,
      total_usd: x.liquidation_usd ?? (x.long_liquidation_usd ?? 0) + (x.short_liquidation_usd ?? 0),
    }))
    .sort((a, b) => b.total_usd - a.total_usd)

  // Prefer the upstream "All" aggregate; if it's absent (partial upstream
  // response) synthesize it from the per-venue rows so the panel never blanks.
  let all = arr.find((x) => (x?.exchange || '').toLowerCase() === EXCHANGE_ALL) ?? null
  let longUsd = all?.long_liquidation_usd
  let shortUsd = all?.short_liquidation_usd
  let total = all?.liquidation_usd
  if (longUsd == null || shortUsd == null) {
    if (!venues.length) return null
    longUsd = venues.reduce((s, v) => s + v.long_usd, 0)
    shortUsd = venues.reduce((s, v) => s + v.short_usd, 0)
  }
  if (total == null) total = longUsd + shortUsd
  if (!(total > 0)) return null

  return {
    long_usd: longUsd,
    short_usd: shortUsd,
    total_usd: total,
    long_share: total > 0 ? longUsd / total : null,
    short_share: total > 0 ? shortUsd / total : null,
    venues: venues.slice(0, 6),
    venues_n: venues.length,
  }
}

// 永续持仓（P0-1）：OI 是单边名义——多头名义 = 空头名义 = OI。
// oi_usd 用各所 open_interest_usd 逐家求和（venueOi），不再用看板聚合值（看板口径 = 多 + 空，双计）。
// long_usd / short_usd 只是「按持仓额比 position_lsr 拆分」的占比展示，两者之和 = oi_usd（不是 2×OI）。
function buildPerpPositions(fut, accountLsr, venueOi) {
  const oiUsd = venueOi?.oi_usd > 0 ? venueOi.oi_usd : null
  if (!oiUsd) return null
  const positionLsr = fut?.long_short_ratio ?? null
  const r = positionLsr ?? 1
  const longShare = r / (r + 1)
  return {
    oi_usd: oiUsd,
    oi_venue: venueOi.oi_venue,
    oi_basis: '单边名义：各所 open_interest_usd 求和',
    oi_venues: venueOi.venues.map(({ venue, name, usd, ref_usd, included, note }) => ({ venue, name, usd, ref_usd: ref_usd ?? null, included, note: note ?? null })),
    long_notional_usd: oiUsd,
    short_notional_usd: oiUsd,
    position_lsr: positionLsr,
    position_lsr_label: '持仓额比（多头持仓额 / 空头持仓额，看板口径）',
    long_short_ratio: positionLsr, // 兼容旧字段 = position_lsr
    long_usd: oiUsd * longShare,
    short_usd: oiUsd * (1 - longShare),
    split_basis: 'position_lsr',
    long_share: longShare,
    short_share: 1 - longShare,
    funding_rate: fut?.funding_rate ?? null,
    funding_venue: fut?.funding_rate != null ? '全网看板加权' : null,
    volume_24h_usd: fut?.volume_24h ?? null,
    account_lsr: accountLsr,
    account_lsr_label: '账户数比（多头账户数 / 空头账户数）',
    updated_at: fut?.updated_at ?? null,
  }
}

module.exports = {
  EXCHANGE_ALL,
  sumDepthUsd,
  biggestWall,
  buildFlow,
  getFuturesBoard,
  getFuturesRow,
  buildLiquidation24h,
  buildPerpPositions,
}
