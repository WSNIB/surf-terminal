const { Router } = require('express')
const { getQuote, humanizeError } = require('../lib/tradingview')

const router = Router()

// GET /api/tv-quote?symbol=BINANCE:BTCUSDT → 实时报价快照
router.get('/', async (req, res) => {
  const symbol = (req.query.symbol || 'BINANCE:BTCUSDT').toString()
  try {
    const data = await getQuote(symbol)
    res.json(data)
  } catch (e) {
    res.status(502).json({ error: humanizeError(e.message || 'quote failed') })
  }
})

module.exports = router
