// 清算阶梯（估算模型）
// Surf 没有逐仓强平价热力图。这里用
//   「新增持仓量（OI 变化 + 成交拆分，见 newPositions.js）× 多空账户比 × 杠杆分布假设」
// 反推尚未被扫掉的强平"燃料"在各价位的分布。结果是估算，不是交易所数据。
// 输出口径：阶梯金额按全网 OI（各所 open_interest_usd 求和，单边）归一，两侧同一个 oi_usd。
// 发布规则（P1-9 / P1-14）：某侧 raw_to_oi > 5，或对账 实际/模型 不在 [0.2, 5] → 该侧不发布（unavailable + reason）；
//   不在 [1/3, 3] 或逐小时相关性 < 0.5 → 该侧 confidence = low。
// 杠杆（P1-10 / P1-11）：股票永续上限 min(20, 合约 maxLeverage)；校准后近场杠杆构成退化（单一杠杆 > 90%）→ 回退默认分布。
// 2.3 校验：总量闭合 / 与真实清算对账 / 三所对齐低高点；对账结果用来校准杠杆分布与窗口。
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')
const { resolvePair, detectEquityPerp, cli } = require('./dataLayers')
const { isStock } = require('./stocks')
const { isXStock, getXStock } = require('./xstocks')
const { crossVenueCheck } = require('./xVenue')
const { getPerpRobust } = require('./perpSafe')
const { venueRaw, buildVerifier, buildBook, VENUES } = require('./levelVerify')
const { newPositionModel, relFromGateStats, HOLD_H } = require('./newPositions')
const { getVenueOi } = require('./oiVenues')
const { createAsserts } = require('./asserts')

const H = 3600
const WINDOW_DAYS = 30 // 2.1 原始窗口
const LEV = { 25: 0.10, 20: 0.30, 10: 0.35, 5: 0.20, 3: 0.05 } // 2.1 原始杠杆分布
const MM = 0.01 // 维持保证金率
const OPEN_SHARE = 0.5 // 成交量中视为"开仓"的比例，其余视为平仓
const NEAR_RANGE = 0.10 // 近场：现价 ±10%
const CLOSURE_TOL = 3 // 总量闭合误差上限（%）
const RECON_HOURS = 168 // 对账：最近 7 天逐小时
const RECON_HI = 3 // 实际 / 模型 > 3 → 实际远大于模型
const RECON_LO = 1 / 3
const MIN_ACTUAL = 1000 // 一侧真实清算不足 $1K 时不参与对账 / 校准
const STOCK_LEV_CAP = 20 // 股票永续杠杆上限
const DEGEN_SHARE = 0.9 // 近场单一杠杆占比 > 90% → 退化
const RAW_TO_OI_MAX = 5 // 原始燃料 / OI > 5 → 该侧不发布
const PUB_LO = 0.2 // 实际 / 模型 < 0.2 或 > 5 → 不发布
const PUB_HI = 5
// 有效杠杆稀释：OI 里有相当一部分是全仓大保证金 / 对冲仓，实际不会在 1/杠杆 附近被强平。
// 校准时额外搜索「不会被强平的占比 u」：阶梯只展示可被强平的 (1−u)×OI，合计 ≤ OI
const UNLEV = [0, 0.5, 0.75, 0.85, 0.9, 0.95, 0.97]
const CORR_MIN = 0.5 // 逐小时相关性 < 0.5 → low

// 校准网格：杠杆分布从"激进"到"低杠杆"，窗口 14–60 天
const PROFILES = [
  { key: 'aggr', name: '激进', lev: { 50: 0.10, 25: 0.25, 20: 0.30, 10: 0.25, 5: 0.10 } },
  { key: 'base', name: '原始（2.1）', lev: LEV },
  { key: 'mid', name: '稳健', lev: { 25: 0.05, 20: 0.15, 10: 0.35, 5: 0.30, 3: 0.15 } },
  { key: 'cons', name: '保守', lev: { 20: 0.05, 10: 0.25, 5: 0.40, 3: 0.30 } },
  { key: 'low', name: '低杠杆', lev: { 10: 0.15, 5: 0.40, 3: 0.30, 2: 0.15 } },
  { key: 'ultra', name: '极低杠杆', lev: { 5: 0.35, 3: 0.40, 2: 0.25 } }, // 股票永续杠杆上限低，散户多用 2–5x
]
const BASE_PROFILE = 1
const WINDOWS = [14, 21, 30, 45, 60]
const BASE_WINDOW = 2
const ALL_LEVS = [50, 25, 20, 10, 5, 3, 2]
const FETCH_DAYS = 38 // 30 天窗口（固定）+ 7 天对账回看 + 1 天余量

