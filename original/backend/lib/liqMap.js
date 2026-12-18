// 多/空清算带地图（未触发的潜在强平位置）
//
// 方法（与 CoinGlass 类清算地图同思路，全部基于真实数据推演）：
//   1. 取 Gate 永续每小时 OI（持仓币数）与 1h K 线（最高/最低/收盘），滚动 30 天（更早的仓位大多已平）。
//   2. 每根 K 线 OI 增加 → 视为新开仓，开仓价 = 该小时典型价 (H+L+C)/3，
//      多空两边各新增同等名义仓位，按杠杆分布拆成 25x 10% / 20x 30% / 10x 35% / 5x 20% / 3x 5%；
//      杠杆上限按合约动态取：股票永续 = min(20, 合约 maxLeverage)，加密 = min(25, 合约 maxLeverage)
//      （P1-11：股票永续不再出现 50x/100x 的近场假墙），超出上限的权重按比例分给其余档。
//      Gate contract_stats 的 open_interest 是「多 + 空」双边张数，这里除以 2 成单边。
//      逐仓强平价：多 = 开仓价 × (1 − 1/杠杆 + 维持保证金率)，空 = 开仓价 × (1 + 1/杠杆 − 维持保证金率)。
//   3. 价格扫过强平价（多：K 线最低 ≤ 强平价；空：K 线最高 ≥ 强平价）→ 该部分移除并计入「已扫」。
//   4. OI 减少且无法被强平解释的部分 → 视为主动平仓：按「平掉的 OI 占比」对两侧同比例移除
//      （修正：以前两侧各减同样的美元额，小的一侧会被减空，导致多空归一系数差 7 倍）。
//   5. 多空各自按同一个全网 OI 归一：scale_side = oi_usd / raw_side_total（P1-8），meta 给出 raw_to_oi 供审计。
//      全网 OI = 各所 exchange-perp 的 open_interest_usd 逐家求和（单边口径，见 oiVenues.js）。
//   7. 输出（P0-3 / P1-12 / P1-13）：每档 usd = 今日扫前金额，remaining_usd = usd × (1 − swept_frac)；
//      total_usd = Σ rows.usd，remaining_usd = Σ rows.remaining_usd；只输出 |dist_pct| ≤ 10% 的档。
//   6. 今日已扫：价格只扫过某档一部分时，按档内价格比例折算（今日高点落在 1010–1020 的 1013 → 该档 30% 已扫）。
// 杠杆分布与维持保证金率是模型假设，会在返回值里写明。

const https = require('https')
const { getFuturesBoard, getFuturesRow } = require('./marketFlow')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')
const { getPerpRobust } = require('./perpSafe')
const fs = require('fs')
const path = require('path')

const { getVenueOi } = require('./oiVenues')
const { isStock } = require('./stocks')
const { isXStock } = require('./xstocks')
const { createAsserts } = require('./asserts')
const { checkLiqMap, mergeInvariants } = require('./invariants')

// 默认杠杆分布（与清算阶梯同一组）
const DEFAULT_LEV = { 25: 0.1, 20: 0.3, 10: 0.35, 5: 0.2, 3: 0.05 }
const STOCK_LEV_CAP = 20
const CRYPTO_LEV_CAP = 25
const RANGE_PCT = 10 // ±10% 输出边界

