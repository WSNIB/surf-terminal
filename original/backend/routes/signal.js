const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { resolvePerpPair, safe, safeTimeout } = require('../lib/pair')
const { isXStock, getXStock, verifyMint, isCopycat, OTHER_ISSUERS } = require('../lib/xstocks')
const { fetchStockChart, isUSMarketOpen, rsi, macd } = require('../lib/stockQuote')
const { isStock, getStock, fetchEquity, sma, relativeStrength, roc, swingLevels, gapPct, BENCHMARK } = require('../lib/stocks')
const { fetchJupXStock } = require('../lib/jupiterDex')
const { atr, trendRegime, volumeConfirm, orderBookImbalance, fundingTrend } = require('../lib/ta')
const { computeConfidence, confidenceToWinRate, expectedValueR, buildPricePlan } = require('../lib/strategy')
const { okxMarketSnapshot, okxKlines } = require('../lib/okxBackup')
const { getLiqLevels } = require('../lib/liqLevels')
const { getLiqMap } = require('../lib/liqMap')
const { analyzeLiqDistance } = require('../lib/liqDistance')
const { getStockOi } = require('../lib/stockOi')
const { getPlaybookSignal } = require('../lib/playbookSignal')

const router = Router()

const PROFILES = [
  {
    key: 'conservative',
    name: '保守型',
    icon: 'shield',
    desc: '只在强信号 + 极端情绪共振时进场，低杠杆',
    threshold: 35,
    leverage: '3x',
    slPct: 0.012,
    tpPct: 0.018,
    sizePct: 5,
    atrSlMult: 1.4,
  },
  {
    key: 'balanced',
    name: '稳健型',
    icon: 'target',
    desc: '趋势 + 动量确认，中等杠杆，分批止盈',
    threshold: 18,
    leverage: '5x',
    slPct: 0.022,
    tpPct: 0.044,
    sizePct: 15,
    atrSlMult: 1.8,
  },
  {
    key: 'aggressive',
    name: '激进型',
    icon: 'flame',
    desc: '资金费率与多空比逆向博弈，高杠杆短线',
    threshold: 8,
    leverage: '10x',
    slPct: 0.035,
    tpPct: 0.075,
    sizePct: 30,
    atrSlMult: 2.4,
  },
]

const LIMIT_OFFSET_PCT = 0.0025

