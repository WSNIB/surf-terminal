// 点位三所校验 + 盘口补充
//  · 任何点位结论（清算档位、最近显著档、多空偏向）先在 Binance / OKX / Bybit 三所各跑一遍同一模型：
//    各所自己的 exchange-klines(1h, 30 天) + exchange-long-short-ratio + exchange-perp OI，
//    同一价位（±1 档容差）在 ≥2 所都是"显著档"才算确认。
//  · exchange-depth（三所永续盘口，各 100 档）补盘口：从现价到该档之间可见挂单多少、强平燃料是挂单的几倍。
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')
const { getPerpRobust } = require('./perpSafe')
const { newPositionModel } = require('./newPositions')

const H = 3600
const VENUES = ['binance', 'okx', 'bybit']
const NAME = { binance: 'Binance', okx: 'OKX', bybit: 'Bybit' }
const HIT_RATIO = 0.25 // 该档燃料 ≥ max(本所同侧最大档 × 25%, OI × 0.5%) → 视为"显著档"
const HIT_OI = 0.005
const MIN_CONFIRM = 2 // ≥2 所显著 → 确认
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data && typeof r.data === 'object' ? r.data : null)

// 1000PEPE ↔ PEPE：不同交易所命名不同，mult 把对方价格换算到模型合约的价格口径
function pairCandidates(base) {
  const m = base.match(/^(1000+)(.+)$/)
  const out = [{ b: base, mult: 1 }]
  if (m) out.push({ b: m[2], mult: Number(m[1]) })
  else out.push({ b: `1000${base}`, mult: 1 / 1000 })
  return out
}

async function klines30(pair, ex, days, calls, cli) {
  const nowSec = Math.floor(Date.now() / 1000)
  let from = nowSec - days * 86400
  const out = new Map()
  for (let page = 0; page < 8; page++) {
    const params = { pair, type: 'perp', exchange: ex, interval: '1h', limit: 300, from }
    const r = await safeTimeout(dataApi.exchange.klines(params), 12_000).catch(() => null)
    const c = one(r)?.candles ?? r?.data?.candles ?? []
    if (!c.length) break
    calls.push(cli('exchange-klines', params))
    let last = 0
    for (const b of c) {
      const t = num(b.timestamp)
      const bar = { t, h: num(b.high), l: num(b.low), c: num(b.close), v: num(b.volume) }
      if (t && bar.h != null && bar.l != null && bar.c != null) out.set(t, bar)
      if (t > last) last = t
    }
    if (last >= nowSec - 2 * H || last + H <= from) break // 缺口页不足 300 根也继续翻
    from = last + H
  }
  return [...out.values()].sort((a, b) => a.t - b.t)
}

// 拉某一所的建模原料（不含杠杆权重，权重在主模型定参后再套）
async function venueRaw(ex, base, days, cli) {
  const calls = []
  for (const { b, mult } of pairCandidates(base)) {
    const pair = `${b}/USDT`
    const bars = await klines30(pair, ex, days, calls, cli)
    if (bars.length < 24) continue
    const lsrParams = { pair, exchange: ex, interval: '1h', limit: 500 }
    const perpParams = { pair, exchange: ex }
    const [lsrR, perpR] = await Promise.all([
      safeTimeout(dataApi.exchange.long_short_ratio(lsrParams), 10_000).catch(() => null),
      getPerpRobust(perpParams, 8000).catch(() => null),
    ])
    calls.push(cli('exchange-long-short-ratio', lsrParams), cli('exchange-perp', perpParams))
    const lsr = (Array.isArray(lsrR?.data) ? lsrR.data : [])
      .map((r) => ({ t: num(r.timestamp), v: num(r.long_short_ratio) }))
      .filter((r) => r.t && r.v > 0)
      .sort((a, z) => a.t - z.t)
    const oi = num(one(perpR)?.open_interest?.open_interest_usd)
    return { exchange: ex, available: true, pair, mult, bars, lsr, oi_usd: oi, calls }
  }
  return { exchange: ex, available: false, reason: `${NAME[ex]} 没有这个永续合约`, calls }
}

