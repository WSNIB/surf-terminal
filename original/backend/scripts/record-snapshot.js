#!/usr/bin/env node
// 录制器：每次发布前跑一遍 → tests/fixtures/
//   site-<TS>.json  = 网站接口原样输出（被测对象，只用来做回归 / 不变量检查，绝不当期望值）
//   truth-<TS>.json = 同一时刻交易所原始值（surf CLI，外部基准）
// 用法：node scripts/record-snapshot.js [SYMBOL]      BASE=https://<站点>/api 可指定线上地址
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const sym = (process.argv[2] || 'SNDK').toUpperCase()
const BASE = process.env.BASE || 'http://localhost:3001/api'
const TS = new Date().toISOString().slice(0, 16).replace(/:/g, '')
const dir = path.join(__dirname, '..', 'tests', 'fixtures')

const get = async (ep) => {
  const r = await fetch(`${BASE}/${ep}`, { signal: AbortSignal.timeout(150000) })
  return r.json()
}
const surf = (args) => {
  try {
    return JSON.parse(execFileSync('surf', [...args, '--json'], { encoding: 'utf8', timeout: 60000 }))
  } catch {
    return null
  }
}

;(async () => {
  const eps = {
    contract: `contract?symbol=${sym}&levels=10`,
    longshort: `longshort?symbol=${sym}`,
    liq_map: `liq-map?symbol=${sym}`,
    positioning: `positioning?symbol=${sym}&liq_window=24h`,
  }
  const site = { captured_at: new Date().toISOString(), base: BASE, symbol: sym }
  const truthP = (async () => {
    const by = {}
    let mark = null
    for (const ex of ['binance', 'okx', 'bybit', 'htx']) {
      const d = surf(['exchange-perp', '--pair', `${sym}/USDT`, '--exchange', ex])?.data
      const usd = Number(d?.open_interest?.open_interest_usd)
      if (usd > 0) by[ex] = usd
      if (ex === 'binance') mark = Number(d?.funding?.mark_price) || null
    }
    const eq = surf(['equity-meta', '--symbol', sym])?.data?.[0]
    return {
      captured_at: new Date().toISOString(),
      symbol: sym,
      source: 'surf CLI exchange-perp / equity-meta（交易所原始值）',
      spot: { price: eq?.price ?? null, price_ts: eq?.price_timestamp ?? null },
      perp: { mark },
      oi_usd_by_venue: by,
      oi_usd_total_one_side: Object.values(by).reduce((a, b) => a + b, 0) || null,
    }
  })()
  await Promise.all(Object.entries(eps).map(async ([k, ep]) => (site[k] = await get(ep).catch((e) => ({ error: String(e) })))))
  if (site.contract?.contract) site.contract = site.contract.contract
  const truth = await truthP
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `site-${sym}-${TS}.json`), JSON.stringify(site, null, 1))
  fs.writeFileSync(path.join(dir, `truth-${sym}-${TS}.json`), JSON.stringify(truth, null, 1))
  console.log(`已录制 site-${sym}-${TS}.json / truth-${sym}-${TS}.json`)
})()