// Enhanced confluence engine. Each dimension contributes a weighted signed
// vote. We track how many independent signals are aligned with the net bias so
// we can express a confidence number (breadth of agreement), not just a score.
function buildSignals({
  price, funding, lsrSeries, rsi1h, rsi4h, macd, fg, liqStats, mvrv,
  trend, atrVal, vol4h, obImbalance, fundTrend, playbook, change24h, liqLevels, liqDist,
}) {
  const fundingRate = funding?.funding_rate ?? 0
  const lsrLast = lsrSeries?.[lsrSeries.length - 1]?.long_short_ratio ?? null
  const rsi1 = rsi1h ?? 50
  const rsi4 = rsi4h ?? 50
  const fgVal = fg?.value ?? 50
  const macdAdvice = macd ? (macd.macd_value > macd.macd_signal ? 'bull' : 'bear') : 'neutral'

  // Each contribution: { v: signed score, dir: -1/0/1 } — dir feeds confidence.
  const votes = []
  const add = (v) => { if (v) votes.push(v) }

  // 1. Trend regime (biggest weight — trade with the tape)
  if (trend && trend.strength) {
    add({ key: 'trend', v: trend.strength * 30, dir: Math.sign(trend.strength) })
  }
  // 2. 1h RSI mean-reversion
  if (rsi1 < 30) add({ key: 'rsi1', v: 22, dir: 1 })
  else if (rsi1 > 70) add({ key: 'rsi1', v: -22, dir: -1 })
  else add({ key: 'rsi1', v: (50 - rsi1) * 0.45, dir: rsi1 < 50 ? 1 : -1 })
  // 3. 4h RSI
  if (rsi4 < 35) add({ key: 'rsi4', v: 18, dir: 1 })
  else if (rsi4 > 65) add({ key: 'rsi4', v: -18, dir: -1 })
  // 4. MACD
  if (macdAdvice === 'bull') add({ key: 'macd', v: 14, dir: 1 })
  else if (macdAdvice === 'bear') add({ key: 'macd', v: -14, dir: -1 })
  // 5. Funding level (contrarian) + trend
  if (fundingRate > 0.0005) add({ key: 'funding', v: -10, dir: -1 })
  else if (fundingRate < -0.0003) add({ key: 'funding', v: 10, dir: 1 })
  if (fundTrend && Math.abs(fundTrend.delta) > 0.00005) {
    // funding rising sharply = longs paying more = crowded long = fade
    add({ key: 'funding_trend', v: fundTrend.rising ? -5 : 5, dir: fundTrend.rising ? -1 : 1 })
  }
  // 6. Long/short ratio (contrarian)
  if (lsrLast && lsrLast > 2.5) add({ key: 'lsr', v: -8, dir: -1 })
  else if (lsrLast && lsrLast < 0.8) add({ key: 'lsr', v: 8, dir: 1 })
  // 7. Fear & Greed
  if (fgVal <= 20) add({ key: 'fg', v: 12, dir: 1 })
  else if (fgVal >= 80) add({ key: 'fg', v: -12, dir: -1 })
  // 8. Liquidation skew
  const longShare = liqStats && liqStats.totalUsd > 0 ? liqStats.longUsd / liqStats.totalUsd : null
  if (longShare != null) {
    if (longShare > 0.7) add({ key: 'liq', v: 8, dir: 1 }) // longs flushed → bounce
    else if (longShare < 0.3) add({ key: 'liq', v: -8, dir: -1 })
  }
  // 9. Order-book imbalance
  if (obImbalance && Math.abs(obImbalance.imbalance) > 0.15) {
    // 盘口只是单所某一刻的快照，仅作辅助：权重减半；快照没覆盖满 ±1% 时再减半
    // 快照只覆盖到 ±1% 的一成都不到（接口仅 20 档）→ 只是盘口最前几档，完全不计分
    const cov = Math.min(obImbalance.covered_bid_pct ?? 0, obImbalance.covered_ask_pct ?? 0)
    const tooThin = cov < (obImbalance.window_pct ?? 1) * 0.1
    if (!tooThin) add({ key: 'ob', v: obImbalance.imbalance * (obImbalance.partial ? 3 : 6), dir: Math.sign(obImbalance.imbalance) })
  }
  // 10. Volume confirmation — amplifies trend conviction, doesn't vote alone
  let volBoost = 1
  if (vol4h && vol4h.ratio > 1.5 && trend && Math.abs(trend.strength) > 0.3) {
    volBoost = 1.15
  }
  // 11. On-chain MVRV
  if (mvrv != null) {
    if (mvrv < 1) add({ key: 'mvrv', v: 8, dir: 1 })
    else if (mvrv > 3) add({ key: 'mvrv', v: -8, dir: -1 })
  }
  // 12. 主力套路识别 (playbook) — 把一级/二级主力方向折进打分
  //     dominant tactic 有名字+方向+置信度；一二级共振再加成。
  if (playbook && playbook.available) {
    const dom = playbook.dominant
    if (dom && dom.side && dom.side !== 'neutral' && (dom.confidence ?? 0) >= 30) {
      const s = dom.side === 'long' ? 1 : -1
      // 置信度 0-100 → 最多 ±24 分（与趋势 30 分同量级但略低）
      add({ key: 'playbook', v: s * Math.min(dom.confidence, 100) * 0.24, dir: s })
    }
    const ms = playbook.market_split
    if (ms) {
      const b2s = (b) => (b === 'long' ? 1 : b === 'short' ? -1 : 0)
      const p = b2s(ms.primary_bias)
      const q = b2s(ms.secondary_bias)
      if (p !== 0 && p === q) add({ key: 'market_split', v: p * 8, dir: p }) // 一二级市场共振
      else if (p !== 0 && q !== 0 && p !== q) add({ key: 'market_split', v: 0, dir: 0 }) // 背离 → 不加分只记
    }
  }
  // 13. 多空比 × 价格 背离 —— 「全网偏多却下跌 / 偏空却上涨」的反向识别。
  //     多空比是反向指标：拥挤多头是下跌的燃料（连环强平踩踏），拥挤空头是上涨的燃料（轧空）。
  const chg = change24h ?? 0
  const crowdedLongNow = (lsrLast != null && lsrLast > 1.2) || fundingRate > 0.0001
  const crowdedShortNow = (lsrLast != null && lsrLast < 0.85) || fundingRate < -0.0001
  if (crowdedLongNow && chg < -0.005) {
    // 越拥挤 + 跌得越多 → 诱多派发/多头踩踏信号越强（反向偏空）
    const mag = Math.min(1, Math.abs(chg) / 0.03)
    const excess = lsrLast != null ? Math.min(1, Math.max(0, (lsrLast - 1) / 1.5)) : 0.3
    add({ key: 'crowd_div', v: -(10 + mag * 12 + excess * 8), dir: -1 })
  } else if (crowdedShortNow && chg > 0.005) {
    const mag = Math.min(1, Math.abs(chg) / 0.03)
    const excess = lsrLast != null ? Math.min(1, Math.max(0, (0.85 - lsrLast) / 0.5)) : 0.3
    add({ key: 'crowd_div', v: 10 + mag * 10 + excess * 6, dir: 1 })
  }

  // 14. 多/空清算带距离：磁吸方向（近且厚的一侧先被扫）/ 今日燃料耗尽
  if (liqDist?.available && liqDist.vote) add(liqDist.vote)

  let score = votes.reduce((a, b) => a + b.v, 0) * volBoost
  score = Math.max(-100, Math.min(100, score))
  const dir = score > 8 ? 'long' : score < -8 ? 'short' : 'neutral'
  const biasDir = score > 0 ? 'long' : score < 0 ? 'short' : 'long'
  const px = price?.mark_price || price?.index_price || 0

  // Confidence from breadth of agreement with the net bias.
  const directional = votes.filter((v) => v.dir !== 0)
  const aligned = directional.filter((v) => v.dir === Math.sign(score)).length
  const confidence = computeConfidence({ score, alignedCount: aligned, totalSignals: directional.length })
  const winRate = confidenceToWinRate(confidence)

  const reasons = []
  if (trend && Math.abs(trend.strength) > 0.25) {
    reasons.push(`趋势: ${trend.label}${trend.slopePct != null ? ` (EMA20 斜率 ${(trend.slopePct * 100).toFixed(2)}%)` : ''}`)
  }
  if (rsi1 < 30) reasons.push(`1h RSI 超卖 (${rsi1.toFixed(1)})`)
  if (rsi1 > 70) reasons.push(`1h RSI 超买 (${rsi1.toFixed(1)})`)
  if (rsi4 < 35) reasons.push(`4h RSI 偏冷 (${rsi4.toFixed(1)})`)
  if (rsi4 > 65) reasons.push(`4h RSI 偏热 (${rsi4.toFixed(1)})`)
  if (macdAdvice === 'bull') reasons.push('MACD 金叉/多头')
  if (macdAdvice === 'bear') reasons.push('MACD 死叉/空头')
  if (fundingRate > 0.0005) reasons.push(`资金费率过高 ${(fundingRate * 100).toFixed(4)}% (多头拥挤)`)
  if (fundingRate < -0.0003) reasons.push(`资金费率为负 ${(fundingRate * 100).toFixed(4)}% (空头拥挤)`)
  if (fundTrend && Math.abs(fundTrend.delta) > 0.00005) {
    reasons.push(`资金费率${fundTrend.rising ? '走高' : '走低'} (近窗均值 ${(fundTrend.avg * 100).toFixed(4)}%)`)
  }
  if (lsrLast && lsrLast > 2.5) reasons.push(`多空比 ${lsrLast.toFixed(2)} 过高`)
  if (lsrLast && lsrLast < 0.8) reasons.push(`多空比 ${lsrLast.toFixed(2)} 过低`)
  if (fgVal <= 20) reasons.push(`恐惧贪婪指数 ${fgVal} (极度恐惧)`)
  if (fgVal >= 80) reasons.push(`恐惧贪婪指数 ${fgVal} (极度贪婪)`)
  if (obImbalance && Math.abs(obImbalance.imbalance) > 0.15) {
    reasons.push(`盘口${obImbalance.imbalance > 0 ? '买盘' : '卖盘'}占优 ${(Math.abs(obImbalance.imbalance) * 100).toFixed(0)}%（单所快照，仅辅助${Math.min(obImbalance.covered_bid_pct ?? 0, obImbalance.covered_ask_pct ?? 0) < (obImbalance.window_pct ?? 1) * 0.1 ? `；只覆盖 ±${Math.min(obImbalance.covered_bid_pct, obImbalance.covered_ask_pct).toFixed(3)}%，不计入评分` : obImbalance.partial ? '；快照未覆盖满 ±1%' : ''}）`)
  }
  if (vol4h && vol4h.ratio > 1.5) reasons.push(`4h 放量 ${vol4h.ratio.toFixed(1)}x (趋势确认)`)
  if (mvrv != null && mvrv < 1) reasons.push(`链上 MVRV ${mvrv.toFixed(2)} (低估区)`)
  if (mvrv != null && mvrv > 3) reasons.push(`链上 MVRV ${mvrv.toFixed(2)} (过热)`)
  if (playbook && playbook.available && playbook.dominant && playbook.dominant.side !== 'neutral' && (playbook.dominant.confidence ?? 0) >= 30) {
    const d = playbook.dominant
    reasons.push(`主力套路: ${d.name}（${d.side === 'long' ? '偏多' : '偏空'} · 置信 ${Math.round(d.confidence)}）`)
  }
  if (playbook && playbook.available && playbook.market_split) {
    const ms = playbook.market_split
    if (ms.primary_bias !== 'neutral' && ms.primary_bias === ms.secondary_bias) {
      reasons.push(`一二级市场共振偏${ms.primary_bias === 'long' ? '多' : '空'}`)
    } else if (ms.primary_bias !== 'neutral' && ms.secondary_bias !== 'neutral' && ms.primary_bias !== ms.secondary_bias) {
      reasons.push(`一级(${ms.primary_bias === 'long' ? '多' : '空'})与二级(${ms.secondary_bias === 'long' ? '多' : '空'})背离，谨慎`)
    }
  }
  if (longShare != null) {
    if (longShare > 0.7) reasons.push(`24h 多头爆仓占比 ${(longShare * 100).toFixed(0)}% (洗多)`)
    else if (longShare < 0.3) reasons.push(`24h 空头爆仓占比 ${((1 - longShare) * 100).toFixed(0)}% (轧空)`)
  }
  if (crowdedLongNow && chg < -0.005) {
    reasons.push(`⚠ 全网偏多(多空比 ${lsrLast != null ? lsrLast.toFixed(2) : '—'})却下跌 ${(chg * 100).toFixed(1)}% → 诱多派发/多头踩踏预警，多空比为反向指标，勿追多`)
  } else if (crowdedShortNow && chg > 0.005) {
    reasons.push(`全网偏空(多空比 ${lsrLast != null ? lsrLast.toFixed(2) : '—'})却上涨 ${(chg * 100).toFixed(1)}% → 空头拥挤易轧空，偏多`)
  }
  if (atrVal && px) reasons.push(`ATR 波动率 ${((atrVal / px) * 100).toFixed(2)}% (止损按此自适应)`)
  if (liqDist?.available) {
    reasons.push(`清算带研判：${liqDist.title}`)
    const pl = liqDist.play?.[biasDir]
    if (pl) reasons.push(`偏${biasDir === 'long' ? '多' : '空'}开仓时机：${pl.verdict_label}${pl.space_rr != null ? `（清算空间盈亏比 ${pl.space_rr.toFixed(2)}）` : ''}`)
  }

  // 清算带：优先用「未触发清算带」模型；不可用时退回已发生的爆仓聚集段
  const planLongBands = liqDist?.available ? liqDist.plan_bands.long : (liqLevels?.long_bands ?? [])
  const planShortBands = liqDist?.available ? liqDist.plan_bands.short : (liqLevels?.short_bands ?? [])
  const planMmr = liqDist?.available ? liqDist.mmr_pct : (liqLevels?.mmr_pct ?? 0.5)
  const liqPlay = liqDist?.available ? liqDist.play?.[biasDir] ?? null : null
  // 清算时机门槛：保守型遇到「等扫带 / 暂不开 / 轻仓」都等；稳健型遇到「等扫带 / 暂不开」等；激进型不拦截
  const liqBlocks = (key) => {
    const v = liqPlay?.verdict
    if (!v || v === 'go') return false
    if (key === 'conservative') return true
    if (key === 'balanced') return v === 'wait_sweep' || v === 'avoid'
    return false // 激进型不拦截，只给杠杆上限与时机提示
  }

  const out = {}
  for (const p of PROFILES) {
    const scorePass = Math.abs(score) >= p.threshold
    const liqBlocked = scorePass && dir !== 'neutral' && liqBlocks(p.key)
    const passes = scorePass && !liqBlocked
    const action = passes
      ? (dir === 'long' ? 'open_long' : dir === 'short' ? 'open_short' : 'wait')
      : 'wait'

    let entry = null, sl = null, tp1 = null, tp2 = null, limitOrder = null
    let pricePlan = null
    if (px) {
      pricePlan = buildPricePlan({
        px, biasDir, profile: p, atrVal,
        keyLevels: {
          ema20: trend?.ema20 ?? null,
          ema50: trend?.ema50 ?? null,
          day_high: price?.high_24h ?? null,
          day_low: price?.low_24h ?? null,
        },
        confidence,
        liqLongBands: planLongBands,
        liqShortBands: planShortBands,
        mmrPct: planMmr,
        liqPlay,
      })
      const s = biasDir === 'long' ? 1 : -1
      entry = px
      limitOrder = pricePlan.entry_zone[1]?.price ?? px * (1 - s * LIMIT_OFFSET_PCT)
      sl = pricePlan.sl.price
      tp1 = pricePlan.tp_levels[0]?.price ?? null
      tp2 = pricePlan.tp_levels[1]?.price ?? null
    }

    const rr = pricePlan?.rr_ratio ?? null
    const ev = expectedValueR(winRate, rr)

    out[p.key] = {
      ...p,
      score,
      direction: dir,
      bias_direction: biasDir,
      action,
      passes,
      confidence,
      win_rate: winRate,
      expected_value_r: ev,
      entry,
      limit_order: limitOrder,
      stop_loss: sl,
      take_profit_1: tp1,
      take_profit_2: tp2,
      reasons,
      price_plan: pricePlan,
      wait_reason: passes
        ? null
        : liqBlocked
          ? `清算带研判「${liqPlay.verdict_label}」：${liqPlay.entry_hint ? `${liqPlay.entry_hint.label}（参考 ${liqPlay.entry_hint.price.toPrecision(6)}）` : '等待更好的位置'}`
          : `信号强度 ${Math.abs(score).toFixed(0)} 未达 ${p.threshold} 阈值`,
      liq_blocked: liqBlocked,
    }
  }
  return { score, direction: dir, confidence, win_rate: winRate, signal_count: directional.length, aligned_count: aligned, profiles: out }
}

