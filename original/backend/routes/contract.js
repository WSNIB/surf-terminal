const { Router } = require('express')
const { buildContract, FIELDS, CONTRACT_VERSION } = require('../lib/contract')

const router = Router()

// GET /api/contract?symbol=SNDK[&levels=2][&raw=1]
//   raw=1 → 只返回契约 JSON 本体（给下游程序直接消费）
router.get('/', async (req, res) => {
  const symbol = String(req.query.symbol || '').trim()
  if (!symbol) return res.status(400).json({ error: 'symbol required' })
  try {
    const { contract, validation, pipeline } = await buildContract(symbol, { levels: req.query.levels })
    if (req.query.raw === '1') return res.json(contract)
    res.json({ version: CONTRACT_VERSION, contract, validation, pipeline, fields: FIELDS })
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e) })
  }
})

module.exports = router