/** 按合约上限裁剪杠杆分布：超过上限的档删掉，权重按比例分给其余档（纯函数） */
function capLeverage(dist, cap) {
  const kept = Object.entries(dist).filter(([l]) => Number(l) <= cap)
  const tot = kept.reduce((a, [, w]) => a + w, 0)
  if (!kept.length || !(tot > 0)) return [{ lev: Math.max(1, Math.floor(cap)), w: 1 }]
  return kept.map(([l, w]) => ({ lev: Number(l), w: w / tot })).sort((a, b) => a.lev - b.lev)
}
/** 杠杆上限：股票永续 min(20, maxLev)，加密 min(25, maxLev) */
function leverageCap(isStockPerp, maxLev) {
  const hard = isStockPerp ? STOCK_LEV_CAP : CRYPTO_LEV_CAP
  return maxLev > 0 ? Math.min(hard, maxLev) : hard
}
const HIGH_LEV = 50 // ≥ 这个杠杆的仓位 24h 后视为已平
const HIGH_LEV_TTL = 24 * 3600
const HOURS = 30 * 24 // 滚动 30 天
const TTL_MS = 5 * 60_000
const cache = new Map()
// 最近一次成功的全市场 OI（逐所求和），落盘保存，偶发取数失败时 24h 内沿用，口径不跳变
// 注意：不能写在 backend/ 目录内——文件变动会触发后端热重启，打断正在进行的请求
const LEGACY_SCALE_FILE = path.join(__dirname, '..', 'data', 'liq-scale.json')
const SCALE_FILE = path.join(require('os').tmpdir(), 'surf-liq-scale.json')
const lastScale = new Map() // sym -> { at, oi, venues }
for (const f of [LEGACY_SCALE_FILE, SCALE_FILE]) {
  try {
    for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) {
      if (!(v?.oi > 0)) continue // 旧版文件存的是放大倍数（错误口径），直接丢弃
      if (!lastScale.has(k) || (v?.at ?? 0) > (lastScale.get(k)?.at ?? 0)) lastScale.set(k, v)
    }
  } catch {}
}
function saveScale() {
  try {
    fs.writeFileSync(SCALE_FILE, JSON.stringify(Object.fromEntries(lastScale)))
  } catch {}
}