// 没有行情 = 没有信号：不能拿全市场情绪（恐惧贪婪等）拼出一个"做多/做空"和胜率
const NO_DATA_REASON = '拿不到该标的的行情（价格为空），不给方向、胜率和点位'
function guardNoData(body) {
  if (!body || body.data_available !== false || body.error) return body
  const profiles = {}
  for (const [k, p] of Object.entries(body.profiles ?? {})) {
    profiles[k] = {
      ...p, score: 0, direction: 'neutral', bias_direction: null, action: 'wait', passes: false,
      confidence: 0, win_rate: null, expected_value_r: null, entry: null, limit_order: null,
      stop_loss: null, take_profit_1: null, take_profit_2: null, price_plan: null, liq_blocked: false,
      reasons: [], wait_reason: NO_DATA_REASON,
    }
  }
  const dirs = body.directions
  return {
    ...body,
    score: 0, direction: 'neutral', confidence: 0, win_rate: null, signal_count: 0, aligned_count: 0,
    profiles,
    no_data_reason: NO_DATA_REASON,
    directions: dirs
      ? {
          ...dirs,
          composite: { ...(dirs.composite ?? {}), dir: null, score: null, text: '无数据，不评分' },
          execution: { ...(dirs.execution ?? {}), dir: null, text: '暂不开仓（无数据）', reason: NO_DATA_REASON },
        }
      : dirs,
  }
}
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9._-]{0,23}$/

