const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('../lib/pair')
const { okxDepth } = require('../lib/okxBackup')

const router = Router()

router.get('/', async (req, res) => {
  try {
    const pair = (req.query.pair || 'BTC/USDT').toString()
    const exchange = (req.query.exchange || 'binance').toString()
    const symbol = (req.query.symbol || pair.split('/')[0] || 'BTC').toString().toUpperCase()
    // Binance only accepts a fixed set of depth limits — snap to the nearest valid one ≥ requested.
    const VALID = [5, 10, 20, 50, 100, 500, 1000]
    const want = Number(req.query.limit) || 20
    const limit = VALID.find((v) => v >= want) ?? 50
    let item = null
    try {
      const data = await safeTimeout(dataApi.exchange.depth({ pair, exchange, limit, type: 'swap' }), 4000)
      item = Array.isArray(data?.data) ? data.data[0] : data?.data
    } catch (e) {
      console.error('depth primary failed, falling back to OKX', e.message)
    }
    if (!item?.bids?.length && !item?.asks?.length) {
      const okx = await okxDepth(symbol, want)
      if (okx && (okx.bids.length || okx.asks.length)) {
        return res.json({ pair, exchange, bids: okx.bids, asks: okx.asks, timestamp: Date.now(), source: 'okx' })
      }
    }
    res.json({
      pair,
      exchange,
      bids: item?.bids ?? [],
      asks: item?.asks ?? [],
      timestamp: item?.timestamp ?? Date.now(),
    })
  } catch (e) {
    console.error('depth route error', e.message)
    res.status(500).json({ error: e.message || 'depth failed', bids: [], asks: [] })
  }
})

module.exports = router
