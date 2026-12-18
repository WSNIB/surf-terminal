// ============================================================================
// TradingView 数据桥接 — 基于开源库 @mathieuc/tradingview (Mathieu2301/TradingView-API)
// ----------------------------------------------------------------------------
// 拉取：实时行情/K线、指标数值、私有(邀请制)指标、Pine 策略回测报告(strategyReport)。
//
// 运行时说明：后端主进程由 bun 运行，而 bun 的 WebSocket 客户端无法完成 TradingView
// 握手。因此所有基于 WebSocket 的操作（K线/报价/指标Study）通过 node 子进程
// (lib/tv-worker.js) 执行；纯 HTTP(axios) 的搜索/私有列表在本进程直接跑即可。
//
// 鉴权：
//   • 实时行情 / K线 / 搜索  → 匿名即可。
//   • 指标 / 私有指标 / 策略回测 → 需 TradingView 会话 Cookie：
//       TV_SESSION = 'sessionid'；TV_SIGNATURE = 'sessionid_sign'。
// ============================================================================

const path = require('path')
const { execFile } = require('child_process')
const TV = require('@mathieuc/tradingview')

const WORKER = path.join(__dirname, 'tv-worker.js')

function tvCreds() {
  return { token: process.env.TV_SESSION || '', signature: process.env.TV_SIGNATURE || '' }
}
function isAuthed() {
  return !!(process.env.TV_SESSION && process.env.TV_SESSION.length > 10)
}

// 在 node 子进程里执行一个 WebSocket 操作，回收 stdout 中的单行 JSON。
function runWorker(payload, timeoutMs = 24000) {
  return new Promise((resolve, reject) => {
    execFile(
      'node',
      [WORKER, JSON.stringify(payload)],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: process.env },
      (err, stdout, stderr) => {
        const raw = (stdout || '').trim()
        if (!raw) return reject(new Error((stderr || err?.message || 'worker no output').slice(0, 300)))
        let out
        try { out = JSON.parse(raw) } catch { return reject(new Error('worker parse failed: ' + raw.slice(0, 200))) }
        if (out && out.error) return reject(new Error(out.error))
        resolve(out)
      },
    )
  })
}

function humanizeError(msg) {
  if (/study_limit_exceeded|maximum number of studies/i.test(msg)) {
    return '加载指标需要 TradingView 登录会话（匿名会话没有指标配额）。请设置 TV_SESSION / TV_SIGNATURE 环境变量。'
  }
  if (/study_not_auth|invite|permission|not authorized|access/i.test(msg)) {
    return '当前账号无权访问该指标（邀请制/受限指标需要作者授权，且需登录会话）。'
  }
  if (/timeout/i.test(msg)) return 'TradingView 响应超时，请重试或更换标的/周期。'
  return msg
}

// ---- 纯 HTTP：搜索（bun 直接跑）---------------------------------------------
async function searchMarkets(query) {
  const rs = await TV.searchMarketV3(query)
  return (rs || []).map((m) => ({
    id: m.id, symbol: m.symbol, exchange: m.exchange, description: m.description,
    type: m.type, currency: m.currency_code,
  }))
}

async function searchIndicators(query) {
  const rs = await TV.searchIndicator(query)
  return (rs || []).map((i) => ({
    id: i.id, version: i.version, name: i.name,
    author: i.author?.username ?? null, access: i.access, image: i.image ?? null,
  }))
}

async function listPrivateIndicators() {
  const { token, signature } = tvCreds()
  const list = await TV.getPrivateIndicators(token, signature)
  return (list || []).map((i) => ({
    id: i.id, version: i.version, name: i.name, access: i.access, type: i.type, image: i.image ?? null,
  }))
}

// ---- WebSocket：走 node 子进程 ---------------------------------------------
function getChart(symbol, timeframe = '60', range = 200, type) {
  return runWorker({ op: 'chart', symbol, timeframe, range, type }, 20000)
}
function getQuote(symbol) {
  return runWorker({ op: 'quote', symbol }, 15000)
}
function getIndicatorData(symbol, timeframe, range, id, version, inputs) {
  return runWorker({ op: 'indicator', symbol, timeframe, range, id, version, inputs }, 26000)
}

module.exports = {
  isAuthed,
  humanizeError,
  searchMarkets,
  searchIndicators,
  getChart,
  getQuote,
  getIndicatorData,
  listPrivateIndicators,
}
