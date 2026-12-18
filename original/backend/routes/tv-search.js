const { Router } = require('express')
const { searchMarkets, searchIndicators, humanizeError } = require('../lib/tradingview')

const router = Router()

// GET /api/tv-search?q=BTC&type=market|indicator
router.get('/', async (req, res) => {
  const q = (req.query.q || '').toString().trim()
  const type = (req.query.type || 'market').toString()
  if (!q) return res.json({ results: [] })
  try {
    const results = type === 'indicator' ? await searchIndicators(q) : await searchMarkets(q)
    res.json({ type, query: q, results })
  } catch (e) {
    res.status(502).json({ error: humanizeError(e.message || 'search failed'), results: [] })
  }
})

module.exports = router
