// Shared 主力套路识别 (smart-money playbook) signal fetcher.
// Extracted from routes/playbook.js so BOTH the /api/playbook route AND the
// auto-trading brain (routes/signal.js) can consume the same detection without
// going through HTTP. Returns the raw building blocks + detectPlaybook result.
//
// 一级市场 = 现货盘口 + ETF 机构流；二级市场 = 永续持仓/资金费/强平。

const { dataApi } = require('@surf-ai/sdk/server')
const { safe, safeTimeout, resolvePerpPair } = require('./pair')
const { isXStock } = require('./xstocks')
const {
  buildFlow,
  getFuturesBoard,
  getFuturesRow,
  buildLiquidation24h,
  buildPerpPositions,
} = require('./marketFlow')
const { detectPlaybook, summarizeEtf } = require('./playbook')
const { okxFuturesRow, okxDepth, okxSpotDepth, okxKlines } = require('./okxBackup')
const { getVenueOi } = require('./oiVenues')

const ETF_SYMBOLS = new Set(['BTC', 'ETH'])
const LEVELS = 50

// Fetch live one/two-level market data for `symbol` and classify it into named
// tactics. Returns { available, ...rawBlocks, dominant, market_split, tactics, etf }.
// xStocks (tokenized equities) have no perp/liquidation data → { available:false }.
async function getPlaybookSignal(symbol, exchange = 'binance') {
  const sym = (symbol || 'BTC').toString().toUpperCase()
  if (isXStock(sym)) {
    return { symbol: sym, available: false, reason: 'xstock' }
  }

  const resolved = await resolvePerpPair(sym, exchange).catch(() => ({ pair: `${sym}/USDT` }))
  const perpPair = resolved?.pair ?? `${sym}/USDT`
  const spotPair = `${sym}/USDT`

  const [futuresArr, spotDepthR, perpDepthR, liqExR, liqOrderR, etfR, dayR] = await Promise.all([
    getFuturesBoard(),
    safeTimeout(dataApi.exchange.depth({ pair: spotPair, type: 'spot', limit: LEVELS, exchange }), 4000),
    safeTimeout(dataApi.exchange.depth({ pair: perpPair, type: 'swap', limit: LEVELS, exchange }), 4000),
    safeTimeout(dataApi.market.liquidation_exchange_list({ symbol: sym, time_range: '24h' }), 4000),
    safeTimeout(dataApi.market.liquidation_order({ symbol: sym, limit: 60, min_amount: '50000', sort_by: 'timestamp', order: 'desc' }), 4000),
    ETF_SYMBOLS.has(sym)
      ? safeTimeout(dataApi.market.etf({ symbol: sym, sort_by: 'timestamp', order: 'desc' }), 4000)
      : Promise.resolve(null),
    safeTimeout(dataApi.exchange.klines({ pair: perpPair, interval: '1d', limit: 2, exchange, type: 'swap' }), 4000),
  ])

  const fut0 = getFuturesRow(futuresArr, sym)
  const fut = fut0 ?? (await okxFuturesRow(sym).catch(() => null))
  const venueOi = await safeTimeout(getVenueOi(sym), 15_000).catch(() => null)
  const perp = buildPerpPositions(fut, null, venueOi)

  let spotBook = Array.isArray(spotDepthR?.data) ? spotDepthR.data[0] : null
  if (!spotBook) spotBook = await okxSpotDepth(sym, LEVELS).catch(() => null)
  let perpBook = Array.isArray(perpDepthR?.data) ? perpDepthR.data[0] : null
  if (!perpBook) perpBook = await okxDepth(sym, LEVELS).catch(() => null)

  const spotFlow = buildFlow(spotBook, spotPair, LEVELS)
  const perpFlow = buildFlow(perpBook, perpPair, LEVELS)
  const liq24h = buildLiquidation24h(liqExR?.data)
  const liqOrders = Array.isArray(liqOrderR?.data) ? liqOrderR.data : []
  const etf = etfR ? summarizeEtf(etfR.data) : null

  let dayCandles = dayR?.data?.[0]?.candles ?? []
  if (!dayCandles.length) dayCandles = await okxKlines(sym, '1d', 2).catch(() => [])
  let change24h = null
  if (dayCandles.length) {
    const last = dayCandles[dayCandles.length - 1]
    change24h = last.open ? (last.close - last.open) / last.open : null
  }

  const result = detectPlaybook({
    symbol: sym, perp, spotFlow, perpFlow, liq24h, liqOrders, etf, change24h,
  })

  return {
    symbol: sym,
    exchange,
    available: true,
    change_24h: change24h,
    // raw blocks (route needs these for the full view / recent_trades)
    perp,
    spotFlow,
    perpFlow,
    liq24h,
    liqOrders,
    // detection result
    dominant: result.dominant,
    market_split: result.market_split,
    tactics: result.tactics,
    etf: result.etf,
  }
}

module.exports = { getPlaybookSignal }
