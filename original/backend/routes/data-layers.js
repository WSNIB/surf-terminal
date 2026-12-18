const { Router } = require('express')
const { getDataLayers, getEquityBatch } = require('../lib/dataLayers')

const router = Router()

// GET /api/data-layers?symbol=NVDA[&refresh=news|all][&interval=1h]
router.get('/', async (req, res) => {
  const symbol = String(req.query.symbol || '').trim()
  if (!symbol) return res.status(400).json({ error: 'symbol required' })
  try {
    res.json(await getDataLayers(symbol, { refresh: req.query.refresh, equity: req.query.kind === 'stock', interval: req.query.interval }))
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e) })
  }
})

// GET /api/data-layers/equity-batch?symbols=SNDK,MU,WDC  （最多 20 个）
router.get('/equity-batch', async (req, res) => {
  const symbols = String(req.query.symbols || '').split(',')
  try {
    res.json(await getEquityBatch(symbols))
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e) })
  }
})

module.exports = router
