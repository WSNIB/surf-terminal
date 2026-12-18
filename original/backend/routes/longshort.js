const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { safe, safeTimeout, resolvePerpPair } = require('../lib/pair')
const { isXStock } = require('../lib/xstocks')
const { okxFuturesRow, okxDepth, okxSpotDepth } = require('../lib/okxBackup')
const { getVenueOi } = require('../lib/oiVenues')
const { createAsserts } = require('../lib/asserts')
const { checkLongShort, mergeInvariants } = require('../lib/invariants')
const {
  buildFlow,
  getFuturesBoard,
  getFuturesRow,
  buildLiquidation24h,
  buildPerpPositions,
} = require('../lib/marketFlow')

const router = Router()

// GET /api/longshort?symbol=BTC
// 全网多空：一级市场(现货盘口买卖盘) + 二级市场(全网永续持仓 + 永续盘口) + 全网强平多空。
router.get('/', async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'BTC').toString().toUpperCase()
    const exchange = (req.query.exchange || 'binance').toString()

    if (isXStock(symbol)) {
      return res.json({
        symbol,
        available: false,
        reason: 'xstock',
        message: 'xStocks 股票化代币没有加密永续合约与全网多空盘面；请查看「关于此 xStock」卡片里的现货溢价/折价与足额抵押信息。',
      })
    }

    const resolved = await resolvePerpPair(symbol, exchange).catch(() => ({ pair: `${symbol}/USDT` }))
    const perpPair = resolved?.pair ?? `${symbol}/USDT`
    const spotPair = `${symbol}/USDT`
    const LEVELS = 50

    const [futuresArr, spotDepthR, perpDepthR, liqExR, lsrR, venueOi] = await Promise.all([
      getFuturesBoard(),
      safeTimeout(dataApi.exchange.depth({ pair: spotPair, type: 'spot', limit: LEVELS, exchange }), 4000),
      safeTimeout(dataApi.exchange.depth({ pair: perpPair, type: 'swap', limit: LEVELS, exchange }), 4000),
      safeTimeout(dataApi.market.liquidation_exchange_list({ symbol, time_range: '24h', sort_by: 'liquidation_usd', order: 'desc' }), 6000),
      safeTimeout(dataApi.exchange.long_short_ratio({ pair: perpPair, interval: '1h', limit: 1, exchange }), 4000),
      safeTimeout(getVenueOi(symbol), 15_000).catch(() => null),
    ])

    // 二级市场：全网永续合约持仓（OI × 多空比 拆成多单/空单金额）
    // 主源看板整体鉴权失败 → 回退 OKX 公共 OI + 多空账户比，保证持仓拆解仍可用。
    let fut = getFuturesRow(futuresArr, symbol)
    if (!fut) fut = await okxFuturesRow(symbol).catch(() => null)
    // account_lsr = 账户数比（交易所 long-short-ratio 接口）；position_lsr = 持仓额比（看板）——两者分开标注，不混用
    const accountLsr = lsrR?.data?.[0]?.long_short_ratio ?? null
    const perpPositions = buildPerpPositions(fut, accountLsr, venueOi)
    if (perpPositions) perpPositions.account_lsr_venue = accountLsr != null ? exchange : null

    // 盘口：主源为空时回退 OKX 现货/永续盘口。
    let spotBook = Array.isArray(spotDepthR?.data) ? spotDepthR.data[0] : null
    if (!spotBook) spotBook = await okxSpotDepth(symbol, LEVELS).catch(() => null)
    let perpBook = Array.isArray(perpDepthR?.data) ? perpDepthR.data[0] : null
    if (!perpBook) perpBook = await okxDepth(symbol, LEVELS).catch(() => null)

    const spotFlow = buildFlow(spotBook, spotPair, LEVELS)
    const perpFlow = buildFlow(perpBook, perpPair, LEVELS)

    // 全网强平多空（24h，含 All 聚合 + 分交易所）
    const liquidation = buildLiquidation24h(liqExR?.data)

    // 返回前断言（P0-1）：|oi_usd − Σvenues| < 1e6；多 + 空 = OI（不是 2×OI）
    const A = createAsserts(`longshort ${symbol}`)
    if (perpPositions) {
      A.oiEqVenues(perpPositions.oi_usd, perpPositions.oi_venues)
      A.check('long+short=oi', Math.abs(perpPositions.long_usd + perpPositions.short_usd - perpPositions.oi_usd) < 1, '多空拆分之和 ≠ OI')
    }
    res.json({
      symbol,
      exchange,
      asserts: mergeInvariants(A.result(), checkLongShort({ perp_positions: perpPositions }), `longshort ${symbol}`),
      timestamp: Date.now(),
      available: !!(perpPositions || spotFlow || liquidation),
      spot: spotFlow,
      perp_positions: perpPositions,
      perp_book: perpFlow,
      liquidation,
    })
  } catch (e) {
    console.error('longshort route error', e)
    res.status(500).json({ error: e.message || 'longshort failed' })
  }
})

module.exports = router
