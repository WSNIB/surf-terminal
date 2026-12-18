const { Router } = require('express')
const { dbQuery } = require('@surf-ai/sdk/db')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('../lib/pair')
const { isXStock } = require('../lib/xstocks')
const { getFuturesBoard, getFuturesRow, buildLiquidation24h } = require('../lib/marketFlow')
const { hlRow } = require('../lib/hyperliquid')
const { okxKlines, okxFuturesRow } = require('../lib/okxBackup')
const { getLiqLevels, getLiqShift } = require('../lib/liqLevels')
const { computeNetworkFlow, takerFlow } = require('../lib/okxHistory')
const { getVenueOi } = require('../lib/oiVenues')
const { createAsserts } = require('../lib/asserts')
const { checkPositioning, mergeInvariants } = require('../lib/invariants')

const router = Router()

// ---- long/short notional split from whole-network OI × long/short ratio ----
function splitOi(oiUsd, lsr) {
  const r = lsr && lsr > 0 ? lsr : 1
  const longShare = r / (r + 1)
  return { long_usd: oiUsd * longShare, short_usd: oiUsd * (1 - longShare), long_share: longShare }
}

// Timeframe windows for "new long / new short open interest" deltas (seconds).
const WINDOWS = [
  { key: '1m', label: '1分钟', sec: 60 },
  { key: '5m', label: '5分钟', sec: 300 },
  { key: '15m', label: '15分钟', sec: 900 },
  { key: '30m', label: '30分钟', sec: 1800 },
  { key: '1h', label: '1小时', sec: 3600 },
  { key: '4h', label: '4小时', sec: 14400 },
  { key: '24h', label: '24小时', sec: 86400 },
]

// ---- sampling crawler: record whole-network OI (board 口径) every minute into oi_samples ----
// OKX 有历史时「新增多/空持仓」用 OKX 5m 历史；OKX 没有该标的时用这里的本地采样兜底。
const WATCHLIST = [
  'BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT',
  'TRX', 'TON', 'SUI', 'LTC', 'BCH', 'NEAR', 'APT', 'ARB', 'OP', 'ATOM',
  'FIL', 'INJ', 'TIA', 'SEI', 'PEPE', 'WIF', 'HYPE', 'ENA', 'AAVE', 'UNI',
]
const RETAIN_SEC = 26 * 3600 // 24h 窗口 + 余量
const MIN_GAP_SEC = 50 // 同一标的两次采样的最小间隔
const lastRecordAt = new Map() // symbol -> unix sec
const recentSymbols = new Map() // symbol -> last requested ms（被查看过的标的也一起采样）
let dbDownUntil = 0 // 数据库不可用时退避，别每次请求都去撞

function dbAvailable() {
  return Date.now() >= dbDownUntil
}
function dbFailed(where, e) {
  dbDownUntil = Date.now() + 5 * 60_000
  console.warn(`[oi_samples] ${where} 失败，5 分钟后重试：`, e?.message || e)
}

function sampleRow(futuresArr, symbol, ts) {
  const fut = getFuturesRow(futuresArr, symbol)
  if (!fut || !(fut.open_interest > 0)) return null
  const lsr = fut.long_short_ratio > 0 ? fut.long_short_ratio : 1
  const split = splitOi(fut.open_interest, lsr)
  return [symbol, ts, fut.open_interest, lsr, split.long_usd, split.short_usd, fut.price ?? fut.mark_price ?? null, fut.funding_rate ?? null]
}

async function insertSamples(rows) {
  if (!rows.length || !dbAvailable()) return 0
  const params = []
  const values = rows.map((r) => {
    const base = params.length
    params.push(...r)
    return `(${r.map((_, i) => `$${base + i + 1}`).join(', ')})`
  })
  try {
    await dbQuery(
      `INSERT INTO oi_samples (symbol, ts, oi_usd, lsr, long_usd, short_usd, price, funding) VALUES ${values.join(', ')}`,
      params
    )
    return rows.length
  } catch (e) {
    dbFailed('写入', e)
    return 0
  }
}

async function recordSample(symbol, { futuresArr }) {
  recentSymbols.set(symbol, Date.now())
  const now = Math.floor(Date.now() / 1000)
  if (now - (lastRecordAt.get(symbol) ?? 0) < MIN_GAP_SEC) return
  const row = sampleRow(futuresArr, symbol, now)
  if (!row) return
  lastRecordAt.set(symbol, now)
  await insertSamples([row])
}

