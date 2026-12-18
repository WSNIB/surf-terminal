// 不变量测试（不需要网络）：只断言"关系"，不断言"数值"
//   ① 回归样本 site-buggy-*：旧版线上错误输出 → 每条不变量都必须报红
//   ② 外部基准 truth-*：交易所原始值 → 用我们的计算函数复算
//   ③ 录制样本 site-<SYM>-<TS> + 同一时刻 truth-<SYM>-<TS>：网站输出必须满足全部不变量，且与交易所原始值一致
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const I = require('../lib/invariants')
const { sumVenues } = require('../lib/oiVenues')
const { basisSplit } = require('../lib/basis')

const FX = path.join(__dirname, 'fixtures')
const load = (f) => JSON.parse(fs.readFileSync(path.join(FX, f), 'utf8'))
const has = (vs, tag) => vs.some((v) => v.startsWith(tag))

test('① 回归：旧版错误输出必须被全部 9 条不变量抓到（先红）', () => {
  const b = load('site-buggy-2026-11-11T2148.json')
  const c = I.checkContract(b.contract)
  const m = I.checkLiqMap(b.liq_map)
  const x = I.checkCross({ contract: b.contract, longshort: b.longshort })
  const all = [...c, ...m, ...x]
  assert.ok(has(m, '#1 long') && has(m, '#1 short'), '#1 Σ档 ≤ OI 未报红')
  assert.ok(has(m, '#2 long') && has(m, '#2 short'), '#2 表头 = 行之和 未报红')
  assert.ok(has(c, '#3'), '#3 oi_delta 跨所 未报红')
  assert.ok(has(c, '#4'), '#4 基差复算 未报红')
  assert.ok(has(c, '#6'), '#6 多头 0 燃料却有 density 未报红')
  assert.ok(has(m, '#8'), '#8 超出 ±10% 未报红')
  assert.ok(has(x, '#9'), '#9 全网 OI 双计 未报红')
  // #5 / #7：审计只给了合计，没有逐档 / 逐行明细 → 用最小反例单独验证
  const both = { lo: 95, hi: 96, usd: 6e6 }
  const up = { lo: 104, hi: 105, usd: 30e6 }
  assert.ok(has(I.checkContract({ perp: { oi_usd: 1e9, mark: 100 }, positioning: { density: 2.93, long_fuel_pm10_usd: 6e6, short_fuel_pm10_usd: 30e6 }, ladder: { long: [both], short: [up] }, meta: {} }), '#5'), '#5 density 复算 未报红')
  assert.ok(has(I.checkLiqMap({ oi_usd: 1e9, long: { total_usd: 100, rows: [{ usd: 100, swept_frac: 0.5, remaining_usd: 100, dist_pct: -1 }] } }), '#7'), '#7 remaining 未报红')
  assert.ok(all.length >= 9)
})

test('② 外部基准 21:48 UTC：交易所原始值复算', () => {
  const t = load('truth-2026-11-11T2148.json')
  const venues = Object.entries(t.oi_usd_by_venue).map(([venue, usd]) => ({ venue, usd, included: true }))
  const { oi_usd, oi_venue } = sumVenues(venues)
  assert.ok(Math.abs(oi_usd / t.oi_usd_total_one_side - 1) < 0.001, `Σ各所 ${oi_usd} vs 单边合计 ${t.oi_usd_total_one_side}`)
  assert.equal(oi_venue, 'binance+okx+bybit+htx')
  const b = basisSplit({ mark: t.perp.mark, close: t.spot.close, session: 'post' })
  assert.ok(Math.abs(b.basis_vs_close_pct - 1.155) < 0.01, `basis_vs_close ${b.basis_vs_close_pct}`)
  // 旧版输出对照交易所原始值：OI 只算了 Binance（275.6M）、longshort 双计（895.7M ≈ 2.2×）
  const bug = load('site-buggy-2026-11-11T2148.json')
  assert.ok(I.checkAgainstTruth(bug.contract, t).length > 0, '旧版 contract OI 应与交易所原始值不符')
  assert.ok(bug.longshort.perp_positions.oi_usd / t.oi_usd_total_one_side > 2, '旧版 longshort 应 > 2× 单边合计')
})

const recorded = fs
  .readdirSync(FX)
  .filter((f) => /^site-[A-Z0-9]+-\d{4}-\d\d-\d\dT\d{4}\.json$/.test(f))
  .sort()