function getJson(url, timeoutMs = 9000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, timeout: timeoutMs }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(buf))
        } catch (e) {
          reject(new Error(`bad json ${res.statusCode}`))
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// 取一个「好看」的价格步长（1/2/2.5/5 × 10^k），约为现价的 target 比例
function niceStep(price, target = 0.015) {
  const raw = price * target
  const p = Math.pow(10, Math.floor(Math.log10(raw)))
  const cands = [1, 2, 2.5, 5, 10].map((m) => m * p)
  return cands.reduce((best, c) => (Math.abs(c - raw) < Math.abs(best - raw) ? c : best), cands[0])
}

/** 平仓比例：无法被强平解释的 OI 减少 ÷ 当时 OI（同口径），夹在 [0, 1]（纯函数） */
function closeFraction(unexplainedUsd, oiUsd) {
  if (!(unexplainedUsd > 0) || !(oiUsd > 0)) return 0
  return Math.min(1, unexplainedUsd / oiUsd)
}

/**
 * 单档输出（纯函数）。
 *   left = 仍在账上的金额，sweptBook = 今日已被扫掉的金额
 *   今日极值 ext 落在档内 → 按档内价格比例折算 swept_frac（假设档内均匀分布）
 *   否则 swept_frac = 已扫 / (已扫 + 剩余)
 *   恒有 remaining_usd = usd × (1 − swept_frac)
 */
function bandRow({ left, sweptBook, low, high, ext, side }) {
  const usd = left + sweptBook
  let frac = 0
  if (ext != null && ext > low && ext < high) frac = side === 'short' ? (ext - low) / (high - low) : (high - ext) / (high - low)
  else frac = usd > 0 ? sweptBook / usd : 0
  frac = Math.max(0, Math.min(1, frac))
  return { low, high, usd, swept_frac: +frac.toFixed(6), remaining_usd: usd * (1 - +frac.toFixed(6)) }
}

// 北京时间当日 0 点（秒）
function bjDayStart(nowSec) {
  const off = 8 * 3600
  return Math.floor((nowSec + off) / 86400) * 86400 - off
}

async function buildMap(symbol) {
  const sym = symbol.toUpperCase()
  const contract = `${sym}_USDT`
  const nowSec = Math.floor(Date.now() / 1000)
  const from = nowSec - HOURS * 3600
  const base = 'https://api.gateio.ws/api/v4/futures/usdt'

  const [meta, stats, candles, board] = await Promise.all([
    getJson(`${base}/contracts/${contract}`).catch(() => null),
    getJson(`${base}/contract_stats?contract=${contract}&interval=1h&limit=${HOURS}`).catch(() => null),
    getJson(`${base}/candlesticks?contract=${contract}&interval=1h&from=${from}&to=${nowSec}`).catch(() => null),
    getFuturesBoard().catch(() => null),
  ])

  if (!meta || meta.label || !Array.isArray(stats) || !Array.isArray(candles) || candles.length < 48) {
    return {
      symbol: sym,
      available: false,
      reason: `${sym} 没有可用的 Gate 永续小时级持仓历史，暂时无法推算清算带。`,
    }
  }

  const mmr = num(meta.maintenance_rate) ?? 0.005
  // P1-11：按合约动态设置杠杆网格
  const isStockPerp = meta.contract_type === 'stocks' || isStock(sym) || isXStock(sym)
  const maxLev = num(meta.leverage_max)
  const levCap = leverageCap(isStockPerp, maxLev)
  const LEVERAGES = capLeverage(DEFAULT_LEV, levCap)
  // 每小时 OI（币数，单边），按时间索引。Gate contract_stats.open_interest_usd 是双边 → ÷2
  const oiAt = new Map()
  for (const s of stats) {
    const usd = num(s.open_interest_usd)
    const mk = num(s.mark_price)
    if (usd > 0 && mk > 0) oiAt.set(Number(s.time), usd / mk / 2)
  }
  const bars = candles
    .map((c) => ({ t: Number(c.t), o: num(c.o), h: num(c.h), l: num(c.l), c: num(c.c) }))
    .filter((b) => b.h > 0 && b.l > 0 && b.c > 0)
    .sort((a, b) => a.t - b.t)

  const lastPrice = bars[bars.length - 1].c
  const fine = lastPrice * 0.001 // 内部精细桶
  // key: `${side}|${lev}|${fineIdx}` -> { side, lev, liq, usd }
  const book = new Map()
  const sweptToday = { long: new Map(), short: new Map() } // fineIdx -> usd
  const dayStart = bjDayStart(nowSec)
  let sideTotal = { long: 0, short: 0 }
  let firstT = null

  const removeFrac = (side, frac) => {
    if (!(frac > 0)) return
    const f = Math.min(1, frac)
    for (const [k, p] of book) {
      if (p.side !== side) continue
      const cut = p.usd * f
      p.usd -= cut
      sideTotal[side] -= cut
      if (p.usd < 1) book.delete(k)
    }
  }

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    // 先扫：该小时价格扫过的强平价全部移除
    let sweptL = 0
    let sweptS = 0
    for (const [k, p] of book) {
      if (p.side === 'long' && b.l <= p.liq) {
        sweptL += p.usd
        if (b.t >= dayStart) {
          const idx = Math.floor(p.liq / fine)
          sweptToday.long.set(idx, (sweptToday.long.get(idx) ?? 0) + p.usd)
        }
        sideTotal.long -= p.usd
        book.delete(k)
      } else if (p.side === 'short' && b.h >= p.liq) {
        sweptS += p.usd
        if (b.t >= dayStart) {
          const idx = Math.floor(p.liq / fine)
          sweptToday.short.set(idx, (sweptToday.short.get(idx) ?? 0) + p.usd)
        }
        sideTotal.short -= p.usd
        book.delete(k)
      }
    }

    // 高杠杆仓位 24h 到期：视为已主动平仓
    for (const [k, p] of book) {
      if (p.lev >= HIGH_LEV && b.t - p.t >= HIGH_LEV_TTL) {
        sideTotal[p.side] -= p.usd
        book.delete(k)
      }
    }

    // OI 变化：K 线 [t, t+1h) 的结束快照 vs 开始快照
    const oi0 = oiAt.get(b.t)
    const oi1 = oiAt.get(b.t + 3600)
    if (oi0 == null || oi1 == null) continue
    if (firstT == null) firstT = b.t
    const typical = (b.h + b.l + b.c) / 3
    const dUsd = (oi1 - oi0) * typical
    if (dUsd > 0) {
      for (const { lev, w } of LEVERAGES) {
        const amt = dUsd * w
        const lLiq = typical * (1 - 1 / lev + mmr)
        const sLiq = typical * (1 + 1 / lev - mmr)
        for (const [side, liq] of [
          ['long', lLiq],
          ['short', sLiq],
        ]) {
          // 新开仓若当小时已被扫过就不入账（开仓后立刻强平的部分忽略）
          if ((side === 'long' && b.c <= liq) || (side === 'short' && b.c >= liq)) continue
          const idx = Math.floor(liq / fine)
          // 高杠杆按开仓小时单独记账，便于 24h 后到期移除
          const k = lev >= HIGH_LEV ? `${side}|${lev}|${idx}|${b.t}` : `${side}|${lev}|${idx}`
          const p = book.get(k) ?? { side, lev, liq, usd: 0, t: b.t }
          // 加权平均强平价
          p.liq = (p.liq * p.usd + liq * amt) / (p.usd + amt)
          p.usd += amt
          book.set(k, p)
          sideTotal[side] += amt
        }
      }
    } else if (dUsd < 0) {
      // 强平本身会让 OI 下降；剩余部分视为主动平仓。
      // 平掉的是 OI 的一个比例 f，多空两侧同比例减（不是各减同样的美元额，否则小的一侧会被减空）
      const unexplained = -dUsd - Math.max(sweptL, sweptS)
      const f = closeFraction(unexplained, oi0 * typical)
      if (f > 0) {
        removeFrac('long', f)
        removeFrac('short', f)
      }
    }
  }

  // ---- 全网 OI（各所 open_interest_usd 求和，单边）→ 多空各自按同一个 OI 归一 ----
  const markNow = num(meta.mark_price) ?? lastPrice
  const gateOiUsd = (num(meta.position_size) ?? 0) * (num(meta.quanto_multiplier) ?? 0) * markNow
  const mkt = await safeTimeout(getVenueOi(sym, { mark: markNow }), 15000).catch(() => null)
  let marketOi = mkt && mkt.n >= 2 ? mkt.oi_usd : null
  let oiVenues = mkt?.venues ?? []
  let oiVenue = mkt?.oi_venue ?? null
  let oiSource = 'live'
  const prev = lastScale.get(sym)
  if (marketOi) {
    lastScale.set(sym, { at: Date.now(), oi: marketOi, venues: oiVenues, oi_venue: oiVenue })
    saveScale()
  } else if (prev?.oi > 0 && Date.now() - prev.at < 24 * 3600_000) {
    marketOi = prev.oi
    oiVenues = prev.venues ?? []
    oiVenue = prev.oi_venue ?? null
    oiSource = 'recent'
  } else if (gateOiUsd > 0) {
    marketOi = gateOiUsd
    oiVenues = [{ venue: 'gate', name: 'Gate', usd: gateOiUsd, included: true, method: 'position_size×quanto×mark' }]
    oiVenue = 'gate'
    oiSource = 'gate_only'
  } else oiSource = 'none'
  // 模型里存活仓位合计 → 归一到 OI：多头名义 = 空头名义 = OI
  const rawTotal = { long: 0, short: 0 }
  for (const p of book.values()) rawTotal[p.side] += p.usd
  // P1-8：scale_side = oi_usd / raw_side_total，两侧用同一个 oi_usd
  const sideScale = {
    long: marketOi && rawTotal.long > 0 ? marketOi / rawTotal.long : 1,
    short: marketOi && rawTotal.short > 0 ? marketOi / rawTotal.short : 1,
  }
  // 审计：模型（Gate 单所口径）存活仓位 / Gate 自己的单边 OI，理想 ≈ 1
  const rawToOi = {
    long: gateOiUsd > 0 ? rawTotal.long / gateOiUsd : null,
    short: gateOiUsd > 0 ? rawTotal.short / gateOiUsd : null,
    basis: 'Gate 模型存活仓位 ÷ Gate 单边 OI（position_size × quanto × mark）',
  }

  const price = num(meta.mark_price) ?? lastPrice
  const today = bars.filter((b) => b.t >= dayStart)
  const dayLow = today.length ? Math.min(...today.map((b) => b.l)) : null
  const dayHigh = today.length ? Math.max(...today.map((b) => b.h)) : null

  const step = niceStep(price)
  const MAX_ROWS = 14

  const makeSide = (side) => {
    const scale = sideScale[side]
    const positions = [...book.values()].filter((p) => p.side === side)
    const bookTotal = positions.reduce((s, p) => s + p.usd, 0) * scale // = oi_usd（归一后）
    const bandMap = new Map() // bandIdx -> {usd, byLev}
    for (const p of positions) {
      const bi = Math.floor(p.liq / step)
      const b = bandMap.get(bi) ?? { usd: 0, byLev: {} }
      b.usd += p.usd * scale
      b.byLev[p.lev] = (b.byLev[p.lev] ?? 0) + p.usd * scale
      bandMap.set(bi, b)
    }
    const sweptMap = new Map()
    for (const [fi, usd] of sweptToday[side]) {
      const bi = Math.floor((fi * fine + fine / 2) / step)
      sweptMap.set(bi, (sweptMap.get(bi) ?? 0) + usd * scale)
    }

    // 从现价向外逐带列出（含今日已被扫过的带），只到 ±RANGE_PCT
    const curBi = Math.floor(price / step)
    const raw = []
    const dir = side === 'long' ? -1 : 1
    for (let k = 0; raw.length < MAX_ROWS && k < 200; k++) {
      const bi = curBi + dir * k
      const low = bi * step
      const high = low + step
      if (side === 'long' ? low > price * (1 + 0.001) : high < price * (1 - 0.001)) continue
      const near = side === 'long' ? Math.min(high, price) : Math.max(low, price)
      const dist_pct = ((near - price) / price) * 100
      if (Math.abs(dist_pct) > RANGE_PCT) break // P1-13
      const b = bandMap.get(bi)
      const left = b?.usd ?? 0 // 仍在账上的
      const sweptBook = sweptMap.get(bi) ?? 0 // 今日已被扫掉的
      const ext = side === 'short' ? dayHigh : dayLow
      const extIn = ext != null && ext > low && ext < high
      const r = bandRow({ left, sweptBook, low, high, ext: extIn ? ext : null, side })
      if (r.usd < (marketOi ?? bookTotal) * 0.0005) continue
      raw.push({ ...r, dist_pct, b })
    }
    const remainingTotal = raw.reduce((s, r) => s + r.remaining_usd, 0)
    let cum = 0
    const rows = raw.map(({ b, ...r }) => {
      cum += r.remaining_usd
      const comp = b
        ? Object.entries(b.byLev)
            .map(([lev, v]) => ({ lev: Number(lev), pct: (v / b.usd) * 100 }))
            .filter((x) => x.pct >= 5)
            .sort((a, z) => z.pct - a.pct)
            .slice(0, 3)
        : []
      return {
        ...r,
        // 占比与累计都按 remaining_usd（P1-12）
        share_pct: remainingTotal > 0 ? (r.remaining_usd / remainingTotal) * 100 : 0,
        cum_pct: remainingTotal > 0 ? (cum / remainingTotal) * 100 : 0,
        cum_oi_pct: marketOi > 0 ? (cum / marketOi) * 100 : null,
        composition: comp,
        swept_today_usd: r.usd - r.remaining_usd,
        swept: r.swept_frac > 0,
        cleared: r.swept_frac >= 0.999,
      }
    })
    const top = [...rows].filter((r) => r.remaining_usd > 0).sort((a, z) => z.remaining_usd - a.remaining_usd).slice(0, 3)
    for (const r of rows) r.major = top.includes(r)
    const biggest = top[0] ?? null
    const total = rows.reduce((s, r) => s + r.usd, 0)
    return {
      total_usd: total, // P0-3：= Σ rows.usd（今日扫前）
      remaining_usd: remainingTotal, // 表头合计用这个
      rows_usd: total, // 兼容旧字段
      book_usd: bookTotal, // 全部存活仓位（不限 ±10%），归一后 = oi_usd
      range_pct: RANGE_PCT,
      scale,
      raw_usd: rawTotal[side],
      raw_to_oi: rawToOi[side],
      rows,
      biggest,
    }
  }

  const long = makeSide('long')
  const short = makeSide('short')
  // 返回前断言：sum(long) <= oi；sum(short) <= oi；total = Σrows；remaining = usd×(1−frac)
  const A = createAsserts(`liq-map ${sym}`)
  A.sideLeOi('long', long.total_usd, marketOi)
  A.sideLeOi('short', short.total_usd, marketOi)
  A.totalEqRows('long', long.total_usd, long.rows)
  A.totalEqRows('short', short.total_usd, short.rows)
  A.totalEqRows('long.remaining', long.remaining_usd, long.rows, 'remaining_usd')
  A.totalEqRows('short.remaining', short.remaining_usd, short.rows, 'remaining_usd')
  A.remaining('long', long.rows)
  A.remaining('short', short.rows)
  if (oiSource === 'live') A.oiEqVenues(marketOi, oiVenues)
  A.check('rows<=range', [...long.rows, ...short.rows].every((r) => Math.abs(r.dist_pct) <= RANGE_PCT + 1e-9), '有档位超出 ±10%')
  const asserts = A.result()
  const closure = {
    oi_usd: marketOi,
    long_total_usd: long.total_usd,
    short_total_usd: short.total_usd,
    long_ok: marketOi ? long.total_usd <= marketOi : null,
    short_ok: marketOi ? short.total_usd <= marketOi : null,
    symmetric: marketOi ? Math.abs(long.book_usd - short.book_usd) <= marketOi * 0.001 : null,
  }
  closure.ok = closure.long_ok !== false && closure.short_ok !== false && closure.symmetric !== false
  return {
    symbol: sym,
    available: true,
    is_estimate: true, // 规范：模型推算的点位输出必须带 is_estimate
    timestamp: Date.now(),
    price,
    price_source: 'perp:gate',
    day_low: dayLow,
    day_high: dayHigh,
    day_range_source: 'perp:gate',
    day_range_label: '永续（Gate）当日高低，北京时间 0 点起',
    step,
    range_pct: RANGE_PCT,
    oi_usd: marketOi,
    oi_venue: oiVenue,
    long,
    short,
    model: {
      source: 'Gate 永续 1h 持仓 + 1h K 线',
      window_days: 30,
      high_lev_ttl_h: HIGH_LEV_TTL / 3600,
      hours: bars.length,
      from_ts: firstT,
      leverages: LEVERAGES.map((l) => ({ lev: l.lev, weight_pct: l.w * 100 })),
      leverage_cap: levCap,
      contract_max_leverage: maxLev,
      is_stock_perp: isStockPerp,
      raw_to_oi: rawToOi,
      mmr_pct: mmr * 100,
      gate_oi_usd: gateOiUsd,
      market_oi_usd: marketOi,
      oi_venues: oiVenues,
      oi_source: oiSource,
      // 多空各自归一的系数（模型存活仓位 → 全市场 OI），仅供排查
      scale_long: sideScale.long,
      scale_short: sideScale.short,
      scaled: oiSource === 'live' || oiSource === 'recent',
      scale_source: oiSource,
    },
    closure,
    asserts,
  }
}

async function getLiqMap(symbol) {
  const key = String(symbol || '').toUpperCase()
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  const value = await buildMap(key)
  if (value?.available) value.asserts = mergeInvariants(value.asserts, checkLiqMap(value), `liq-map ${key}`)
  // 未能放大到全网口径时只短暂缓存，尽快重试
  const at = value.available && value.model?.oi_source !== 'live' ? Date.now() - TTL_MS + 30_000 : Date.now()
  cache.set(key, { at, value })
  return value
}

module.exports = { getLiqMap, capLeverage, leverageCap, closeFraction, bandRow, DEFAULT_LEV, RANGE_PCT }
