// 单元测试：清算热力图各项已确认错误的修复（node --test）
const test = require('node:test')
const assert = require('node:assert/strict')
const { sumVenues } = require('../lib/oiVenues')
const { createAsserts } = require('../lib/asserts')
const { basisSplit } = require('../lib/basis')
const { capLeverage, leverageCap, bandRow, closeFraction, RANGE_PCT } = require('../lib/liqMap')
const { newPositionModel, survival, MAX_DECAY } = require('../lib/newPositions')
const { capProfile, degeneracy, sidePolicy } = require('../lib/liqLadder')
const { levelHit, HIT_OI } = require('../lib/levelVerify')

const close = (a, b, tol) => Math.abs(a - b) <= tol

test('P0-1 oi_usd = Σ 各所 open_interest_usd（排除无 USD 口径的所）', () => {
  const r = sumVenues([
    { venue: 'binance', usd: 200, included: true },
    { venue: 'okx', usd: 100, included: true },
    { venue: 'gate', usd: null, included: false },
    { venue: 'htx', usd: 0, included: true },
  ])
  assert.equal(r.oi_usd, 300)
  assert.equal(r.oi_venue, 'binance+okx')
  assert.equal(sumVenues([]).oi_usd, null)
})

test('P0-2 / P0-3 / P0-5 运行时断言能抓到错误', () => {
  const a = createAsserts('t')
  a.sideLeOi('long', 50, 100)
  a.sideLeOi('short', 150, 100) // 违规
  a.totalEqRows('long', 30, [{ usd: 10 }, { usd: 20 }])
  a.totalEqRows('short', 31, [{ usd: 10 }, { usd: 20 }]) // 违规
  a.sameVenue('oi', 'okx', 'OKX')
  a.sameVenue('oi2', 'binance+okx', 'okx') // 违规：混所
  a.remaining('rows', [{ usd: 100, swept_frac: 0.25, remaining_usd: 75 }])
  const r = a.result()
  assert.equal(r.ok, false)
  assert.equal(r.failures.length, 3)
  assert.equal(r.passed, 4)
})

test('P0-4 基差拆分：vs 收盘 / vs 盘后 / anchor', () => {
  const post = basisSplit({ mark: 988.98, last: 977.69, close: 977.69, ext: { last: 979.9 }, session: 'post' })
  assert.ok(close(post.basis_vs_close_pct, 1.155, 0.01))
  assert.ok(close(post.basis_vs_ext_pct, (988.98 / 979.9 - 1) * 100, 0.001))
  assert.equal(post.basis_anchor, 'ext')
  assert.equal(post.basis_session, 'post')
  assert.equal(post.basis_label, 'vs 盘后价')
  assert.equal(post.basis_pct, post.basis_vs_ext_pct)
  const reg = basisSplit({ mark: 101, last: 100, close: 99, session: 'regular' })
  assert.equal(reg.basis_anchor, 'last')
  assert.equal(reg.basis_session, 'regular')
  assert.equal(reg.basis_label, 'vs 现价')
  assert.ok(close(reg.basis_pct, 1, 1e-9))
  const closed = basisSplit({ mark: 1, last: 1, close: 1, session: 'closed' })
  assert.equal(closed.basis_session, 'post')
  assert.equal(closed.basis_anchor, 'close') // 拿不到盘后价 → 退回收盘
  assert.equal(basisSplit({ mark: 1, last: 1, session: 'pre', ext: { last: 1 } }).basis_label, 'vs 盘前价')
  assert.equal(basisSplit({ mark: 1, last: 1 }).basis_anchor, 'last') // 加密
})

test('P0-6 验证阈值 = max(side_max×0.25, oi×0.005)', () => {
  const mark = 100
  // 最大档 1000，目标档 300 ≥ 250 → 命中
  const pts = [[95.5, 300], [90.5, 1000]]
  const h = levelHit(pts, 1300, 'long', 95, 96, mark, 1e6)
  assert.equal(h.hit, true)
  // total 很大 → OI×0.5% 阈值主导：300 < 100000×0.005=500 → 不命中
  const h2 = levelHit(pts, 100000, 'long', 95, 96, mark, 1e6)
  assert.equal(h2.hit, false)
  assert.ok(close(h2.threshold_rel, (100000 * HIT_OI) / 1000, 1e-3))
})

test('P0-7 density = Σlong / Σshort，分母为 0 → null', () => {
  const density = (L, S) => {
    const l = L.reduce((a, r) => a + r.usd, 0)
    const s = S.reduce((a, r) => a + r.usd, 0)
    return s > 0 ? l / s : null
  }
  assert.equal(density([{ usd: 6 }], [{ usd: 30 }]), 0.2)
  assert.equal(density([{ usd: 6 }], []), null)
})

test('P1-9 新增持仓模型：存量量级 ≈ OI，衰减受上限约束', () => {
  const bars = Array.from({ length: 240 }, (_, i) => ({ t: i * 3600, v: 1000 }))
  const m = newPositionModel(bars, { oiNow: 50000, holdH: 120 })
  assert.ok(close(m.kappa, 50000 / (1000 * 120), 1e-9))
  // 存量 = Σ opens_i × 存活到末尾
  let alive = 0
  for (let i = 0; i < bars.length; i++) alive += m.opens[i] * survival(m.logD, i, bars.length - 1)
  const rawToOi = alive / 50000
  assert.ok(rawToOi >= 0.5 && rawToOi <= 3, `raw_to_oi=${rawToOi}`)
  for (let k = 1; k < bars.length; k++) assert.ok(m.logD[k - 1] - m.logD[k] <= -Math.log(1 - MAX_DECAY) + 1e-12)
})