for (const f of recorded) {
  test(`③ 录制样本 ${f}：满足全部不变量，且与同一时刻交易所原始值一致`, () => {
    const s = load(f)
    const errs = [
      ...I.checkContract(s.contract),
      ...I.checkLiqMap(s.liq_map),
      ...I.checkLongShort(s.longshort),
      ...I.checkPositioning(s.positioning),
      ...I.checkCross({ contract: s.contract, longshort: s.longshort, liqMap: s.liq_map, positioning: s.positioning }),
    ]
    assert.deepEqual(errs, [])
    assert.ok(s.contract.ladder.long.length > 0, `ladder.long 为空：${s.contract.positioning?.density_reason_detail}`)
    assert.ok(s.contract.ladder.short.length > 0, `ladder.short 为空：${s.contract.positioning?.density_reason_detail}`)
    const tf = f.replace(/^site-/, 'truth-')
    if (fs.existsSync(path.join(FX, tf))) {
      const t = load(tf)
      assert.deepEqual(I.checkAgainstTruth(s.contract, { ...t, spot: {} }), [])
    }
  })
}

test('#5/#6 区分真假零：一侧为空时 density=null 也不算通过，必须报红并给根因', () => {
  const base = { perp: { oi_usd: 1e9, mark: 100, basis_anchor: 'last', basis_pct: 0 }, spot: { last: 100, close: 100 }, meta: { spot_session: 'regular' } }
  const ok = I.checkContract({ ...base, positioning: { density: 0.2, long_fuel_pm10_usd: 6e6, short_fuel_pm10_usd: 30e6 }, ladder: { long: [{ lo: 95, hi: 96, usd: 6e6 }], short: [{ lo: 104, hi: 105, usd: 30e6 }] } })
  assert.deepEqual(ok, [])
  // "空 = null"写法：density null、有 reason —— 仍然失败，并带出根因
  const empty = I.checkContract({ ...base, positioning: { density: null, density_reason: 'long_unavailable', density_reason_detail: '近场有档但选档后为空（先查三所校验阈值死锁）', long_fuel_pm10_usd: 0, short_fuel_pm10_usd: 30e6 }, ladder: { long: [], short: [{ lo: 104, hi: 105, usd: 30e6 }] } })
  assert.equal(empty.length, 1)
  assert.match(empty[0], /long ladder 为空——先查三所校验的阈值死锁.*根因：近场有档但选档后为空/)
  // density 为 null 却不给 reason → 多报一条
  const noReason = I.checkContract({ ...base, positioning: { density: null, long_fuel_pm10_usd: 0, short_fuel_pm10_usd: 30e6 }, ladder: { long: [], short: [{ lo: 104, hi: 105, usd: 30e6 }] } })
  assert.ok(noReason.some((v) => v.includes('必须给出 density_reason')))
  // 空却给了 density（旧版 2.93）
  const fake = I.checkContract({ ...base, positioning: { density: 2.93, long_fuel_pm10_usd: 0, short_fuel_pm10_usd: 30e6 }, ladder: { long: [], short: [{ lo: 104, hi: 105, usd: 30e6 }] } })
  assert.ok(fake.some((v) => v.includes('应为 null')))
})

test('#4 锚点由 spot_session 反推，实现自填的 basis_anchor 骗不过', () => {
  const c = (anchor, basis, sess, ext) => ({
    perp: { oi_usd: 1e9, mark: 988.98, basis_anchor: anchor, basis_pct: basis },
    spot: { last: 977.69, close: 977.69 },
    meta: { spot_session: sess, ext_hours: ext ? { last: ext } : null },
    positioning: { density: 1, long_fuel_pm10_usd: 1, short_fuel_pm10_usd: 1 },
    ladder: { long: [{ lo: 980, hi: 981, usd: 1 }], short: [{ lo: 990, hi: 991, usd: 1 }] },
  })
  const vsExt = +((988.98 / 979.9 - 1) * 100).toFixed(2)
  const vsClose = +((988.98 / 977.69 - 1) * 100).toFixed(2)
  assert.deepEqual(I.checkContract(c('ext', vsExt, 'post', 979.9)), [])
  // 盘后有盘后价，实现却自称锚 close 且按 close 算 → 自洽但错，必须报红
  assert.ok(I.checkContract(c('close', vsClose, 'post', 979.9)).some((v) => v.startsWith('#4')))
  // 旧版返回 "none"
  assert.ok(I.checkContract(c('none', 0.2, 'regular')).some((v) => v.includes('应 ∈ {last, ext, close}')))
  // 盘后但没有盘后价 → 退回 close 才对
  assert.deepEqual(I.checkContract(c('close', vsClose, 'post', null)), [])
})

