const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')

// Venues that actually carry the symbol; missing ones simply return no rows.
const EXCHANGES = ['Binance', 'OKX', 'Gate', 'Bitget', 'Aster', 'Lighter']
const MIN_USD = '10000'
const TTL_MS = 90_000
const TTL_7D_MS = 5 * 60_000
const cache = new Map() // `${symbol}:${days}` -> { at, value }

// 窗口必须由 `from` 限定：只按 usd_value 排序而不带 from 时，上游返回的是整个保留期（≈6–7 天）
// 里最大的单子，"24h" 实际会变成 6 天多。这里带 from=cutoff，在窗口内按金额从大到小 offset 翻页，
// 拿回来后再按时间戳硬过滤一遍（防上游忽略 from）。
async function fetchVenue(symbol, exchange, { cutoffSec, maxPages }) {
  const rows = []
  let failed = false
  const call = (params) => safeTimeout(dataApi.market.liquidation_order(params).catch((e) => { console.warn('[liqLevels] 逐笔爆仓请求失败', exchange, e?.message); return null }), 8000).catch(() => null)
  for (let page = 0; page < maxPages; page++) {
    const params = {
      symbol,
      exchange,
      limit: 100,
      offset: page * 100,
      sort_by: 'usd_value',
      order: 'desc',
      min_amount: MIN_USD,
      from: String(cutoffSec),
    }
    let r = await call(params)
    if (!r) { await new Promise((ok) => setTimeout(ok, 2500)); r = await call(params) } // 限流退避后重试一次
    if (!r) { failed = true; break } // 重试仍失败：标记该所缺失，不能当成"没有爆仓"
    const batch = (r?.data ?? []).filter((x) => x && x.price > 0 && x.usd_value > 0)
    rows.push(...batch)
    if (batch.length < 100) break
  }
  return { exchange, failed, rows: rows.filter((x) => Number(x.timestamp) >= cutoffSec) }
}

// Group liquidations into price bands and keep the heaviest clusters per side.
function bucketize(rows, bandPct = 0.004, topN = 6) {
  if (!rows.length) return { long: [], short: [] }
  const prices = rows.map((r) => r.price).sort((a, b) => a - b)
  const mid = prices[Math.floor(prices.length / 2)]
  const step = Math.max(mid * bandPct, 1e-6)

  const build = (sideRows) => {
    const map = new Map()
    for (const r of sideRows) {
      const idx = Math.floor(r.price / step)
      const b = map.get(idx) ?? { low: idx * step, usd: 0, count: 0 }
      b.usd += r.usd_value
      b.count += 1
      map.set(idx, b)
    }
    return [...map.values()]
      .map((b) => ({
        low: b.low,
        high: b.low + step,
        center: b.low + step / 2,
        usd: b.usd,
        count: b.count,
      }))
      .sort((a, b) => b.usd - a.usd)
      .slice(0, topN)
  }

  const longRows = rows.filter((r) => r.side !== 'short')
  const shortRows = rows.filter((r) => r.side === 'short')
  const weighted = (arr) => {
    const tot = arr.reduce((s, r) => s + r.usd_value, 0)
    if (!tot) return null
    return arr.reduce((s, r) => s + r.price * r.usd_value, 0) / tot
  }

  return {
    long: build(longRows),
    short: build(shortRows),
    band_pct: step / mid,
    long_weighted_px: weighted(longRows),
    short_weighted_px: weighted(shortRows),
  }
}