// 同一套模型：新增持仓量（ΔOI⁺ + κ × 成交量，逐小时按平仓衰减）× 多空账户比 × 杠杆分布 → 存活强平点 [price, fuel]
//   各所没有逐小时 OI 历史 → 只用换手部分（κ × 成交量）与衰减
function venuePoints(raw, { levL, levS, W, MM, HOLD_H }) {
  const nowSec = Math.floor(Date.now() / 1000)
  const bars = raw.bars
  const n = bars.length
  const sufMin = new Float64Array(n + 1).fill(Infinity)
  const sufMax = new Float64Array(n + 1).fill(-Infinity)
  for (let i = n - 1; i >= 0; i--) {
    sufMin[i] = Math.min(sufMin[i + 1], bars[i].l)
    sufMax[i] = Math.max(sufMax[i + 1], bars[i].h)
  }
  const t0 = nowSec - W * 86400
  const last0 = bars[n - 1]
  // 拿不到该所 OI 时用「日均成交量」近似持仓规模（只影响 κ；各所燃料最后都按自己的总量归一）
  const vDay = (bars.reduce((a, b) => a + (b.v || 0), 0) / Math.max(1, n)) * 24
  const oiNow = raw.oi_usd && last0?.c ? raw.oi_usd / last0.c : vDay
  const npm = newPositionModel(bars, { oiNow, holdH: HOLD_H })
  const LD = npm.logD
  let j = 0
  const long = []
  const short = []
  for (let i = 0; i < n; i++) {
    const b = bars[i]
    while (j + 1 < raw.lsr.length && raw.lsr[j + 1].t <= b.t) j++
    if (b.t < t0) continue
    const r = raw.lsr[j]?.v ?? 1
    const ls = r / (1 + r)
    const tp = (b.h + b.l + b.c) / 3
    const vol = npm.opens[i] * 2 * Math.exp(LD[n - 1] - LD[i]) // ×2：后面乘多 / 空占比
    for (const [lev, w] of Object.entries(levL)) {
      if (!w) continue
      const lp = tp * (1 - 1 / lev + MM)
      if (sufMin[i] > lp) long.push([lp * raw.mult, vol * ls * w])
    }
    for (const [lev, w] of Object.entries(levS)) {
      if (!w) continue
      const sp = tp * (1 + 1 / lev - MM)
      if (sufMax[i] < sp) short.push([sp * raw.mult, vol * (1 - ls) * w])
    }
  }
  const last = bars[n - 1]
  return {
    long,
    short,
    L: long.reduce((a, p) => a + p[1], 0),
    S: short.reduce((a, p) => a + p[1], 0),
    mark: last.c * raw.mult,
    last_t: last.t,
  }
}

// 某所在 [lo, hi) 这一档（±1 档容差）是不是显著档
//   显著门槛 = max(同侧最大档 × 25%, OI × 0.5%)；燃料单位换成 OI 口径：OI × 0.5% ↔ total × 0.5%
function levelHit(pts, total, side, lo, hi, mark, oi) {
  const w = hi - lo
  const onSide = pts.filter(([p]) => (side === 'long' ? p <= mark : p >= mark) && Math.abs(p / mark - 1) <= 0.2)
  const grid = new Map()
  for (const [p, f] of onSide) {
    const k = Math.floor((p - lo) / w)
    grid.set(k, (grid.get(k) || 0) + f)
  }
  const max = Math.max(0, ...grid.values())
  const at = grid.get(0) || 0
  const nb = Math.max(at, grid.get(-1) || 0, grid.get(1) || 0)
  const thr = Math.max(max * HIT_RATIO, total * HIT_OI)
  const hit = max > 0 && nb >= thr
  return {
    hit,
    threshold_rel: max > 0 ? +(thr / max).toFixed(3) : null,
    exact: max > 0 && at >= thr,
    rel: max > 0 ? +(nb / max).toFixed(2) : 0,
    usd: total > 0 && oi ? Math.round((at / total) * oi) : null,
  }
}

const skewOf = (pts, mark, pct) => {
  const l = pts.long.filter(([p]) => p >= mark * (1 - pct) && p <= mark).reduce((a, x) => a + x[1], 0)
  const s = pts.short.filter(([p]) => p <= mark * (1 + pct) && p >= mark).reduce((a, x) => a + x[1], 0)
  const lu = pts.L > 0 ? l / pts.L : 0
  const su = pts.S > 0 ? s / pts.S : 0
  return lu + su > 0 ? (su - lu) / (lu + su) : 0
}