test('BTC 审计：杠杆上限由实现给出——加密 50x 档合法，缺 lev_cap 或股票 20x 上限时 25x 档报红', () => {
  const band = (lo, hi, mix) => ({ lo, hi, usd: 1e8, lev_mix: mix })
  const c = (cap) => ({
    perp: { oi_usd: 1e10, mark: 68000, basis_anchor: 'last', basis_pct: 0 },
    spot: { last: 68000 },
    meta: { spot_session: null, lev_cap: cap },
    positioning: { density: 1, long_fuel_pm10_usd: 2e8, short_fuel_pm10_usd: 2e8 },
    ladder: { long: [band(67000, 68000, { '10x': 0.76 })], short: [band(70000, 71000, { '25x': 0.56 })] },
  })
  assert.deepEqual(I.checkContract(c(50)), [])
  // 旧版：校验侧默认 20x → BTC 被误报（这里显式给 20 模拟股票上限，25x 档必须报红）
  assert.ok(I.checkContract(c(20)).some((v) => v.includes('杠杆 25x 超过上限 20x')))
  // 实现不给 lev_cap → 不允许校验侧偷偷默认，必须报红
  assert.ok(I.checkContract(c(undefined)).some((v) => v.includes('meta.lev_cap 缺失')))
})

test('BTC 审计：24h 清算带实际跨 6.32 天必须报红；全市场合计 < 单所必须报红', () => {
  const now = 1794612314
  const p = (oldest, total) => ({
    timestamp: now * 1000,
    liq_levels: { available: true, window_hours: 24, window: { newest_ts: now - 60, oldest_ts: oldest } },
    liquidation: { total_24h: { total }, venues: [{ exchange: 'Binance', total_usd: 265634783 }] },
  })
  // 旧输出：oldest_ts 1794065703（≈ 6.32 天前），合计用的是全市场 755.5M
  const bad = I.checkPositioning(p(1794065703, 755526160))
  assert.ok(bad.some((v) => v.includes('liq_levels 标称 24h') && v.includes('6.3')))
  assert.deepEqual(I.checkPositioning(p(now - 23 * 3600, 755526160)), [])
  // 把 Binance 单所 264M 当成"合计"却又列出更大的单所 → 报红
  const p2 = p(now - 3600, 200e6)
  assert.ok(I.checkPositioning(p2).some((v) => v.includes('合计口径错')))
})

test('限流假零：逐笔爆仓有所取数失败时必须报红并给根因，全部成功时不误报', () => {
  const { checkPositioning } = require('../lib/invariants')
  const now = 1794612314
  const base = { timestamp: now * 1000, liq_levels: { available: false, window_hours: 24, window: null, count: 0, venues_failed: ['Binance', 'OKX', 'Gate', 'Bitget', 'Aster', 'Lighter'] } }
  const bad = checkPositioning(base)
  assert.ok(bad.some((f) => f.includes('6 所取数失败') && f.includes('假零')), bad.join('\n'))
  const good = checkPositioning({ ...base, liq_levels: { ...base.liq_levels, available: true, count: 778, window: { oldest_ts: now - 23 * 3600, newest_ts: now }, venues_failed: [] } })
  assert.deepEqual(good, [])
})

test('#5 取整容差：10 档各自取整导致合计比 fuel 多 $2 不应误报；多出 $1 万必须报红', () => {
  const mk = (extra) => ({
    meta: { lev_cap: 50 },
    perp: { oi_usd: 5e9 },
    positioning: { long_fuel_pm10_usd: 48662700, short_fuel_pm10_usd: 63601166 },
    ladder: {
      long: Array.from({ length: 10 }, (_, i) => ({ price: 100 - i, usd: i === 0 ? 4866272 + extra : 4866270 })),
      short: Array.from({ length: 10 }, (_, i) => ({ price: 101 + i, usd: i === 0 ? 6360118 : 6360116 })),
    },
  })
  const tag = (vs) => vs.filter((v) => v.startsWith('#5 ladder'))
  assert.deepEqual(tag(I.checkContract(mk(0))), [])
  assert.equal(tag(I.checkContract(mk(10000))).length, 1)
})
