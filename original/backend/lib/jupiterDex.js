// Jupiter DEX live pricing for xStocks.
// xStocks trade 24/7 on Solana — after US market close the underlying stock
// price is frozen but the on-chain DEX price keeps moving. This is what users
// actually see when they swap on Jupiter / Kamino / Raydium.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Surf-Studio/1.0'

const cache = new Map()
const TTL = 8_000 // refresh slightly faster than UI's 15s refetch

async function fetchJupXStock(symbol) {
  const key = symbol.toUpperCase()
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.payload

  // Search returns the verified xStock first
  const url = `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(symbol)}`
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } })
  if (!r.ok) throw new Error(`jupiter ${r.status}`)
  const arr = await r.json()
  // Pick the exact-symbol match (case sensitive — xStocks always end in lowercase x)
  const m = (arr || []).find((t) => t.symbol === symbol) || (arr || [])[0]
  if (!m) return null

  const stats24 = m.stats24h || {}
  // Jupiter `priceChange` already in percent; convert to fraction for our format
  const change24 = stats24.priceChange != null ? stats24.priceChange / 100 : null
  const volume24 = (stats24.buyVolume || 0) + (stats24.sellVolume || 0)

  const payload = {
    mint: m.id,
    symbol: m.symbol,
    name: m.name,
    price: m.usdPrice ?? null,
    liquidity_usd: m.liquidity ?? null,
    mcap_usd: m.mcap ?? null,
    fdv_usd: m.fdv ?? null,
    change_24h: change24,
    volume_24h_usd: volume24,
    num_traders_24h: stats24.numTraders ?? null,
    holder_count: m.holderCount ?? null,
    stats: {
      h1: m.stats1h?.priceChange != null ? m.stats1h.priceChange / 100 : null,
      h6: m.stats6h?.priceChange != null ? m.stats6h.priceChange / 100 : null,
    },
  }
  cache.set(key, { at: Date.now(), payload })
  return payload
}

module.exports = { fetchJupXStock }
