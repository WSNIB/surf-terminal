// Real-equity data layer: a curated tradeable universe + a resilient multi-source
// fetcher (Yahoo primary, Nasdaq fallback) + professional analysis helpers.
// Yahoo has rich meta but rate-limits hard; Nasdaq's public API is slower but
// steady, so we lean on it whenever Yahoo 429s.

const { fetchStockChart, isUSMarketOpen } = require('./stockQuote')

// ---- Tradeable universe (major US equities + ETFs) --------------------------
// assetclass drives the Nasdaq fallback endpoint (stocks vs etf).
const STOCKS = [
  // Mega-cap tech
  { symbol: 'AAPL', name: 'Apple', sector: '科技·消费电子', assetclass: 'stocks' },
  { symbol: 'MSFT', name: 'Microsoft', sector: '科技·软件云', assetclass: 'stocks' },
  { symbol: 'NVDA', name: 'NVIDIA', sector: '科技·半导体/AI', assetclass: 'stocks' },
  { symbol: 'GOOGL', name: 'Alphabet A', sector: '科技·互联网', assetclass: 'stocks' },
  { symbol: 'GOOG', name: 'Alphabet C', sector: '科技·互联网', assetclass: 'stocks' },
  { symbol: 'AMZN', name: 'Amazon', sector: '科技·电商云', assetclass: 'stocks' },
  { symbol: 'META', name: 'Meta Platforms', sector: '科技·社交广告', assetclass: 'stocks' },
  { symbol: 'AVGO', name: 'Broadcom', sector: '科技·半导体', assetclass: 'stocks' },
  { symbol: 'ORCL', name: 'Oracle', sector: '科技·软件云', assetclass: 'stocks' },
  { symbol: 'CRM', name: 'Salesforce', sector: '科技·软件', assetclass: 'stocks' },
  { symbol: 'ADBE', name: 'Adobe', sector: '科技·软件', assetclass: 'stocks' },
  { symbol: 'AMD', name: 'AMD', sector: '科技·半导体', assetclass: 'stocks' },
  { symbol: 'INTC', name: 'Intel', sector: '科技·半导体', assetclass: 'stocks' },
  { symbol: 'MU', name: 'Micron', sector: '科技·半导体', assetclass: 'stocks' },
  { symbol: 'QCOM', name: 'Qualcomm', sector: '科技·半导体', assetclass: 'stocks' },
  { symbol: 'TXN', name: 'Texas Instruments', sector: '科技·半导体', assetclass: 'stocks' },
  { symbol: 'ARM', name: 'Arm Holdings', sector: '科技·半导体IP', assetclass: 'stocks' },
  { symbol: 'SMCI', name: 'Super Micro', sector: '科技·AI服务器', assetclass: 'stocks' },
  { symbol: 'PLTR', name: 'Palantir', sector: '科技·数据/AI', assetclass: 'stocks' },
  { symbol: 'CRWD', name: 'CrowdStrike', sector: '科技·网络安全', assetclass: 'stocks' },
  { symbol: 'SNOW', name: 'Snowflake', sector: '科技·数据云', assetclass: 'stocks' },
  { symbol: 'NOW', name: 'ServiceNow', sector: '科技·软件', assetclass: 'stocks' },
  { symbol: 'MSTR', name: 'MicroStrategy', sector: '科技·BTC持仓', assetclass: 'stocks' },
  // EV / auto
  { symbol: 'TSLA', name: 'Tesla', sector: '汽车·EV', assetclass: 'stocks' },
  { symbol: 'RIVN', name: 'Rivian', sector: '汽车·EV', assetclass: 'stocks' },
  { symbol: 'F', name: 'Ford', sector: '汽车', assetclass: 'stocks' },
  { symbol: 'GM', name: 'General Motors', sector: '汽车', assetclass: 'stocks' },
  // Financials / crypto-adjacent
  { symbol: 'JPM', name: 'JPMorgan', sector: '金融·银行', assetclass: 'stocks' },
  { symbol: 'BAC', name: 'Bank of America', sector: '金融·银行', assetclass: 'stocks' },
  { symbol: 'GS', name: 'Goldman Sachs', sector: '金融·投行', assetclass: 'stocks' },
  { symbol: 'MS', name: 'Morgan Stanley', sector: '金融·投行', assetclass: 'stocks' },
  { symbol: 'V', name: 'Visa', sector: '金融·支付', assetclass: 'stocks' },
  { symbol: 'MA', name: 'Mastercard', sector: '金融·支付', assetclass: 'stocks' },
  { symbol: 'BRK.B', name: 'Berkshire Hathaway B', sector: '金融·综合', assetclass: 'stocks' },
  { symbol: 'COIN', name: 'Coinbase', sector: '金融·加密交易所', assetclass: 'stocks' },
  { symbol: 'HOOD', name: 'Robinhood', sector: '金融·经纪', assetclass: 'stocks' },
  { symbol: 'PYPL', name: 'PayPal', sector: '金融·支付', assetclass: 'stocks' },
  { symbol: 'SOFI', name: 'SoFi', sector: '金融·科技', assetclass: 'stocks' },
  { symbol: 'CRCL', name: 'Circle', sector: '金融·稳定币', assetclass: 'stocks' },
  // Consumer / other
  { symbol: 'NFLX', name: 'Netflix', sector: '媒体·流媒体', assetclass: 'stocks' },
  { symbol: 'DIS', name: 'Disney', sector: '媒体·娱乐', assetclass: 'stocks' },
  { symbol: 'KO', name: 'Coca-Cola', sector: '消费·饮料', assetclass: 'stocks' },
  { symbol: 'PEP', name: 'PepsiCo', sector: '消费·食品', assetclass: 'stocks' },
  { symbol: 'MCD', name: "McDonald's", sector: '消费·餐饮', assetclass: 'stocks' },
  { symbol: 'NKE', name: 'Nike', sector: '消费·服饰', assetclass: 'stocks' },
  { symbol: 'SBUX', name: 'Starbucks', sector: '消费·餐饮', assetclass: 'stocks' },
  { symbol: 'WMT', name: 'Walmart', sector: '消费·零售', assetclass: 'stocks' },
  { symbol: 'COST', name: 'Costco', sector: '消费·零售', assetclass: 'stocks' },
  { symbol: 'HD', name: 'Home Depot', sector: '消费·零售', assetclass: 'stocks' },
  // Health / energy / industrial
  { symbol: 'LLY', name: 'Eli Lilly', sector: '医药·制药', assetclass: 'stocks' },
  { symbol: 'UNH', name: 'UnitedHealth', sector: '医药·保险', assetclass: 'stocks' },
  { symbol: 'JNJ', name: 'Johnson & Johnson', sector: '医药·制药', assetclass: 'stocks' },
  { symbol: 'PFE', name: 'Pfizer', sector: '医药·制药', assetclass: 'stocks' },
  { symbol: 'XOM', name: 'Exxon Mobil', sector: '能源·石油', assetclass: 'stocks' },
  { symbol: 'CVX', name: 'Chevron', sector: '能源·石油', assetclass: 'stocks' },
  { symbol: 'BA', name: 'Boeing', sector: '工业·航空', assetclass: 'stocks' },
  { symbol: 'CAT', name: 'Caterpillar', sector: '工业·机械', assetclass: 'stocks' },
  { symbol: 'GE', name: 'GE Aerospace', sector: '工业·航空', assetclass: 'stocks' },
  { symbol: 'UBER', name: 'Uber', sector: '科技·出行', assetclass: 'stocks' },
  { symbol: 'ABNB', name: 'Airbnb', sector: '科技·出行', assetclass: 'stocks' },
  // Major ETFs
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF', sector: 'ETF·大盘', assetclass: 'etf' },
  { symbol: 'QQQ', name: 'Invesco QQQ (纳指100)', sector: 'ETF·科技', assetclass: 'etf' },
  { symbol: 'DIA', name: 'SPDR 道琼斯 ETF', sector: 'ETF·大盘', assetclass: 'etf' },
  { symbol: 'IWM', name: 'iShares 罗素2000', sector: 'ETF·小盘', assetclass: 'etf' },
  { symbol: 'VOO', name: 'Vanguard S&P 500', sector: 'ETF·大盘', assetclass: 'etf' },
  { symbol: 'ARKK', name: 'ARK Innovation', sector: 'ETF·成长', assetclass: 'etf' },
  { symbol: 'SMH', name: 'VanEck 半导体 ETF', sector: 'ETF·半导体', assetclass: 'etf' },
  { symbol: 'GLD', name: 'SPDR 黄金 ETF', sector: 'ETF·黄金', assetclass: 'etf' },
  { symbol: 'TLT', name: 'iShares 20年美债', sector: 'ETF·债券', assetclass: 'etf' },
  { symbol: 'IBIT', name: 'iShares 比特币 ETF', sector: 'ETF·加密', assetclass: 'etf' },
]