router.get('/', async (req, res) => {
  const rawJson = res.json.bind(res)
  res.json = (body) => rawJson(guardNoData(body))
  try {
    const symbol = (req.query.symbol || 'BTC').toString().trim().toUpperCase()
    if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: `无效的标的代码：${symbol.slice(0, 24)}` })
    const exchange = (req.query.exchange || 'binance').toString()

    // xStocks: tokenized equities — fetch the underlying real stock price
    // from Yahoo Finance, build an AI guidance block adapted for equities.
    if (isXStock(symbol)) {
      return await handleXStockSignal({ req, res, x: getXStock(symbol), exchange })
    }

    // Real equities (AAPL, NVDA, SPY, ...): professional multi-dimension
    // stock analysis engine, distinct from the tokenized xStocks above.
    if (isStock(symbol) || req.query.kind === 'stock') {
      return await handleStockSignal({ req, res, symbol, exchange })
    }

    // 1. Resolve the real perp pair (handles BTC/USDT, 1000PEPE/USDT, etc.)
    const { pair, perp } = await resolvePerpPair(symbol, exchange)

    const nowSec = Math.floor(Date.now() / 1000)
    const from24h = nowSec - 24 * 3600

    // 2. Fire the rest in parallel using the resolved pair
    const [lsr, rsi1, rsi4, macdR, fg, liqChart, mvrvR, day, k4h, fundHist, depthR, playbookSig] = await Promise.all([
      safe(dataApi.exchange.long_short_ratio({ pair, interval: '1h', limit: 24, exchange })),
      safe(dataApi.market.price_indicator({ indicator: 'rsi', symbol, interval: '1h' })),
      safe(dataApi.market.price_indicator({ indicator: 'rsi', symbol, interval: '4h' })),
      safe(dataApi.market.price_indicator({ indicator: 'macd', symbol, interval: '1h' })),
      safe(dataApi.market.fear_greed({})),
      safe(dataApi.market.liquidation_chart({ symbol, interval: '1h', from: String(from24h) })),
      (symbol === 'BTC' || symbol === 'ETH')
        ? safe(dataApi.market.onchain_indicator({ symbol, metric: 'mvrv', granularity: 'day' }))
        : Promise.resolve(null),
      safe(dataApi.exchange.klines({ pair, interval: '1d', limit: 2, exchange, type: 'swap' })),
      // NEW: 4h candles for trend/ATR/volume; funding history for trend; depth for OB imbalance
      safe(dataApi.exchange.klines({ pair, interval: '4h', limit: 120, exchange, type: 'swap' })),
      safe(dataApi.exchange.funding_history({ pair, exchange, limit: 12 })),
      safe(dataApi.exchange.depth({ pair, exchange })),
      // NEW: 主力套路识别（一级现货+ETF / 二级永续持仓·资金费·强平）
      getPlaybookSignal(symbol, exchange).catch(() => null),
    ])

    // Detect upstream auth failure — if perp call returned null AND every other
    // call also returned null, the SURF_API_KEY is rejected.
    const allNull = !perp && !lsr && !rsi1 && !rsi4 && !macdR && !fg && !liqChart && !day
    const upstreamDown = allNull

    const funding = perp?.data?.funding ?? null
    const oi = perp?.data?.open_interest ?? null
    const lsrSeries = lsr?.data ?? []
    const rsi1v = rsi1?.data?.[0]?.value ?? null
    const rsi4v = rsi4?.data?.[0]?.value ?? null
    const macd = macdR?.data?.[0]?.values ?? null
    const fgLast = fg?.data?.[0] ?? null

    // --- 备用数据渠道：主源(Surf/Binance)缺关键行情时，自动切到 OKX 公共 API ---
    let dataSource = 'surf'
    let okx = null
    if (upstreamDown || funding?.mark_price == null) {
      okx = await okxMarketSnapshot(symbol).catch(() => null)
      if (okx && okx.mark_price != null) dataSource = 'okx_backup'
    }
    // 字段级合并：主源优先，缺失则用 OKX 兜底
    const fundingMerged = {
      ...(funding || {}),
      mark_price: funding?.mark_price ?? okx?.mark_price ?? null,
      index_price: funding?.index_price ?? okx?.index_price ?? null,
      funding_rate: funding?.funding_rate ?? okx?.funding_rate ?? null,
      next_funding: funding?.next_funding ?? okx?.next_funding ?? null,
      interval: funding?.interval ?? okx?.funding_interval ?? null,
    }

    const liq = liqChart?.data ?? []
    const liqStats = liq.reduce(
      (acc, p) => {
        acc.longUsd += p.long_liquidation_usd || 0
        acc.shortUsd += p.short_liquidation_usd || 0
        acc.totalUsd = acc.longUsd + acc.shortUsd
        return acc
      },
      { longUsd: 0, shortUsd: 0, totalUsd: 0 }
    )

    // --- 多/空数据归集兜底 -------------------------------------------------
    // 传统金融/商品永续（GOLD、SILVER、SKHYNIX、SAMSUNG、WTIOIL…）常常没有「1h 大户
    // 多空比序列」或「liquidation_chart」数据，导致 sentiment.long_short_ratio 为空、
    // liquidation_24h 全为 0（即"多/空金额未计算归集"）。但主力套路信号里已经取到期货
    // 盘口的真实 OI 多空比（perp.long_short_ratio）与交易所强平清单（liq24h）。这里用它
    // 们兜底，把真实多/空数据归集进信号卡 / 多空比指标 / 风控大脑，避免出现空白或 0。
    let lsrSeriesFinal = lsrSeries
    if ((!lsrSeries || lsrSeries.length === 0) && playbookSig?.perp?.long_short_ratio != null) {
      lsrSeriesFinal = [
        { timestamp: Math.floor(Date.now() / 1000), long_short_ratio: playbookSig.perp.long_short_ratio },
      ]
    }
    // 口径统一：24h 爆仓优先用全市场（各所清算榜 All 行）；小时图接口默认只覆盖 Binance，
    // 只在全市场拿不到时兜底，并明确标注 scope —— 不能两种口径混着显示同一个"24h 总爆仓"
    const chartEx = [...new Set(liq.flatMap((p) => p.contributing_exchanges ?? []))]
    const chartScope = chartEx.length ? chartEx.join('+') : 'Binance'
    let liqStatsFinal
    if ((playbookSig?.liq24h?.total_usd ?? 0) > 0) {
      const n = playbookSig.liq24h.venues_n ?? playbookSig.liq24h.venues?.length ?? 0
      liqStatsFinal = {
        longUsd: playbookSig.liq24h.long_usd ?? 0,
        shortUsd: playbookSig.liq24h.short_usd ?? 0,
        totalUsd: playbookSig.liq24h.total_usd ?? 0,
        scope: 'all',
        scope_label: `全市场 ${n} 所`,
        binance_usd: liqStats.totalUsd > 0 ? liqStats.totalUsd : null,
        binance_scope_label: `${chartScope} 单所（小时图）`,
      }
    } else {
      liqStatsFinal = { ...liqStats, scope: chartScope.toLowerCase(), scope_label: `${chartScope} 单所（全市场暂缺）`, binance_usd: liqStats.totalUsd, binance_scope_label: `${chartScope} 单所（小时图）` }
    }

    const mvrvArr = mvrvR?.data ?? []
    const mvrv = mvrvArr.length ? (mvrvArr[mvrvArr.length - 1]?.value ?? null) : null

    // --- NEW: trend / volatility / order-book / funding-trend analysis ---
    // 各项缺失时回退到 OKX 备用快照
    const primaryCandles4h = k4h?.data?.[0]?.candles ?? []
    let candles4h = primaryCandles4h.length ? primaryCandles4h : (okx?.candles4h ?? [])
    // 主源 4h K 线缺失时用 OKX 兜底，保证趋势/ATR/量能仍有真实输入
    if (!candles4h.length) candles4h = await okxKlines(symbol, '4h', 120).catch(() => [])
    const closes4h = candles4h.map((c) => c.close)
    const trend = trendRegime(closes4h)
    const atrVal = atr(candles4h, 14)
    const vol4h = volumeConfirm(candles4h, 20)
    const depthArr = depthR?.data ?? []
    const book = (Array.isArray(depthArr) && depthArr[0]) ? depthArr[0] : (okx?.depth ?? null)
    const obImbalance = book ? orderBookImbalance(book.bids, book.asks, 0.01) : null
    const fundTrend = fundingTrend(fundHist?.data ?? [])

    const dayCandles = day?.data?.[0]?.candles ?? []
    let change24h = null
    let volume24h = null
    let high24h = null
    let low24h = null
    if (dayCandles.length) {
      const last = dayCandles[dayCandles.length - 1]
      const px = fundingMerged.mark_price ?? last.close
      change24h = last.open ? (px - last.open) / last.open : null
      volume24h = last.volume * last.close
      high24h = last.high
      low24h = last.low
    } else if (okx) {
      change24h = okx.change_24h
      volume24h = okx.volume_24h_usd
      high24h = okx.high_24h
      low24h = okx.low_24h
    }

    // 清算密集价位：让止损/止盈/杠杆建议参考真实爆仓集群
    const [liqLevels, liqMap] = await Promise.all([
      getLiqLevels(symbol, 1).catch(() => null),
      safeTimeout(getLiqMap(symbol), 15000).catch(() => null),
    ])
    const markForLiq = fundingMerged.mark_price ?? liqMap?.price ?? null
    const liqDist = analyzeLiqDistance({
      px: markForLiq,
      map: liqMap,
      atrPct: atrVal && markForLiq ? atrVal / markForLiq : null,
    })

    const signals = buildSignals({
      price: { ...fundingMerged, high_24h: high24h, low_24h: low24h },
      funding: fundingMerged,
      lsrSeries: lsrSeriesFinal,
      rsi1h: rsi1v,
      rsi4h: rsi4v,
      macd,
      fg: fgLast,
      liqStats: liqStatsFinal,
      mvrv,
      trend,
      atrVal,
      vol4h,
      obImbalance,
      fundTrend,
      playbook: playbookSig,
      change24h,
      liqLevels,
      liqDist,
    })

    // 主力套路摘要（供前端情报站 + 自动交易大脑使用）
    const playbookOut = playbookSig && playbookSig.available
      ? {
          available: true,
          dominant: playbookSig.dominant,
          market_split: playbookSig.market_split,
          change_24h: playbookSig.change_24h,
          tactics: (playbookSig.tactics ?? []).slice(0, 4).map((t) => ({
            key: t.key, name: t.name, market_layer: t.market_layer, side: t.side, confidence: Math.round(t.confidence),
          })),
        }
      : { available: false }

    // 备用渠道生效后，主源虽鉴权失败但数据仍可用 → 不再向前端报「数据源异常」
    const effectivelyDown = upstreamDown && !okx

    res.json({
      symbol,
      pair,
      exchange,
      timestamp: Date.now(),
      data_available: fundingMerged.mark_price != null,
      data_source: dataSource,
      upstream_down: effectivelyDown,
      upstream_reason: effectivelyDown
        ? 'Surf API 鉴权失败且备用渠道(OKX)也不可用，请稍后重试'
        : (dataSource === 'okx_backup' ? '主源(Surf)缺数据，已自动切换到备用渠道 OKX 公共行情' : null),
      market: {
        mark_price: fundingMerged.mark_price ?? null,
        index_price: fundingMerged.index_price ?? null,
        funding_rate: fundingMerged.funding_rate ?? null,
        next_funding: fundingMerged.next_funding ?? null,
        funding_interval: fundingMerged.interval ?? null,
        open_interest_usd: oi?.open_interest_usd ?? null,
        open_interest_amount: oi?.open_interest_amount ?? null,
        change_24h: change24h,
        volume_24h_usd: volume24h,
        high_24h: high24h,
        low_24h: low24h,
      },
      sentiment: {
        rsi_1h: rsi1v,
        rsi_4h: rsi4v,
        macd,
        fear_greed: fgLast,
        long_short_ratio: lsrSeriesFinal,
        liquidation_24h: liqStatsFinal,
      },
      onchain: { mvrv },
      playbook: playbookOut,
      analysis: {
        trend: trend ? { label: trend.label, strength: trend.strength, ema20: trend.ema20, ema50: trend.ema50, slope_pct: trend.slopePct } : null,
        atr: atrVal,
        atr_pct: atrVal && fundingMerged.mark_price ? atrVal / fundingMerged.mark_price : null,
        volume_4h: vol4h,
        order_book: obImbalance ? { ...obImbalance, venue: dataSource === 'okx_backup' && !(depthR?.data?.[0]) ? 'okx' : exchange, as_of: Date.now(), refresh_sec: 15, role: 'auxiliary', note: `${String(exchange).replace(/^./, (c) => c.toUpperCase())} 单所盘口快照（${obImbalance.levels_bid ?? '—'} 档，覆盖 ±${Math.min(obImbalance.covered_bid_pct ?? 0, obImbalance.covered_ask_pct ?? 0).toFixed(3)}%；每 15 秒随信号刷新），挂单随时撤，只作辅助${Math.min(obImbalance.covered_bid_pct ?? 0, obImbalance.covered_ask_pct ?? 0) < (obImbalance.window_pct ?? 1) * 0.1 ? '，覆盖太浅不计入评分' : '，权重已减半'}` } : null,
        funding_trend: fundTrend,
        liq_distance: liqDist?.available
          ? (({ plan_bands, ...rest }) => rest)(liqDist)
          : { available: false },
      },
      ...signals,
      data_source_label: `${String(exchange).replace(/^./, (c) => c.toUpperCase())} ${pair} 永续（主数据源${dataSource === 'okx_backup' ? '缺数据，部分字段由 OKX 兜底' : ''}）`,
      oi_scope: `${String(exchange).replace(/^./, (c) => c.toUpperCase())} 单所`,
      win_rate_meta: WIN_RATE_META,
      directions: buildDirections({ trend, liqDist, signals }),
    })
  } catch (e) {
    console.error('signal route error', e)
    res.status(500).json({ error: e.message || 'signal failed' })
  }
})