// latest sample at-or-before target, within tolerance
function nearestSample(rows, target, tol) {
  let best = null
  for (const r of rows) {
    if (r.ts > target) break
    best = r
  }
  return best && target - best.ts <= tol ? best : null
}

async function computeFlow(symbol, longNow, shortNow) {
  if (!dbAvailable()) return WINDOWS.map((w) => ({ key: w.key, label: w.label, available: false, reason: '本地采样暂不可用' }))
  const now = Math.floor(Date.now() / 1000)
  let rows
  try {
    const r = await dbQuery(
      'SELECT ts, oi_usd, long_usd, short_usd FROM oi_samples WHERE symbol = $1 AND ts >= $2 ORDER BY ts ASC',
      [symbol, now - 86400 - 1800]
    )
    rows = (r?.rows ?? []).map((x) => ({ ts: Number(x.ts), oi_usd: Number(x.oi_usd), long_usd: Number(x.long_usd), short_usd: Number(x.short_usd) }))
  } catch (e) {
    dbFailed('读取', e)
    return WINDOWS.map((w) => ({ key: w.key, label: w.label, available: false, reason: '本地采样暂不可用' }))
  }
  const oiNow = longNow + shortNow
  return WINDOWS.map((w) => {
    const past = nearestSample(rows, now - w.sec, Math.max(w.sec * 0.5, 90))
    if (!past || !(past.oi_usd > 0)) return { key: w.key, label: w.label, available: false, reason: '采样积累中' }
    const longDelta = longNow - past.long_usd
    const shortDelta = shortNow - past.short_usd
    const oiDelta = oiNow - past.oi_usd
    const sane = Math.max(Math.abs(longDelta), Math.abs(shortDelta), Math.abs(oiDelta)) <= oiNow * 0.6
    return {
      key: w.key,
      label: w.label,
      available: sane,
      long_delta: sane ? longDelta : null,
      short_delta: sane ? shortDelta : null,
      oi_delta: sane ? oiDelta : null,
      oi_pct: sane ? (oiNow / past.oi_usd - 1) * 100 : null,
      basis: 'board',
      age_sec: now - past.ts,
    }
  })
}

// ---- liquidation over 1h / 4h / 24h from the liquidation chart (+ 24h totals) ----
async function buildLiquidationWindows(symbol) {
  const [chartR, exR] = await Promise.all([
    safeTimeout(dataApi.market.liquidation_chart({ symbol, interval: '1h', limit: 24 }), 5000),
    safeTimeout(dataApi.market.liquidation_exchange_list({ symbol, time_range: '24h', sort_by: 'liquidation_usd', order: 'desc' }), 6000),
  ])
  const buckets = (chartR?.data ?? [])
    .map((x) => ({ ts: x.timestamp, long: x.long_liquidation_usd ?? 0, short: x.short_liquidation_usd ?? 0 }))
    .sort((a, b) => a.ts - b.ts)
  const sumLast = (n) => {
    const slice = buckets.slice(-n)
    return { long: slice.reduce((s, b) => s + b.long, 0), short: slice.reduce((s, b) => s + b.short, 0) }
  }
  const agg = buildLiquidation24h(exR?.data)
  const total24 = agg
    ? { long: agg.long_usd, short: agg.short_usd }
    : sumLast(24)
  // 口径：小时图接口默认只给 Binance 单所；24h 合计优先用各所清算榜（全市场）
  const chartEx = [...new Set((chartR?.data ?? []).flatMap((x) => x.contributing_exchanges ?? []))]
  const chartScope = chartEx.length ? chartEx.join('+') : 'Binance'
  const allScope = agg ? `全市场 ${agg.venues_n ?? agg.venues?.length ?? 0} 所` : chartScope
  return {
    windows: [
      { key: '1h', label: '1小时', scope: chartScope, ...sumLast(1) },
      { key: '4h', label: '4小时', scope: chartScope, ...sumLast(4) },
      { key: '24h', label: '24小时', scope: allScope, long: total24.long, short: total24.short },
    ],
    total_24h: { long: total24.long, short: total24.short, total: total24.long + total24.short, scope: allScope },
    chart_scope: chartScope,
    scope_note: `1h/4h 来自小时清算图（${chartScope} 单所）；24h 合计来自各所清算榜（${allScope}），两者口径不同不能相减`,
    venues: agg?.venues ?? [],
    has_chart: buckets.length > 0,
  }
}

