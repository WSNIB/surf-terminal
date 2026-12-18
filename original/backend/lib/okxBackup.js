// ============================================================================
// 备用行情渠道 — OKX 公共 API (无需鉴权)
// ----------------------------------------------------------------------------
// 当主数据源 (Surf SDK / Binance) 鉴权失败或返回空时，信号引擎自动切到这里，
// 保证「合约指导器」在单一数据源故障时仍有实时 CEX 行情可用。
//
// 选择 OKX 的原因：本运行环境可直连 OKX 公共端点，而 Binance fapi / Bybit
// 因地域限制被封锁。OKX 提供下列指导器所需的全部数据：
//   • 标记价 mark-price        • 资金费率 funding-rate
//   • 24h 行情 ticker (高/低/开/量)
//   • 4H K 线 candles (趋势/ATR/放量)
//   • 盘口深度 books (买卖盘失衡)
// 返回的数据结构与主源对齐，下游 TA 函数 (ema/atr/orderBookImbalance) 可直接吃。
// ============================================================================

const OKX_BASE = 'https://www.okx.com'

// 符号 → OKX 永续 instId。多数主流币是 {SYM}-USDT-SWAP。
function toInstId(symbol) {
  return `${String(symbol).toUpperCase()}-USDT-SWAP`
}

async function okxGet(path, timeoutMs = 7000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetch(`${OKX_BASE}${path}`, { signal: ctrl.signal, headers: { accept: 'application/json' } })
    if (!r.ok) return null
    const j = await r.json()
    if (j?.code !== '0' || !Array.isArray(j.data)) return null
    return j.data
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// OKX K 线行 = [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]，最新在前。
// 转成下游期望的 {open,high,low,close,volume} 升序数组。
function normalizeCandles(rows) {
  if (!Array.isArray(rows) || !rows.length) return []
  return rows
    .map((r) => ({
      time: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[6]) || Number(r[5]) || 0, // volCcy(以币计) 优先，回退张数
    }))
    .filter((c) => Number.isFinite(c.close))
    .sort((a, b) => a.time - b.time) // 升序，TA 函数按时间顺序消费
}

function normalizeBook(rows) {
  if (!Array.isArray(rows) || !rows.length) return null
  const lvl = rows[0]
  const toLevels = (arr) =>
    (Array.isArray(arr) ? arr : []).map((x) => ({ price: Number(x[0]), amount: Number(x[1]) }))
  return { bids: toLevels(lvl.bids), asks: toLevels(lvl.asks) }
}

/**
 * 抓取某符号在 OKX 的完整行情快照，结构对齐主源。
 * 任一子请求失败都不影响其余字段（各自 safe）。
 */
async function okxMarketSnapshot(symbol) {
  const inst = toInstId(symbol)
  const [markD, fundD, tickD, candD, bookD] = await Promise.all([
    okxGet(`/api/v5/public/mark-price?instId=${inst}&instType=SWAP`),
    okxGet(`/api/v5/public/funding-rate?instId=${inst}`),
    okxGet(`/api/v5/market/ticker?instId=${inst}`),
    okxGet(`/api/v5/market/candles?instId=${inst}&bar=4H&limit=120`),
    okxGet(`/api/v5/market/books?instId=${inst}&sz=20`),
  ])

  const markPx = markD?.[0]?.markPx != null ? Number(markD[0].markPx) : null
  const fundingRate = fundD?.[0]?.fundingRate != null ? Number(fundD[0].fundingRate) : null
  const nextFunding = fundD?.[0]?.fundingTime != null ? Number(fundD[0].fundingTime) : null

  const t = tickD?.[0] || null
  const last = t?.last != null ? Number(t.last) : null
  const open24h = t?.open24h != null ? Number(t.open24h) : null
  const high24h = t?.high24h != null ? Number(t.high24h) : null
  const low24h = t?.low24h != null ? Number(t.low24h) : null
  const px = markPx ?? last
  const change24h = open24h && px ? (px - open24h) / open24h : null
  // volCcy24h = 以基础币计的成交量；× 价格 ≈ USD 名义量
  const volBase = t?.volCcy24h != null ? Number(t.volCcy24h) : null
  const volume24hUsd = volBase != null && px != null ? volBase * px : null

  // 至少要有价格才算这条渠道可用
  if (px == null) return null

  return {
    source: 'okx',
    mark_price: px,
    index_price: markPx ?? last,
    funding_rate: fundingRate,
    funding_interval: '8h',
    next_funding: nextFunding,
    high_24h: high24h,
    low_24h: low24h,
    open_24h: open24h,
    change_24h: change24h,
    volume_24h_usd: volume24hUsd,
    candles4h: normalizeCandles(candD),
    depth: normalizeBook(bookD),
  }
}