// —— 胜率口径：只是置信度的线性映射，不是回测概率 ——
const WIN_RATE_META = {
  kind: 'model_score',
  backtested: false,
  sample_n: 0,
  formula: '胜率≈ 42% + 置信度 × 0.22（置信度 0→42%，100→64%）',
  note: '这是模型评分换算出的参考值，没有经过历史回测，没有样本统计，不代表真实胜率',
}

// —— 方向拆成三层，避免"趋势偏空 / 清算磁吸向下 / 执行=等待"被合成一个箭头 ——
function buildDirections({ trend, liqDist, signals }) {
  const tDir = trend ? (trend.strength > 0.25 ? 'up' : trend.strength < -0.25 ? 'down' : 'flat') : null
  const mDir = liqDist?.available ? (liqDist.regime === 'magnet' ? liqDist.magnet : liqDist.regime === 'squeeze' ? 'both' : 'none') : null
  const bal = signals?.profiles?.balanced
  const exec = bal ? (bal.action === 'open_long' ? 'long' : bal.action === 'open_short' ? 'short' : 'wait') : null
  const W = { up: '向上', down: '向下', flat: '走平', both: '两侧夹击', none: '无明显磁吸', long: '开多', short: '开空', wait: '暂不开仓' }
  return {
    trend: { dir: tDir, label: trend?.label ?? '—', text: tDir ? `趋势${W[tDir]}` : '—', basis: '4h EMA20/EMA50 斜率' },
    liq_magnet: { dir: mDir, text: mDir ? `清算磁吸${W[mDir]}` : '—', basis: '清算地图模型（估算，非真实挂单）', is_estimate: true },
    composite: { dir: signals?.direction ?? null, score: signals?.score ?? null, text: signals?.direction === 'long' ? '综合评分偏多' : signals?.direction === 'short' ? '综合评分偏空' : '综合评分中性', basis: '多信号加权评分（含趋势、RSI、多空比、清算、盘口等）' },
    execution: { dir: exec, text: exec ? W[exec] : '—', basis: '稳健型：评分过阈值且清算时机允许才开仓', reason: bal?.wait_reason ?? null },
    note: tDir === 'down' && mDir === 'down' && exec === 'wait'
      ? '趋势向下、磁吸也向下，但离下方清算带太近，执行上等扫带后再看，不是"看多"'
      : null,
  }
}

router.guardNoData = guardNoData // 供单元测试
module.exports = router

// === xStocks AI guidance ============================================
// Equities tick differently than crypto: tighter SL/TP, narrower percent
// moves, and time-of-day matters (盘前/盘中/盘后/休市). We build a stock-
// adapted version of the 3-profile strategy using RSI, MACD, change-from-VWAP-
// approximation, and the crypto Fear & Greed index as a macro proxy.

const XSTOCK_PROFILES = [
  {
    key: 'conservative',
    name: '保守型',
    icon: 'shield',
    desc: '盘中 + 强信号才进场，低杠杆，目标 1.5%',
    threshold: 28,
    leverage: '2x',
    slPct: 0.010,
    tpPct: 0.018,
    sizePct: 5,
    atrSlMult: 1.3,
  },
  {
    key: 'balanced',
    name: '稳健型',
    icon: 'target',
    desc: '趋势 + RSI 双确认，中等杠杆，分批止盈',
    threshold: 15,
    leverage: '3x',
    slPct: 0.018,
    tpPct: 0.040,
    sizePct: 15,
    atrSlMult: 1.6,
  },
  {
    key: 'aggressive',
    name: '激进型',
    icon: 'flame',
    desc: '盘前/盘后波动博弈，高杠杆短线',
    threshold: 6,
    leverage: '5x',
    slPct: 0.030,
    tpPct: 0.065,
    sizePct: 25,
    atrSlMult: 2.2,
  },
]

