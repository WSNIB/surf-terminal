// 股票永续 OI（未平仓量）+「价格新高 + OI 回升」信号。
//
// 数据来源（全部为公开接口，无需密钥）：
//   - 当前 OI：Hyperliquid（trade.xyz 股票永续）/ Gate / Bitget / Aster 四家实时持仓
//   - OI 历史：Gate contract_stats（日线 + 4h），以「持仓股数」计，剔除股价涨跌对美元 OI 的影响
//   - 价格新高：Surf equity/candles 真实股票日线（20 日 / 52 周高点）
// 输出是可复核的规则判定，没有任何模型生成的数字。
const https = require('https')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')

const TTL_MS = 60_000
const cache = new Map()

const num = (v) => {
  const x = typeof v === 'string' ? Number(v) : v
  return typeof x === 'number' && Number.isFinite(x) ? x : null
}

function getJson(url, timeoutMs = 7000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'surf-studio/1.0', Accept: 'application/json' } }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(d))
        } catch {
          reject(new Error(`bad json from ${new URL(url).host}`))
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
  })
}

function postJson(url, body, timeoutMs = 7000) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = https.request(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
      (res) => {
        let d = ''
        res.on('data', (c) => (d += c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(d))
          } catch {
            reject(new Error('bad json from hyperliquid'))
          }
        })
      },
    )
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
    req.write(payload)
    req.end()
  })
}

// ---- 各交易所当前 OI ---------------------------------------------------------
let hlCache = { at: 0, map: null }
async function hyperliquidXyz() {
  if (hlCache.map && Date.now() - hlCache.at < 15_000) return hlCache.map
  const j = await postJson('https://api.hyperliquid.xyz/info', { type: 'metaAndAssetCtxs', dex: 'xyz' })
  const uni = j?.[0]?.universe ?? []
  const ctx = j?.[1] ?? []
  const map = new Map()
  uni.forEach((u, i) => {
    const name = String(u?.name || '').replace(/^xyz:/i, '').toUpperCase()
    if (name && ctx[i]) map.set(name, ctx[i])
  })
  hlCache = { at: Date.now(), map }
  return map
}

async function venueHyperliquid(sym) {
  const map = await hyperliquidXyz()
  const c = map.get(sym)
  if (!c) return null
  const shares = num(c.openInterest)
  const px = num(c.markPx) ?? num(c.oraclePx)
  if (shares == null || px == null) return null
  return { venue: 'Hyperliquid', market: `xyz:${sym}`, oi_shares: shares, oi_usd: shares * px, mark: px, funding_8h: num(c.funding) != null ? num(c.funding) * 8 : null }
}

