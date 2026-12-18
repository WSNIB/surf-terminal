// Hyperliquid public market data — auth-free, no API key required.
// metaAndAssetCtxs returns per-coin oracle/mark/mid price, open interest (base
// units), funding and 24h volume. We use it for the "Hyperliquid 行情指数 + 仓位"
// panel. Cached briefly so a frequent client poll doesn't hammer the endpoint.
const https = require('https')

const HL_URL = 'https://api.hyperliquid.xyz/info'
let cache = { at: 0, universe: null, ctx: null }
const TTL_MS = 5_000

function postJson(url, body, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = https.request(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
      (res) => {
        let d = ''
        res.on('data', (c) => (d += c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(d))
          } catch (e) {
            reject(new Error('HL parse failed'))
          }
        })
      },
    )
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('HL timeout')))
    req.write(payload)
    req.end()
  })
}

async function loadCtxs() {
  if (cache.ctx && Date.now() - cache.at < TTL_MS) return cache
  const j = await postJson(HL_URL, { type: 'metaAndAssetCtxs' })
  if (!Array.isArray(j) || j.length < 2) throw new Error('HL bad shape')
  cache = { at: Date.now(), universe: j[0]?.universe ?? [], ctx: j[1] ?? [] }
  return cache
}

const n = (v) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}

// Normalize one coin's context into USD-denominated fields.
function rowFromCtx(uni, ctx) {
  const mark = n(ctx.markPx)
  const oracle = n(ctx.oraclePx)
  const mid = n(ctx.midPx)
  const px = mark ?? oracle ?? mid
  const oiCoins = n(ctx.openInterest)
  const prevDay = n(ctx.prevDayPx)
  return {
    name: uni?.name ?? null,
    max_leverage: uni?.maxLeverage ?? null,
    oracle_px: oracle,
    mark_px: mark,
    mid_px: mid,
    oi_coins: oiCoins,
    oi_usd: oiCoins != null && px != null ? oiCoins * px : null,
    funding: n(ctx.funding),
    premium: n(ctx.premium),
    volume_24h_usd: n(ctx.dayNtlVlm),
    prev_day_px: prevDay,
    change_24h_pct: prevDay && px != null ? ((px - prevDay) / prevDay) * 100 : null,
    listed: true,
  }
}

// Hyperliquid uses bare coin tickers (BTC, ETH, SOL, HYPE…). Strip common
// quote suffixes so "BTC/USDT" or "BTCUSDT" still resolves.
function hlName(symbol) {
  return String(symbol || '')
    .toUpperCase()
    .replace(/[-/]?(USDT|USDC|USD|PERP|SWAP)$/g, '')
    .replace(/[-/].*$/, '')
    .trim()
}

async function hlRow(symbol) {
  try {
    const { universe, ctx } = await loadCtxs()
    const name = hlName(symbol)
    const i = universe.findIndex((u) => (u?.name || '').toUpperCase() === name)
    if (i < 0 || !ctx[i]) return { listed: false, name }
    return rowFromCtx(universe[i], ctx[i])
  } catch (e) {
    return { listed: false, error: e.message }
  }
}

// Top N perps by 24h notional volume — used for the Hyperliquid index overview.
async function hlTop(limit = 8) {
  try {
    const { universe, ctx } = await loadCtxs()
    const rows = universe
      .map((u, i) => (ctx[i] ? rowFromCtx(u, ctx[i]) : null))
      .filter((r) => r && !u_isDelisted(r))
      .sort((a, b) => (b.volume_24h_usd ?? 0) - (a.volume_24h_usd ?? 0))
      .slice(0, limit)
    return rows
  } catch {
    return []
  }
}
function u_isDelisted(r) {
  return r.oi_usd == null || r.mark_px == null
}

module.exports = { hlRow, hlTop, hlName }
