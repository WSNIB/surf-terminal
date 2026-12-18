// /api/liq-map?symbol=ETH —— 多/空清算带地图（未触发的潜在强平位置，按价格带 + 杠杆构成）
const { Router } = require('express')
const { getLiqMap } = require('../lib/liqMap')

const router = Router()

router.get('/', async (req, res) => {
  const symbol = String(req.query.symbol || '').trim()
  if (!symbol) return res.status(400).json({ error: 'symbol required' })
  try {
    res.json(await getLiqMap(symbol))
  } catch (e) {
    res.status(502).json({ symbol, available: false, error: String(e?.message || e) })
  }
})

module.exports = router