/**
 * 三所点位校验器。
 * modelVenue: 主模型的交易所；main: 主模型自己的存活点（直接复用，不重复拉）
 */
async function buildVerifier({ base, modelExchange, rawPromises, cfg, main, cli }) {
  const raws = await Promise.all(rawPromises)
  const calls = raws.flatMap((r) => r?.calls ?? [])
  const venues = VENUES.map((ex, i) => {
    if (ex === modelExchange && main) return { exchange: ex, available: true, source: 'model', pts: main, oi_usd: main.oi_usd, pair: main.pair }
    const raw = raws[i]
    if (!raw?.available) return { exchange: ex, available: false, reason: raw?.reason ?? '无数据' }
    const pts = venuePoints(raw, cfg)
    const stale = (Date.now() / 1000 - pts.last_t) / H > 3
    return {
      exchange: ex, available: !stale, stale, source: 'venue', pts, oi_usd: raw.oi_usd, pair: raw.pair,
      bars: raw.bars.length, lsr_points: raw.lsr.length, reason: stale ? `${NAME[ex]} 最新 K 线不同步` : undefined,
    }
  })
  const live = venues.filter((v) => v.available)
  const ref = main?.mark ?? live[0]?.pts?.mark

  const verify = (side, lo, hi) => {
    const per = {}
    let n = 0
    for (const v of venues) {
      if (!v.available) { per[v.exchange] = null; continue }
      const total = side === 'long' ? v.pts.L : v.pts.S
      const r = levelHit(side === 'long' ? v.pts.long : v.pts.short, total, side, lo, hi, ref, v.oi_usd)
      per[v.exchange] = r
      if (r.hit) n++
    }
    const of = live.length
    const status = of < 2 ? 'na' : n >= MIN_CONFIRM ? (n === of ? 'confirmed' : 'majority') : n === 1 ? 'single' : 'none'
    return {
      confirmed_by: n,
      of,
      status,
      confirmed: status === 'confirmed' || status === 'majority',
      venues: Object.entries(per).filter(([, r]) => r?.hit).map(([k]) => k),
      detail: per,
    }
  }

  // 偏向结论（±5% / ±10% 哪边燃料厚）也跨所看方向是否一致
  const bias = {}
  for (const pct of [0.05, 0.1]) {
    const per = {}
    for (const v of live) per[v.exchange] = +skewOf(v.pts, ref, pct).toFixed(3)
    const signs = Object.values(per).map((x) => (x >= 0.2 ? 1 : x <= -0.2 ? -1 : 0))
    const main0 = signs.length ? signs[0] : 0
    const agree = signs.filter((s) => s === main0).length
    bias[`${pct * 100}%`] = { per, agree, of: signs.length, consistent: signs.length >= 2 && signs.every((s) => s === main0) }
  }

  return {
    verify,
    summary: {
      rule: `同一价位（±1 档容差）在本所是显著档（≥ 本所同侧最大档的 ${HIT_RATIO * 100}%），且 ≥${MIN_CONFIRM} 所成立才算确认`,
      venues: venues.map((v) => ({
        exchange: v.exchange,
        available: v.available,
        source: v.source ?? null,
        pair: v.pair ?? null,
        oi_usd: v.oi_usd ?? null,
        bars: v.bars ?? null,
        lsr_points: v.lsr_points ?? null,
        reason: v.reason ?? null,
      })),
      live: live.length,
      bias,
    },
    calls,
  }
}

// ───────── 盘口（exchange-depth，三所永续各 100 档）─────────
// OKX 盘口 amount 是"张"，不是币：用同一合约的 OI（USD ÷ 张数 ÷ 价格）反推每张面值，再吸附到 1/2/5×10^k
const ctValCache = new Map()
async function okxCtVal(pair, midPx) {
  const hit = ctValCache.get(pair)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.v
  const p = one(await getPerpRobust({ pair, exchange: 'okx' }, 8000).catch(() => null))
  const usd = num(p?.open_interest?.open_interest_usd)
  const amt = num(p?.open_interest?.open_interest_amount)
  const px = num(p?.funding?.mark_price) ?? midPx // OKX 的 mark_price 常为 null，用盘口中间价
  if (!usd || !amt || !px) return null
  const raw = usd / amt / px
  const e = Math.floor(Math.log10(raw))
  const v = [1, 2, 5, 10].map((m) => m * 10 ** e).reduce((a, x) => (Math.abs(Math.log(x / raw)) < Math.abs(Math.log(a / raw)) ? x : a))
  ctValCache.set(pair, { at: Date.now(), v })
  return v
}