const fmtQty = (v) => (v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0)) + ' 张/币'
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data) ?? null
const levStr = (lev) => Object.entries(lev).sort((a, b) => Number(b[0]) - Number(a[0])).map(([l, w]) => `${l}x ${(w * 100).toFixed(0)}%`).join(' / ')
const levAvg = (lev) => Object.entries(lev).reduce((a, [l, w]) => a + Number(l) * w, 0)
const fmtM = (v) => (v == null ? '—' : Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${(v / 1e3).toFixed(1)}K`)

/** 杠杆分布按上限裁剪：超出上限的档删掉，剩余按比例放大到合计 1（纯函数） */
function capProfile(lev, cap) {
  if (!(cap > 0) || !Number.isFinite(cap)) return lev
  const kept = Object.entries(lev).filter(([l, w]) => Number(l) <= cap && w > 0)
  const tot = kept.reduce((a, [, w]) => a + w, 0)
  if (!kept.length || !(tot > 0)) return { [Math.floor(cap)]: 1 }
  return Object.fromEntries(kept.map(([l, w]) => [l, +(w / tot).toFixed(6)]))
}

/** 近场杠杆构成是否退化：近场所有档按金额汇总后，单一杠杆占比 > 0.9（纯函数） */
function degeneracy(near) {
  const tot = near.reduce((a, x) => a + (x.usd || 0), 0)
  if (!(tot > 0)) return { share: null, degenerate: false, bands: near.length, top_lev: null, mix: {} }
  const mix = {}
  for (const x of near) for (const [l, w] of Object.entries(x.lev_mix ?? {})) mix[l] = (mix[l] || 0) + w * x.usd
  let top = null
  for (const [l, v] of Object.entries(mix)) if (!top || v > top[1]) top = [l, v]
  const share = top ? top[1] / tot : 0
  return {
    share: +share.toFixed(3),
    degenerate: share > DEGEN_SHARE,
    bands: near.length,
    top_lev: top?.[0] ?? null,
    mix: Object.fromEntries(Object.entries(mix).map(([l, v]) => [l, +(v / tot).toFixed(3)])),
  }
}

/**
 * 对账 → 该侧置信度 / 是否发布（P1-14，纯函数）
 *   ratio = 实际 / 模型
 */
function sidePolicy(side, rec, rawToOi) {
  const name = side === 'long' ? '多头' : '空头'
  const reasons = []
  let confidence = 'high'
  let publish = true
  let reason = null
  if (rawToOi != null && rawToOi > RAW_TO_OI_MAX) {
    publish = false
    reason = `${name}原始燃料是 OI 的 ${rawToOi.toFixed(1)} 倍（> ${RAW_TO_OI_MAX}），模型量级不可信，不发布`
  }
  if (!rec || rec.status === 'na') {
    confidence = 'medium'
    reasons.push(`${name}近 7 天真实清算太少，无法对账`)
  } else {
    const ratio = rec.ratio
    if (ratio == null || !(ratio > 0)) {
      confidence = 'low'
      if (rec.actual_usd > 0) {
        publish = false
        reason = reason ?? `${name}模型预测清算为 0，但实际有 ${fmtM(rec.actual_usd)}，不发布`
      }
      reasons.push(`${name}模型/实际 无法计算（实际 ${fmtM(rec.actual_usd)}，模型 ${fmtM(rec.model_usd)}）`)
    } else {
      const mOverA = 1 / ratio
      const txt = `${name}模型/实际 = ${mOverA.toFixed(2)}（实际 ${fmtM(rec.actual_usd)}，模型 ${fmtM(rec.model_usd)}），${mOverA >= 1 ? `高估 ${mOverA.toFixed(1)} 倍` : `低估 ${(1 / mOverA).toFixed(1)} 倍`}`
      if (ratio < PUB_LO || ratio > PUB_HI) {
        publish = false
        reason = reason ?? `${txt}，超出 [${PUB_LO}, ${PUB_HI}]，不发布`
        confidence = 'low'
        reasons.push(txt)
      } else if (ratio < RECON_LO || ratio > RECON_HI) {
        confidence = 'low'
        reasons.push(txt)
      } else reasons.push(`${name}模型/实际 = ${mOverA.toFixed(2)}，在 1/3–3 倍内`)
    }
    if (rec.corr != null && rec.corr < CORR_MIN) {
      confidence = 'low'
      reasons.push(`${name}逐小时相关性 ${rec.corr.toFixed(2)} < ${CORR_MIN}`)
    }
  }
  if (!publish) confidence = 'low'
  return { side, confidence, publish, reason, reasons }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function fetchJson(url, ms = 9000) {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { accept: 'application/json' } })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}
async function retry1(mk, ms) {
  const r = await safeTimeout(mk(), ms).catch(() => null)
  if (Array.isArray(r?.data) && r.data.length) return r
  await sleep(2500)
  return safeTimeout(mk(), ms).catch(() => null)
}
function pearson(a, b) {
  const n = a.length
  if (n < 3) return null
  const ma = a.reduce((x, y) => x + y, 0) / n
  const mb = b.reduce((x, y) => x + y, 0) / n
  let sab = 0, saa = 0, sbb = 0
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null
}

// 档位宽度：用户示例 BUCKET=25 / 近场 10（对应约 860 的价位 ≈ 2.9% / 1.2%），按价格等比换算成"整数步长"
function niceStep(x) {
  if (!(x > 0)) return 1
  const p = 10 ** Math.floor(Math.log10(x))
  const m = x / p
  const s = m < 1.5 ? 1 : m < 2.25 ? 2 : m < 3.75 ? 2.5 : m < 7.5 ? 5 : 10
  return +(s * p).toPrecision(6)
}

// 稀疏表 + 倍增：O(log n) 找"从 i 起第一根 low < x / high > x 的 K 线"
function sparse(arr, fn) {
  const n = arr.length
  const t = [Float64Array.from(arr)]
  for (let j = 1; 1 << j <= n; j++) {
    const prev = t[j - 1]
    const h = 1 << (j - 1)
    const cur = new Float64Array(n - (1 << j) + 1)
    for (let i = 0; i < cur.length; i++) cur[i] = fn(prev[i], prev[i + h])
    t.push(cur)
  }
  return t
}
function firstBelow(tbl, n, i, x) {
  let k = i
  for (let j = tbl.length - 1; j >= 0; j--) if (k + (1 << j) <= n && tbl[j][k] >= x) k += 1 << j
  return k // n = 从未跌破
}
function firstAbove(tbl, n, i, x) {
  let k = i
  for (let j = tbl.length - 1; j >= 0; j--) if (k + (1 << j) <= n && tbl[j][k] <= x) k += 1 << j
  return k
}

// klines：带 from 时接口从 from 往后返回 limit 根，所以按页向前推进直到当前
async function fetchKlinesWindow(ctx, fromSec, calls) {
  const out = new Map()
  let from = fromSec
  const nowSec = Math.floor(Date.now() / 1000)
  for (let page = 0; page < 10; page++) {
    const params = { pair: ctx.pair, type: 'perp', exchange: ctx.exchange, interval: '1h', limit: 300, from }
    calls.push(cli('exchange-klines', params))
    const r = await safeTimeout(dataApi.exchange.klines(params), 12_000)
    const c = one(r)?.candles ?? r?.data?.candles ?? []
    if (!c.length) break
    let last = 0
    for (const b of c) {
      const t = num(b.timestamp)
      const bar = { t, h: num(b.high), l: num(b.low), c: num(b.close), v: num(b.volume) }
      if (t && bar.h != null && bar.l != null && bar.c != null) out.set(t, bar)
      if (t > last) last = t
    }
    // 上游 K 线偶有缺口，缺口那页会不足 300 根 → 不能据此停；只有追到当前或不再前进才停
    if (last >= nowSec - 2 * H || last + H <= from) break
    from = last + H
  }
  return [...out.values()].sort((a, b) => a.t - b.t)
}

const cache = new Map()
const inflight = new Map()
const TTL = 5 * 60_000

async function getLiqLadder(symbol, opts = {}) {
  const SYM = String(symbol || '').trim()
  const xs = isXStock(SYM) ? getXStock(SYM) : null
  const base = (xs?.underlying ?? SYM).toUpperCase()
  const bucketQ = num(opts.bucket)
  const nearQ = num(opts.near_bucket)
  const calib = opts.calib !== false
  const key = `${base}|${bucketQ ?? 'auto'}|${nearQ ?? 'auto'}|${calib ? 'cal' : 'raw'}`
  const hit = cache.get(key)
  if (!opts.refresh && hit && Date.now() - hit.at < TTL) return { ...hit.v, cached: true }
  if (inflight.has(key)) return inflight.get(key)
  const p = build(base, bucketQ, nearQ, xs, calib)
    .then((v) => {
      if (v.available) cache.set(key, { at: Date.now(), v })
      return v
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

async function build(base, bucketQ, nearQ, xs, calibOn) {
  let equity = !!xs || isStock(base)
  const res = await resolvePair(base, equity)
  if (!res) return { available: false, base, reason: `${base} 没有可用的永续合约，无法建模` }
  const ctx = { pair: res.pair, exchange: res.exchange, perpRaw: res.perp ?? null }
  if (!equity) equity = await detectEquityPerp(base, ctx)

  const calls = []
  const nowSec = Math.floor(Date.now() / 1000)
  const lsrParams = { pair: ctx.pair, exchange: ctx.exchange, interval: '1h', limit: 500 }
  const perpParams = { pair: ctx.pair, exchange: ctx.exchange }
  calls.push(cli('exchange-long-short-ratio', lsrParams), cli('exchange-perp', perpParams))

  // 2.3 校验所需数据与建模数据并行拉取
  const ctxBase = ctx.pair.split('/')[0]
  // 清算图按 symbol 查：先用标的名，查不到再用合约名（如 PEPE → 1000PEPE）
  const chartParams = { symbol: base, interval: '1h', limit: RECON_HOURS }
  const chartP = retry1(() => dataApi.market.liquidation_chart(chartParams), 20_000).then(async (r) => {
    if ((Array.isArray(r?.data) && r.data.length) || ctxBase === base) return r
    const r2 = await retry1(() => dataApi.market.liquidation_chart({ ...chartParams, symbol: ctxBase }), 20_000)
    if (Array.isArray(r2?.data) && r2.data.length) chartParams.symbol = ctxBase
    return r2
  })
  const klinesP = fetchKlinesWindow(ctx, nowSec - FETCH_DAYS * 86400, calls)
  // 点位三所校验：另外两所的建模原料与主模型并行拉
  const venueRawPs = VENUES.map((ex) => (ex === ctx.exchange ? Promise.resolve(null) : venueRaw(ex, ctxBase, WINDOW_DAYS + 1, cli).catch(() => null)))
  const xvP = klinesP
    .then((bars) => crossVenueCheck(ctxBase, { exchange: ctx.exchange, pair: ctx.pair, interval: '1h', barSec: H, bars }, cli))
    .catch((e) => ({ status: 'fail', confirmed: false, issues: [`跨所校验失败：${e?.message ?? e}`], venues: [], calls: [] }))
  const coin = ctxBase.replace(/^1000+/, '')
  const gateUrl = `https://api.gateio.ws/api/v4/futures/usdt`
  const [klines, lsrR, perpR, gateStats, gateMeta, netOi] = await Promise.all([
    klinesP,
    safeTimeout(dataApi.exchange.long_short_ratio(lsrParams), 10_000),
    ctx.perpRaw ? Promise.resolve(ctx.perpRaw) : getPerpRobust(perpParams, 8000),
    fetchJson(`${gateUrl}/contract_stats?contract=${coin}_USDT&interval=1h&limit=${FETCH_DAYS * 24}`),
    fetchJson(`${gateUrl}/contracts/${coin}_USDT`),
    safeTimeout(getVenueOi(ctxBase), 15_000).catch(() => null),
  ])
  const perp = one(perpR)
  // 主所（建模所）单所 OI：只用于 raw_to_oi 审计（成交量也是这一所的）
  const oi_model_usd = num(perp?.open_interest?.open_interest_usd)
  // 对外口径：全网单边 OI（各所 open_interest_usd 求和）；拿不到才退回主所
  const oi_usd = netOi?.n >= 2 ? netOi.oi_usd : oi_model_usd
  const oi_scope = netOi?.n >= 2 ? netOi.oi_venue : ctx.exchange
  const mark = num(perp?.funding?.mark_price) ?? klines[klines.length - 1]?.c ?? null
  // P1-11：股票永续杠杆上限 = min(20, 合约 maxLeverage)
  const maxLev = num(gateMeta?.leverage_max)
  const isStockPerp = equity || gateMeta?.contract_type === 'stocks'
  const levCap = isStockPerp ? Math.min(STOCK_LEV_CAP, maxLev > 0 ? maxLev : STOCK_LEV_CAP) : Infinity
  const PROF = PROFILES.map((P) => ({ ...P, lev: capProfile(P.lev, levCap) }))
  const LEV0 = capProfile(LEV, levCap)
  if (klines.length < 24 || !oi_model_usd || !oi_usd || !mark) {
    return {
      available: false, base, pair: ctx.pair, exchange: ctx.exchange, calls,
      reason: !oi_model_usd || !oi_usd ? '拿不到持仓量（OI），无法把燃料换算成美元' : 'K 线不足 24 根，无法建模',
    }
  }
  const n = klines.length
  const bookP = buildBook(ctxBase, mark, cli).catch(() => ({ available: false, calls: [], reason: '盘口拉取失败' }))

  // lsr = {timestamp: long_short_ratio}；对每根 K 线取 ≤ 该时刻的最近一条
  const lsrRows = (Array.isArray(lsrR?.data) ? lsrR.data : [])
    .map((r) => ({ t: num(r.timestamp), v: num(r.long_short_ratio) }))
    .filter((r) => r.t && r.v != null && r.v > 0)
    .sort((a, b) => a.t - b.t)
  let j = 0
  const lsrCovered = new Uint8Array(n)
  const lsrAt = klines.map((bar, i) => {
    while (j + 1 < lsrRows.length && lsrRows[j + 1].t <= bar.t) j++
    const r = lsrRows[j]
    if (!r) return 1
    if (r.t <= bar.t && bar.t - r.t <= 2 * H) lsrCovered[i] = 1
    return r.v // 早于多空比最早记录的 K 线，用最早一条代替
  })

  // 每根 K 线：建仓价（典型价）与多 / 空「新增持仓」（未乘杠杆权重，单位 = 币 / 股）
  //   新增持仓 = max(0, ΔOI) + κ × 成交量（见 newPositions.js），之后按平仓比例逐小时衰减
  const gateRel = relFromGateStats(gateStats)
  const npm = newPositionModel(klines, { oiNow: oi_model_usd / mark, relAt: gateRel.relAt })
  const logD = npm.logD
  const rawL = new Float64Array(n)
  const rawS = new Float64Array(n)
  const tp = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const b = klines[i]
    tp[i] = (b.h + b.l + b.c) / 3
    const ls = lsrAt[i] / (1 + lsrAt[i]) // 多头账户占比
    rawL[i] = npm.opens[i] * 2 * ls
    rawS[i] = npm.opens[i] * 2 * (1 - ls)
  }
  // 每个杠杆档：强平价 + "第一次被扫到"的 K 线序号（n = 至今未被扫）
  const minTbl = sparse(klines.map((b) => b.l), Math.min)
  const maxTbl = sparse(klines.map((b) => b.h), Math.max)
  const PT = ALL_LEVS.filter((lev) => lev <= levCap).map((lev) => {
    const lp = new Float64Array(n), sp = new Float64Array(n), sL = new Int32Array(n), sS = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      lp[i] = tp[i] * (1 - 1 / lev + MM) // 多头强平价
      sp[i] = tp[i] * (1 + 1 / lev - MM) // 空头强平价
      sL[i] = firstBelow(minTbl, n, i, lp[i])
      sS[i] = firstAbove(maxTbl, n, i, sp[i])
    }
    return { lev, lp, sp, sL, sS }
  })
  const startIdx = (W) => {
    const t0 = nowSec - W * 86400
    let i = 0
    while (i < n && klines[i].t < t0) i++
    return i
  }

  // ───────── 真实清算（对账 + 校准用） ─────────
  const chartR = await chartP
  calls.push(cli('market-liquidation-chart', chartParams))
  const idxOf = new Map(klines.map((b, i) => [b.t, i]))
  const exSet = new Set()
  const recRows = (Array.isArray(chartR?.data) ? chartR.data : [])
    .map((r) => {
      ;(r.contributing_exchanges ?? []).forEach((e) => exSet.add(e))
      return { t: num(r.timestamp), al: num(r.long_liquidation_usd) ?? 0, as: num(r.short_liquidation_usd) ?? 0 }
    })
    .filter((r) => r.t && idxOf.has(r.t))
    .map((r) => ({ ...r, k: idxOf.get(r.t) }))
    .sort((a, b) => a.t - b.t)
  const actualL = recRows.reduce((a, r) => a + r.al, 0)
  const actualS = recRows.reduce((a, r) => a + r.as, 0)

  // 某窗口下，每个杠杆档在对账小时的"存活燃料"与"该小时被扫燃料"
  //   存活：i ≤ k ≤ 被扫那根，且 k − i ≤ 窗口；被扫：恰好在 k 被扫，且建仓在窗口内
  const wCache = new Map()
  const wArrays = (W) => {
    if (wCache.has(W)) return wCache.get(W)
    const Wb = W * 24
    const out = PT.map((p) => {
      const o = {}
      for (const side of ['long', 'short']) {
        const s = side === 'long' ? p.sL : p.sS
        const raw = side === 'long' ? rawL : rawS
        const diff = new Float64Array(n + 1)
        const sw = new Float64Array(n)
        // 衰减：第 i 小时开的仓到 k 小时剩 raw_i × D_k / D_i → 先除以 D_i 累加，再乘 D_k
        for (let i = 0; i < n; i++) {
          const r = raw[i] * Math.exp(-logD[i])
          if (!r) continue
          const end = Math.min(s[i], i + Wb, n - 1)
          diff[i] += r
          diff[end + 1] -= r
          if (s[i] < n && s[i] - i <= Wb) sw[s[i]] += r
        }
        const alive = new Float64Array(n)
        let acc = 0
        for (let k = 0; k < n; k++) { acc += diff[k]; const dk = Math.exp(logD[k]); alive[k] = acc * dk; sw[k] *= dk }
        o[side] = { alive, sw }
      }
      return o
    })
    wCache.set(W, out)
    return out
  }
  // 模型在第 k 小时的预测清算 = 该小时被扫燃料（币 / 股，已是真实持仓量级）× 当时价格 × 全网 / 建模所 OI
  //   旧做法「OI × 被扫 / 存活」在存活燃料很少时会把 OI 整体放大成清算量，导致高估几十倍
  // 口径对齐：真实清算只来自建模所时按单所 OI，多所合计时按全网 OI
  const onlyModelEx = exSet.size === 1 && [...exSet][0].toLowerCase() === ctx.exchange
  const netScale = !onlyModelEx && oi_model_usd > 0 ? oi_usd / oi_model_usd : 1
  const modelSeries = (W, lev, side) => {
    const arr = wArrays(W)
    return recRows.map((r) => {
      let s = 0
      PT.forEach((p, li) => {
        const w = lev[p.lev] || 0
        if (w) s += w * arr[li][side].sw[r.k]
      })
      return s * klines[r.k].c * netScale
    })
  }
  const evalSide = (W, lev, side, u = 0) => {
    const ser = modelSeries(W, lev, side).map((x) => x * (1 - u))
    const model = ser.reduce((a, x) => a + x, 0)
    const actual = side === 'long' ? actualL : actualS
    const ratio = model > 0 ? actual / model : null
    return { model, actual, ratio, ser, valid: actual >= MIN_ACTUAL && model > 0 }
  }

  // ───────── 校准：网格搜索，让 实际 / 模型 最接近 1 ─────────
  // 窗口两侧共用；杠杆分布多空各自选。离原始参数越远加一点惩罚，避免过拟合
  // 惩罚：改杠杆形状代价大（会改变近场档位结构），调稀释比例代价小
  const pen = (pi, wi, ui = 0) => 0.15 * Math.abs(pi - BASE_PROFILE) + 0.05 * Math.abs(wi - BASE_WINDOW) + 0.01 * ui
  const lnErr = (r) => (r == null || !(r > 0) ? 9 : Math.abs(Math.log(r)))
  const grid = []
  let best = null
  const sidesValid = { long: actualL >= MIN_ACTUAL, short: actualS >= MIN_ACTUAL }
  if (recRows.length >= 24 && (sidesValid.long || sidesValid.short)) {
    WINDOWS.forEach((W, wi) => {
      if (W !== WINDOW_DAYS) return // 规范：窗口固定 1h × 30 天，校准只调杠杆分布
      const pick = {}
      for (const side of ['long', 'short']) {
        let b = null
        PROF.forEach((P, pi) => {
          const e0 = evalSide(W, P.lev, side)
          UNLEV.forEach((u, ui) => {
            const model = e0.model * (1 - u)
            const ratio = model > 0 ? e0.actual / model : null
            const score = lnErr(ratio) + pen(pi, wi, ui)
            grid.push({ window_days: W, side, profile: P.key, unlev: u, ratio, model_usd: model })
            if (!b || score < b.score) b = { pi, ui, score, ratio }
          })
        })
        pick[side] = b
      }
      const score = (sidesValid.long ? pick.long.score : 0) + (sidesValid.short ? pick.short.score : 0)
      if (!best || score < best.score) best = { W, wi, pl: pick.long.pi, ps: pick.short.pi, ul: sidesValid.long ? UNLEV[pick.long.ui] : 0, us: sidesValid.short ? UNLEV[pick.short.ui] : 0, score }
    })
  }
  const baseCfg = { W: WINDOW_DAYS, levL: LEV0, levS: LEV0, pl: BASE_PROFILE, ps: BASE_PROFILE, ul: 0, us: 0 }
  const calCfg = best ? { W: best.W, levL: PROF[best.pl].lev, levS: PROF[best.ps].lev, pl: best.pl, ps: best.ps, ul: best.ul, us: best.us } : null
  const cfg = calibOn && calCfg ? { ...calCfg } : { ...baseCfg }
  const calibrated = !!(calibOn && calCfg)

  // ───────── 用选定参数建阶梯 ─────────
  const s0 = startIdx(cfg.W)
  const nWin = n - s0
  const lastLD = logD[n - 1]
  const buildPts = (levL, levS) => {
    const longPts = []
    const shortPts = []
    let sweptLong = 0
    let sweptShort = 0
    for (const p of PT) {
      const wl = levL[p.lev] || 0
      const ws = levS[p.lev] || 0
      if (!wl && !ws) continue
      for (let i = s0; i < n; i++) {
        if (wl) {
          if (p.sL[i] >= n) longPts.push([p.lp[i], rawL[i] * wl * Math.exp(lastLD - logD[i]), p.lev]) // 至今未被扫 → 存活（已按平仓衰减）
          else sweptLong += rawL[i] * wl * Math.exp(logD[p.sL[i]] - logD[i]) // 被扫时的剩余量
        }
        if (ws) {
          if (p.sS[i] >= n) shortPts.push([p.sp[i], rawS[i] * ws * Math.exp(lastLD - logD[i]), p.lev])
          else sweptShort += rawS[i] * ws * Math.exp(logD[p.sS[i]] - logD[i])
        }
      }
    }
    return { longPts, shortPts, sweptLong, sweptShort }
  }

  // 单位 → 美元：两侧都按同一个全网 OI 归一（P1-8）
  const BUCKET = bucketQ && bucketQ > 0 ? bucketQ : niceStep(mark * 0.029)
  const NEAR = nearQ && nearQ > 0 ? nearQ : niceStep(mark * 0.0116)
  const oiSide = (side) => oi_usd * (1 - (side === 'long' ? cfg.ul : cfg.us))
  const toLadder = (pts, total, step, side, range) => {
    const oiS = oiSide(side)
    const m = new Map()
    for (const [p, f, lv] of pts) {
      if (range && Math.abs(p / mark - 1) > range) continue
      const k = Math.floor(p / step) * step
      const e = m.get(k) || { f: 0, lev: {} }
      e.f += f
      e.lev[lv] = (e.lev[lv] || 0) + f
      m.set(k, e)
    }
    return [...m.entries()]
      .map(([k, { f, lev }]) => {
        const mid = k + step / 2
        // 本档燃料按杠杆拆分（占比），输出契约里的 lev_mix
        const lev_mix = Object.fromEntries(Object.entries(lev).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([l, v]) => [`${l}x`, +(v / f).toFixed(3)]))
        return {
          lev_mix,
          low: +k.toPrecision(10),
          high: +(k + step).toPrecision(10),
          price: +mid.toPrecision(10),
          usd: total > 0 ? (f / total) * oiS : 0,
          share: total > 0 ? f / total : 0,
          dist_pct: (mid / mark - 1) * 100,
          side,
        }
      })
      .filter((x) => x.usd > 0)
      .sort((a, b) => b.price - a.price)
  }
  const sumF = (pts) => pts.reduce((a, p) => a + p[1], 0)

  let P = buildPts(cfg.levL, cfg.levS)
  // P1-10：校准后近场杠杆构成退化（单一杠杆按金额占比 > 90%）→ 该侧回退默认分布
  const degen = {
    long: degeneracy(toLadder(P.longPts, sumF(P.longPts), NEAR, 'long', NEAR_RANGE)),
    short: degeneracy(toLadder(P.shortPts, sumF(P.shortPts), NEAR, 'short', NEAR_RANGE)),
  }
  const fallback = { long: false, short: false }
  const wMax = (lev) => Math.max(0, ...Object.values(lev))
  if (wMax(cfg.levL) > DEGEN_SHARE) degen.long.degenerate = true
  if (wMax(cfg.levS) > DEGEN_SHARE) degen.short.degenerate = true
  if (calibrated && degen.long.degenerate && cfg.pl !== BASE_PROFILE) { cfg.levL = LEV0; cfg.pl = BASE_PROFILE; fallback.long = true }
  if (calibrated && degen.short.degenerate && cfg.ps !== BASE_PROFILE) { cfg.levS = LEV0; cfg.ps = BASE_PROFILE; fallback.short = true }
  if (fallback.long || fallback.short) {
    P = buildPts(cfg.levL, cfg.levS)
    if (fallback.long) degen.long = { ...degeneracy(toLadder(P.longPts, sumF(P.longPts), NEAR, 'long', NEAR_RANGE)), before: degen.long.share }
    if (fallback.short) degen.short = { ...degeneracy(toLadder(P.shortPts, sumF(P.shortPts), NEAR, 'short', NEAR_RANGE)), before: degen.short.share }
  }
  const { longPts, shortPts, sweptLong, sweptShort } = P
  const L_total = sumF(longPts)
  const S_total = sumF(shortPts)
  let long_ladder = toLadder(longPts, L_total, BUCKET, 'long')
  let short_ladder = toLadder(shortPts, S_total, BUCKET, 'short')
  let long_near = toLadder(longPts, L_total, NEAR, 'long', NEAR_RANGE)
  let short_near = toLadder(shortPts, S_total, NEAR, 'short', NEAR_RANGE)

  // 距现价 x% 内的累计燃料
  const within = (pts, total, pct, dir) =>
    total > 0 ? (pts.filter(([p]) => (dir < 0 ? p >= mark * (1 - pct) && p <= mark : p <= mark * (1 + pct) && p >= mark)).reduce((a, x) => a + x[1], 0) / total) * oiSide(dir < 0 ? 'long' : 'short') : 0
  const cum = {}
  for (const pct of [0.02, 0.05, 0.1]) {
    cum[`${pct * 100}%`] = { long: within(longPts, L_total, pct, -1), short: within(shortPts, S_total, pct, 1) }
  }
  // cum_at(P)：价格到 P 时本侧已清算比例。多头 = liq ≥ P 的占比（向下），空头 = liq ≤ P 的占比（向上）
  const cumCurve = (pts, total, dir) => {
    const sorted = pts.map((p) => [p[0], p[1]]).sort((a, b) => (dir < 0 ? b[0] - a[0] : a[0] - b[0]))
    const out = []
    let acc = 0
    let j = 0
    for (let st = 0; st <= 60; st++) {
      const pct = st * 0.5
      const P = mark * (1 + (dir * pct) / 100)
      while (j < sorted.length && (dir < 0 ? sorted[j][0] >= P : sorted[j][0] <= P)) { acc += sorted[j][1]; j++ }
      out.push({ pct: dir * pct, price: +P.toPrecision(8), share: total > 0 ? acc / total : 0, usd: total > 0 ? (acc / total) * oiSide(dir < 0 ? 'long' : 'short') : 0 })
    }
    return out
  }
  const cum_curve = { long: cumCurve(longPts, L_total, -1), short: cumCurve(shortPts, S_total, 1) }
  const rawWithin = (pts, pct) => pts.filter(([p]) => Math.abs(p / mark - 1) <= pct).reduce((a, x) => a + x[1], 0)
  const raw_fuel = {
    long: L_total,
    short: S_total,
    long_pm5: rawWithin(longPts, 0.05),
    short_pm5: rawWithin(shortPts, 0.05),
    unit: '币 / 股（换算前）',
  }

  // 最近的"显著档位"：≥ 本侧 ±20% 范围内最大档的 50%
  const nearestBig = (lad, side) => {
    if (!lad.length) return null
    const inRange = lad.filter((x) => Math.abs(x.dist_pct) <= 20)
    const peak = Math.max(...(inRange.length ? inRange : lad).map((x) => x.usd))
    const cands = lad.filter((x) => x.usd >= peak * 0.5 && (side === 'long' ? x.price <= mark : x.price >= mark))
    cands.sort((a, b) => Math.abs(a.dist_pct) - Math.abs(b.dist_pct))
    return cands[0] ?? null
  }
  const topN = (lad) => [...lad].sort((a, b) => b.usd - a.usd).slice(0, 3)
  // 坑：粗档（如 25 点）会把 800–825 全算在 800 → 近场 ±10% 内用细档（如 10 点）定位
  const refine = (hit, near) => {
    if (!hit) return null
    if (Math.abs(hit.dist_pct) > NEAR_RANGE * 100) return { ...hit, step: BUCKET }
    const sub = near.filter((x) => x.low >= hit.low - 1e-9 && x.high <= hit.high + 1e-9)
    if (!sub.length) return { ...hit, step: BUCKET }
    const best = sub.reduce((a, x) => (x.usd > a.usd ? x : a))
    return { ...best, step: NEAR, coarse: { low: hit.low, high: hit.high, usd: hit.usd, step: BUCKET } }
  }
  // ───────── 点位三所校验 + 盘口补充 ─────────
  const [verifier, book] = await Promise.all([
    buildVerifier({
      base: ctxBase,
      modelExchange: ctx.exchange,
      rawPromises: venueRawPs,
      cfg: { levL: cfg.levL, levS: cfg.levS, W: cfg.W, MM, OPEN_SHARE, HOLD_H, levCap },
      main: { long: longPts, short: shortPts, L: L_total, S: S_total, mark, oi_usd, pair: ctx.pair },
      cli,
    }).catch((e) => ({ verify: () => ({ confirmed_by: 0, of: 0, status: 'na', confirmed: false, venues: [] }), summary: { live: 0, error: String(e?.message || e), venues: [], bias: {} }, calls: [] })),
    bookP,
  ])
  calls.push(...(verifier.calls ?? []), ...(book.calls ?? []))
  const decorate = (x) => {
    const v = verifier.verify(x.side, x.low, x.high)
    const xv = { confirmed_by: v.confirmed_by, of: v.of, status: v.status, confirmed: v.confirmed, venues: v.venues, detail: v.detail }
    return { ...x, xv, book: book.available ? book.toLevel(x.side, x.low, x.high, x.usd) : null }
  }
  for (const arr of [long_near, short_near]) arr.forEach((x, i) => (arr[i] = decorate(x)))
  const nl = refine(nearestBig(long_ladder, 'long'), long_near)
  const ns = refine(nearestBig(short_ladder, 'short'), short_near)
  const nlD = nl && !nl.xv ? decorate(nl) : nl
  const nsD = ns && !ns.xv ? decorate(ns) : ns
  const lvTxt = (x, tag) => (x ? `${tag} ${+x.low.toPrecision(6)}–${+x.high.toPrecision(6)}：${x.xv.of < 2 ? '可用交易所不足 2 家，无法确认' : `${x.xv.confirmed_by}/${x.xv.of} 所确认`}` : null)
  const levelChecks = {
    status: [nlD, nsD].filter(Boolean).every((x) => x.xv.confirmed) ? 'pass' : [nlD, nsD].some((x) => x?.xv?.status === 'na') ? 'na' : 'warn',
    nearest_long: nlD?.xv ?? null,
    nearest_short: nsD?.xv ?? null,
    summary: [lvTxt(nlD, '下方最近显著档'), lvTxt(nsD, '上方最近显著档')].filter(Boolean).join('；'),
    ...verifier.summary,
  }

  // 结论（估算）：近距 ±5% / 中距 ±10% 哪边燃料更多
  const skewOf = (c) => (c.long + c.short > 0 ? (c.short - c.long) / (c.long + c.short) : 0)
  const skew = skewOf(cum['5%'])
  const skew10 = skewOf(cum['10%'])
  const say = (sk, tag) =>
    sk >= 0.2 ? `${tag}上方空头燃料更厚（${(sk * 100).toFixed(0)}%）→ 更容易被吸向上方扫空`
      : sk <= -0.2 ? `${tag}下方多头燃料更厚（${(-sk * 100).toFixed(0)}%）→ 更容易被吸向下方扫多`
        : `${tag}两侧燃料接近`
  const bias = `${say(skew, '±5% 内')}；${say(skew10, '±10% 内')}`

  // (1) 总量闭合：sum(side_usd) ≈ 可被强平的 OI = OI × (1 − u)，误差 < 3%；且 ≤ OI
  const sumUsd = (lad) => lad.reduce((a, x) => a + x.usd, 0)
  const closureSide = (lad, rawTotal, survivedRaw, side) => {
    const sum = sumUsd(lad)
    const target = oiSide(side)
    const err = target > 0 ? ((sum - target) / target) * 100 : null
    return {
      sum_usd: sum,
      target_usd: target,
      unlev: side === 'long' ? cfg.ul : cfg.us,
      err_pct: err,
      pass: err != null && Math.abs(err) < CLOSURE_TOL,
      buckets: lad.length,
      raw_usd: survivedRaw * mark,
      // raw_to_oi 用建模所自己的 OI 审计（新增持仓量也来自这一所）
      raw_to_oi: oi_model_usd > 0 ? (survivedRaw * mark) / oi_model_usd : null,
      raw_with_swept_to_oi: oi_model_usd > 0 ? (rawTotal * mark) / oi_model_usd : null,
      raw_basis: `${ctx.exchange} 单所 OI`,
    }
  }
  const cl = closureSide(long_ladder, L_total + sweptLong, L_total, 'long')
  const cs = closureSide(short_ladder, S_total + sweptShort, S_total, 'short')
  // 2.2 参数为什么这么取 —— 每条附上本标的的实时影响（显示实际使用的参数）
  const levDist = (lev) => Object.keys(lev).map(Number).sort((a, b) => b - a).map((l) => `${l}x ≈ ${((1 / l - MM) * 100).toFixed(1)}%`).join('，')
  const sameLev = cfg.pl === cfg.ps
  const totVol = klines.slice(s0).reduce((a, b) => a + (b.v || 0), 0)
  const pctLong = L_total + sweptLong > 0 ? sweptLong / (L_total + sweptLong) : null
  const pctShort = S_total + sweptShort > 0 ? sweptShort / (S_total + sweptShort) : null
  const calTag = calibrated ? '（按真实清算校准）' : ''
  const rationale = [
    {
      key: 'lev', param: `杠杆分布${calTag}`,
      value: sameLev ? levStr(cfg.levL) : `多：${levStr(cfg.levL)}；空：${levStr(cfg.levS)}`,
      reason: calibrated
        ? `原始设定 ${levStr(LEV)}（高波动小盘股零售结构）；对账发现实际清算与模型不在一个量级，改用 ${sameLev ? `「${PROF[cfg.pl].name}」` : `多「${PROF[cfg.pl].name}」/ 空「${PROF[cfg.ps].name}」`}`
        : '高波动小盘股的零售结构；20x–10x 为主',
      unlev: { long: cfg.ul, short: cfg.us },
      effect: `${cfg.ul || cfg.us ? `不会被强平的占比：多 ${(cfg.ul * 100).toFixed(0)}% / 空 ${(cfg.us * 100).toFixed(0)}%（阶梯只展示其余部分）；` : ''}加权平均约 ${sameLev ? `${levAvg(cfg.levL).toFixed(1)}x` : `多 ${levAvg(cfg.levL).toFixed(1)}x / 空 ${levAvg(cfg.levS).toFixed(1)}x`}；距建仓价的强平距离：${levDist({ ...cfg.levL, ...cfg.levS })}`,
    },
    {
      key: 'mm', param: '维持保证金', value: `${(MM * 100).toFixed(0)}%`,
      reason: '主流交易所 BTC / 山寨档位的中位',
      effect: `强平价 = 建仓价 ×(1 ∓ 1/杠杆 ± ${(MM * 100).toFixed(0)}%)，维持率越高，强平点离建仓价越近`,
    },
    {
      key: 'open', param: '新增持仓量', value: `ΔOI⁺ + κ × 成交量（κ = ${npm.kappa != null ? npm.kappa.toFixed(4) : '—'}）`,
      reason: `不再把成交量直接当开仓：每小时新开仓 = 持仓量增加部分 + 换手开仓（κ × 成交量，κ 按平均持仓 ${HOLD_H / 24} 天反推）；平仓按同样方式逐小时衰减已有仓位`,
      effect: `窗口内总成交 ${fmtQty(totVol)}；持仓量变化${npm.hasOiHist ? `来自 Gate 逐小时持仓（覆盖 ${(npm.coverage * 100).toFixed(0)}%）` : '拿不到逐小时记录，只用换手部分'}；存活原始燃料 / ${ctx.exchange} OI：多 ${cl.raw_to_oi != null ? cl.raw_to_oi.toFixed(2) : '—'}、空 ${cs.raw_to_oi != null ? cs.raw_to_oi.toFixed(2) : '—'}（目标 0.5–3，> ${RAW_TO_OI_MAX} 不发布）`,
    },
    {
      key: 'window', param: `窗口${calTag}`, value: `${cfg.W} 天滚动`,
      reason: calibrated && cfg.W !== WINDOW_DAYS ? `原始 ${WINDOW_DAYS} 天；对账后改为 ${cfg.W} 天（窗口越长，存活燃料越多，单小时被扫的占比越小）` : '更早的仓位多半已平；窗口太长会污染',
      effect: `本次用 ${nWin} 根 1h K 线（${new Date(klines[s0].t * 1000).toISOString().slice(0, 10)} → ${new Date(klines[n - 1].t * 1000).toISOString().slice(0, 10)}）`,
    },
    {
      key: 'swept', param: '被扫过滤', value: 'lp <= min(low[i:])；sp >= max(high[i:])',
      reason: '这是"剔除已被扫过的仓位"的关键，不做这步会严重高估',
      effect: pctLong != null && pctShort != null
        ? `本次剔除了 ${(pctLong * 100).toFixed(0)}% 的多头燃料、${(pctShort * 100).toFixed(0)}% 的空头燃料；不过滤的话多头会被高估 ${L_total > 0 ? ((L_total + sweptLong) / L_total).toFixed(1) : '—'} 倍、空头高估 ${S_total > 0 ? ((S_total + sweptShort) / S_total).toFixed(1) : '—'} 倍`
        : '—',
    },
  ]

  // ───────── 2.3 必须做的三项校验 ─────────
  const closure = {
    status: cl.pass && cs.pass ? 'pass' : 'fail',
    tolerance_pct: CLOSURE_TOL,
    oi_usd,
    long: cl,
    short: cs,
    note: '多空阶梯各自按同一个全网 OI 归一（再扣除不会被强平的占比）；分桶、剔除 0 档后仍需闭合',
  }

  // (2) 对账：模型"这一小时该被扫掉的燃料" vs market-liquidation-chart 的真实清算
  let recon
  let calibration = null
  if (!recRows.length) {
    recon = { status: 'na', reason: '真实清算数据暂时拿不到（上游限流或超时），下次刷新会重试', hours: 0 }
  } else {
    const reconSide = (side, lev, u) => {
      const e = evalSide(cfg.W, lev, side, u)
      const act = recRows.map((r) => (side === 'long' ? r.al : r.as))
      const corr = pearson(act, e.ser)
      const top = recRows.map((r, i) => ({ a: act[i], m: e.ser[i] })).filter((x) => x.a > 0).sort((a, b) => b.a - a.a).slice(0, 5)
      const hit = top.filter((x) => x.m > 0).length
      const ratio = e.model > 0 ? e.actual / e.model : null
      const sideName = side === 'long' ? '多头' : '空头'
      let status = 'pass'
      let advice = '实际与模型在同一量级，参数可沿用'
      if (e.actual < MIN_ACTUAL && e.model < MIN_ACTUAL) { status = 'na'; advice = '这段时间两边都几乎没有清算，无法对账' }
      else if (ratio == null || ratio > RECON_HI) { status = 'warn'; advice = `实际清算远大于模型（${ratio == null ? '模型为 0' : ratio.toFixed(1) + ' 倍'}）→ 调高杠杆权重（25x / 20x 加码），或缩小窗口` }
      else if (ratio < RECON_LO) { status = 'warn'; advice = `模型远大于实际（实际只有模型的 ${(ratio * 100).toFixed(0)}%）→ ${sideName}燃料被高估：调低高杠杆权重，或拉长窗口` }
      if (status === 'warn' && calibrated) advice += '；已是校准网格里最接近的一组'
      return { actual_usd: e.actual, model_usd: e.model, ratio, model_zero: e.model === 0 && e.actual > 0, corr, top_hit: hit, top_n: top.length, status, advice, ser: e.ser }
    }
    const rl = reconSide('long', cfg.levL, cfg.ul)
    const rs = reconSide('short', cfg.levS, cfg.us)
    const rows = recRows.map((r, i) => ({ t: r.t, low: klines[r.k].l, high: klines[r.k].h, actual_long: r.al, actual_short: r.as, model_long: rl.ser[i], model_short: rs.ser[i] }))
    delete rl.ser
    delete rs.ser
    const sts = [rl.status, rs.status]
    const events = [...rows]
      .filter((r) => r.actual_long + r.actual_short > 0 || r.model_long + r.model_short > 0)
      .sort((a, b) => Math.max(b.actual_long + b.actual_short, b.model_long + b.model_short) - Math.max(a.actual_long + a.actual_short, a.model_long + a.model_short))
      .slice(0, 8)
    recon = {
      status: sts.includes('warn') ? 'warn' : sts.every((x) => x === 'na') ? 'na' : 'pass',
      hours: rows.length,
      from: rows[0].t,
      to: rows[rows.length - 1].t,
      thresholds: { hi: RECON_HI, lo: RECON_LO },
      actual_scope: [...exSet],
      model_scope: `${ctx.exchange} 单所 OI × 该小时被扫燃料占比`,
      scope_note: exSet.size > 1 ? `真实清算是 ${[...exSet].join(' / ')} 合计，模型只按 ${ctx.exchange} 的 OI 计算，实际偏大一些属正常` : null,
      long: rl,
      short: rs,
      events,
    }

    // 校准前后对比
    const ev = (c) => {
      const l = evalSide(c.W, c.levL, 'long', c.ul)
      const s = evalSide(c.W, c.levS, 'short', c.us)
      return {
        window_days: c.W,
        profile_long: PROF[c.pl].key,
        profile_short: PROF[c.ps].key,
        name_long: PROF[c.pl].name,
        name_short: PROF[c.ps].name,
        lev_long: c.levL,
        lev_short: c.levS,
        unlev_long: c.ul,
        unlev_short: c.us,
        ratio_long: sidesValid.long ? l.ratio : null,
        ratio_short: sidesValid.short ? s.ratio : null,
      }
    }
    calibration = {
      available: !!calCfg,
      applied: calibrated,
      reason: calCfg ? null : '真实清算样本不足（< 24 小时或两侧都不到 $1K），无法校准，沿用原始参数',
      method: `网格搜索：${PROFILES.length} 种杠杆分布 × ${UNLEV.length} 档「不会被强平的占比」（窗口按规范固定 ${WINDOW_DAYS} 天），多空各选一组，让近 ${rows.length} 小时 实际 / 模型 最接近 1；离原始参数越远略加惩罚，避免过拟合`,
      before: ev(baseCfg),
      after: calCfg ? ev(calCfg) : null,
      profiles: PROF.map((p) => ({ key: p.key, name: p.name, lev: p.lev })),
      windows: [WINDOW_DAYS],
      grid,
    }
  }

  // (3) 跨所校验：低点 / 高点结论先用 Binance + OKX + Bybit 对齐
  const xv = await xvP
  calls.push(...(xv.calls ?? []))
  delete xv.calls
  const lowHigh = xv.consensus?.['30d']
  const xvText = xv.confirmed
    ? `三所已对齐：30 天低点 ${+lowHigh.low.toPrecision(6)}、高点 ${+lowHigh.high.toPrecision(6)}（Binance / OKX / Bybit 偏差都在 ${xv.tolerance_pct}% 内）`
    : `三所未完全对齐：${(xv.issues ?? []).slice(0, 2).join('；')}`
  const checks = {
    closure,
    reconcile: recon,
    cross_venue: { ...xv, summary: xvText },
    calibration,
    levels: levelChecks,
    all_pass: closure.status === 'pass' && recon.status !== 'warn' && xv.status === 'pass' && levelChecks.status === 'pass',
  }
  const b5 = verifier.summary?.bias?.['5%']
  const biasXv = b5 && b5.of >= 2 ? (b5.consistent ? `（三所方向一致 ${b5.agree}/${b5.of}）` : `（⚠ 三所方向不一致：${Object.entries(b5.per).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(' / ')}）`) : '（⚠ 可用交易所不足 2 家，偏向未经三所确认）'
  const biasOut = (xv.confirmed ? bias : `${bias}（⚠ 低点 / 高点未经三所确认，先核对）`) + biasXv
  const covN = lsrCovered.slice(s0).reduce((a, x) => a + x, 0)

  // ───────── P1-14 / P1-9：按对账与量级决定每侧置信度、是否发布 ─────────
  const recOf = (side) => (recon?.[side] && recon.status !== 'na' ? recon[side] : recon?.[side] ?? null)
  const sides = {
    long: sidePolicy('long', recOf('long'), cl.raw_to_oi),
    short: sidePolicy('short', recOf('short'), cs.raw_to_oi),
  }
  const confidence_reasons = [...sides.long.reasons, ...sides.short.reasons]
  if (fallback.long) confidence_reasons.push(`多头校准后近场单一杠杆占 ${(degen.long.before * 100).toFixed(0)}%（> 90%，退化），已回退默认杠杆分布`)
  if (fallback.short) confidence_reasons.push(`空头校准后近场单一杠杆占 ${(degen.short.before * 100).toFixed(0)}%（> 90%，退化），已回退默认杠杆分布`)
  const out = {
    long_ladder, short_ladder, long_near, short_near,
    top_long: topN(long_ladder), top_short: topN(short_ladder),
    nearest_long: nlD, nearest_short: nsD,
  }
  for (const side of ['long', 'short']) {
    if (sides[side].publish) continue
    out[`${side}_ladder`] = []
    out[`${side}_near`] = []
    out[`top_${side}`] = []
    out[`nearest_${side}`] = null
    for (const k of Object.keys(cum)) cum[k][side] = null
    cum_curve[side] = []
  }

  // 返回前断言：每侧阶梯合计 ≤ OI；近场合计 ≤ 全量；OI = 各所求和
  const A = createAsserts('liq-ladder')
  for (const side of ['long', 'short']) {
    const lad = out[`${side}_ladder`]
    const near = out[`${side}_near`]
    const sumL = lad.reduce((a, x) => a + x.usd, 0)
    A.sideLeOi(`${side}_ladder`, sumL, oi_usd * (1 + 1e-9))
    A.check(`${side}_near<=ladder`, near.reduce((a, x) => a + x.usd, 0) <= sumL + 1, { near: near.reduce((a, x) => a + x.usd, 0), ladder: sumL })
  }
  if (netOi?.n >= 2) A.oiEqVenues(oi_usd, netOi.venues)
  const asserts = A.result()

  return {
    available: true,
    estimate: true,
    is_estimate: true,
    calibrated,
    checks,
    rationale,
    label: '估算（模型推算，非交易所逐仓数据）',
    base,
    kind: xs ? 'xstock' : equity ? 'stock' : 'perp',
    pair: ctx.pair,
    exchange: ctx.exchange,
    mark,
    oi_usd,
    oi_scope,
    oi_venues: netOi?.venues ?? null,
    oi_model_usd,
    oi_model_venue: ctx.exchange,
    // 模型实际允许的最高杠杆档：股票永续 = min(20, 合约上限)；加密 = 模型档位最高值（ALL_LEVS）
    lev_cap: Number.isFinite(levCap) ? levCap : Math.max(...ALL_LEVS),
    lev_cap_source: Number.isFinite(levCap) ? `股票永续：min(${STOCK_LEV_CAP}x, 合约上限 ${maxLev > 0 ? maxLev + 'x' : '未知'})` : `加密永续：模型杠杆档 ${ALL_LEVS.join('/')}x 的最高档`,
    contract_max_leverage: maxLev,
    is_stock_perp: isStockPerp,
    new_positions: {
      method: 'opens = max(0, ΔOI) + κ·成交量；平仓按 max(0, −ΔOI) + κ·成交量 逐小时衰减',
      kappa: npm.kappa,
      hold_h: HOLD_H,
      oi_hist: npm.hasOiHist ? 'gate:contract_stats（相对变化）' : null,
      oi_hist_coverage: npm.coverage,
      gate_points: gateRel.points,
    },
    raw_to_oi: { long: cl.raw_to_oi, short: cs.raw_to_oi, basis: `${ctx.exchange} 单所 OI`, target: [0.5, 3], max: RAW_TO_OI_MAX },
    sides,
    confidence: sides.long.confidence === 'low' || sides.short.confidence === 'low' ? 'low' : sides.long.confidence === 'medium' || sides.short.confidence === 'medium' ? 'medium' : 'high',
    confidence_reasons,
    long_unavailable: sides.long.publish ? null : sides.long.reason,
    short_unavailable: sides.short.publish ? null : sides.short.reason,
    degeneracy: { long: degen.long, short: degen.short, fallback, threshold: DEGEN_SHARE },
    asserts,
    params: {
      window_days: cfg.W,
      lev: cfg.levL,
      lev_long: cfg.levL,
      lev_short: cfg.levS,
      profile_long: PROF[cfg.pl].name,
      profile_short: PROF[cfg.ps].name,
      original: { window_days: WINDOW_DAYS, lev: LEV0 },
      degenerate_fallback: fallback.long || fallback.short ? fallback : null,
      unlev_long: cfg.ul,
      unlev_short: cfg.us,
      mm: MM,
      open_share: OPEN_SHARE,
      bucket: BUCKET,
      near_bucket: NEAR,
      near_range_pct: NEAR_RANGE * 100,
      oi_assumption: 'OI 视为单边名义（全网各所求和）；每侧阶梯合计 = OI × (1 − 不会被强平的占比) ≤ OI',
    },
    coverage: {
      bars: nWin,
      from: klines[s0].t,
      to: klines[n - 1].t,
      lsr_points: lsrRows.length,
      lsr_coverage_pct: nWin ? (covN / nWin) * 100 : 0,
      lsr_from: lsrRows[0]?.t ?? null,
      survived_long_pct: L_total + sweptLong > 0 ? (L_total / (L_total + sweptLong)) * 100 : null,
      survived_short_pct: S_total + sweptShort > 0 ? (S_total / (S_total + sweptShort)) * 100 : null,
    },
    ...out,
    cum,
    cum_curve,
    raw_fuel,
    book: book.available ? { venues: book.venues, cover_down_pct: book.cover_down_pct, cover_up_pct: book.cover_up_pct, bid_usd: book.bid_usd, ask_usd: book.ask_usd } : { available: false, reason: book.reason ?? null },
    skew_5pct: skew,
    skew_10pct: skew10,
    bias: biasOut,
    calls,
    generated_at: Date.now(),
  }
}

module.exports = { getLiqLadder, LEV, MM, OPEN_SHARE, PROFILES, WINDOWS, capProfile, degeneracy, sidePolicy, DEGEN_SHARE }