async function handleXStockSignal({ res, x, exchange }) {
  // 对应正股的股票永续 OI（价格新高 + OI 回升），与行情并行
  const stockOiP = getStockOi(x.underlying).catch(() => null)
  // Three parallel data fetches:
  // 1) Yahoo intraday — real underlying stock candles for RSI/MACD
  // 2) Yahoo daily — wider context
  // 3) Jupiter DEX — the LIVE on-chain xStock price (this is what users actually pay)
  // 4) Surf Fear & Greed — macro proxy
  const [chart15, chart1d, jupTok, fgR] = await Promise.all([
    safe(fetchStockChart(x.underlying, '15m', '5d')),
    safe(fetchStockChart(x.underlying, '1d', '3mo')),
    safe(fetchJupXStock(x.symbol)),
    safe(dataApi.market.fear_greed({})),
  ])

  const meta = chart15?.meta || chart1d?.meta || null
  const candles15 = chart15?.candles || []
  const candles1d = chart1d?.candles || []

  const closes15 = candles15.map((c) => c.close)
  const closes1d = candles1d.map((c) => c.close)

  // PRICE PRIORITY: Jupiter DEX > Yahoo intraday > last daily close
  // xStocks trade 24/7 on Solana; after US close Yahoo is frozen but Jupiter
  // keeps moving. The DEX price is the real tradeable price.
  const yahooPx = meta?.regularMarketPrice ?? closes15[closes15.length - 1] ?? null
  const dexPx = jupTok?.price ?? null
  const px = dexPx ?? yahooPx
  const priceSource = dexPx != null ? 'jupiter_dex' : 'yahoo'

  // Premium/discount of DEX vs underlying
  const dexPremiumPct = dexPx != null && yahooPx != null ? (dexPx - yahooPx) / yahooPx : null

  // === 准确性强化：真伪校验 + copycat 过滤 + 溢价/折价判定（对齐知识库·主题一）===
  // 1) 真伪校验：Jupiter 解析到的 mint 必须与规范 mint 一致，否则疑似仿盘
  const authenticity = verifyMint(x.symbol, jupTok?.mint ?? null)
  // 2) copycat 过滤：市值 < $1万 或 24h 量 < $1千 判为可疑
  const copycat = jupTok ? isCopycat(jupTok) : false
  // 3) 溢价/折价判定：以真实股价为锚；美股休市/低流动性会放大偏离
  const session0 = isUSMarketOpen()
  let premiumLabel = null
  let premiumSeverity = 'na' // na | normal | watch | wide
  if (dexPremiumPct != null) {
    const ap = Math.abs(dexPremiumPct)
    const side = dexPremiumPct >= 0 ? '溢价' : '折价'
    if (ap < 0.005) { premiumSeverity = 'normal'; premiumLabel = `${side} ${(ap * 100).toFixed(2)}% · 贴合底层股价` }
    else if (ap < 0.02) { premiumSeverity = 'watch'; premiumLabel = `${side} ${(ap * 100).toFixed(2)}% · 轻度偏离${session0.open ? '' : '（盘外常见）'}` }
    else { premiumSeverity = 'wide'; premiumLabel = `${side} ${(ap * 100).toFixed(2)}% · 明显偏离${session0.open ? '（注意套利/流动性）' : '（美股休市·DEX 独立定价）'}` }
  }
  // 权威性来源（分级取数说明，展示给用户）
  const accuracy = {
    authenticity, // verified | mismatch | unverified
    copycat,
    mint: jupTok?.mint ?? null,
    canonical_mint: x.canonical_mint,
    premium_label: premiumLabel,
    premium_severity: premiumSeverity,
    dex_source: dexPx != null ? 'jupiter_dex' : null,
    underlying_source: yahooPx != null ? 'yahoo_finance' : null,
    reserve_model: x.reserve_model,
    other_issuers: OTHER_ISSUERS,
    notes: [
      authenticity === 'verified' ? '✓ 链上 mint 与 Backed 规范地址一致（官方代币）'
        : authenticity === 'mismatch' ? '⚠ 链上 mint 与规范地址不一致 —— 疑似仿盘/错误代币，勿交易'
        : 'ℹ 知识库无该标的规范 mint，已回退依赖 Jupiter 验证列表 + 市值/量阈值',
      copycat ? '⚠ 市值或成交量过低，疑似山寨/仿盘' : null,
      '发行方唯一真相 = Backed；勿与 Dinari / Robinhood / Ondo / Swarm 同名代币混用地址',
      '足额抵押以 Chainlink PoR + 链上供应量为准；策略锚定真实股价，DEX 溢价随流动性/时段变化',
    ].filter(Boolean),
  }

  // 24h change: prefer Jupiter's on-chain stat (real 24/7 window).
  const prevClose = meta?.chartPreviousClose ?? closes1d[closes1d.length - 2] ?? null
  const yahooChange = yahooPx && prevClose ? (yahooPx - prevClose) / prevClose : null
  const change24h = jupTok?.change_24h ?? yahooChange

  // 24h hi/lo: Jupiter doesn't give explicit, so keep Yahoo's intraday session HL.
  const high24h = meta?.regularMarketDayHigh ?? null
  const low24h = meta?.regularMarketDayLow ?? null
  const vol24h = jupTok?.volume_24h_usd ?? (meta?.regularMarketVolume && yahooPx ? meta.regularMarketVolume * yahooPx : null)
  const w52High = meta?.fiftyTwoWeekHigh ?? null
  const w52Low = meta?.fiftyTwoWeekLow ?? null
  const distFromHighPct = px && w52High ? (px - w52High) / w52High : null
  const distFromLowPct = px && w52Low ? (px - w52Low) / w52Low : null

  // Technicals — still computed on real underlying stock candles (DEX history
  // is too thin / noisy for reliable RSI/MACD).
  const rsi15 = rsi(closes15, 14)
  const rsi1d = rsi(closes1d, 14)
  const macdDaily = macd(closes1d)
  const macdAdvice = macdDaily ? (macdDaily.hist > 0 ? 'bull' : 'bear') : 'neutral'

  // Macro proxy
  const fgVal = fgR?.data?.[0]?.value ?? null
  const fgLast = fgR?.data?.[0] ?? null

  // Market session
  const session = isUSMarketOpen()

  // === Score ===
  let score = 0
  if (rsi15 != null) {
    if (rsi15 < 30) score += 22
    else if (rsi15 > 70) score -= 22
    else score += (50 - rsi15) * 0.4
  }
  if (rsi1d != null) {
    if (rsi1d < 35) score += 18
    else if (rsi1d > 65) score -= 18
  }
  if (macdAdvice === 'bull') score += 15
  else if (macdAdvice === 'bear') score -= 15

  if (change24h != null) {
    if (change24h < -0.04) score += 10 // 大跌后倾向反弹
    else if (change24h > 0.04) score -= 10 // 大涨后回调风险
  }

  if (distFromHighPct != null && distFromHighPct > -0.02) score -= 8 // 顶部
  if (distFromLowPct != null && distFromLowPct < 0.04) score += 8 // 接近年内低点

  if (fgVal != null) {
    if (fgVal <= 20) score += 8
    else if (fgVal >= 80) score -= 8
  }

  // 正股永续 OI：价格新高 + OI 回升 = 新资金确认；新高但 OI 回落 / 价跌 OI 增 = 偏空
  const stockOi = await stockOiP
  const oiHead = stockOi?.available ? stockOi.headline : null
  if (oiHead?.key === 'new_high_oi_up') score += stockOi.crowding?.crowded ? 6 : 10
  else if (oiHead?.key === 'new_high_oi_down') score -= 6
  else if (stockOi?.quadrant?.key === 'down_up') score -= 6

  // Off-hours reduces confidence (price is DEX-driven, not real underlying)
  if (!session.open) score *= 0.75

  score = Math.max(-100, Math.min(100, score))
  const dir = score > 6 ? 'long' : score < -6 ? 'short' : 'neutral'

  // === Reasons ===
  const reasons = []
  if (oiHead?.key === 'new_high_oi_up') {
    reasons.push(`${x.underlying} 价格新高 + OI 回升（3 日持仓 ${stockOi.oi.chg_3d_pct != null ? (stockOi.oi.chg_3d_pct >= 0 ? '+' : '') + stockOi.oi.chg_3d_pct.toFixed(1) + '%' : '回升'}）→ 新资金确认趋势${stockOi.crowding?.crowded ? '，但多头偏拥挤' : ''}`)
  } else if (oiHead?.key === 'new_high_oi_down') {
    reasons.push(`${x.underlying} 价格新高但 OI 回落 → 回补式上涨，警惕假突破`)
  } else if (stockOi?.quadrant?.key === 'down_up') {
    reasons.push(`${x.underlying} 价跌 + OI 增（3 日持仓 +${(stockOi.oi.chg_3d_pct ?? 0).toFixed(1)}%）→ 新空头进场`)
  }
  if (rsi15 != null) {
    if (rsi15 < 30) reasons.push(`15m RSI 超卖 (${rsi15.toFixed(1)})`)
    if (rsi15 > 70) reasons.push(`15m RSI 超买 (${rsi15.toFixed(1)})`)
  }
  if (rsi1d != null) {
    if (rsi1d < 35) reasons.push(`日线 RSI 偏冷 (${rsi1d.toFixed(1)})`)
    if (rsi1d > 65) reasons.push(`日线 RSI 偏热 (${rsi1d.toFixed(1)})`)
  }
  if (macdAdvice === 'bull') reasons.push('日线 MACD 多头')
  if (macdAdvice === 'bear') reasons.push('日线 MACD 空头')
  if (change24h != null) {
    if (change24h < -0.04) reasons.push(`24h 跌 ${(change24h * 100).toFixed(2)}% (超跌反弹机会)`)
    if (change24h > 0.04) reasons.push(`24h 涨 ${(change24h * 100).toFixed(2)}% (追高需谨慎)`)
  }
  if (distFromHighPct != null && distFromHighPct > -0.02) {
    reasons.push(`距 52 周高点 ${(distFromHighPct * 100).toFixed(2)}% (顶部)`)
  }
  if (distFromLowPct != null && distFromLowPct < 0.04) {
    reasons.push(`距 52 周低点 ${(distFromLowPct * 100).toFixed(2)}% (低位反弹)`)
  }
  if (fgVal != null && fgVal <= 20) reasons.push(`加密 F&G ${fgVal} (极度恐惧·风险偏好低)`)
  if (fgVal != null && fgVal >= 80) reasons.push(`加密 F&G ${fgVal} (极度贪婪·拥挤交易)`)
  if (!session.open) reasons.push(`${session.label}·DEX 报价可能偏离真实股价`)

  // Volatility (daily ATR on real underlying candles) → adaptive stops.
  const xAtr = atr(candles1d, 14)
  // Confidence from score magnitude (xStock scoring already blends ~6 inputs).
  const xConfidence = Math.round(Math.max(0, Math.min(100, Math.abs(score) * 1.25 + (session.open ? 8 : 0))))
  const xWinRate = confidenceToWinRate(xConfidence)

  // === Strategy profiles ===
  const profiles = {}
  for (const p of XSTOCK_PROFILES) {
    const passes = Math.abs(score) >= p.threshold && session.open
    const biasDir = score > 0 ? 'long' : score < 0 ? 'short' : 'long'
    const action = passes
      ? (dir === 'long' ? 'open_long' : dir === 'short' ? 'open_short' : 'wait')
      : 'wait'

    let entry = null, sl = null, tp1 = null, tp2 = null, limitOrder = null
    let pricePlan = null
    if (px) {
      pricePlan = buildPricePlan({
        px, biasDir, profile: p, atrVal: xAtr,
        keyLevels: {
          prev_close: prevClose,
          day_high: high24h,
          day_low: low24h,
          w52_high: w52High,
          w52_low: w52Low,
        },
        confidence: xConfidence,
        derivatives: false, // xStock 为 24/7 链上现货，无永续强平
      })
      const s = biasDir === 'long' ? 1 : -1
      entry = px
      limitOrder = pricePlan.entry_zone[1]?.price ?? px * (1 - s * 0.002)
      sl = pricePlan.sl.price
      tp1 = pricePlan.tp_levels[0]?.price ?? null
      tp2 = pricePlan.tp_levels[1]?.price ?? null
    }

    const xEv = expectedValueR(xWinRate, pricePlan?.rr_ratio ?? null)

    profiles[p.key] = {
      ...p,
      score,
      direction: dir,
      bias_direction: biasDir,
      action,
      passes,
      confidence: xConfidence,
      win_rate: xWinRate,
      expected_value_r: xEv,
      entry,
      limit_order: limitOrder,
      stop_loss: sl,
      take_profit_1: tp1,
      take_profit_2: tp2,
      reasons,
      price_plan: pricePlan,
      // hint for the UI: why we wait specifically
      wait_reason: !session.open
        ? `${session.label}，建议等开盘`
        : Math.abs(score) < p.threshold
          ? `信号强度 ${Math.abs(score).toFixed(0)} 未达 ${p.threshold} 阈值`
          : null,
    }
  }

  return res.json({
    symbol: x.symbol,
    pair: null,
    exchange,
    timestamp: Date.now(),
    data_available: px != null,
    is_xstock: true,
    xstock: x,
    accuracy,
    market: {
      mark_price: px,
      index_price: yahooPx,
      funding_rate: null,
      open_interest_usd: null,
      change_24h: change24h,
      volume_24h_usd: vol24h,
      high_24h: high24h,
      low_24h: low24h,
      w52_high: w52High,
      w52_low: w52Low,
      exchange_name: priceSource === 'jupiter_dex' ? 'Jupiter DEX · Solana' : (meta?.fullExchangeName ?? null),
      currency: meta?.currency ?? 'USD',
      session,
      price_source: priceSource,
      dex_price: dexPx,
      underlying_price: yahooPx,
      dex_premium_pct: dexPremiumPct,
      dex_liquidity_usd: jupTok?.liquidity_usd ?? null,
      dex_volume_24h_usd: jupTok?.volume_24h_usd ?? null,
      dex_holders: jupTok?.holder_count ?? null,
      dex_change_1h: jupTok?.stats?.h1 ?? null,
      dex_change_6h: jupTok?.stats?.h6 ?? null,
    },
    sentiment: {
      rsi_15m: rsi15,
      rsi_1h: rsi15, // alias for UI compatibility
      rsi_1d: rsi1d,
      rsi_4h: rsi1d, // alias for UI compatibility
      macd: macdDaily
        ? { macd_value: macdDaily.macd, macd_signal: macdDaily.signal, macd_hist: macdDaily.hist }
        : null,
      fear_greed: fgLast,
      long_short_ratio: [],
      liquidation_24h: { longUsd: 0, shortUsd: 0, totalUsd: 0 },
    },
    onchain: { mvrv: null },
    analysis: {
      trend: null,
      atr: xAtr,
      atr_pct: xAtr && px ? xAtr / px : null,
      volume_4h: null,
      order_book: null,
      funding_trend: null,
    },
    score,
    direction: dir,
    confidence: xConfidence,
    win_rate: xWinRate,
    win_rate_meta: WIN_RATE_META,
    profiles,
  })
}