// ---- leverage open-price guidance (isolated margin, approximate) ----
// Liquidation price (ignoring fees & funding; ~0.5% maintenance margin):
//   long  liq ≈ entry × (1 − 1/lev + mmr)
//   short liq ≈ entry × (1 + 1/lev − mmr)
function leverageGuide(entry) {
  if (!entry || !(entry > 0)) return null
  const MMR = 0.005
  const levels = [5, 10, 20].map((lev) => {
    const longLiq = entry * (1 - 1 / lev + MMR)
    const shortLiq = entry * (1 + 1 / lev - MMR)
    return {
      lev,
      margin_pct: 100 / lev,
      long_liq: longLiq,
      short_liq: shortLiq,
      long_liq_dist_pct: ((entry - longLiq) / entry) * 100,
      short_liq_dist_pct: ((shortLiq - entry) / entry) * 100,
    }
  })
  return { entry, mmr_pct: MMR * 100, levels }
}

// ---- key price levels + ATR (from real 1h candles) ----
function trueRange(c, p) {
  return Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close))
}
function keyLevels(kl) {
  if (!Array.isArray(kl) || kl.length < 2) return null
  const rows = kl.filter((c) => c && isFinite(c.close))
  if (rows.length < 2) return null
  const last = rows[rows.length - 1]
  const window = (n) => rows.slice(-n)
  const hi = (arr) => Math.max(...arr.map((c) => c.high))
  const lo = (arr) => Math.min(...arr.map((c) => c.low))
  const atrWindow = rows.slice(-15)
  let atr = null
  if (atrWindow.length >= 2) {
    let sum = 0
    for (let i = 1; i < atrWindow.length; i++) sum += trueRange(atrWindow[i], atrWindow[i - 1])
    atr = sum / (atrWindow.length - 1)
  }
  return {
    price: last.close,
    high_24h: hi(window(24)),
    low_24h: lo(window(24)),
    high_7d: hi(window(Math.min(rows.length, 168))),
    low_7d: lo(window(Math.min(rows.length, 168))),
    atr_1h: atr,
    atr_pct: atr && last.close > 0 ? (atr / last.close) * 100 : null,
    candles: rows.length,
  }
}

/**
 * Position sizing from a volatility stop: risk a fixed % of the account, place
 * the stop `k × ATR` away. Everything is arithmetic on the measured ATR and the
 * chosen leverage — no opinion about direction.
 */
function riskPlan(levels, riskPct = 1, atrMults = [0.5, 1]) {
  if (!levels?.atr_1h || !levels?.price) return null
  const plans = []
  for (const mult of atrMults) {
    const stopAbs = levels.atr_1h * mult
    const stopPct = (stopAbs / levels.price) * 100
    if (!(stopPct > 0)) continue
    for (const lev of [5, 10, 20]) {
      const notionalPct = (riskPct / stopPct) * 100 // % of account notional
      const marginPct = notionalPct / lev
      plans.push({
        atr_mult: mult,
        stop_pct: stopPct,
        stop_price_long: levels.price - stopAbs,
        stop_price_short: levels.price + stopAbs,
        lev,
        notional_pct: notionalPct,
        margin_pct: marginPct,
        // margin above 100% is unusable — we still report it so the user sees why
        feasible: marginPct <= 100,
      })
    }
  }
  return { risk_pct: riskPct, atr_1h: levels.atr_1h, plans }
}

