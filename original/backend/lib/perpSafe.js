// 坑：exchange-perp 偶发返回体缺 data 字段
// 处理：重试一次；仍失败 → exchange-price（永续最新价）+ exchange-klines（1h）兜底出 mark，费率 / OI 标为缺失
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data && typeof r.data === 'object' ? r.data : null)

// 运行期计数，供 FAQ 页展示"这个坑最近踩了几次"
const stats = { calls: 0, empty_first: 0, retry_ok: 0, fallback: 0, fail: 0, last_event: null }

async function getPerpRobust(params, ms = 8000) {
  stats.calls++
  const r1 = await safeTimeout(dataApi.exchange.perp(params), ms)
  if (one(r1)) return r1
  stats.empty_first++
  await sleep(1200)
  const r2 = await safeTimeout(dataApi.exchange.perp(params), ms)
  if (one(r2)) {
    stats.retry_ok++
    stats.last_event = { t: Date.now(), pair: params.pair, exchange: params.exchange, what: '首次缺 data，重试成功' }
    return { ...r2, _retried: true }
  }
  const [pr, kr] = await Promise.all([
    safeTimeout(dataApi.exchange.price({ pair: params.pair, type: 'perp', exchange: params.exchange }), 6000),
    safeTimeout(dataApi.exchange.klines({ pair: params.pair, type: 'perp', exchange: params.exchange, interval: '1h', limit: 2 }), 8000),
  ])
  const p = one(pr)
  const bars = one(kr)?.candles ?? []
  const last = num(p?.last) ?? num(bars[bars.length - 1]?.close)
  if (last == null) {
    stats.fail++
    stats.last_event = { t: Date.now(), pair: params.pair, exchange: params.exchange, what: '重试与兜底都失败' }
    return null
  }
  stats.fallback++
  stats.last_event = { t: Date.now(), pair: params.pair, exchange: params.exchange, what: '重试仍缺 data，已用 exchange-price + exchange-klines 兜底' }
  return {
    data: [{
      exchange: params.exchange,
      funding: { pair: params.pair, mark_price: last, index_price: null, funding_rate: null, funding_interval_hours: null },
      open_interest: {},
    }],
    _fallback: { source: num(p?.last) != null ? 'exchange-price' : 'exchange-klines', price: last },
  }
}

module.exports = { getPerpRobust, perpStats: stats }
