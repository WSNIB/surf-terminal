require('./fetchDedup') // 上游请求合并（须在任何上游调用之前安装）
const { dataApi } = require('@surf-ai/sdk/server')

// Symbols Binance lists with a 1000x multiplier on perps because the unit price is too small
const BIG_NUMBER_PERP = new Set([
  'PEPE', 'SHIB', 'BONK', 'FLOKI', 'XEC', 'LUNC', 'RATS', 'SATS', 'CAT', 'CHEEMS',
  'MOG', 'TURBO', 'X', 'WHY', 'NEIRO', 'WIF',
])

async function safe(p) {
  try { return await p } catch { return null }
}

// Like `safe`, but also bounds the wait: if the upstream (Surf) hangs or slow-504s,
// resolve null after `ms` so callers fall through to backup sources fast instead of
// blocking the whole route for minutes. The underlying request is abandoned (its
// eventual rejection is swallowed to avoid unhandled-rejection noise).
function safeTimeout(p, ms = 4000) {
  return Promise.race([
    Promise.resolve(p).catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ])
}

/**
 * Resolve a symbol → a real perp pair that the data API recognises.
 * Tries `SYMBOL/USDT` swap first; falls back to `1000SYMBOL/USDT` for low-unit-price meme coins.
 * Returns { pair, perp } so callers can reuse the snapshot we just fetched.
 */
async function resolvePerpPair(symbol, exchange = 'binance') {
  const candidates = [
    `${symbol}/USDT`,
    BIG_NUMBER_PERP.has(symbol) ? `1000${symbol}/USDT` : null,
    // also fall back to the 1000-prefix for unknown small-cap tickers
    !BIG_NUMBER_PERP.has(symbol) && symbol.length <= 6 ? `1000${symbol}/USDT` : null,
  ].filter(Boolean)

  for (const pair of candidates) {
    const r = await safeTimeout(dataApi.exchange.perp({ pair, exchange }), 3500)
    if (r?.data?.funding?.mark_price != null) {
      return { pair, perp: r }
    }
  }
  // last attempt: return the standard pair, even if perp lookup failed,
  // so downstream calls still go through and the UI shows "—" rather than crashing
  return { pair: `${symbol}/USDT`, perp: null }
}

module.exports = { resolvePerpPair, safe, safeTimeout }
