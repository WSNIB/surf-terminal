// 现货持有量（三类资产各一套口径）：
//  • crypto  : 现货 ETF 的实际持仓（market/etf 每日净流入累积 ÷ 现价 = 隐含持币量），
//              以及最近 30 日资金流与各 ETF 明细。
//  • stock   : 主要 ETF（SPY/QQQ/VTI 等）13F/N-PORT 持仓快照里该股的实际持股与权重。
//  • xstock  : Solana 链上该代币的持仓地址与余额（token/holders），规范 mint 来自
//              xstocks.js 的发行方地址表，避免抓到仿盘。
// 所有数字均来自上游接口，估算项在界面上明确标注。
const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('../lib/pair')
const { isXStock, getXStock } = require('../lib/xstocks')

const router = Router()
const TTL_MS = 10 * 60_000
const cache = new Map()

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null)

// 规范 Solana mint（与 lib/xstocks.js 的发行方地址表一致）
const MINT = {
  TSLAX: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
  NVDAX: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
  AAPLX: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
  SPYX: 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
  CRCLX: 'XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1',
  MSTRX: 'XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ',
  GOOGLX: 'XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN',
  COINX: 'Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu',
  METAX: 'Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu',
  MSFTX: 'XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX',
  AMZNX: 'Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg',
  QQQX: 'Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ',
  GLDX: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
  HOODX: 'XsvNBAYkrDRNhA7wPHQfX3ZUXZyZLdnCQDfHZ56bzpg',
  PLTRX: 'XsoBhf2ufR8fTyNSjqfU71DYGaE6Z3SUGAidpzriAA4',
}

async function marketPrice(symbol) {
  const r = await safeTimeout(dataApi.market.price({ symbol }), 9000).catch(() => null)
  const rows = r?.data ?? []
  const last = rows[rows.length - 1]
  return num(last?.price ?? last?.close)
}

// ---------- crypto: spot ETF holdings ----------
async function cryptoHoldings(symbol) {
  const [etfR, px] = await Promise.all([
    safeTimeout(dataApi.get('market/etf', { symbol }), 12_000).catch(() => null),
    marketPrice(symbol),
  ])
  const rows = (etfR?.data ?? [])
    .filter((x) => x && x.settled !== false)
    .sort((a, b) => a.timestamp - b.timestamp)
  if (!rows.length) return { available: false, kind: 'crypto' }

  const price = px ?? num(rows[rows.length - 1]?.price_usd)
  let cumulative = 0
  let coins = 0 // sum daily flow ÷ that day's price → actual coins accumulated
  const series = rows.map((x) => {
    cumulative += x.flow_usd ?? 0
    if (x.price_usd > 0) coins += (x.flow_usd ?? 0) / x.price_usd
    return { ts: x.timestamp, flow_usd: num(x.flow_usd), cumulative_usd: cumulative, price_usd: num(x.price_usd) }
  })
  const last = rows[rows.length - 1]
  const last30 = rows.slice(-30)
  const flow30 = last30.reduce((s, x) => s + (x.flow_usd ?? 0), 0)
  const positiveDays = last30.filter((x) => (x.flow_usd ?? 0) > 0).length

  // per-ETF: aggregate the last 30 days so a single pending day can't zero it out
  const byTicker = new Map()
  for (const day of last30) {
    for (const e of day.etfs ?? []) {
      if (!e?.ticker) continue
      byTicker.set(e.ticker, (byTicker.get(e.ticker) ?? 0) + (e.flow_usd ?? 0))
    }
  }
  const etfBreakdown = [...byTicker.entries()]
    .map(([ticker, flow_usd]) => ({ ticker, flow_usd }))
    .sort((a, b) => (b.flow_usd ?? 0) - (a.flow_usd ?? 0))

  return {
    available: true,
    kind: 'crypto',
    symbol,
    price,
    // 每日净流入 ÷ 当日价格后累加 ≈ ETF 实际托管的现货数量（估算）
    holdings_estimate: coins
      ? { coins, basis: 'daily_flow_over_daily_price', note: '按每日净流入÷当日收盘价累加估算' }
      : null,
    cumulative_flow_usd: cumulative,
    flow_30d_usd: flow30,
    flow_latest_usd: num(last?.flow_usd),
    positive_days_30d: positiveDays,
    days: rows.length,
    series: series.slice(-90),
    etfs: etfBreakdown,
    latest_date: last?.timestamp ?? null,
  }
}

// ---------- stock: ETF ownership (N-PORT snapshots) ----------
const STOCK_ETFS = ['SPY', 'QQQ', 'VTI', 'IWM']