// === Real-equity AI guidance ========================================
// Professional-grade stock analysis: multi-timeframe trend, momentum,
// relative strength vs SPY (leadership), volatility-adaptive stops, session
// awareness (盘前/盘中/盘后/休市) and swing support/resistance. Built on real
// OHLCV from Yahoo (primary) + Nasdaq (fallback) — no synthetic data.

const STOCK_PROFILES = [
  {
    key: 'conservative',
    name: '保守型',
    icon: 'shield',
    desc: '盘中 + 趋势顺势 + 强信号才进场，低杠杆',
    threshold: 28,
    leverage: '2x',
    slPct: 0.012,
    tpPct: 0.024,
    sizePct: 5,
    atrSlMult: 1.4,
  },
  {
    key: 'balanced',
    name: '稳健型',
    icon: 'target',
    desc: '趋势 + 动量 + 相对强度共振，中等杠杆，分批止盈',
    threshold: 15,
    leverage: '3x',
    slPct: 0.020,
    tpPct: 0.045,
    sizePct: 15,
    atrSlMult: 1.8,
  },
  {
    key: 'aggressive',
    name: '激进型',
    icon: 'flame',
    desc: '突破/超跌反弹博弈，高杠杆短线，宽止损',
    threshold: 7,
    leverage: '5x',
    slPct: 0.032,
    tpPct: 0.070,
    sizePct: 25,
    atrSlMult: 2.3,
  },
]

