const { Router } = require('express')
const { getChart, humanizeError } = require('../lib/tradingview')

const router = Router()

// 兼容 1h / 4h / 1d 这类写法 → TradingView 内部编码（数字=分钟，D/W/M）
const TF_ALIAS = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '1d': 'D', '1w': 'W', '1M': 'M' }
const TF_OK = /^(\d{1,4}|[DWM]|\d{1,2}[DWM])$/

// GET /api/tv-chart?symbol=BINANCE:BTCUSDT&timeframe=60&range=200&type=
// 实时 K 线（含最新未收盘 bar）。timeframe: 1,5,15,60,240,D,W ; type: HeikinAshi/Renko...
router.get('/', async (req, res) => {
  const symbol = (req.query.symbol || 'BINANCE:BTCUSDT').toString()
  const tfRaw = (req.query.timeframe || '60').toString().trim()
  const timeframe = TF_ALIAS[tfRaw] ?? TF_ALIAS[tfRaw.toLowerCase()] ?? tfRaw.toUpperCase()
  if (!TF_OK.test(timeframe)) return res.status(400).json({ error: `不支持的周期：${tfRaw.slice(0, 12)}（可用 1/5/15/60/240/D/W 或 1h/4h/1d）`, periods: [] })
  const range = Math.min(5000, Math.max(1, Number(req.query.range) || 200))
  const type = req.query.type ? req.query.type.toString() : undefined
  try {
    const data = await getChart(symbol, timeframe, range, type)
    res.json({ symbol, timeframe, ...data })
  } catch (e) {
    res.status(502).json({ error: humanizeError(e.message || 'chart failed'), periods: [] })
  }
})

module.exports = router