async function stockHoldings(symbol) {
  const results = await Promise.all(
    STOCK_ETFS.map((etf) =>
      safeTimeout(dataApi.get('equity/etf/holdings', { symbol: etf, limit: 200 }), 15_000)
        .then((r) => ({ etf, data: r?.data }))
        .catch(() => ({ etf, data: null })),
    ),
  )

  const rows = []
  for (const { etf, data } of results) {
    const snap = data?.snapshots?.[0]
    if (!snap) continue
    const hit = (snap.holdings ?? []).find((h) => (h.ticker ?? '').toUpperCase() === symbol)
    if (!hit) continue
    rows.push({
      etf,
      fund_name: snap.fund?.name ?? etf,
      as_of: snap.fund?.as_of ?? null,
      shares: num(hit.shares),
      market_value: num(hit.market_value),
      weight_pct: num(hit.weight),
      total_net_assets: num(snap.fund?.total_net_assets),
    })
  }

  const shares = rows.reduce((s, r) => s + (r.shares ?? 0), 0)
  const value = rows.reduce((s, r) => s + (r.market_value ?? 0), 0)

  // 静态股本：用最新价格与市值反推，得到 ETF 持股占流通盘比例（估算）
  const [metaR] = await Promise.all([
    safeTimeout(dataApi.get('equity/meta', { symbol }), 9000).catch(() => null),
    Promise.resolve(),
  ])
  const price = num(metaR?.data?.[0]?.price)

  return {
    available: rows.length > 0,
    kind: 'stock',
    symbol,
    price,
    etfs: rows.sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0)),
    total_shares_held: shares || null,
    total_market_value: value || null,
    note: '口径：主要 ETF 最新 N-PORT 持仓快照，按市值降序；仅覆盖上述 ETF，不代表全部机构持仓。',
  }
}

// ---------- xstock: on-chain holders ----------
async function xstockHoldings(symbol) {
  const xs = getXStock(symbol)
  const mint = MINT[String(symbol).toUpperCase()]
  if (!mint) return { available: false, kind: 'xstock', symbol, note: '该 xStock 暂无登记在册的规范 mint。' }

  const r = await safeTimeout(dataApi.token.holders({ address: mint, chain: 'solana', limit: 20 }), 12_000).catch(
    () => null,
  )
  const raw = r?.data ?? []
  // Solana 上 xStock 的 SPL 精度固定为 8；上游 balance 为原始整数
  const DEC = 1e8
  const rows = raw.map((h) => {
    const rawBal = Number(h.balance)
    const amount = isFinite(rawBal) ? rawBal / DEC : 0
    return {
      address: h.address,
      amount,
      percentage: num(h.percentage),
      entity_name: h.entity_name ?? h.label?.entity_name ?? null,
      entity_type: h.entity_type ?? h.label?.entity_type ?? null,
    }
  })

  const top10 = rows.slice(0, 10)
  const top10Amount = top10.reduce((s, x) => s + x.amount, 0)
  // 标的现价：正股走 equity/meta，其余回退到市场价接口
  const underlying = xs?.underlying ?? null
  let price = null
  if (underlying) {
    const meta = await safeTimeout(dataApi.get('equity/meta', { symbol: underlying }), 9000).catch(() => null)
    price = num(meta?.data?.[0]?.price)
  }
  if (price == null) price = await marketPrice(symbol).catch(() => null)

  return {
    available: rows.length > 0,
    kind: 'xstock',
    symbol,
    underlying: xs?.underlying ?? null,
    mint,
    chain: 'solana',
    decimals: 8,
    holders: rows.slice(0, 10),
    top10_amount: top10Amount || null,
    top10_value_usd: price && top10Amount ? top10Amount * price : null,
    underlying_price: price,
    note: '口径：Solana 链上该规范 mint 的持仓地址（未做实体聚类），余额按 8 位精度换算。',
  }
}

router.get('/', async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'BTC').toString().toUpperCase()
    const kind = String(req.query.kind || (isXStock(symbol) ? 'xstock' : ''))
    const key = `${kind}:${symbol}`
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < TTL_MS) return res.json({ ...hit.value, cached: true })

    let payload
    if (kind === 'xstock' || isXStock(symbol)) payload = await xstockHoldings(symbol)
    else if (kind === 'stock') payload = await stockHoldings(symbol)
    else payload = await cryptoHoldings(symbol)

    const out = { ...payload, timestamp: Date.now() }
    if (cache.size > 200) cache.clear()
    cache.set(key, { at: Date.now(), value: out })
    res.json(out)
  } catch (e) {
    console.error('holdings error', e)
    res.status(500).json({ error: e.message || 'holdings failed' })
  }
})

module.exports = router