const STOCKS_BY_SYMBOL = new Map(STOCKS.map((s) => [s.symbol.toUpperCase(), s]))
const BENCHMARK = 'SPY'

function isStock(symbol) {
  return STOCKS_BY_SYMBOL.has((symbol || '').toUpperCase())
}
function getStock(symbol) {
  return STOCKS_BY_SYMBOL.get((symbol || '').toUpperCase()) || null
}
// A plausible bare ticker (used to let the picker force a stock lookup for names
// outside the curated list).
function looksLikeTicker(symbol) {
  return /^[A-Z]{1,5}(\.[A-Z])?$/.test((symbol || '').toUpperCase())
}

// ---- Nasdaq fallback source -------------------------------------------------
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

async function nasdaqJson(path, timeoutMs = 8000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetch(`https://api.nasdaq.com${path}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: ctrl.signal,
    })
    if (!r.ok) throw new Error(`nasdaq ${r.status}`)
    return await r.json()
  } finally {
    clearTimeout(t)
  }
}

const money = (s) => {
  if (s == null) return null
  const n = parseFloat(String(s).replace(/[$,]/g, ''))
  return Number.isFinite(n) ? n : null
}
const intComma = (s) => {
  if (s == null) return null
  const n = parseInt(String(s).replace(/[$,]/g, ''), 10)
  return Number.isFinite(n) ? n : null
}
function parseRange(s) {
  // Accepts "$169.21/$260.10" or "216.58 - 344.57"; returns { low, high }.
  if (!s || String(s).toUpperCase() === 'NA') return { low: null, high: null }
  const parts = String(s).split(/\s*[-/]\s*/).map(money).filter((n) => n != null)
  if (parts.length !== 2) return { low: null, high: null }
  return { low: Math.min(parts[0], parts[1]), high: Math.max(parts[0], parts[1]) }
}

async function nasdaqEquity(ticker, assetclass) {
  const sym = ticker.toUpperCase()
  const from = new Date(Date.now() - 370 * 86400_000).toISOString().slice(0, 10)
  const to = new Date().toISOString().slice(0, 10)
  const [histR, infoR, chartR] = await Promise.all([
    nasdaqJson(`/api/quote/${sym}/historical?assetclass=${assetclass}&fromdate=${from}&todate=${to}&limit=9999`).catch(() => null),
    nasdaqJson(`/api/quote/${sym}/info?assetclass=${assetclass}`).catch(() => null),
    nasdaqJson(`/api/quote/${sym}/chart?assetclass=${assetclass}`).catch(() => null),
  ])

  const rows = histR?.data?.tradesTable?.rows ?? []
  // Nasdaq returns newest-first; flip to oldest-first candles.
  const daily = rows
    .map((r) => ({
      timestamp: Date.parse(r.date),
      open: money(r.open),
      high: money(r.high),
      low: money(r.low),
      close: money(r.close),
      volume: intComma(r.volume) ?? 0,
    }))
    .filter((c) => c.close != null)
    .reverse()

  const info = infoR?.data ?? null
  const pd = info?.primaryData ?? {}
  const ks = info?.keyStats ?? {}
  const fw = parseRange(ks?.fiftyTwoWeekHighLow?.value)
  const dr = parseRange(ks?.dayrange?.value)
  const price = money(pd?.lastSalePrice) ?? daily[daily.length - 1]?.close ?? null
  const changePct = pd?.percentageChange ? parseFloat(String(pd.percentageChange).replace(/[%+]/g, '')) / 100 : null

  const chartPts = chartR?.data?.chart ?? []
  const intraday = chartPts.map((p) => Number(p.y)).filter((v) => Number.isFinite(v))

  const meta = {
    price,
    prevClose: daily.length >= 2 ? daily[daily.length - 2].close : null,
    high52: fw.high,
    low52: fw.low,
    dayHigh: dr.high,
    dayLow: dr.low,
    volume: intComma(pd?.volume),
    exchange: info?.exchange ?? 'Nasdaq',
    name: info?.companyName ?? sym,
    currency: 'USD',
    change24h: changePct,
  }
  return { meta, daily, intraday }
}

// ---- Yahoo → Nasdaq orchestrator -------------------------------------------
// Returns normalized { source, meta, daily, intraday, session, stale }.
async function fetchEquity(ticker, assetclass = 'stocks') {
  let daily = []
  let intraday = []
  let meta = null
  let source = null
  let stale = false

  // Try Yahoo first (rich meta, multi-interval).
  try {
    const [d, i] = await Promise.all([
      fetchStockChart(ticker, '1d', '1y'),
      fetchStockChart(ticker, '15m', '5d').catch(() => ({ candles: [] })),
    ])
    if (d?.candles?.length) {
      daily = d.candles
      intraday = (i?.candles ?? []).map((c) => c.close)
      const m = d.meta || {}
      meta = {
        price: m.regularMarketPrice ?? daily[daily.length - 1]?.close ?? null,
        prevClose: m.chartPreviousClose ?? m.previousClose ?? (daily.length >= 2 ? daily[daily.length - 2].close : null),
        high52: m.fiftyTwoWeekHigh ?? null,
        low52: m.fiftyTwoWeekLow ?? null,
        dayHigh: m.regularMarketDayHigh ?? null,
        dayLow: m.regularMarketDayLow ?? null,
        volume: m.regularMarketVolume ?? null,
        exchange: m.fullExchangeName ?? 'US',
        name: m.longName ?? m.shortName ?? ticker.toUpperCase(),
        currency: m.currency ?? 'USD',
        change24h: null,
      }
      source = 'yahoo'
      stale = !!d.stale
    }
  } catch {
    /* fall through to Nasdaq */
  }

  // Fallback / gap-fill from Nasdaq.
  if (!daily.length || !meta || meta.price == null) {
    try {
      const nd = await nasdaqEquity(ticker, assetclass)
      if (nd.daily.length || nd.meta.price != null) {
        if (!daily.length) daily = nd.daily
        if (!intraday.length) intraday = nd.intraday
        meta = meta && meta.price != null ? meta : nd.meta
        source = source ? `${source}+nasdaq` : 'nasdaq'
      }
    } catch {
      /* both sources failed */
    }
  }

  if (!daily.length && (!meta || meta.price == null)) {
    throw new Error('equity data unavailable')
  }
  // Derive change24h from candles if not supplied.
  if (meta && meta.change24h == null && meta.prevClose && meta.price) {
    meta.change24h = (meta.price - meta.prevClose) / meta.prevClose
  }
  // Candle-derived fallbacks so the UI always has a 52w/day range even when the
  // quote source omits them.
  if (meta && daily.length) {
    if (meta.high52 == null || meta.low52 == null) {
      const yr = daily.slice(-252)
      meta.high52 = meta.high52 ?? Math.max(...yr.map((c) => c.high))
      meta.low52 = meta.low52 ?? Math.min(...yr.map((c) => c.low))
    }
    const last = daily[daily.length - 1]
    if (meta.dayHigh == null) meta.dayHigh = last.high
    if (meta.dayLow == null) meta.dayLow = last.low
    if (meta.volume == null) meta.volume = last.volume
  }
  return { source, meta, daily, intraday, session: isUSMarketOpen(), stale }
}

// ---- Professional analysis helpers -----------------------------------------

// Simple moving average of the last `p` closes.
function sma(closes, p) {
  if (closes.length < p) return null
  return closes.slice(-p).reduce((a, b) => a + b, 0) / p
}

// Relative strength vs a benchmark over `lookback` bars: stock return − bench
// return. Positive = the stock is a leader (outperforming SPY).
function relativeStrength(closes, benchCloses, lookback = 20) {
  if (closes.length <= lookback || benchCloses.length <= lookback) return null
  const sNow = closes[closes.length - 1]
  const sThen = closes[closes.length - 1 - lookback]
  const bNow = benchCloses[benchCloses.length - 1]
  const bThen = benchCloses[benchCloses.length - 1 - lookback]
  if (!sThen || !bThen) return null
  return (sNow / sThen - 1) - (bNow / bThen - 1)
}

// Rate of change (momentum) over `n` bars.
function roc(closes, n = 20) {
  if (closes.length <= n) return null
  const a = closes[closes.length - 1 - n]
  return a ? closes[closes.length - 1] / a - 1 : null
}

// Nearest swing support/resistance from pivot highs/lows in the recent window.
function swingLevels(candles, price, window = 5, lookback = 90) {
  if (!candles.length || !price) return { support: null, resistance: null }
  const slice = candles.slice(-lookback)
  const highs = []
  const lows = []
  for (let i = window; i < slice.length - window; i++) {
    const h = slice[i].high
    const l = slice[i].low
    let isHigh = true
    let isLow = true
    for (let j = i - window; j <= i + window; j++) {
      if (slice[j].high > h) isHigh = false
      if (slice[j].low < l) isLow = false
    }
    if (isHigh) highs.push(h)
    if (isLow) lows.push(l)
  }
  const resistance = highs.filter((h) => h > price).sort((a, b) => a - b)[0] ?? null
  const support = lows.filter((l) => l < price).sort((a, b) => b - a)[0] ?? null
  return { support, resistance }
}

// Overnight gap: today's open vs prior close.
function gapPct(candles) {
  if (candles.length < 2) return null
  const prev = candles[candles.length - 2].close
  const open = candles[candles.length - 1].open
  return prev ? (open - prev) / prev : null
}

module.exports = {
  STOCKS,
  STOCKS_BY_SYMBOL,
  BENCHMARK,
  isStock,
  getStock,
  looksLikeTicker,
  fetchEquity,
  nasdaqEquity,
  sma,
  relativeStrength,
  roc,
  swingLevels,
  gapPct,
}