async function getLiqLevels(symbol, days = 1) {
  const key = `${symbol.toUpperCase()}:${days}`
  const hit = cache.get(key)
  const ttl = days > 1 ? TTL_7D_MS : TTL_MS
  if (hit && Date.now() - hit.at < ttl) return hit.value

  // upstream retention sits just under 7 days — stay clear of the edge
  const spanSec = Math.min(days * 86400, 156 * 3600)
  const cutoffSec = Math.floor(Date.now() / 1000) - spanSec
  const maxPages = days > 1 ? 3 : 2
  let perVenue = []
  try {
    perVenue = await Promise.all(
      EXCHANGES.map((ex) =>
        fetchVenue(symbol.toUpperCase(), ex, { cutoffSec, maxPages }).catch(() => ({ exchange: ex, failed: true, rows: [] })),
      ),
    )
  } catch {
    perVenue = []
  }

  // de-dup across venues (same order fingerprint can surface twice)
  const seen = new Set()
  const rows = []
  const venuesFailed = perVenue.filter((v) => v.failed).map((v) => v.exchange)
  for (const v of perVenue) {
    for (const r of v.rows) {
      const id = r.order_id || `${r.exchange}:${r.timestamp}:${r.price}:${r.usd_value}`
      if (seen.has(id)) continue
      seen.add(id)
      rows.push(r)
    }
  }

  const bands = bucketize(rows)
  const longUsd = rows.filter((r) => r.side !== 'short').reduce((s, r) => s + r.usd_value, 0)
  const shortUsd = rows.filter((r) => r.side === 'short').reduce((s, r) => s + r.usd_value, 0)
  const tsList = rows.map((r) => r.timestamp).filter((t) => t > 0)

  const value = {
    available: rows.length > 0,
    window_days: days,
    window_hours: Math.round(spanSec / 3600),
    long_bands: bands.long,
    short_bands: bands.short,
    long_weighted_px: bands.long_weighted_px,
    short_weighted_px: bands.short_weighted_px,
    band_pct: bands.band_pct ?? null,
    long_usd: longUsd,
    short_usd: shortUsd,
    total_usd: longUsd + shortUsd,
    count: rows.length,
    min_usd: Number(MIN_USD),
    venues: [...new Set(rows.map((r) => r.exchange))],
    window: tsList.length ? { newest_ts: Math.max(...tsList), oldest_ts: Math.min(...tsList) } : null,
    // 实际覆盖跨度（小时）：最早一笔到现在；必须 ≤ window_hours，否则是窗口没生效
    span_hours: tsList.length ? Math.round(((Date.now() / 1000 - Math.min(...tsList)) / 3600) * 10) / 10 : null,
    cutoff_ts: cutoffSec,
    venues_failed: venuesFailed,
    partial: venuesFailed.length > 0,
    partial_note: venuesFailed.length ? `${venuesFailed.join('、')} 本次取数失败（多为上游限流），以下样本缺这几所，稍后自动重取` : null,
    sample_note: `每所取窗口内金额最大的前 ${maxPages * 100} 笔（单笔 ≥ $${Number(MIN_USD).toLocaleString('en-US')}），是逐笔样本，不等于全市场清算总额`,
  }
  // 全空或有所失败（多半是上游限流）：只短暂缓存 10 秒，避免把"拿不到"当成"没有爆仓"长时间挂着
  cache.set(key, { at: rows.length && !venuesFailed.length ? Date.now() : Date.now() - ttl + 10_000, value })
  return value
}

/**
 * Compare where liquidations clustered in the last 24h against the full week.
 * A rising long weighted price means the long-liquidation mass moved up
 * (positions being rebuilt at higher prices); the reverse means it slid down.
 */
async function getLiqShift(symbol) {
  const [d1, d7] = await Promise.all([
    getLiqLevels(symbol, 1).catch(() => null),
    getLiqLevels(symbol, 7).catch(() => null),
  ])
  if (!d1?.available || !d7?.available) return null
  const diff = (a, b) => (a != null && b != null ? ((a - b) / b) * 100 : null)
  return {
    long_shift_pct: diff(d1.long_weighted_px, d7.long_weighted_px),
    short_shift_pct: diff(d1.short_weighted_px, d7.short_weighted_px),
    w1: { long: d1.long_weighted_px, short: d1.short_weighted_px },
    w7: { long: d7.long_weighted_px, short: d7.short_weighted_px },
  }
}

module.exports = { getLiqLevels, getLiqShift }