// 我们的周期 → OKX K 线 bar。OKX 无 4h 以外的自定义值，直接映射到其原生档位。
const OKX_BAR = { '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D', '1w': '1W' }

/**
 * 备用 K 线：主源(Surf)鉴权失败/返回空时用 OKX 公共行情兜底。
 * 返回下游 PriceChart 期望的 {timestamp(秒), open, high, low, close, volume} 升序数组。
 */
async function okxKlines(symbol, interval = '15m', limit = 96) {
  const bar = OKX_BAR[interval] || '15m'
  const inst = toInstId(symbol)
  const rows = await okxGet(`/api/v5/market/candles?instId=${inst}&bar=${bar}&limit=${Math.min(Number(limit) || 96, 300)}`)
  if (!Array.isArray(rows) || !rows.length) return []
  return rows
    .map((r) => ({
      timestamp: Math.floor(Number(r[0]) / 1000),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[6]) || Number(r[5]) || 0, // volCcy(以币计) 优先，回退张数
    }))
    .filter((c) => Number.isFinite(c.close))
    .sort((a, b) => a.timestamp - b.timestamp)
}

/**
 * 备用盘口：返回下游 OrderBook 期望的 {price, amount} 档位数组。
 */
async function okxBook(instId, want = 20) {
  const sz = Math.min(Math.max(Number(want) || 20, 1), 400)
  const rows = await okxGet(`/api/v5/market/books?instId=${instId}&sz=${sz}`)
  const lvl = Array.isArray(rows) ? rows[0] : null
  if (!lvl) return null
  const toLevels = (arr) =>
    (Array.isArray(arr) ? arr : []).map((x) => ({ price: Number(x[0]), amount: Number(x[1]) }))
  return { bids: toLevels(lvl.bids), asks: toLevels(lvl.asks) }
}

async function okxDepth(symbol, want = 20) {
  return okxBook(toInstId(symbol), want) // 永续盘口 SYM-USDT-SWAP
}

async function okxSpotDepth(symbol, want = 20) {
  return okxBook(`${String(symbol).toUpperCase()}-USDT`, want) // 现货盘口 SYM-USDT
}

/**
 * 备用「期货看板行」：主源(Surf) futures 看板整体鉴权失败时，用 OKX 公共数据
 * 拼出单个标的的 {open_interest(USD), long_short_ratio, funding_rate, volume_24h}，
 * 结构对齐 marketFlow.buildPerpPositions 的期望，让「全网多空/主力套路」的
 * 二级市场持仓拆解继续可用。
 */
async function okxFuturesRow(symbol) {
  const inst = toInstId(symbol)
  const ccy = String(symbol).toUpperCase()
  const [oiD, tickD, fundD, lsrD] = await Promise.all([
    okxGet(`/api/v5/public/open-interest?instId=${inst}`),
    okxGet(`/api/v5/market/ticker?instId=${inst}`),
    okxGet(`/api/v5/public/funding-rate?instId=${inst}`),
    okxGet(`/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${ccy}&period=1H`),
  ])
  const oiRow = oiD?.[0]
  const t = tickD?.[0]
  const px = t?.last != null ? Number(t.last) : null
  let oiUsd = oiRow?.oiUsd != null ? Number(oiRow.oiUsd) : null
  if ((oiUsd == null || !Number.isFinite(oiUsd)) && oiRow?.oiCcy != null && px != null) {
    oiUsd = Number(oiRow.oiCcy) * px
  }
  if (oiUsd == null || !Number.isFinite(oiUsd) || oiUsd <= 0) return null
  // rubik 多空账户比行 = [ts, ratio]，最新在前
  const lsr = Array.isArray(lsrD) && lsrD.length ? Number(lsrD[0][1]) : null
  const volBase = t?.volCcy24h != null ? Number(t.volCcy24h) : null
  const volUsd = volBase != null && px != null ? volBase * px : null
  return {
    symbol: ccy,
    open_interest: oiUsd,
    long_short_ratio: Number.isFinite(lsr) ? lsr : null,
    funding_rate: fundD?.[0]?.fundingRate != null ? Number(fundD[0].fundingRate) : null,
    volume_24h: volUsd,
    updated_at: Date.now(),
    source: 'okx',
  }
}

module.exports = { okxMarketSnapshot, toInstId, okxKlines, okxDepth, okxSpotDepth, okxFuturesRow }
