const { Router } = require('express')
const { isXStock } = require('../lib/xstocks')
const { fmtUsd } = require('../lib/playbook')
const { getPlaybookSignal } = require('../lib/playbookSignal')

const router = Router()

// Tag each recent large liquidation ("每笔交易") with the tactic it feeds.
function tagLiquidation(o) {
  // A forced long liquidation = a leveraged long got wiped (price dumped through
  // their stop) → fuels 多头猎杀/踩踏. A short liquidation = 空头被逼空。
  if (o.side === 'long') return { tag: '多头踩踏', layer: '二级', note: '杠杆多单被强平砸盘' }
  return { tag: '空头逼空', layer: '二级', note: '杠杆空单被强平助涨' }
}

// GET /api/playbook?symbol=BTC
// 主力套路识别：把一级市场(现货盘口+ETF机构流)与二级市场(永续持仓/资金费/强平)
// 的实时数据翻译成有名字的交易套路，附上数据证据与背后逻辑。
router.get('/', async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'BTC').toString().toUpperCase()
    const exchange = (req.query.exchange || 'binance').toString()

    if (isXStock(symbol)) {
      return res.json({
        symbol,
        available: false,
        reason: 'xstock',
        message: 'xStocks 股票化代币没有加密永续与全网强平数据，无法做一级/二级套路识别。请查看「关于此 xStock」卡片的溢价/折价与足额抵押。',
      })
    }

    const sig = await getPlaybookSignal(symbol, exchange)
    if (!sig.available) {
      return res.json({ symbol, available: false, reason: sig.reason ?? 'unavailable' })
    }

    // 每笔交易视图：最近大额强平，逐笔标注套路
    const recentTrades = sig.liqOrders.slice(0, 20).map((o) => {
      const t = tagLiquidation(o)
      return {
        order_id: o.order_id,
        exchange: o.exchange,
        symbol: o.symbol,
        price: o.price,
        usd_value: o.usd_value,
        usd_label: fmtUsd(o.usd_value),
        side: o.side,
        timestamp: o.timestamp,
        tag: t.tag,
        layer: t.layer,
        note: t.note,
      }
    })

    res.json({
      symbol,
      exchange,
      available: true,
      timestamp: Date.now(),
      change_24h: sig.change_24h,
      dominant: sig.dominant,
      market_split: sig.market_split,
      tactics: sig.tactics,
      etf: sig.etf,
      perp: sig.perp,
      spot: sig.spotFlow,
      liquidation: sig.liq24h,
      recent_trades: recentTrades,
    })
  } catch (e) {
    console.error('playbook route error', e)
    res.status(500).json({ error: e.message || 'playbook failed' })
  }
})

module.exports = router
