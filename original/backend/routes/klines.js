const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { resolvePerpPair, safeTimeout } = require('../lib/pair')
const { isXStock, getXStock } = require('../lib/xstocks')
const { fetchStockChart } = require('../lib/stockQuote')
const { isStock } = require('../lib/stocks')
const { okxKlines } = require('../lib/okxBackup')

const router = Router()

// Map our interval strings to Yahoo's accepted ones.
const YF_INTERVAL = {
  '5m': { interval: '5m', range: '5d' },
  '15m': { interval: '15m', range: '5d' },
  '1h': { interval: '60m', range: '1mo' },
  '4h': { interval: '1h', range: '3mo' }, // YF has no 4h; use 1h
  '1d': { interval: '1d', range: '6mo' },
  '1w': { interval: '1wk', range: '2y' },
}

router.get('/', async (req, res) => {
  try {
    const exchange = (req.query.exchange || 'binance').toString()
    const interval = (req.query.interval || '15m').toString()
    const limit = Math.min(Number(req.query.limit) || 96, 200)

    // xStocks + real stocks → Yahoo Finance
    const symbolQ = (req.query.symbol || '').toString()
    const xs = symbolQ && isXStock(symbolQ) ? getXStock(symbolQ) : null
    const stockTicker = !xs && symbolQ && (isStock(symbolQ) || req.query.kind === 'stock')
      ? symbolQ.toUpperCase()
      : null
    if (xs || stockTicker) {
      const yf = YF_INTERVAL[interval] || YF_INTERVAL['15m']
      const ticker = xs ? xs.underlying : stockTicker
      const { candles } = await fetchStockChart(ticker, yf.interval, yf.range)
      // Normalize timestamps to seconds to match Surf candle shape used by PriceChart
      const out = candles.slice(-limit).map((c) => ({
        timestamp: Math.floor(c.timestamp / 1000),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      }))
      return res.json({ pair: `${ticker}/USD`, interval, candles: out, source: 'yahoo' })
    }

    let pair = req.query.pair?.toString()
    const symbol = (req.query.symbol || (pair ? pair.split('/')[0] : 'BTC')).toString().toUpperCase()
    if (!pair) {
      const resolved = await resolvePerpPair(symbol, exchange)
      pair = resolved.pair
    }

    let candles = []
    try {
      const data = await safeTimeout(dataApi.exchange.klines({ pair, interval, limit, exchange, type: 'swap' }), 4000)
      candles = data?.data?.[0]?.candles ?? []
    } catch (e) {
      console.error('klines primary failed, falling back to OKX', e.message)
    }
    if (!candles.length) {
      const okx = await okxKlines(symbol, interval, limit)
      if (okx.length) return res.json({ pair, interval, candles: okx.slice(-limit), source: 'okx' })
    }
    res.json({ pair, interval, candles })
  } catch (e) {
    console.error('klines route error', e.message)
    res.status(500).json({ error: e.message || 'klines failed', candles: [] })
  }
})

module.exports = router
