const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { XSTOCKS } = require('../lib/xstocks')
const { STOCKS } = require('../lib/stocks')

const router = Router()

// Featured xStocks always shown in the empty-query popular list (capped)
const FEATURED_XSTOCKS = ['SPYx', 'QQQx', 'SPCXx', 'NVDAx', 'TSLAx', 'COINx', 'MSTRx', 'AAPLx']
// Featured real stocks for the empty-query popular list
const FEATURED_STOCKS = ['AAPL', 'NVDA', 'TSLA', 'MSFT', 'SPY', 'QQQ', 'AMD', 'META']

// In-memory cache of the canonical perp list (refreshed every 60s)
let perpCache = { at: 0, list: [] }
const PERP_TTL = 60_000

async function getPerpList() {
  if (Date.now() - perpCache.at < PERP_TTL && perpCache.list.length) return perpCache.list
  try {
    const data = await dataApi.market.futures({})
    const list = (data?.data ?? []).map((p) => ({
      symbol: (p.symbol || '').toString().toUpperCase(),
      open_interest_usd: p.open_interest ?? null,
      volume_24h_usd: p.volume_24h ?? null,
      funding_rate: p.funding_rate ?? null,
      long_short_ratio: p.long_short_ratio ?? null,
    })).filter((p) => p.symbol)
    perpCache = { at: Date.now(), list }
    return list
  } catch (e) {
    console.warn('market-futures failed:', e.message)
    return perpCache.list
  }
}

function toXStockEntry(s) {
  return {
    symbol: s.symbol,
    name: s.name,
    logo: null,
    kind: 'xstock',
    underlying: s.underlying,
    sector: s.sector,
  }
}

function toPerpEntry(p) {
  return {
    symbol: p.symbol,
    name: p.symbol,
    logo: null,
    kind: 'perp',
    open_interest_usd: p.open_interest_usd,
    volume_24h_usd: p.volume_24h_usd,
    funding_rate: p.funding_rate,
  }
}

function matchXStocks(q) {
  const needle = q.toLowerCase()
  return XSTOCKS.filter((s) => {
    return (
      s.symbol.toLowerCase().includes(needle) ||
      s.underlying.toLowerCase().includes(needle) ||
      s.name.toLowerCase().includes(needle) ||
      s.sector.toLowerCase().includes(needle)
    )
  })
}

function toStockEntry(s) {
  return {
    symbol: s.symbol,
    name: s.name,
    logo: null,
    kind: 'stock',
    sector: s.sector,
    asset_class: s.assetclass,
  }
}

function matchStocks(q) {
  const needle = q.toLowerCase()
  return STOCKS.filter((s) => {
    return (
      s.symbol.toLowerCase().includes(needle) ||
      s.name.toLowerCase().includes(needle) ||
      (s.sector && s.sector.toLowerCase().includes(needle))
    )
  })
}

router.get('/', async (req, res) => {
  try {
    const q = (req.query.q || '').toString().trim()
    const perps = await getPerpList()

    if (!q) {
      // Top 10 perps by 24h volume + featured real stocks + featured xStocks
      const topPerps = perps
        .slice()
        .sort((a, b) => (b.volume_24h_usd || 0) - (a.volume_24h_usd || 0))
        .slice(0, 10)
        .map(toPerpEntry)
      const featuredStocks = FEATURED_STOCKS.map((sym) => STOCKS.find((s) => s.symbol === sym))
        .filter(Boolean)
        .map(toStockEntry)
      const featured = FEATURED_XSTOCKS.map((sym) => XSTOCKS.find((s) => s.symbol === sym))
        .filter(Boolean)
        .map(toXStockEntry)
      return res.json([...topPerps, ...featuredStocks, ...featured])
    }

    // Aliases: typing "stock" / "股票" surfaces real stocks first, then xStocks
    const ql = q.toLowerCase()
    if (['stock', 'stocks', 'equity', '股票', '美股'].includes(ql)) {
      return res.json([...STOCKS.map(toStockEntry), ...XSTOCKS.map(toXStockEntry)])
    }
    if (['xstock', 'xstocks', '代币股', '代币化股票'].includes(ql)) {
      return res.json(XSTOCKS.map(toXStockEntry))
    }
    if (['etf', 'fund', 'index', '基金'].includes(ql)) {
      const stockEtfs = STOCKS.filter((s) => s.assetclass === 'etf').map(toStockEntry)
      const xEtfs = XSTOCKS.filter((s) => s.sector.includes('ETF') || s.sector.includes('债券') || s.sector.includes('商品')).map(toXStockEntry)
      return res.json([...stockEtfs, ...xEtfs])
    }
    if (['perp', 'perps', 'futures', 'contract', '合约'].includes(ql)) {
      // Show top 50 perps when user explicitly searches for "futures"
      return res.json(
        perps
          .slice()
          .sort((a, b) => (b.volume_24h_usd || 0) - (a.volume_24h_usd || 0))
          .slice(0, 50)
          .map(toPerpEntry),
      )
    }

    const xstockMatches = matchXStocks(q).map(toXStockEntry)
    const stockMatches = matchStocks(q).map(toStockEntry)

    // 1) Match perp symbols directly (substring on canonical list)
    const QU = q.toUpperCase()
    const perpMatches = perps
      .filter((p) => p.symbol.includes(QU))
      .sort((a, b) => (b.volume_24h_usd || 0) - (a.volume_24h_usd || 0))
      .slice(0, 20)
      .map(toPerpEntry)

    // 2) Surf project search for broader name matches (logo, project id, …)
    let projectMatches = []
    try {
      const data = await dataApi.search.project({ q, limit: 12 })
      projectMatches = (data?.data ?? [])
        .map((p) => ({
          symbol: (p.symbol || p.ticker || '').toString().toUpperCase(),
          name: p.name || p.symbol || '',
          logo: p.logo || p.image || p.icon || null,
        }))
        .filter((p) => p.symbol && /^[A-Z0-9]{1,15}$/.test(p.symbol))
    } catch (e) {
      console.warn('surf project search failed:', e.message)
    }

    // Build perp-symbol index for O(1) tradeable lookup + stat enrichment
    const perpIndex = new Map(perps.map((p) => [p.symbol, p]))
    const seen = new Set(perpMatches.map((p) => p.symbol))

    const enrichedProjects = projectMatches
      .filter((p) => !seen.has(p.symbol))
      .map((p) => {
        const perp = perpIndex.get(p.symbol)
        if (perp) {
          seen.add(p.symbol)
          return {
            ...p,
            kind: 'perp',
            open_interest_usd: perp.open_interest_usd,
            volume_24h_usd: perp.volume_24h_usd,
            funding_rate: perp.funding_rate,
          }
        }
        return { ...p, kind: 'crypto' }
      })

    res.json([...perpMatches, ...stockMatches, ...enrichedProjects, ...xstockMatches])
  } catch (e) {
    console.error('search route error', e.message)
    res.status(500).json({ error: e.message || 'search failed' })
  }
})

module.exports = router