// ---- deterministic "what does the positioning data say" signals ----
// No model, no guessing: every line is a restatement of measured values with a
// fixed rule attached, so the same numbers always produce the same text.
function buildSignals({ network, flow, liquidation, liqLevels, taker, priceChange1h, hl, refPrice }) {
  const out = []

  // 1) funding: who is paying whom
  const funding = hl?.listed ? hl.funding : network?.funding_rate
  if (funding != null && isFinite(funding)) {
    const annual = funding * 3 * 365 * 100
    out.push({
      key: 'funding',
      label: '资金费率',
      value: `${(funding * 100).toFixed(4)}%`,
      tone: funding > 0.0002 ? 'bear' : funding < -0.0002 ? 'bull' : 'neutral',
      note:
        funding > 0
          ? `多头付空头，年化约 ${annual.toFixed(0)}%，多头持仓成本偏高`
          : `空头付多头，年化约 ${annual.toFixed(0)}%，空头持仓成本偏高`,
    })
  }

  // 2) price × open-interest quadrant over the last hour
  const h1 = (flow ?? []).find((f) => f.key === '1h' && f.available)
  if (h1 && priceChange1h != null) {
    const oiUp = (h1.oi_delta ?? 0) > 0
    const pxUp = priceChange1h > 0
    const text = pxUp
      ? oiUp
        ? '价涨仓增：上涨由新增多头推动，趋势相对健康'
        : '价涨仓减：上涨伴随减仓，更像空头回补，追多性价比下降'
      : oiUp
        ? '价跌仓增：下跌伴随新增空头，空头在加码'
        : '价跌仓减：下跌伴随减仓，多头止损离场、杠杆下降'
    out.push({
      key: 'quadrant',
      label: '价仓关系（1h）',
      value: `价 ${priceChange1h >= 0 ? '+' : ''}${priceChange1h.toFixed(2)}% / 仓 ${(h1.oi_delta ?? 0) >= 0 ? '+' : '−'}${Math.abs((h1.oi_delta ?? 0) / 1e6).toFixed(1)}M`,
      tone: pxUp === oiUp ? (pxUp ? 'bull' : 'bear') : 'neutral',
      note: text,
    })
  }

  // 3) liquidation imbalance over 24h
  const t24 = liquidation?.total_24h
  if (t24 && t24.total > 0) {
    const longShare = (t24.long / t24.total) * 100
    out.push({
      key: 'liq_imbalance',
      label: '24h 爆仓结构',
      value: `多 ${longShare.toFixed(0)}% / 空 ${(100 - longShare).toFixed(0)}%`,
      tone: longShare > 60 ? 'bull' : longShare < 40 ? 'bear' : 'neutral',
      note:
        longShare > 60
          ? '多头被大量清洗，下跌中的杠杆已出清，短线反弹阻力减小'
          : longShare < 40
            ? '空头被大量挤压，上涨中的空头回补推动了部分涨幅'
            : '多空爆仓接近均衡，暂无明显单边清算',
    })
  }

  // 4) nearest liquidation cluster on each side
  if (liqLevels?.available && refPrice) {
    const nearest = (bands, side) => {
      let best = null
      for (const b of bands ?? []) {
        const d = ((b.center - refPrice) / refPrice) * 100
        if (side === 'long' && d > 0) continue
        if (side === 'short' && d < 0) continue
        if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, b }
      }
      return best
    }
    const nl = nearest(liqLevels.long_bands, 'long')
    const ns = nearest(liqLevels.short_bands, 'short')
    if (nl || ns) {
      out.push({
        key: 'nearest_cluster',
        label: '最近清算带',
        value: [nl ? `下方 ${nl.d.toFixed(1)}%` : null, ns ? `上方 +${ns.d.toFixed(1)}%` : null]
          .filter(Boolean)
          .join(' / '),
        tone: 'neutral',
        note:
          '价格接近大额清算带时波动会放大：下方密集带被击穿易触发连环强平，上方密集带被扫过易引发空头挤压',
      })
    }
  }

  // 5) aggressive taker flow over the last hour
  if (taker?.buy_share_1h != null) {
    const s = taker.buy_share_1h * 100
    out.push({
      key: 'taker',
      label: '1h 主动成交',
      value: `买 ${s.toFixed(1)}% / 卖 ${(100 - s).toFixed(1)}%`,
      tone: s > 53 ? 'bull' : s < 47 ? 'bear' : 'neutral',
      note:
        s > 53
          ? '主动买单占优，短线买盘积极'
          : s < 47
            ? '主动卖单占优，短线卖压偏重'
            : '主动买卖接近均衡',
    })
  }

  return out
}

// short response cache: the panel polls every 15s and several clients can share
// the same symbol, so don't re-run the upstream fan-out on every request
const RES_TTL_MS = 8000
const resCache = new Map()

