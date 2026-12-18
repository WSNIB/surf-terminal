// 跨所校验：任何"低点 / 高点"结论先用 Binance + OKX + Bybit 三所 exchange-klines 对齐。
// 用途：防止单一（或本地缓存的）数据源不同步，导致把 871.71 写成 771 这类错误。
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')

const H = 3600
const VENUES = ['binance', 'okx', 'bybit']
const TOL_PCT = 0.5 // 三所之间偏离中位数 > 0.5% 视为未对齐
const STALE_H = 8 // 最新一根 4h K 线开盘距今 > 8h 视为不同步
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data) ?? null
const median = (a) => {
  const s = a.filter((x) => x != null).sort((x, y) => x - y)
  if (!s.length) return null
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// 1000PEPE ↔ PEPE 这类合约在不同交易所的命名不一样，换算回同一价格口径
function pairCandidates(base) {
  const m = base.match(/^(1000+)(.+)$/)
  const out = [{ b: base, mult: 1 }]
  if (m) out.push({ b: m[2], mult: Number(m[1]) })
  else out.push({ b: `1000${base}`, mult: 1 / 1000 })
  return out
}

// bars: [{t, h, l, c}]，按 barSec 计算 24h / 7d / 30d 的低点与高点
function extremes(bars, barSec, nowSec) {
  const win = (sec) => {
    const xs = bars.filter((b) => b.t + barSec > nowSec - sec)
    if (!xs.length) return null
    let lo = xs[0]
    let hi = xs[0]
    for (const b of xs) {
      if (b.l < lo.l) lo = b
      if (b.h > hi.h) hi = b
    }
    return { low: lo.l, low_t: lo.t, high: hi.h, high_t: hi.t }
  }
  return { '24h': win(86400), '7d': win(7 * 86400), '30d': win(30 * 86400) }
}

async function venueBars(ex, base, fromSec, calls, cli) {
  for (const { b, mult } of pairCandidates(base)) {
    const params = { pair: `${b}/USDT`, type: 'perp', exchange: ex, interval: '4h', limit: 180, from: fromSec }
    const r = await safeTimeout(dataApi.exchange.klines(params), 12_000).catch(() => null)
    const c = one(r)?.candles ?? r?.data?.candles ?? []
    if (!c.length) continue
    calls.push(cli('exchange-klines', params))
    const bars = c
      .map((x) => ({ t: num(x.timestamp), h: num(x.high) * mult, l: num(x.low) * mult, c: num(x.close) * mult }))
      .filter((x) => x.t && Number.isFinite(x.h) && Number.isFinite(x.l))
      .sort((a, z) => a.t - z.t)
    if (bars.length) return { pair: params.pair, mult, bars }
  }
  return null
}

/**
 * @param base      模型所用合约的 base（如 SNDK / 1000PEPE）
 * @param local     模型自己的数据源 {exchange, pair, bars:[{t,h,l,c}], barSec}
 */
async function crossVenueCheck(base, local, cli) {
  const nowSec = Math.floor(Date.now() / 1000)
  const fromSec = nowSec - 30 * 86400
  const calls = []
  const got = await Promise.all(VENUES.map((ex) => venueBars(ex, base, fromSec, calls, cli)))
  const venues = VENUES.map((ex, i) => {
    const g = got[i]
    if (!g) return { exchange: ex, available: false }
    const last = g.bars[g.bars.length - 1]
    const lag_h = (nowSec - last.t) / H
    return {
      exchange: ex,
      available: true,
      pair: g.pair,
      scale: g.mult,
      bars: g.bars.length,
      last_close: last.c,
      last_t: last.t,
      lag_h,
      stale: lag_h > STALE_H,
      ext: extremes(g.bars, 4 * H, nowSec),
    }
  })
  const live = venues.filter((v) => v.available && !v.stale)
  const minT = Math.ceil(fromSec / (4 * H)) * 4 * H // 统一从同一个 4h 边界开始比
  for (const v of venues) if (v.available) v.ext = extremes(got[VENUES.indexOf(v.exchange)].bars.filter((b) => b.t >= minT), 4 * H, nowSec)

  // 共识值 = 三所中位数
  const consensus = {}
  for (const w of ['24h', '7d', '30d']) {
    consensus[w] = {
      low: median(live.map((v) => v.ext[w]?.low)),
      high: median(live.map((v) => v.ext[w]?.high)),
    }
  }
  consensus.last = median(live.map((v) => v.last_close))

  const dev = (x, ref) => (x != null && ref ? (x / ref - 1) * 100 : null)
  const issues = []
  const NAME = { binance: 'Binance', okx: 'OKX', bybit: 'Bybit' }
  for (const v of venues) {
    if (!v.available) { issues.push(`${NAME[v.exchange]} 没有这个合约`); continue }
    if (v.stale) issues.push(`${NAME[v.exchange]} 最新 K 线停在 ${v.lag_h.toFixed(0)} 小时前（不同步）`)
    v.dev = {}
    for (const w of ['24h', '7d', '30d']) {
      const dl = dev(v.ext[w]?.low, consensus[w].low)
      const dh = dev(v.ext[w]?.high, consensus[w].high)
      v.dev[w] = { low: dl, high: dh }
      if (!v.stale && dl != null && Math.abs(dl) > TOL_PCT) issues.push(`${NAME[v.exchange]} ${w} 低点 ${+v.ext[w].low.toPrecision(6)} 偏离三所中位 ${dl.toFixed(2)}%`)
      if (!v.stale && dh != null && Math.abs(dh) > TOL_PCT) issues.push(`${NAME[v.exchange]} ${w} 高点 ${+v.ext[w].high.toPrecision(6)} 偏离三所中位 ${dh.toFixed(2)}%`)
    }
  }

  // 模型自己的数据源（1h K 线）也要和三所共识对齐 —— "本地数据不同步"就是在这里抓
  let model = null
  if (local?.bars?.length) {
    const last = local.bars[local.bars.length - 1]
    // 1h 聚合成 UTC 对齐的 4h，与三所口径一致
    const agg = new Map()
    for (const b of local.bars) {
      if (b.t < minT) continue
      const k = Math.floor(b.t / (4 * H)) * 4 * H
      const a = agg.get(k)
      if (!a) agg.set(k, { t: k, h: b.h, l: b.l, c: b.c })
      else { a.h = Math.max(a.h, b.h); a.l = Math.min(a.l, b.l); a.c = b.c }
    }
    const ext = extremes([...agg.values()].sort((x, y) => x.t - y.t), 4 * H, nowSec)
    const lag_h = (nowSec - last.t) / H
    model = { exchange: local.exchange, pair: local.pair, interval: local.interval, last_close: last.c, last_t: last.t, lag_h, stale: lag_h > 3, ext, dev: {} }
    if (model.stale) issues.push(`模型数据源最新 K 线停在 ${lag_h.toFixed(0)} 小时前（不同步）`)
    for (const w of ['24h', '7d', '30d']) {
      const dl = dev(ext[w]?.low, consensus[w].low)
      const dh = dev(ext[w]?.high, consensus[w].high)
      model.dev[w] = { low: dl, high: dh }
      if (dl != null && Math.abs(dl) > TOL_PCT) issues.push(`模型数据源 ${w} 低点 ${+ext[w].low.toPrecision(6)}，三所中位 ${+consensus[w].low.toPrecision(6)}（差 ${dl.toFixed(2)}%）`)
      if (dh != null && Math.abs(dh) > TOL_PCT) issues.push(`模型数据源 ${w} 高点 ${+ext[w].high.toPrecision(6)}，三所中位 ${+consensus[w].high.toPrecision(6)}（差 ${dh.toFixed(2)}%）`)
    }
  }

  const enough = live.length >= 2
  if (!enough) issues.unshift(`只有 ${live.length} 家交易所有实时数据，无法交叉确认`)
  const status = !enough ? 'fail' : issues.length ? 'warn' : 'pass'
  return {
    status,
    confirmed: status === 'pass',
    tolerance_pct: TOL_PCT,
    venues_live: live.length,
    venues,
    model,
    consensus,
    issues,
    calls,
  }
}

module.exports = { crossVenueCheck, VENUES, TOL_PCT }
