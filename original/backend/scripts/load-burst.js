const BASE = process.env.BASE || 'http://localhost:3001/api'
const S = process.env.SYM || 'ETH'
const USERS = Number(process.env.USERS || 2)
const routes = [`signal?symbol=${S}`, `playbook?symbol=${S}`, `longshort?symbol=${S}`, `positioning?symbol=${S}&liq_window=24h&risk_pct=1`,
  `contract?symbol=${S}&levels=3`, `data-layers?symbol=${S}`, `derived?symbol=${S}`, `liq-map?symbol=${S}`, `liq-ladder?symbol=${S}`,
  `primary-market?symbol=${S}`, `klines?pair=${S}/USDT&interval=15m&limit=120`, `depth?pair=${S}/USDT&limit=20`, `tv-quote?symbol=${S}`]
const flat = (j) => JSON.stringify(j)
;(async () => {
  const t0 = Date.now()
  const jobs = []
  for (let u = 0; u < USERS; u++) for (const r of routes) jobs.push((async () => {
    const t = Date.now()
    try {
      const res = await fetch(`${BASE}/${r}`, { signal: AbortSignal.timeout(90_000) })
      const j = await res.json().catch(() => null)
      const s = j ? flat(j) : ''
      const degraded = /"ok":false/.test(s) || /取数失败|限流|RATE_LIMITED/.test(s) || j?.available === false || j?.data_available === false
      return { u, r, st: res.status, ms: Date.now() - t, degraded, why: (s.match(/"failures":\[("[^"]{0,140})/) || s.match(/(取数失败[^"]{0,60}|限流[^"]{0,40})/) || [])[1] }
    } catch (e) { return { u, r, st: 0, ms: Date.now() - t, degraded: true, why: e.message } }
  })())
  const out = await Promise.all(jobs)
  for (const x of out) if (x.st !== 200 || x.degraded) console.log(`✗ u${x.u} ${x.st} ${x.ms}ms ${x.r} ${x.why ?? ''}`)
  const ms = out.map((x) => x.ms).sort((a, b) => a - b)
  console.log(`${S} users=${USERS} req=${out.length} fail=${out.filter((x) => x.st !== 200).length} degraded=${out.filter((x) => x.degraded).length} wall=${Date.now() - t0}ms p50=${ms[ms.length >> 1]} max=${ms[ms.length - 1]}`)
})()
