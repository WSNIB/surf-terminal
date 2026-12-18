// 在线不变量测试（需后端运行）：LIVE=1 node --test tests/*.test.js
//   BASE=https://<站点>/api 可直接测线上部署
const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')
const I = require('../lib/invariants')

const BASE = process.env.BASE ?? 'http://localhost:3001/api'
const SYM = process.env.SYMBOL ?? 'SNDK'
const get = async (p) => (await fetch(`${BASE}/${p}`, { signal: AbortSignal.timeout(150000) })).json()
const surf = (args) => {
  try {
    return JSON.parse(execFileSync('surf', [...args, '--json'], { encoding: 'utf8', timeout: 60000 }))
  } catch {
    return null
  }
}

test(`${SYM} 线上接口：9 条不变量 + 跨接口 + 交易所原始值`, { skip: !process.env.LIVE }, async () => {
  const [c0, ls, map, pos] = await Promise.all([
    get(`contract?symbol=${SYM}&levels=10`),
    get(`longshort?symbol=${SYM}`),
    get(`liq-map?symbol=${SYM}`),
    get(`positioning?symbol=${SYM}&liq_window=24h`),
  ])
  const c = c0.contract ?? c0
  const errs = {
    contract: I.checkContract(c),
    liq_map: I.checkLiqMap(map),
    longshort: I.checkLongShort(ls),
    positioning: I.checkPositioning(pos),
    cross: I.checkCross({ contract: c, longshort: ls, liqMap: map, positioning: pos }),
  }
  // 交易所原始值（同一时刻，surf CLI）
  const by = {}
  for (const ex of ['binance', 'okx', 'bybit', 'htx']) {
    const usd = Number(surf(['exchange-perp', '--pair', `${SYM}/USDT`, '--exchange', ex])?.data?.open_interest?.open_interest_usd)
    if (usd > 0) by[ex] = usd
  }
  if (Object.keys(by).length) errs.truth = I.checkAgainstTruth(c, { oi_usd_by_venue: by })
  errs.ladder_non_empty = [
    ...(c.ladder?.long?.length > 0 ? [] : [`ladder.long 为空——先查三所校验的阈值死锁；根因：${c.positioning?.density_reason_detail ?? c.ladder?.long_unavailable ?? '未给出'}`]),
    ...(c.ladder?.short?.length > 0 ? [] : [`ladder.short 为空；根因：${c.positioning?.density_reason_detail ?? c.ladder?.short_unavailable ?? '未给出'}`]),
  ]
  const bad = Object.entries(errs).filter(([, v]) => v.length)
  assert.equal(bad.length, 0, bad.map(([k, v]) => `${k}: ${v.join(' | ')}`).join('\n'))
})