async function handleStockSignal({ res, symbol, exchange }) {
  const info = getStock(symbol) || { symbol, name: symbol, sector: null, assetclass: 'stocks' }
  const assetclass = info.assetclass || 'stocks'

  // 股票永续 OI（价格新高 + OI 回升）与行情并行拉取，不阻塞主流程
  const stockOiP = getStockOi(symbol).catch(() => null)

  // Fetch the stock + benchmark (SPY) in parallel for relative-strength.
  const [eq, bench] = await Promise.all([
    fetchEquity(symbol, assetclass),
    symbol === BENCHMARK ? Promise.resolve(null) : fetchEquity(BENCHMARK, 'etf').catch(() => null),
  ])

  const meta = eq.meta || {}
  const daily = eq.daily || []
  const intradayCloses = eq.intraday || []
  const dailyCloses = daily.map((c) => c.close)
  const px = meta.price ?? dailyCloses[dailyCloses.length - 1] ?? null
  const session = eq.session || isUSMarketOpen()

  // --- Technical dimensions ---
  const trend = trendRegime(dailyCloses)               // EMA20/50 stack + slope
  const atrVal = atr(daily, 14)                        // volatility (price units)
  const sma50 = sma(dailyCloses, 50)
  const sma200 = sma(dailyCloses, 200)
  const rsiDaily = rsi(dailyCloses, 14)
  const rsiFast = intradayCloses.length >= 20 ? rsi(intradayCloses, 14) : rsiDaily
  const macdDaily = macd(dailyCloses)
  const macdAdvice = macdDaily ? (macdDaily.hist > 0 ? 'bull' : 'bear') : 'neutral'
  const benchCloses = bench?.daily?.map((c) => c.close) ?? []
  const relStr = relativeStrength(dailyCloses, benchCloses, 20)   // vs SPY
  const momentum = roc(dailyCloses, 20)                // 20d momentum
  const levels = swingLevels(daily, px, 5, 90)         // support/resistance
  const gap = gapPct(daily)                            // overnight gap
  const w52High = meta.high52 ?? null
  const w52Low = meta.low52 ?? null
  const prevClose = meta.prevClose ?? null
  const change24h = meta.change24h ?? null
  const distFromHighPct = px && w52High ? (px - w52High) / w52High : null
  const distFromLowPct = px && w52Low ? (px - w52Low) / w52Low : null
  const priceVs200 = px && sma200 ? (px - sma200) / sma200 : null

  // --- Vote-based confluence scoring ---
  const votes = []
  const add = (v) => { if (v) votes.push(v) }

  // 1. Primary trend regime (largest weight — trade with the tape)
  if (trend && trend.strength) add({ v: trend.strength * 28, dir: Math.sign(trend.strength) })
  // 2. Long-term regime: price vs SMA200 (bull/bear market filter)
  if (priceVs200 != null) {
    if (priceVs200 > 0.02) add({ v: 12, dir: 1 })
    else if (priceVs200 < -0.02) add({ v: -12, dir: -1 })
  }
  // 3. Relative strength vs SPY (leadership)
  if (relStr != null) {
    if (relStr > 0.02) add({ v: 14, dir: 1 })
    else if (relStr < -0.02) add({ v: -14, dir: -1 })
  }
  // 4. Fast (intraday) RSI mean-reversion
  if (rsiFast != null) {
    if (rsiFast < 30) add({ v: 18, dir: 1 })
    else if (rsiFast > 70) add({ v: -18, dir: -1 })
    else add({ v: (50 - rsiFast) * 0.35, dir: rsiFast < 50 ? 1 : -1 })
  }
  // 5. Daily RSI
  if (rsiDaily != null) {
    if (rsiDaily < 35) add({ v: 14, dir: 1 })
    else if (rsiDaily > 65) add({ v: -14, dir: -1 })
  }
  // 6. MACD daily
  if (macdAdvice === 'bull') add({ v: 12, dir: 1 })
  else if (macdAdvice === 'bear') add({ v: -12, dir: -1 })
  // 7. Momentum (ROC20)
  if (momentum != null) {
    if (momentum > 0.05) add({ v: 8, dir: 1 })
    else if (momentum < -0.05) add({ v: -8, dir: -1 })
  }
  // 8. 52w positioning (extremes)
  if (distFromHighPct != null && distFromHighPct > -0.02) add({ v: -8, dir: -1 }) // at top
  if (distFromLowPct != null && distFromLowPct < 0.04) add({ v: 8, dir: 1 })      // near low
  // 9. 24h change extremes (fade the spike)
  if (change24h != null) {
    if (change24h < -0.04) add({ v: 8, dir: 1 })
    else if (change24h > 0.05) add({ v: -8, dir: -1 })
  }

  // 10. 股票永续 OI：价格新高 + OI 回升 = 新资金确认趋势；新高但 OI 回落 = 回补式上涨
  const stockOi = await stockOiP
  const oiHead = stockOi?.available ? stockOi.headline : null
  if (oiHead?.key === 'new_high_oi_up') add({ v: stockOi.crowding?.crowded ? 6 : 10, dir: 1 })
  else if (oiHead?.key === 'new_high_oi_down') add({ v: -6, dir: -1 })
  else if (stockOi?.quadrant?.key === 'down_up') add({ v: -6, dir: -1 })

  let score = votes.reduce((a, b) => a + b.v, 0)
  // Off-hours: price is stale / thin — reduce conviction.
  if (!session.open) score *= 0.8
  score = Math.max(-100, Math.min(100, score))
  const dir = score > 6 ? 'long' : score < -6 ? 'short' : 'neutral'
  const biasDir = score > 0 ? 'long' : score < 0 ? 'short' : 'long'

  const directional = votes.filter((v) => v.dir !== 0)
  const aligned = directional.filter((v) => v.dir === Math.sign(score)).length
  const confidence = computeConfidence({ score, alignedCount: aligned, totalSignals: directional.length })
  const winRate = confidenceToWinRate(confidence)

  // --- Human-readable reasons ---
  const reasons = []
  if (trend && Math.abs(trend.strength) > 0.25) {
    reasons.push(`趋势: ${trend.label}${trend.slopePct != null ? ` (EMA20 斜率 ${(trend.slopePct * 100).toFixed(2)}%)` : ''}`)
  }
  if (priceVs200 != null) {
    if (priceVs200 > 0.02) reasons.push(`价在 SMA200 上方 ${(priceVs200 * 100).toFixed(1)}% (多头市场结构)`)
    else if (priceVs200 < -0.02) reasons.push(`价在 SMA200 下方 ${(Math.abs(priceVs200) * 100).toFixed(1)}% (空头市场结构)`)
  }
  if (relStr != null) {
    if (relStr > 0.02) reasons.push(`相对 SPY 强 ${(relStr * 100).toFixed(1)}% (领涨股)`)
    else if (relStr < -0.02) reasons.push(`相对 SPY 弱 ${(Math.abs(relStr) * 100).toFixed(1)}% (落后大盘)`)
  }
  if (rsiFast != null) {
    if (rsiFast < 30) reasons.push(`短线 RSI 超卖 (${rsiFast.toFixed(1)})`)
    else if (rsiFast > 70) reasons.push(`短线 RSI 超买 (${rsiFast.toFixed(1)})`)
  }
  if (rsiDaily != null) {
    if (rsiDaily < 35) reasons.push(`日线 RSI 偏冷 (${rsiDaily.toFixed(1)})`)
    else if (rsiDaily > 65) reasons.push(`日线 RSI 偏热 (${rsiDaily.toFixed(1)})`)
  }
  if (macdAdvice === 'bull') reasons.push('日线 MACD 多头')
  if (macdAdvice === 'bear') reasons.push('日线 MACD 空头')
  if (momentum != null && Math.abs(momentum) > 0.05) reasons.push(`20 日动量 ${(momentum * 100).toFixed(1)}%`)
  if (distFromHighPct != null && distFromHighPct > -0.02) reasons.push(`距 52 周高点 ${(distFromHighPct * 100).toFixed(2)}% (顶部)`)
  if (distFromLowPct != null && distFromLowPct < 0.04) reasons.push(`距 52 周低点 ${(distFromLowPct * 100).toFixed(2)}% (低位反弹)`)
  if (change24h != null) {
    if (change24h < -0.04) reasons.push(`日跌 ${(change24h * 100).toFixed(2)}% (超跌反弹机会)`)
    else if (change24h > 0.05) reasons.push(`日涨 ${(change24h * 100).toFixed(2)}% (追高需谨慎)`)
  }
  if (gap != null && Math.abs(gap) > 0.015) reasons.push(`跳空${gap > 0 ? '高开' : '低开'} ${(Math.abs(gap) * 100).toFixed(2)}%`)
  if (levels.support) reasons.push(`支撑位 ${levels.support.toFixed(2)}`)
  if (levels.resistance) reasons.push(`压力位 ${levels.resistance.toFixed(2)}`)
  if (atrVal && px) reasons.push(`ATR 波动率 ${((atrVal / px) * 100).toFixed(2)}% (止损按此自适应)`)
  if (oiHead?.key === 'new_high_oi_up') {
    reasons.push(`价格新高 + OI 回升（3 日持仓 ${stockOi.oi.chg_3d_pct != null ? (stockOi.oi.chg_3d_pct >= 0 ? '+' : '') + stockOi.oi.chg_3d_pct.toFixed(1) + '%' : '回升'}）→ 新资金确认趋势${stockOi.crowding?.crowded ? '，但多头偏拥挤' : ''}`)
  } else if (oiHead?.key === 'new_high_oi_down') {
    reasons.push('价格新高但 OI 回落 → 空头回补式上涨，警惕假突破')
  } else if (stockOi?.quadrant?.key === 'down_up') {
    reasons.push(`价跌 + OI 增（3 日持仓 +${(stockOi.oi.chg_3d_pct ?? 0).toFixed(1)}%）→ 新空头进场`)
  }
  if (!session.open) reasons.push(`${session.label}·非交易时段信号权重下调`)
  if (eq.stale) reasons.push('行情源限流，使用近端缓存')

  // --- Strategy profiles ---
  const profiles = {}
  for (const p of STOCK_PROFILES) {
    const passes = Math.abs(score) >= p.threshold && session.open
    const action = passes
      ? (dir === 'long' ? 'open_long' : dir === 'short' ? 'open_short' : 'wait')
      : 'wait'

    let entry = null, sl = null, tp1 = null, tp2 = null, limitOrder = null
    let pricePlan = null
    if (px) {
      pricePlan = buildPricePlan({
        px, biasDir, profile: p, atrVal,
        keyLevels: {
          ema20: trend?.ema20 ?? null,
          ema50: trend?.ema50 ?? null,
          sma200,
          prev_close: prevClose,
          day_high: meta.dayHigh ?? null,
          day_low: meta.dayLow ?? null,
          w52_high: w52High,
          w52_low: w52Low,
          support: levels.support,
          resistance: levels.resistance,
        },
        confidence,
        derivatives: false, // 美股现货：无永续强平，不做清算带校准
      })
      const s = biasDir === 'long' ? 1 : -1
      entry = px
      limitOrder = pricePlan.entry_zone[1]?.price ?? px * (1 - s * LIMIT_OFFSET_PCT)
      sl = pricePlan.sl.price
      tp1 = pricePlan.tp_levels[0]?.price ?? null
      tp2 = pricePlan.tp_levels[1]?.price ?? null
    }

    const ev = expectedValueR(winRate, pricePlan?.rr_ratio ?? null)

    profiles[p.key] = {
      ...p,
      score,
      direction: dir,
      bias_direction: biasDir,
      action,
      passes,
      confidence,
      win_rate: winRate,
      expected_value_r: ev,
      entry,
      limit_order: limitOrder,
      stop_loss: sl,
      take_profit_1: tp1,
      take_profit_2: tp2,
      reasons,
      price_plan: pricePlan,
      wait_reason: !session.open
        ? `${session.label}，建议等开盘`
        : Math.abs(score) < p.threshold
          ? `信号强度 ${Math.abs(score).toFixed(0)} 未达 ${p.threshold} 阈值`
          : null,
    }
  }

  return res.json({
    symbol,
    pair: null,
    exchange,
    timestamp: Date.now(),
    data_available: px != null,
    is_stock: true,
    data_source: eq.source,
    stale: !!eq.stale,
    stock: {
      symbol,
      name: info.name,
      sector: info.sector,
      asset_class: assetclass,
      exchange_name: meta.exchange ?? 'US',
      currency: meta.currency ?? 'USD',
      benchmark: BENCHMARK,
    },
    market: {
      mark_price: px,
      index_price: px,
      funding_rate: null,
      open_interest_usd: null,
      change_24h: change24h,
      volume_24h_usd: meta.volume && px ? meta.volume * px : null,
      high_24h: meta.dayHigh ?? null,
      low_24h: meta.dayLow ?? null,
      w52_high: w52High,
      w52_low: w52Low,
      prev_close: prevClose,
      exchange_name: meta.exchange ?? 'US',
      currency: meta.currency ?? 'USD',
      session,
      price_source: eq.source,
    },
    sentiment: {
      rsi_15m: rsiFast,
      rsi_1h: rsiFast,   // UI alias
      rsi_1d: rsiDaily,
      rsi_4h: rsiDaily,  // UI alias
      macd: macdDaily
        ? { macd_value: macdDaily.macd, macd_signal: macdDaily.signal, macd_hist: macdDaily.hist }
        : null,
      fear_greed: null,
      long_short_ratio: [],
      liquidation_24h: { longUsd: 0, shortUsd: 0, totalUsd: 0 },
    },
    onchain: { mvrv: null },
    analysis: {
      trend: trend ? { label: trend.label, strength: trend.strength, ema20: trend.ema20, ema50: trend.ema50, slope_pct: trend.slopePct } : null,
      atr: atrVal,
      atr_pct: atrVal && px ? atrVal / px : null,
      sma50,
      sma200,
      price_vs_sma200: priceVs200,
      rel_strength: relStr,
      momentum,
      support: levels.support,
      resistance: levels.resistance,
      gap,
      dist_from_high_pct: distFromHighPct,
      dist_from_low_pct: distFromLowPct,
      volume_4h: null,
      order_book: null,
      funding_trend: null,
    },
    score,
    direction: dir,
    confidence,
    win_rate: winRate,
    win_rate_meta: WIN_RATE_META,
    signal_count: directional.length,
    aligned_count: aligned,
    profiles,
  })
}
