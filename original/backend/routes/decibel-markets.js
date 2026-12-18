// ============================================================================
//  /api/decibel-markets — Decibel 永续市场清单（加密 + 传统金融/商品）
// ----------------------------------------------------------------------------
//  数据来源优先级：
//   1) 内置快照 data/decibelMarkets.json —— 由链上 PerpMarketConfiguration 资源
//      枚举生成，覆盖全部 60 个市场（含 SKHYNIX / GOLD / SPY / NVDA / MSTR…）。
//      永远可用，不受公共节点限流影响，保证前端立即拿到完整清单。
//   2) 后台异步刷新 —— 每次请求（清单过期时）非阻塞地从链上重新枚举，
//      成功后覆盖缓存；失败/限流则继续沿用快照，绝不让页面拿不到数据。
//  下单参数字段：sz_decimals / min_size / lot_size / tick_size / max_leverage。
// ============================================================================

const { Router } = require('express')
const path = require('path')
const router = Router()

const PKG = '0x50ead22afd6ffd9769e3b3d6e0e64a2a350d68e8b102c4e72e33d0b8cfdfdb06'
const FULLNODE = 'https://fullnode.mainnet.aptoslabs.com/v1'
const VIEW_URL = `${FULLNODE}/view`
const CFG_TYPE = `${PKG}::perp_market_config::PerpMarketConfiguration`
const CACHE_TTL = 30 * 60 * 1000 // 30 分钟后触发后台刷新

// 内置快照（永远可用的兜底）
let snapshot = []
try {
  snapshot = require(path.join(__dirname, '..', 'data', 'decibelMarkets.json'))
} catch {
  snapshot = []
}

let cache = { at: 0, source: 'snapshot', markets: snapshot }
let refreshing = false

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function fetchRetry(url, opts, attempt = 0) {
  const res = await fetch(url, opts)
  if (res.status === 429 && attempt < 5) {
    await sleep(500 * 2 ** attempt)
    return fetchRetry(url, opts, attempt + 1)
  }
  return res
}

async function listMarketAddrs() {
  const res = await fetchRetry(VIEW_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ function: `${PKG}::perp_engine::list_markets`, type_arguments: [], arguments: [] }),
  })
  if (!res.ok) throw new Error(`list_markets ${res.status}`)
  const j = await res.json()
  return Array.isArray(j) ? j[0] : j
}

async function marketConfig(addr) {
  const res = await fetchRetry(`${FULLNODE}/accounts/${addr}/resource/${encodeURIComponent(CFG_TYPE)}`, {})
  if (!res.ok) throw new Error(`config ${res.status}`)
  const { data } = await res.json()
  const market = String(data?.info?.name ?? '')
  const prec = data?.precision ?? {}
  return {
    symbol: market.split('/')[0].toUpperCase(),
    market,
    sz_decimals: Number(prec?.sz_precision?.decimals),
    min_size: Number(prec?.min_size),
    lot_size: Number(prec?.lot_size),
    tick_size: Number(prec?.ticker_size),
    max_leverage: data?.risk?.max_leverage == null ? null : Number(data.risk.max_leverage),
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let i = 0
  const worker = async () => {
    while (i < items.length) {
      const idx = i++
      out[idx] = await fn(items[idx], idx)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

// 非阻塞后台刷新：链上结果合并覆盖到快照之上（只更新参数，绝不丢失市场）
async function refreshFromChain() {
  if (refreshing) return
  refreshing = true
  try {
    const addrs = await listMarketAddrs()
    const list = (await mapLimit(addrs, 4, (a) => marketConfig(a).catch(() => null))).filter(
      (m) => m && m.symbol && Number.isFinite(m.sz_decimals) && Number.isFinite(m.min_size),
    )
    if (list.length) {
      // 以快照为基线，链上数据逐个覆盖 —— 即使本轮个别市场因限流缺失，也不会从清单里消失
      const merged = new Map(snapshot.map((m) => [m.symbol, m]))
      for (const m of list) merged.set(m.symbol, m)
      const out = Array.from(merged.values()).sort((a, b) => a.symbol.localeCompare(b.symbol))
      cache = { at: Date.now(), source: list.length >= snapshot.length ? 'chain' : 'chain+snapshot', markets: out }
    }
  } catch {
    /* 保留现有缓存/快照 */
  } finally {
    refreshing = false
  }
}

router.get('/', (req, res) => {
  const stale = Date.now() - cache.at >= CACHE_TTL
  if (stale) refreshFromChain() // fire-and-forget，不阻塞响应
  res.json({ markets: cache.markets, count: cache.markets.length, source: cache.source })
})

module.exports = router
