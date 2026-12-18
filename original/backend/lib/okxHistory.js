// Real sub-hour open-interest / long-short / taker-flow history from OKX's
// public rubik statistics API (no key required, not geo-blocked here).
//
// Why this exists: the Surf market endpoints only expose an OI *snapshot* plus
// long/short ratio at 1h+ granularity. To answer "how much new long/short
// notional was opened in the last 5m/15m/30m", we need a time series. OKX
// publishes one at 5m granularity, which is far better than waiting for our own
// sampler to accrue hours of data.

const https = require('https')

const BASE = 'https://www.okx.com'
const TTLS = 45_000
const cache = new Map() // key -> { at, data }

function getJson(path, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      BASE + path,
      { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, timeout: timeoutMs },
      (res) => {
        let buf = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (buf += c))
        res.on('end', () => {
          try {
            const j = JSON.parse(buf)
            if (j && j.code && j.code !== '0') return reject(new Error(j.msg || 'okx error'))
            resolve(j)
          } catch (e) {
            reject(e)
          }
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('okx timeout')))
    req.on('error', reject)
  })
}

async function cached(key, fn, ttl = TTLS) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttl) return hit.data
  const data = await fn()
  // 空/失败不缓存：限流时拿到的空结果不能挂满 TTL
  const empty = data == null || (Array.isArray(data) && !data.length)
  if (!empty) cache.set(key, { at: Date.now(), data })
  return data
}

// [[ts_ms, oi_usd, volume_usd], ...] newest first → ascending numeric series.
async function oiHistory(ccy, period = '5m') {
  return cached(`oi:${ccy}:${period}`, async () => {
    const j = await getJson(
      `/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${encodeURIComponent(ccy)}&period=${period}`,
    )
    return (j?.data ?? [])
      .map((r) => ({ ts: Math.floor(Number(r[0]) / 1000), oi_usd: Number(r[1]), vol_usd: Number(r[2]) }))
      .filter((x) => x.ts > 0 && isFinite(x.oi_usd) && x.oi_usd > 0)
      .sort((a, b) => a.ts - b.ts)
  })
}

// [[ts_ms, ratio], ...] → ascending series.
async function lsrHistory(instId, period = '5m') {
  return cached(`lsr:${instId}:${period}`, async () => {
    const j = await getJson(
      `/api/v5/rubik/stat/contracts/long-short-account-ratio-contract?instId=${encodeURIComponent(instId)}&period=${period}`,
    )
    return (j?.data ?? [])
      .map((r) => ({ ts: Math.floor(Number(r[0]) / 1000), lsr: Number(r[1]) }))
      .filter((x) => x.ts > 0 && isFinite(x.lsr) && x.lsr > 0)
      .sort((a, b) => a.ts - b.ts)
  })
}

// [[ts_ms, sell_vol, buy_vol], ...] → ascending series (OKX orders sell first).
async function takerHistory(instId, period = '5m') {
  return cached(`taker:${instId}:${period}`, async () => {
    const j = await getJson(
      `/api/v5/rubik/stat/taker-volume-contract?instId=${encodeURIComponent(instId)}&period=${period}`,
    )
    return (j?.data ?? [])
      .map((r) => ({ ts: Math.floor(Number(r[0]) / 1000), sell: Number(r[1]), buy: Number(r[2]) }))
      .filter((x) => x.ts > 0 && isFinite(x.buy) && isFinite(x.sell))
      .sort((a, b) => a.ts - b.ts)
  })
}

function atOrBefore(series, target, tolerance) {
  let best = null
  for (const p of series) {
    if (p.ts <= target + tolerance) {
      if (!best || p.ts > best.ts) best = p
    }
  }
  // require the point to be reasonably close to the target
  if (best && Math.abs(best.ts - target) <= tolerance) return best
  return null
}

const WINDOWS = [
  { key: '5m', label: '5分钟', sec: 300 },
  { key: '15m', label: '15分钟', sec: 900 },
  { key: '30m', label: '30分钟', sec: 1800 },
  { key: '1h', label: '1小时', sec: 3600 },
  { key: '4h', label: '4小时', sec: 14400 },
  { key: '24h', label: '24小时', sec: 86400 },
]

/**
 * Whole-network new long/short open interest per window.
 *
 * OKX publishes real per-exchange OI + long/short-account-ratio history. We
 * measure the *change* of OKX long/short notional over each window, then scale
 * that change onto the current whole-network OI so the numbers are comparable
 * with the "全网持仓" figure. Scaling keeps direction and relative magnitude
 * honest; it is labelled as an estimate in the UI.
 */