async function venueBook(ex, base) {
  for (const { b, mult } of pairCandidates(base)) {
    const params = { pair: `${b}/USDT`, type: 'perp', exchange: ex, limit: 100 }
    const r = await safeTimeout(dataApi.exchange.depth(params), 8000).catch(() => null)
    const d = one(r)
    if (!d?.bids?.length || !d?.asks?.length) continue
    const mid = num(d.mid_price) ?? (num(d.bids[0].price) + num(d.asks[0].price)) / 2
    const ct = ex === 'okx' ? await okxCtVal(params.pair, mid) : 1
    if (ct == null) return { exchange: ex, available: false, reason: 'OKX 合约面值无法换算' }
    const conv = (x) => ({ p: num(x.price) * mult, usd: num(x.price) * num(x.amount) * ct })
    const bids = d.bids.map(conv).filter((x) => x.p > 0 && x.usd >= 0)
    const asks = d.asks.map(conv).filter((x) => x.p > 0 && x.usd >= 0)
    return { exchange: ex, available: true, params, ct_val: ct, bids, asks, bid_floor: bids[bids.length - 1].p, ask_ceil: asks[asks.length - 1].p }
  }
  return { exchange: ex, available: false }
}

async function buildBook(base, mark, cli) {
  const books = await Promise.all(VENUES.map((ex) => venueBook(ex, base)))
  const live = books.filter((b) => b.available)
  const calls = live.map((b) => cli('exchange-depth', b.params))
  if (!live.length || !mark) return { available: false, calls, reason: '三所盘口都没拿到' }
  // 覆盖范围取三所里最远的一档（各所覆盖不同，逐所判断）
  const coverDown = Math.max(...live.map((b) => (1 - b.bid_floor / mark) * 100))
  const coverUp = Math.max(...live.map((b) => (b.ask_ceil / mark - 1) * 100))
  const between = (side, price) => {
    let usd = 0
    let covered = true
    for (const b of live) {
      if (side === 'long') {
        usd += b.bids.filter((x) => x.p >= price && x.p <= mark).reduce((a, x) => a + x.usd, 0)
        if (b.bid_floor > price) covered = false
      } else {
        usd += b.asks.filter((x) => x.p <= price && x.p >= mark).reduce((a, x) => a + x.usd, 0)
        if (b.ask_ceil < price) covered = false
      }
    }
    return { usd: Math.round(usd), covered }
  }
  const sideTotal = (side) => Math.round(live.reduce((a, b) => a + (side === 'long' ? b.bids : b.asks).reduce((s, x) => s + x.usd, 0), 0))
  return {
    available: true,
    venues: live.map((b) => b.exchange),
    cover_down_pct: +coverDown.toFixed(2),
    cover_up_pct: +coverUp.toFixed(2),
    bid_usd: sideTotal('long'),
    ask_usd: sideTotal('short'),
    // 某档（多头档在下方 → 吃买盘；空头档在上方 → 吃卖盘）
    toLevel(side, lo, hi, fuelUsd) {
      const edge = side === 'long' ? hi : lo
      const r = between(side, edge)
      const vis = side === 'long' ? sideTotal('long') : sideTotal('short')
      const book = r.covered ? r.usd : vis
      return {
        book_usd: r.covered ? r.usd : null,
        visible_usd: vis,
        covered: r.covered,
        fuel_x_book: book > 0 && fuelUsd ? +(fuelUsd / book).toFixed(1) : null,
        note: r.covered
          ? `现价到该档之间三所可见挂单 $${(r.usd / 1e6).toFixed(2)}M`
          : `该档超出盘口可见范围（${side === 'long' ? `下方 ${coverDown.toFixed(2)}%` : `上方 ${coverUp.toFixed(2)}%`}），可见挂单合计 $${(vis / 1e6).toFixed(2)}M 只是下限参照`,
      }
    },
    calls,
  }
}

module.exports = { levelHit, venuePoints, HIT_RATIO, HIT_OI, venueRaw, buildVerifier, buildBook, VENUES, MIN_CONFIRM }
