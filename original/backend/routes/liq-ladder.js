const { Router } = require('express')
const { getLiqLadder } = require('../lib/liqLadder')

const router = Router()

// GET /api/liq-ladder?symbol=SNDK[&bucket=25&near_bucket=10&refresh=1]
router.get('/', async (req, res) => {
  const symbol = String(req.query.symbol || '').trim()
  if (!symbol) return res.status(400).json({ error: 'symbol required' })
  try {
    res.json(await getLiqLadder(symbol, { bucket: req.query.bucket, near_bucket: req.query.near_bucket, refresh: !!req.query.refresh, calib: req.query.calib !== '0' }))
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e) })
  }
})

module.exports = router
