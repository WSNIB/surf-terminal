// ============================================================================
// TradingView WebSocket 工作进程（必须用 node 运行，不能用 bun）
// ----------------------------------------------------------------------------
// 后端主进程实际由 bun 运行，而 bun 的 WebSocket 客户端无法完成 TradingView 的
// 握手（"Expected 101 status code"）。node 则可正常连接。因此所有基于 WebSocket 的
// 操作（K线/报价/指标Study）都通过本 node 子进程执行，一次性取数后退出。
//
// 用法：node tv-worker.js '<json payload>'
//   payload = { op:'chart'|'quote'|'indicator', ...params }
// 结果：仅向 stdout 写出一行 JSON。库内部的 console.log 全部改道 stderr，
// 保证 stdout 只有最终结果，父进程可安全 JSON.parse。
// ============================================================================

/* eslint-disable no-console */
console.log = (...a) => console.error(...a) // 库日志改道 stderr，保持 stdout 干净

const TV = require('@mathieuc/tradingview')

function creds() {
  return { token: process.env.TV_SESSION || '', signature: process.env.TV_SIGNATURE || '' }
}
function newClient() {
  const { token, signature } = creds()
  return token ? new TV.Client({ token, signature }) : new TV.Client()
}
function fmtErr(parts) {
  try { return parts.map((p) => (typeof p === 'object' ? JSON.stringify(p) : String(p))).join(' ') } catch { return 'error' }
}
function emit(obj) { process.stdout.write(JSON.stringify(obj)); process.exit(0) }

function getChart({ symbol, timeframe = '60', range = 200, type }) {
  const client = newClient()
  const chart = new client.Session.Chart()
  let settled = false
  const done = (obj) => { if (settled) return; settled = true; try { client.end() } catch { /* noop */ } emit(obj) }
  const timer = setTimeout(() => done({ error: 'timeout' }), 15000)
  chart.onError((...e) => { clearTimeout(timer); done({ error: fmtErr(e) }) })
  chart.setMarket(symbol, {
    timeframe: String(timeframe),
    range: Math.min(Math.max(Number(range) || 200, 10), 1000),
    ...(type ? { type } : {}),
  })
  chart.onUpdate(() => {
    if (!chart.periods || !chart.periods.length) return
    clearTimeout(timer)
    const periods = chart.periods.slice().sort((a, b) => a.time - b.time).map((p) => ({
      time: p.time, open: p.open, high: p.max ?? p.high, low: p.min ?? p.low, close: p.close, volume: p.volume ?? null,
    }))
    const info = chart.infos || {}
    done({
      infos: {
        name: info.name ?? symbol,
        description: info.description ?? null,
        exchange: info.exchange ?? info.listed_exchange ?? null,
        currency: info.currency_id ?? info.currency_code ?? null,
        type: info.type ?? null,
        timezone: info.timezone ?? null,
      },
      periods,
    })
  })
}

function getQuote({ symbol }) {
  const client = newClient()
  const quote = new client.Session.Quote()
  const market = new quote.Market(symbol)
  let settled = false
  const done = (obj) => { if (settled) return; settled = true; try { client.end() } catch { /* noop */ } emit(obj) }
  const timer = setTimeout(() => done({ error: 'timeout' }), 12000)
  market.onError((...e) => { clearTimeout(timer); done({ error: fmtErr(e) }) })
  market.onData((d) => {
    if (d?.lp == null) return
    clearTimeout(timer)
    done({
      symbol,
      name: d.short_name ?? d.pro_name ?? symbol,
      description: d.description ?? null,
      exchange: d.exchange ?? d.listed_exchange ?? null,
      currency: d.currency_code ?? null,
      last: d.lp, change: d.ch ?? null, changePct: d.chp ?? null,
      open: d.open_price ?? null, high: d.high_price ?? null, low: d.low_price ?? null,
      prevClose: d.prev_close_price ?? null, volume: d.volume ?? null,
      marketStatus: d.market_status ?? null, updateMode: d.update_mode ?? null,
    })
  })
}

async function getIndicator({ symbol, timeframe = '60', range = 200, id, version, inputs }) {
  const { token, signature } = creds()
  let ind
  try {
    ind = await TV.getIndicator(id, version || 'last', token, signature)
  } catch (e) { return emit({ error: 'getIndicator: ' + (e.message || 'failed') }) }
  if (inputs && typeof inputs === 'object') {
    for (const [k, v] of Object.entries(inputs)) { try { ind.setOption(k, v) } catch { /* ignore */ } }
  }
  const client = newClient()
  const chart = new client.Session.Chart()
  let settled = false
  const done = (obj) => { if (settled) return; settled = true; try { client.end() } catch { /* noop */ } emit(obj) }
  const timer = setTimeout(() => done({ error: 'timeout' }), 20000)
  chart.onError((...e) => { clearTimeout(timer); done({ error: fmtErr(e) }) })
  chart.setMarket(symbol, { timeframe: String(timeframe), range: Math.min(Math.max(Number(range) || 200, 10), 1000) })
  const study = new chart.Study(ind)
  study.onError((...e) => { clearTimeout(timer); done({ error: fmtErr(e) }) })
  study.onUpdate(() => {
    clearTimeout(timer)
    const report = study.strategyReport || null
    const inputsDesc = {}
    try {
      for (const [k, v] of Object.entries(ind.inputs || {})) {
        if (k.startsWith('__') || k === 'pineFeatures') continue
        inputsDesc[k] = { name: v.name ?? k, value: v.value, type: v.type ?? null, options: v.options ?? null }
      }
    } catch { /* noop */ }
    done({
      id, version: version || 'last',
      name: ind.description || ind.name || id,
      inputs: inputsDesc,
      plots: Array.isArray(study.periods) ? study.periods.slice(-500) : [],
      strategyReport: normalizeReport(report),
      isStrategy: !!(report && (report.trades?.length || report.performance?.all)),
    })
  })
}

function normalizeReport(r) {
  if (!r) return null
  const perf = r.performance || {}
  return {
    performance: {
      all: perf.all ?? null, long: perf.long ?? null, short: perf.short ?? null,
      buyHoldReturn: perf.buyHoldReturn ?? null, buyHoldReturnPercent: perf.buyHoldReturnPercent ?? null,
      maxDrawDown: perf.maxDrawDown ?? null, maxDrawDownPercent: perf.maxDrawDownPercent ?? null,
      openPL: perf.openPL ?? null, openPLPercent: perf.openPLPercent ?? null,
      sharpeRatio: perf.sharpeRatio ?? null, sortinoRatio: perf.sortinoRatio ?? null,
    },
    settings: r.settings ?? null,
    trades: Array.isArray(r.trades) ? r.trades.slice(0, 100) : [],
    tradesCount: Array.isArray(r.trades) ? r.trades.length : 0,
  }
}

;(async () => {
  let payload
  try { payload = JSON.parse(process.argv[2] || '{}') } catch { return emit({ error: 'bad payload' }) }
  try {
    if (payload.op === 'chart') return getChart(payload)
    if (payload.op === 'quote') return getQuote(payload)
    if (payload.op === 'indicator') return await getIndicator(payload)
    return emit({ error: 'unknown op' })
  } catch (e) { return emit({ error: e.message || 'worker error' }) }
})()
