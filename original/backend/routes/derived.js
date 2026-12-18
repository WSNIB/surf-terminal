const { Router } = require('express')
const { getDataLayers } = require('../lib/dataLayers')

const router = Router()

// GET /api/derived?symbol=SNDK —— 3. 派生指标 + 四读数判读
router.get('/', async (req, res) => {
  const symbol = String(req.query.symbol || '').trim()
  if (!symbol) return res.status(400).json({ error: 'symbol required' })
  try {
    const d = await getDataLayers(symbol, { refresh: req.query.refresh })
    res.json({ symbol: d.symbol, base: d.base, kind: d.kind, ...(d.derived ?? { available: false, reason: '派生指标计算失败' }) })
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e) })
  }
})

module.exports = router
