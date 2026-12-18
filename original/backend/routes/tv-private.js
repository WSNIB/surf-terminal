const { Router } = require('express')
const { listPrivateIndicators, isAuthed, humanizeError } = require('../lib/tradingview')

const router = Router()

// GET /api/tv-private → 当前登录账号的私有/邀请制/已保存指标列表。需登录会话。
router.get('/', async (_req, res) => {
  if (!isAuthed()) {
    return res.status(401).json({
      error: '读取私有指标需要 TradingView 登录会话。请设置 TV_SESSION / TV_SIGNATURE 环境变量。',
      needAuth: true,
      indicators: [],
    })
  }
  try {
    const indicators = await listPrivateIndicators()
    res.json({ indicators, count: indicators.length })
  } catch (e) {
    res.status(502).json({ error: humanizeError(e.message || 'private indicators failed'), indicators: [] })
  }
})

module.exports = router