test('P1-10 退化检测：近场单一杠杆占比 > 0.9', () => {
  const d = degeneracy([
    { usd: 90, lev_mix: { 20: 1 } },
    { usd: 10, lev_mix: { 20: 0.5, 10: 0.5 } },
  ])
  assert.equal(d.degenerate, true)
  assert.equal(d.top_lev, '20')
  const ok = degeneracy([{ usd: 100, lev_mix: { 20: 0.6, 10: 0.4 } }])
  assert.equal(ok.degenerate, false)
  assert.equal(degeneracy([]).share, null)
})

test('P1-11 股票永续杠杆上限 = min(20, 合约最大杠杆)', () => {
  assert.equal(leverageCap(true, 50), 20)
  assert.equal(leverageCap(true, 10), 10)
  assert.equal(leverageCap(true, 0), 20)
  const capped = capLeverage({ 5: 0.2, 10: 0.3, 25: 0.3, 50: 0.2 }, 20)
  assert.deepEqual(capped.map((x) => x.lev), [5, 10])
  assert.ok(close(capped.reduce((a, x) => a + x.w, 0), 1, 1e-9))
  const p = capProfile({ 10: 0.5, 50: 0.5 }, 20)
  assert.deepEqual(Object.keys(p), ['10'])
})

test('P1-12 remaining = usd × (1 − swept_frac)', () => {
  const r1 = bandRow({ left: 4.2e6, sweptBook: 1.8e6, low: 990, high: 1000, ext: 996.4, side: 'short' })
  assert.ok(close(r1.swept_frac, 0.64, 1e-6))
  assert.ok(close(r1.remaining_usd, r1.usd * (1 - r1.swept_frac), 1e-6))
  const r2 = bandRow({ left: 75, sweptBook: 25, low: 1, high: 2, ext: null, side: 'long' })
  assert.equal(r2.swept_frac, 0.25)
  assert.equal(r2.remaining_usd, 75)
  assert.equal(closeFraction(50, 100), 0.5)
  assert.equal(closeFraction(500, 100), 1)
})

test('P1-13 行范围 ±10%', () => assert.equal(RANGE_PCT, 10))

test('P1-14 对账策略与理由格式', () => {
  const p = sidePolicy('long', { status: 'ok', ratio: 1 / 3.63, actual_usd: 47.3e6, model_usd: 171.7e6, corr: 0.8 }, 1.2)
  assert.equal(p.confidence, 'low')
  assert.equal(p.publish, true)
  assert.ok(p.reasons.includes('多头模型/实际 = 3.63（实际 47.3M，模型 171.7M），高估 3.6 倍'), p.reasons.join('|'))
  const off = sidePolicy('short', { status: 'ok', ratio: 0.1, actual_usd: 1e6, model_usd: 10e6, corr: 0.9 }, 1)
  assert.equal(off.publish, false)
  assert.match(off.reason, /不发布/)
  const lowCorr = sidePolicy('short', { status: 'ok', ratio: 1, actual_usd: 1e6, model_usd: 1e6, corr: 0.3 }, 1)
  assert.equal(lowCorr.confidence, 'low')
  assert.equal(lowCorr.publish, true)
  const big = sidePolicy('long', { status: 'ok', ratio: 1, actual_usd: 1e6, model_usd: 1e6, corr: 0.9 }, 6)
  assert.equal(big.publish, false)
  const good = sidePolicy('long', { status: 'ok', ratio: 0.85, actual_usd: 1e6, model_usd: 1.18e6, corr: 0.93 }, 1.18)
  assert.equal(good.confidence, 'high')
})

test('深度检测回归：低价币价格精度 ≥ 6 位有效数字（ATOM 1.16 曾只剩 3 位，基差无法复算）', () => {
  const { rPx } = require('../lib/contract')
  assert.equal(rPx(1.162345), 1.16234)
  assert.equal(rPx(0.0548453), 0.0548453)
  assert.equal(rPx(68507.0326), 68507.03)
  assert.equal(rPx(null), null)
})

test('深度检测回归：无行情时信号不给方向/胜率/点位（不存在的代码曾给出"做多 · 胜率 48%"）', () => {
  const { guardNoData } = require('../routes/signal')
  const body = { data_available: false, score: 12, direction: 'long', win_rate: 0.4794, confidence: 27,
    profiles: { balanced: { key: 'balanced', action: 'open_long', passes: true, entry: 1, stop_loss: 0.9, win_rate: 0.48 } },
    directions: { composite: { dir: 'long' }, execution: { dir: 'long', text: '开多' } } }
  const g = guardNoData(body)
  assert.equal(g.direction, 'neutral'); assert.equal(g.score, 0); assert.equal(g.win_rate, null)
  assert.equal(g.profiles.balanced.action, 'wait'); assert.equal(g.profiles.balanced.entry, null); assert.equal(g.profiles.balanced.stop_loss, null)
  assert.equal(g.directions.execution.dir, null)
  const ok = { data_available: true, direction: 'long', score: 40 }
  assert.equal(guardNoData(ok), ok)
})

test('深度检测回归：美股永续识别容差 ≥ 10%（SNDK 盘后永续溢价 6% 曾被判成 24/7 加密资产）', () => {
  const { EQUITY_MATCH_TOL } = require('../lib/dataLayers')
  assert.ok(EQUITY_MATCH_TOL >= 0.1 && EQUITY_MATCH_TOL <= 0.2)
  assert.ok(Math.abs(84.03 / 79.24 - 1) < EQUITY_MATCH_TOL)
})
