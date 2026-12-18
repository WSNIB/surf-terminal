// /api/stock-oi?symbol=NVDA —— 股票永续 OI + 「价格新高 + OI 回升」信号
const { Router } = require('express')
const { getStockOi } = require('../lib/stockOi')

const router = Router()

router.get('/', async (req, res) => {
  try {
    const symbol = (req.query.symbol || '').toString()
    if (!symbol) return res.status(400).json({ error: 'symbol required' })
    res.json(await getStockOi(symbol))
  } catch (e) {
    res.status(502).json({ available: false, error: e.message })
  }
})

module.exports = router
