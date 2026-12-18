// Deep sweep: hit every route for several symbols, collect status / latency / asserts / bad values / freshness.
const BASE = process.env.BASE || 'http://localhost:3001/api'
const GAP = Number(process.env.GAP || 400)
const SYMS = (process.env.SYMS || 'BTC,ETH,SOL,DOGE,SNDK,NVDA').split(',')
const ONLY = process.env.ONLY // 'global' | 'edge' | 'sym'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const perSym = (s) => [
  `contract?symbol=${s}&levels=3`,
  `contract?symbol=${s}&levels=10`,
  `data-layers?symbol=${s}`,
  `derived?symbol=${s}`,
  `liq-ladder?symbol=${s}`,
  `liq-map?symbol=${s}`,
  `longshort?symbol=${s}`,
  `playbook?symbol=${s}`,
  `positioning?symbol=${s}&liq_window=24h&risk_pct=1`,
  `positioning?symbol=${s}&liq_window=7d`,
  `signal?symbol=${s}`,
  `primary-market?symbol=${s}`,
  `holdings?symbol=${s}&kind=crypto`,
  `stock-oi?symbol=${s}`,
  `equity-layers?symbol=${s}&kind=stock`,
  `tv-quote?symbol=${s}`,
  `tv-chart?symbol=${s}&timeframe=1h&range=300`,
  `depth?pair=${s}/USDT&limit=20`,
]
const globalRoutes = [
  'search?q=btc', 'search?q=sndk', 'tv-search?q=nvda&type=stock', 'tv-status', 'tv-private', 'decibel-markets',
  'data-layers/equity-batch?symbols=SNDK,NVDA',
]
const edge = [
  'contract?symbol=', 'contract?symbol=ZZZQX&levels=3', 'signal?symbol=ZZZQX', 'positioning?symbol=ZZZQX&liq_window=24h',
  'liq-map?symbol=ZZZQX', 'derived?symbol=ZZZQX', 'longshort?symbol=ZZZQX', 'contract?symbol=btc&levels=abc',
  'positioning?symbol=BTC&liq_window=bogus', 'signal?symbol=%3Cscript%3E', 'search?q=',
]

function scan(obj, path = '', out = { bad: [], asserts: [], ts: [] }, depth = 0) {
  if (depth > 12 || obj == null) return out
  if (typeof obj === 'string') {
    if (/^(NaN|undefined|Infinity|-Infinity|\[object Object\])$/.test(obj) || (/\bNaN\b|\bundefined\b|\[object Object\]/.test(obj) && obj.length < 300)) out.bad.push(`${path}="${obj.slice(0, 100)}"`)
    return out
  }
  if (Array.isArray(obj)) { obj.slice(0, 60).forEach((v, i) => scan(v, `${path}[${i}]`, out, depth + 1)); return out }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const p = path ? `${path}.${k}` : k
      if (k === 'asserts' && v && typeof v === 'object' && v.ok === false) out.asserts.push(`${p}: ${(v.failures || v.violations || []).join(' | ').slice(0, 400)}`)
      if (/^(timestamp|updated_at|as_of|data_updated_at|fetched_at)$/.test(k) && typeof v === 'number') out.ts.push([p, v])
      scan(v, p, out, depth + 1)
    }
  }
  return out
}

async function hit(route) {
  const t0 = Date.now()
  let status = 0, text = '', err = null
  try {
    const r = await fetch(`${BASE}/${route}`, { signal: AbortSignal.timeout(60_000) })
    status = r.status
    text = await r.text()
  } catch (e) { err = String(e?.message || e) }
  const ms = Date.now() - t0
  let json = null
  try { json = JSON.parse(text) } catch {}
  const s = json ? scan(json) : { bad: [], asserts: [], ts: [] }
  const now = Date.now()
  const stale = s.ts
    .map(([p, v]) => [p, v < 1e12 ? v * 1000 : v])
    .filter(([p, v]) => !/oldest|cutoff|first|start|bars|candles|history|series|points|events|recent/.test(p) && (now - v > 6 * 3600_000 || v - now > 120_000))
    .slice(0, 3)
    .map(([p, v]) => `${p}=${((now - v) / 3600_000).toFixed(1)}h`)
  return {
    route, status, ms, bytes: text.length, err,
    json: !!json,
    error_field: json && (json.error || json.reason) ? String(json.error || json.reason).slice(0, 160) : null,
    available: json?.available ?? json?.contract?.available ?? null,
    asserts: s.asserts, bad: s.bad.slice(0, 5), stale,
  }
}

;(async () => {
  const all = []
  const list = ONLY === 'global' ? globalRoutes : ONLY === 'edge' ? edge : ONLY === 'sym' ? SYMS.flatMap(perSym) : [...globalRoutes, ...edge, ...SYMS.flatMap(perSym)]
  for (const r of list) {
    const x = await hit(r)
    all.push(x)
    const flag = x.status !== 200 || x.err || x.asserts.length || x.bad.length || !x.json ? '✗' : x.ms > 15000 ? '⏱' : '✓'
    console.log(`${flag} ${String(x.status).padEnd(3)} ${String(x.ms).padStart(6)}ms ${String(x.bytes).padStart(8)}B ${x.route}${x.error_field ? '  ‹' + x.error_field + '›' : ''}`)
    for (const a of x.asserts) console.log(`      assert ✗ ${a}`)
    for (const b of x.bad) console.log(`      bad ${b}`)
    if (x.stale.length) console.log(`      stale ${x.stale.join(', ')}`)
    if (x.err) console.log(`      err ${x.err}`)
    await sleep(GAP)
  }
  require('fs').writeFileSync(process.env.OUT || '/tmp/deep-sweep.json', JSON.stringify(all, null, 1))
  const ms = all.map((x) => x.ms).sort((a, b) => a - b)
  console.log(`\nTOTAL ${all.length} | non200 ${all.filter((x) => x.status !== 200).length} | asserts✗ ${all.filter((x) => x.asserts.length).length} | bad ${all.filter((x) => x.bad.length).length} | p50 ${ms[ms.length >> 1]}ms p95 ${ms[Math.floor(ms.length * 0.95)]}ms max ${ms[ms.length - 1]}ms`)
})()
