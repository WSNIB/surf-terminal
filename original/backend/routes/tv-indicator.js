const { Router } = require('express')
const { getIndicatorData, isAuthed, humanizeError } = require('../lib/tradingview')

const router = Router()

// GET  /api/tv-indicator?symbol=&timeframe=&range=&id=STD;RSI&version=46.0
// POST /api/tv-indicator  { symbol, timeframe, range, id, version, inputs:{ in_0: 14 } }
// 加载一个指标脚本，返回绘图数值 + 若为策略则含回测报告(strategyReport)。需登录会话。
async function handle(req, res) {
  const src = req.method === 'POST' ? req.body : req.query
  const symbol = (src.symbol || 'BINANCE:BTCUSDT').toString()
  const timeframe = (src.timeframe || '60').toString()
  const range = Number(src.range) || 200
  const id = (src.id || '').toString()
  const version = src.version ? src.version.toString() : 'last'
  const inputs = src.inputs && typeof src.inputs === 'object' ? src.inputs : null

  if (!id) return res.status(400).json({ error: '缺少指标 id' })
  if (!isAuthed()) {
    return res.status(401).json({
      error: '加载指标需要 TradingView 登录会话。请设置 TV_SESSION / TV_SIGNATURE 环境变量。',
      needAuth: true,
    })
  }
  try {
    const data = await getIndicatorData(symbol, timeframe, range, id, version, inputs)
    res.json(data)
  } catch (e) {
    res.status(502).json({ error: humanizeError(e.message || 'indicator failed') })
  }
}

router.get('/', handle)
router.post('/', handle)

module.exports = router