router.get('/', async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'BTC').toString().toUpperCase()
    const cacheKey = `${symbol}:${req.query.liq_window ?? ''}:${req.query.risk_pct ?? ''}`
    const hit = resCache.get(cacheKey)
    if (hit && Date.now() - hit.at < RES_TTL_MS) return res.json({ ...hit.value, cached: true })
    if (isXStock(symbol)) {
      return res.json({ symbol, available: false, reason: 'xstock', message: 'xStocks 没有加密永续持仓/爆仓数据。' })
    }

    const [futuresArr, hl, venueOi] = await Promise.all([
      getFuturesBoard(),
      hlRow(symbol).catch(() => ({ listed: false })),
      safeTimeout(getVenueOi(symbol), 15_000).catch(() => null),
    ])
    let fut = getFuturesRow(futuresArr, symbol)
    let networkSource = 'surf'
    if (!fut || !(fut.open_interest > 0)) {
      fut = await okxFuturesRow(symbol).catch(() => null)
      networkSource = 'okx'
    }

    // P0-1：OI 单边口径 = 各所 open_interest_usd 求和；看板 open_interest 是「多 + 空」双计，不再使用
    let network = null
    const netOi = venueOi?.oi_usd > 0 ? venueOi.oi_usd : null
    if (netOi) {
      const lsr = fut?.long_short_ratio ?? 1
      const split = splitOi(netOi, lsr)
      network = {
        source: 'venues',
        oi_usd: netOi,
        oi_venue: venueOi.oi_venue,
        oi_basis: '单边名义：各所 open_interest_usd 求和（多头名义 = 空头名义 = OI）',
        oi_venues: venueOi.venues.map(({ venue, name, usd, ref_usd, included, note }) => ({ venue, name, usd, ref_usd: ref_usd ?? null, included, note: note ?? null })),
        lsr,
        lsr_kind: 'position_lsr',
        position_lsr: fut?.long_short_ratio ?? null,
        lsr_label: '持仓额比（看板口径）',
        split_basis: 'position_lsr',
        long_usd: split.long_usd,
        short_usd: split.short_usd,
        long_share: split.long_share,
        short_share: 1 - split.long_share,
        funding_rate: fut?.funding_rate ?? null,
        funding_venue: fut?.funding_rate != null ? (networkSource === 'okx' ? 'OKX' : '全网看板加权') : null,
        volume_24h_usd: fut?.volume_24h ?? null,
      }
    }

    const liqDays = String(req.query.liq_window) === '7d' ? 7 : 1

    // record a fresh sample for this symbol (feeds the 1m window / fallback), then run the
    // history-backed flow + liquidation + taker-flow queries in parallel
    await recordSample(symbol, { futuresArr }).catch(() => {})

    const [samplerFlow, netFlow, liquidation, liqLevels, taker, kl] = await Promise.all([
      // 本地采样存的是看板口径（双计），对比也必须用看板口径，不能拿单边 OI 去减
      fut?.open_interest > 0
        ? computeFlow(symbol, splitOi(fut.open_interest, fut.long_short_ratio ?? 1).long_usd, splitOi(fut.open_interest, fut.long_short_ratio ?? 1).short_usd).catch(() => [])
        : [],
      network
        ? computeNetworkFlow(symbol, { networkOi: network.oi_usd, networkLsr: network.lsr }).catch(() => null)
        : null,
      buildLiquidationWindows(symbol).catch(() => null),
      getLiqLevels(symbol, liqDays).catch(() => null),
      takerFlow(symbol).catch(() => null),
      okxKlines(symbol, '1h', 200).catch(() => null),
    ])

    const liqShift = liqDays > 1 ? await getLiqShift(symbol).catch(() => null) : null

    // P0-5：同一个数组里不能混两家口径。有 OKX 历史时全部用 OKX 自己的 OI 与变化（1 分钟 OKX 没有，留空）；
    // 没有时才用本地采样（看板口径），并标明 venue。
    const histWindows = netFlow?.available ? netFlow.windows : []
    const oiFlow = histWindows.length
      ? [
          { key: '1m', label: '1分钟', available: false, source: 'okx_history', oi_venue: 'okx', oi_delta_venue: 'okx', reason: 'OKX 历史最细 5 分钟' },
          ...histWindows.map((w) => ({ ...w, source: 'okx_history' })),
        ]
      : (samplerFlow ?? []).map((f) => ({ ...f, source: 'sampler', oi_venue: 'board', oi_delta_venue: 'board' }))
    const useSampler = !histWindows.length && oiFlow.some((f) => f.available)

    // entry for leverage guide: HL mark → last kline close
    let entry = hl?.listed ? hl.mark_px : null
    if (!entry && Array.isArray(kl) && kl.length) entry = kl[kl.length - 1].close
    const leverage_guide = leverageGuide(entry)
    const levels = keyLevels(kl)
    const risk_plan = riskPlan(levels)
    const riskPct = Number(req.query.risk_pct)
    const risk_plan_custom = riskPlan(levels, Number.isFinite(riskPct) && riskPct > 0 && riskPct <= 10 ? riskPct : 1)

    // 1h price change from real candles, used for the OI/price quadrant read
    let priceChange1h = null
    if (Array.isArray(kl) && kl.length >= 2) {
      const a = kl[kl.length - 2]?.close
      const b = kl[kl.length - 1]?.close
      if (a > 0 && b > 0) priceChange1h = ((b - a) / a) * 100
    }

    const signals = buildSignals({
      network,
      flow: oiFlow,
      liquidation,
      liqLevels,
      taker,
      priceChange1h,
      hl,
      refPrice: entry,
    })

    const payload = {
      symbol,
      timestamp: Date.now(),
      available: !!(network || hl?.listed),
      hyperliquid: hl,
      network,
      oi_flow: oiFlow,
      oi_flow_source: netFlow?.available ? 'okx_history' : useSampler ? 'sampler' : null,
      oi_flow_venue: netFlow?.available ? 'okx' : useSampler ? 'board' : null,
      oi_flow_oi_usd: netFlow?.available ? netFlow.okx_oi_usd : null,
      oi_flow_note: netFlow?.available ? 'OI 变化只用 OKX 自己的持仓历史（美元口径），不按倍数放大成全网；全网 OI 见 network.oi_usd' : useSampler ? '本地每分钟采样（看板口径）' : '暂无 OI 变化数据（OKX 无历史，本地采样积累中）',
      liquidation,
      liq_levels: liqLevels,
      liq_shift: liqShift,
      liq_window: liqDays,
      taker_flow: taker,
      signals,
      key_levels: levels,
      risk_plan: risk_plan_custom,
      leverage_guide,
      data_updated_at: {
        hyperliquid: Date.now(),
        network: fut?.updated_at ?? null,
        candles_last: Array.isArray(kl) && kl.length ? kl[kl.length - 1].timestamp : null,
      },
    }

    // 返回前断言
    const A = createAsserts(`positioning ${symbol}`)
    if (network) {
      A.oiEqVenues(network.oi_usd, network.oi_venues)
      A.check('long+short=oi', Math.abs(network.long_usd + network.short_usd - network.oi_usd) < 1, '多空拆分之和 ≠ OI')
    }
    for (const f of oiFlow) if (f.available) A.sameVenue(`oi_flow.${f.key}`, f.oi_venue, f.oi_delta_venue)
    payload.asserts = mergeInvariants(A.result(), checkPositioning(payload), `positioning ${symbol}`)

    if (resCache.size > 200) resCache.clear()
    resCache.set(cacheKey, { at: Date.now(), value: payload })
    res.json(payload)
  } catch (e) {
    console.error('positioning route error', e)
    res.status(500).json({ error: e.message || 'positioning failed' })
  }
})

