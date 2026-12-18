// Lightweight Yahoo Finance fetcher for xStock underlying equities.
// Public chart endpoint, no auth. Includes UA header (Yahoo blocks bare requests).

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

// Yahoo aggressively rate-limits (429) a single host/IP. Rotating between its
// two public hosts + a short backoff dramatically improves fetch reliability.
const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Underlyings like BRK.B must be queried as BRK-B in Yahoo URLs.
function toYahooTicker(t) {
  return t.replace(/\./g, '-')
}

// Fetch a Yahoo path (e.g. `/v8/finance/chart/AAPL?...`) across both hosts with
// retry/backoff. Throws only after every host+attempt fails.
async function fetchYahoo(path, { attempts = 2 } = {}) {
  let lastErr = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    for (const host of YAHOO_HOSTS) {
      try {
        const r = await fetch(`https://${host}${path}`, {
          headers: { 'User-Agent': UA, Accept: 'application/json' },
        })
        if (r.status === 429) { lastErr = new Error('yahoo 429'); continue }
        if (!r.ok) { lastErr = new Error(`yahoo ${r.status}`); continue }
        return await r.json()
      } catch (e) {
        lastErr = e
      }
    }
    if (attempt < attempts - 1) await sleep(250 * (attempt + 1))
  }
  throw lastErr || new Error('yahoo fetch failed')
}

function parseChart(json) {
  const result = json?.chart?.result?.[0]
  if (!result) return { meta: null, candles: [] }
  const meta = result.meta || {}
  const ts = result.timestamp || []
  const q = result.indicators?.quote?.[0] || {}
  const candles = ts.map((t, i) => {
    if (q.close?.[i] == null) return null
    return {
      timestamp: t * 1000,
      open: q.open?.[i] ?? q.close[i],
      high: q.high?.[i] ?? q.close[i],
      low: q.low?.[i] ?? q.close[i],
      close: q.close[i],
      volume: q.volume?.[i] ?? 0,
    }
  }).filter(Boolean)
  return { meta, candles }
}

// Cached chart fetcher; the underlying call burns ~250ms. On a hard failure
// (Yahoo 429/timeout) we serve the last good payload so the UI never goes blank.
const cache = new Map() // key -> { at, payload }
const TTL = 20_000
const STALE_MAX = 10 * 60_000 // serve stale up to 10 min old when live fetch fails

async function fetchStockChart(ticker, interval = '1d', range = '3mo') {
  const yt = toYahooTicker(ticker)
  const key = `${yt}|${interval}|${range}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.payload

  try {
    const json = await fetchYahoo(`/v8/finance/chart/${encodeURIComponent(yt)}?interval=${interval}&range=${range}`)
    const payload = parseChart(json)
    if (payload.meta || payload.candles.length) {
      cache.set(key, { at: Date.now(), payload })
      return payload
    }
    throw new Error('empty chart')
  } catch (e) {
    // Live fetch failed — fall back to a recent cached copy if we have one.
    if (hit && Date.now() - hit.at < STALE_MAX) {
      return { ...hit.payload, stale: true }
    }
    throw e
  }
}

// US equity hours: 9:30-16:00 ET (EDT/EST)
function isUSMarketOpen(now = new Date()) {
  // Convert "now" into America/New_York time using Intl.
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = fmt.formatToParts(now)
  const wk = parts.find((p) => p.type === 'weekday')?.value
  const hh = parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10)
  const mm = parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10)
  const isWeekday = wk && !['Sat', 'Sun'].includes(wk)
  if (!isWeekday) return { open: false, label: '美股周末休市', minutes: hh * 60 + mm }
  const mins = hh * 60 + mm
  if (mins >= 9 * 60 + 30 && mins < 16 * 60) return { open: true, label: '美股盘中', minutes: mins }
  if (mins >= 4 * 60 && mins < 9 * 60 + 30) return { open: false, label: '盘前 (pre-market)', minutes: mins }
  if (mins >= 16 * 60 && mins < 20 * 60) return { open: false, label: '盘后 (after-hours)', minutes: mins }
  return { open: false, label: '美股夜间休市', minutes: mins }
}

// RSI(14) on close prices
function rsi(closes, period = 14) {
  if (closes.length < period + 1) return null
  let gains = 0, losses = 0
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1]
    if (d >= 0) gains += d
    else losses -= d
  }
  if (losses === 0) return 100
  const rs = gains / losses
  return 100 - 100 / (1 + rs)
}

// Simple MACD (12, 26, 9) on close series.
function macd(closes) {
  if (closes.length < 35) return null
  const ema = (arr, p) => {
    const k = 2 / (p + 1)
    let e = arr.slice(0, p).reduce((a, b) => a + b, 0) / p
    const out = [e]
    for (let i = p; i < arr.length; i++) {
      e = arr[i] * k + e * (1 - k)
      out.push(e)
    }
    return out
  }
  const e12 = ema(closes, 12)
  const e26 = ema(closes, 26)
  // align trailing
  const offset = e12.length - e26.length
  const macdLine = e26.map((v, i) => e12[i + offset] - v)
  const sig = ema(macdLine, 9)
  const lastMacd = macdLine[macdLine.length - 1]
  const lastSig = sig[sig.length - 1]
  return { macd: lastMacd, signal: lastSig, hist: lastMacd - lastSig }
}

module.exports = { fetchStockChart, fetchYahoo, isUSMarketOpen, rsi, macd, toYahooTicker }