async function computeNetworkFlow(symbol, { networkOi, networkLsr } = {}) {
  const ccy = symbol.toUpperCase()
  const instId = `${ccy}-USDT-SWAP`
  const [oiSeries, lsrSeries] = await Promise.all([
    oiHistory(ccy).catch(() => []),
    lsrHistory(instId).catch(() => []),
  ])
  if (!oiSeries.length) {
    return { available: false, source: 'okx', windows: [] }
  }

  const nowSec = Math.floor(Date.now() / 1000)
  const last = oiSeries[oiSeries.length - 1]
  // P0-5：OI 变化必须与 OI 同一交易所 —— 不再把 OKX 的变化按倍数放大成「全网」，直接给 OKX 自己的数
  const scale = 1
  // IMPORTANT: both ends of every delta must use the SAME source's long/short
  // ratio, otherwise the split difference swamps the real OI change. OKX's own
  // account ratio is used for the split; the network ratio is display-only.
  const lsrNow = lsrSeries[lsrSeries.length - 1]?.lsr ?? networkLsr ?? 1

  const windows = WINDOWS.map((w) => {
    const target = nowSec - w.sec
    const tol = Math.max(w.sec * 0.5, 600)
    const past = atOrBefore(oiSeries, target, tol)
    if (!past) return { key: w.key, label: w.label, available: false }
    const pastLsr = atOrBefore(lsrSeries, past.ts, 1800)?.lsr ?? lsrNow

    const share = (r) => (r && r > 0 ? r / (r + 1) : 0.5)
    const okxOiLongNow = last.oi_usd * share(lsrNow)
    const okxOiShortNow = last.oi_usd * (1 - share(lsrNow))
    const okxOiLongPast = past.oi_usd * share(pastLsr)
    const okxOiShortPast = past.oi_usd * (1 - share(pastLsr))

    const longDelta = (okxOiLongNow - okxOiLongPast) * scale
    const shortDelta = (okxOiShortNow - okxOiShortPast) * scale
    const oiDelta = (last.oi_usd - past.oi_usd) * scale
    // a delta larger than the whole network OI in one window means the series
    // is inconsistent — never ship an absurd number
    const sane = Math.max(Math.abs(longDelta), Math.abs(shortDelta), Math.abs(oiDelta)) <= last.oi_usd * 0.6
    return {
      key: w.key,
      label: w.label,
      available: sane,
      long_delta: sane ? longDelta : null,
      short_delta: sane ? shortDelta : null,
      oi_delta: sane ? oiDelta : null,
      oi_venue: 'okx',
      oi_delta_venue: 'okx',
      oi_now_usd: last.oi_usd,
      oi_pct: sane && past.oi_usd > 0 ? (last.oi_usd / past.oi_usd - 1) * 100 : null,
      basis: 'usd',
      age_sec: nowSec - past.ts,
    }
  })

  return {
    available: windows.some((w) => w.available),
    source: 'okx',
    estimated: true,
    coverage_sec: oiSeries.length ? last.ts - oiSeries[0].ts : 0,
    points: oiSeries.length,
    okx_oi_usd: last.oi_usd,
    oi_venue: 'okx',
    oi_delta_venue: 'okx',
    scale,
    windows,
  }
}

/**
 * Order-flow bias from taker buy vs sell volume over the last hour.
 * Real traded volume, no estimation.
 */
async function takerFlow(symbol) {
  const instId = `${symbol.toUpperCase()}-USDT-SWAP`
  const series = await takerHistory(instId).catch(() => [])
  if (!series.length) return null
  const last = series[series.length - 1]
  const sum = (n) => {
    const slice = series.slice(-n)
    return slice.reduce((a, p) => ({ buy: a.buy + p.buy, sell: a.sell + p.sell }), { buy: 0, sell: 0 })
  }
  const h1 = sum(12)
  const h4 = sum(48)
  const ratio = (x) => (x.buy + x.sell > 0 ? x.buy / (x.buy + x.sell) : null)
  return {
    latest_ts: last.ts,
    buy_1h: h1.buy,
    sell_1h: h1.sell,
    buy_share_1h: ratio(h1),
    buy_share_4h: ratio(h4),
    buy_24h: 0,
  }
}

module.exports = { computeNetworkFlow, takerFlow, oiHistory, lsrHistory, takerHistory, WINDOWS }