// ---- background sampler so OI history accrues even when nobody has the page open ----
if (!global.__oiSampler) {
  let lastPrune = 0
  global.__oiSampler = setInterval(async () => {
    try {
      if (!dbAvailable()) return
      const futuresArr = await getFuturesBoard()
      if (!futuresArr) return
      const now = Math.floor(Date.now() / 1000)
      for (const [sym, at] of recentSymbols) if (Date.now() - at > 30 * 60_000) recentSymbols.delete(sym)
      const targets = [...new Set([...WATCHLIST, ...recentSymbols.keys()])]
      const rows = []
      for (const sym of targets) {
        if (now - (lastRecordAt.get(sym) ?? 0) < MIN_GAP_SEC) continue
        const row = sampleRow(futuresArr, sym, now)
        if (!row) continue
        lastRecordAt.set(sym, now)
        rows.push(row)
      }
      await insertSamples(rows)
      if (now - lastPrune > 3600 && dbAvailable()) {
        lastPrune = now
        await dbQuery('DELETE FROM oi_samples WHERE ts < $1', [now - RETAIN_SEC]).catch((e) => dbFailed('清理', e))
      }
    } catch (e) {
      console.warn('[oi_samples] sampler tick failed:', e?.message || e)
    }
  }, 60_000)
  global.__oiSampler.unref?.()
}

module.exports = router
