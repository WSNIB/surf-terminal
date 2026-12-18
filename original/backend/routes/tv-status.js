const { Router } = require('express')
const { isAuthed } = require('../lib/tradingview')

const router = Router()

// GET /api/tv-status → 是否已配置 TradingView 登录会话（决定指标/私有指标/回测是否可用）
router.get('/', (_req, res) => {
  res.json({
    authed: isAuthed(),
    features: {
      quotes: true, // 实时行情/K线：匿名可用
      search: true,
      indicators: isAuthed(), // 指标数值：需登录
      privateIndicators: isAuthed(), // 邀请制私有指标：需登录
      backtest: isAuthed(), // 策略回测报告：需登录
    },
    hint: isAuthed()
      ? null
      : '设置环境变量 TV_SESSION（sessionid cookie）与 TV_SIGNATURE（sessionid_sign cookie）即可解锁指标、私有指标与策略回测。',
  })
})

module.exports = router