async function venueGate(sym) {
  const c = await getJson(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${sym}_USDT`)
  if (!c || c.label || c.status !== 'trading') return null
  const mult = num(c.quanto_multiplier) ?? 0
  const size = num(c.position_size)
  const px = num(c.mark_price)
  if (!mult || size == null || px == null) return null
  return { venue: 'Gate', market: `${sym}_USDT`, oi_shares: size * mult, oi_usd: size * mult * px, mark: px, funding_8h: num(c.funding_rate) }
}

async function venueBitget(sym) {
  const j = await getJson(`https://api.bitget.com/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${sym}USDT`)
  const t = j?.data?.[0]
  if (!t) return null
  const shares = num(t.holdingAmount)
  const px = num(t.markPrice) ?? num(t.lastPr)
  if (shares == null || px == null) return null
  return { venue: 'Bitget', market: `${sym}USDT`, oi_shares: shares, oi_usd: shares * px, mark: px, funding_8h: num(t.fundingRate) }
}

async function venueAster(sym) {
  const [oi, pi] = await Promise.all([
    getJson(`https://fapi.asterdex.com/fapi/v1/openInterest?symbol=${sym}USDT`),
    getJson(`https://fapi.asterdex.com/fapi/v1/premiumIndex?symbol=${sym}USDT`),
  ])
  const shares = num(oi?.openInterest)
  const px = num(pi?.markPrice)
  if (shares == null || px == null) return null
  return { venue: 'Aster', market: `${sym}USDT`, oi_shares: shares, oi_usd: shares * px, mark: px, funding_8h: num(pi?.lastFundingRate) }
}

// ---- Gate OI 历史（日线 + 4h） -------------------------------------------------
async function gateStats(sym, interval, limit) {
  const j = await getJson(`https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=${sym}_USDT&interval=${interval}&limit=${limit}`)
  if (!Array.isArray(j)) return []
  return j
    .map((r) => {
      const usd = num(r.open_interest_usd)
      const mark = num(r.mark_price)
      return {
        t: num(r.time),
        oi_usd: usd,
        mark,
        // 持仓股数 = 美元 OI ÷ 标记价，用来剔除价格变动的影响
        oi_shares: usd != null && mark ? usd / mark : null,
        lsr_account: num(r.lsr_account),
        long_liq_usd: num(r.long_liq_usd),
        short_liq_usd: num(r.short_liq_usd),
      }
    })
    .filter((r) => r.t && r.oi_shares != null)
    .sort((a, b) => a.t - b.t)
}

async function stockDaily(sym) {
  const start = new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10)
  const r = await safeTimeout(dataApi.get('equity/candles', { symbol: sym, interval: 'day', start_date: start }), 12_000)
  return (r?.data?.candles ?? [])
    .filter((c) => c && num(c.close) > 0 && num(c.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp)
}

const dayKey = (sec) => new Date(sec * 1000).toISOString().slice(0, 10)
const pctChg = (a, b) => (a != null && b != null && b !== 0 ? (a / b - 1) * 100 : null)

// ---- 信号判定 ----------------------------------------------------------------
const NEW_HIGH_LOOKBACK = 20
const OI_UP_PCT = 3 // 3 日持仓股数增幅门槛
const REBOUND_PCT = 5 // 自近 10 日低点回升门槛

function classify({ priceChg3d, oiChg3d }) {
  if (priceChg3d == null || oiChg3d == null) return null
  const pUp = priceChg3d >= 0
  const oUp = oiChg3d >= 0
  if (pUp && oUp) return { key: 'up_up', label: '价涨 · OI 增', meaning: '新多头开仓推动上涨，趋势获得资金确认', tone: 'bull' }
  if (pUp && !oUp) return { key: 'up_down', label: '价涨 · OI 减', meaning: '空头回补推动上涨，缺少新资金，持续性存疑', tone: 'neutral' }
  if (!pUp && oUp) return { key: 'down_up', label: '价跌 · OI 增', meaning: '新空头开仓推动下跌，下行动能在加强', tone: 'bear' }
  return { key: 'down_down', label: '价跌 · OI 减', meaning: '多头平仓 / 去杠杆，抛压在释放，可能接近阶段底部', tone: 'neutral' }
}

async function getStockOi(rawSymbol) {
  const sym = String(rawSymbol || '').trim().replace(/x$/, '').toUpperCase()
  if (!sym) return { symbol: '', available: false, reason: 'symbol required' }
  const hit = cache.get(sym)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data

  const settle = (p) => p.then((v) => v ?? null).catch(() => null)
  const [hl, gate, bitget, aster, daily, h4, candles] = await Promise.all([
    settle(venueHyperliquid(sym)),
    settle(venueGate(sym)),
    settle(venueBitget(sym)),
    settle(venueAster(sym)),
    settle(gateStats(sym, '1d', 120)),
    settle(gateStats(sym, '4h', 60)),
    settle(stockDaily(sym)),
  ])

  const venues = [hl, gate, bitget, aster].filter(Boolean).sort((a, b) => b.oi_usd - a.oi_usd)
  const totalUsd = venues.reduce((s, v) => s + v.oi_usd, 0)
  const totalShares = venues.reduce((s, v) => s + v.oi_shares, 0)
  venues.forEach((v) => (v.share_pct = totalUsd > 0 ? (v.oi_usd / totalUsd) * 100 : null))

  const dailyOi = daily ?? []
  const h4Oi = h4 ?? []
  const bars = candles ?? []

  if (!venues.length && !dailyOi.length) {
    const data = { symbol: sym, available: false, reason: `${sym} 目前没有在 Hyperliquid / Gate / Bitget / Aster 上线股票永续合约，因此没有 OI 数据。`, timestamp: Date.now() }
    cache.set(sym, { at: Date.now(), data })
    return data
  }

  // 股票交易日 D 的收盘后 OI = Gate 在 D+1 00:00 UTC 的快照（美股 21:00 UTC 收盘后第一笔）。
  const oiByDay = new Map(dailyOi.map((r) => [dayKey(r.t), r]))
  const latestOi = h4Oi.length ? h4Oi[h4Oi.length - 1] : dailyOi[dailyOi.length - 1] ?? null
  const series = []
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const nextDay = dayKey(b.timestamp + 86400)
    const isLast = i === bars.length - 1
    const oi = oiByDay.get(nextDay) ?? (isLast ? latestOi : null)
    const prior = bars.slice(Math.max(0, i - NEW_HIGH_LOOKBACK), i)
    const priorHigh = prior.length >= NEW_HIGH_LOOKBACK ? Math.max(...prior.map((p) => p.high ?? p.close)) : null
    series.push({
      date: dayKey(b.timestamp),
      close: b.close,
      high: b.high ?? b.close,
      oi_shares: oi?.oi_shares ?? null,
      oi_usd: oi?.oi_usd ?? null,
      new_high_20d: priorHigh != null ? b.close >= priorHigh : false,
    })
  }
  // 逐日标记「价格新高 + OI 回升」：当天收盘创 20 日新高，且 OI（股数）较 3 个交易日前上升
  for (let i = 0; i < series.length; i++) {
    const s = series[i]
    const back = series[i - 3]
    const chg = back ? pctChg(s.oi_shares, back.oi_shares) : null
    s.oi_chg_3d_pct = chg
    s.signal = !!(s.new_high_20d && chg != null && chg >= OI_UP_PCT)
  }

  const last = series[series.length - 1] ?? null
  const closes = bars.map((b) => b.close)
  const lastClose = closes[closes.length - 1] ?? null
  const year = bars.slice(-253, -1)
  const high52 = year.length ? Math.max(...year.map((b) => b.high ?? b.close)) : null
  const recent = bars.slice(-NEW_HIGH_LOOKBACK - 1, -1)
  const high20 = recent.length ? Math.max(...recent.map((b) => b.high ?? b.close)) : null
  const newHigh20 = lastClose != null && high20 != null && lastClose >= high20
  const newHigh52 = lastClose != null && high52 != null && lastClose >= high52
  const nearHigh20 = !newHigh20 && lastClose != null && high20 != null && lastClose >= high20 * 0.99

  // OI 变化（股数口径）：最新快照 vs 3 日 / 7 日前（日线），再看自近 10 日低点的回升幅度
  const oiNow = latestOi?.oi_shares ?? null
  const dAgo = (n) => (dailyOi.length > n ? dailyOi[dailyOi.length - 1 - n].oi_shares : null)
  const oiChg24h = h4Oi.length > 6 ? pctChg(oiNow, h4Oi[h4Oi.length - 1 - 6].oi_shares) : null
  const oiChg3d = pctChg(oiNow, dAgo(3))
  const oiChg7d = pctChg(oiNow, dAgo(7))
  const win10 = dailyOi.slice(-10)
  let oiLow10 = null
  let lowIdx = -1
  win10.forEach((r, i) => {
    if (oiLow10 == null || r.oi_shares < oiLow10) {
      oiLow10 = r.oi_shares
      lowIdx = i
    }
  })
  const reboundPct = pctChg(oiNow, oiLow10)
  const lowDaysAgo = lowIdx >= 0 ? win10.length - 1 - lowIdx : null
  const oiRising = oiChg3d != null && oiChg3d >= OI_UP_PCT
  // 「回升」= 自近 10 日低点反弹 ≥5%，低点至少在 2 天前，且最近 3 天没有再回落
  const oiRebound =
    reboundPct != null && reboundPct >= REBOUND_PCT && lowDaysAgo != null && lowDaysAgo >= 2 &&
    oiChg3d != null && oiChg3d >= 0
  const oiUp = oiRising || oiRebound
  const oiDown = oiChg3d != null && oiChg3d <= -OI_UP_PCT

  const priceChg3d = closes.length > 3 ? pctChg(lastClose, closes[closes.length - 4]) : null
  const quadrant = classify({ priceChg3d, oiChg3d })

  // 拥挤度：Gate 账户多空比 + 各家资金费率均值
  const lsr = (h4Oi[h4Oi.length - 1] ?? dailyOi[dailyOi.length - 1])?.lsr_account ?? null
  const fundings = venues.map((v) => v.funding_8h).filter((v) => v != null)
  const fundingAvg = fundings.length ? fundings.reduce((s, v) => s + v, 0) / fundings.length : null
  const crowded = (lsr != null && lsr >= 2.5) || (fundingAvg != null && fundingAvg >= 0.0005)

  const isNewHigh = newHigh20 || newHigh52
  let headline
  if (isNewHigh && oiUp) {
    headline = {
      key: 'new_high_oi_up',
      active: true,
      tone: crowded ? 'warn' : 'bull',
      title: '价格新高 + OI 回升',
      text: crowded
        ? '股价创新高的同时持仓股数在回升，新资金在追多；但多空比 / 资金费率显示多头已偏拥挤，追高需控制仓位并设好止损。'
        : '股价创新高的同时持仓股数在回升，说明是新开仓推动的上涨而非空头回补，趋势获得资金确认。',
    }
  } else if (isNewHigh && oiDown) {
    headline = {
      key: 'new_high_oi_down',
      active: false,
      tone: 'warn',
      title: '价格新高，但 OI 回落',
      text: '新高主要由空头回补推动，没有新资金跟进，突破的持续性存疑，警惕假突破。',
    }
  } else if (isNewHigh) {
    headline = { key: 'new_high_oi_flat', active: false, tone: 'neutral', title: '价格新高，OI 持平', text: '价格创新高，但持仓变化不明显，暂未获得资金确认。' }
  } else if (oiUp) {
    headline = {
      key: 'oi_up_no_high',
      active: false,
      tone: 'neutral',
      title: nearHigh20 ? 'OI 回升，价格逼近新高' : 'OI 回升，价格未创新高',
      text: nearHigh20
        ? `持仓在回升，股价距 20 日高点不到 1%；若放量站上 ${high20?.toFixed(2)} 即触发「价格新高 + OI 回升」。`
        : '持仓在增加但价格未创新高，需结合方向判断是新多还是新空在进场。',
    }
  } else {
    headline = { key: 'none', active: false, tone: 'neutral', title: '未触发', text: '价格未创新高，持仓也没有明显回升。' }
  }

  const recentSignals = series.filter((s) => s.signal).slice(-6).reverse().map((s) => ({ date: s.date, close: s.close, oi_chg_3d_pct: s.oi_chg_3d_pct }))

  const data = {
    symbol: sym,
    available: true,
    timestamp: Date.now(),
    headline,
    price: {
      last_close: lastClose,
      last_date: last?.date ?? null,
      high_20d: high20,
      high_52w: high52,
      new_high_20d: newHigh20,
      new_high_52w: newHigh52,
      near_high_20d: nearHigh20,
      dist_to_high_20d_pct: pctChg(lastClose, high20),
      dist_to_high_52w_pct: pctChg(lastClose, high52),
      chg_3d_pct: priceChg3d,
    },
    oi: {
      total_usd: totalUsd || null,
      total_shares: totalShares || null,
      history_venue: dailyOi.length ? 'Gate' : null,
      chg_24h_pct: oiChg24h,
      chg_3d_pct: oiChg3d,
      chg_7d_pct: oiChg7d,
      low_10d_shares: oiLow10,
      low_10d_days_ago: lowDaysAgo,
      rebound_from_low_pct: reboundPct,
      rising: oiRising,
      rebound: oiRebound,
      up: oiUp,
    },
    crowding: { lsr_account: lsr, funding_8h_avg: fundingAvg, crowded },
    quadrant,
    venues,
    series: series.slice(-90),
    recent_signals: recentSignals,
    thresholds: { new_high_lookback_days: NEW_HIGH_LOOKBACK, oi_up_3d_pct: OI_UP_PCT, rebound_pct: REBOUND_PCT },
  }
  cache.set(sym, { at: Date.now(), data })
  return data
}

module.exports = { getStockOi }
