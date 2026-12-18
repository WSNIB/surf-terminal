// 上游请求合并层：同一时刻、同一 URL 的 GET 只真正发一次，结果共享；成功结果复用 8 秒。
// 背景：一次冷启动打开页面要 ~122 次上游调用（多个模块各自拉同一份 perp / K 线 / 盘口），
// 3 个人同时开不同币就会撞上 400 次/分钟的额度，清算阶梯和爆仓价位被限流成空。
// 只作用于外部 http(s) GET；POST、本机请求原样放行。失败（含 429）不缓存，只在并发等待者之间共享。
const TTL_MS = 8_000
const MAX_ENTRIES = 2_000

function install() {
  if (globalThis.__fetchDedupInstalled) return
  globalThis.__fetchDedupInstalled = true
  const orig = globalThis.fetch
  const inflight = new Map()
  const recent = new Map()
  const stats = { upstream: 0, merged: 0, cached: 0 }
  globalThis.__fetchDedupStats = stats

  const toResponse = (r) => new Response(r.body, { status: r.status, statusText: r.statusText, headers: r.headers })

  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url
    const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase()
    if (method !== 'GET' || !url || !/^https?:\/\//.test(url) || /\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) || init?.signal) {
      return orig(input, init)
    }
    const now = Date.now()
    const hit = recent.get(url)
    if (hit && now - hit.at < TTL_MS) { stats.cached++; return toResponse(hit) }
    let p = inflight.get(url)
    if (p) stats.merged++
    else {
      stats.upstream++
      p = orig(input, init)
        .then(async (res) => {
          const body = await res.text()
          const r = { status: res.status, statusText: res.statusText, headers: [...res.headers.entries()], body, at: Date.now() }
          if (res.ok && body) {
            recent.set(url, r)
            if (recent.size > MAX_ENTRIES) {
              for (const [k, v] of recent) if (Date.now() - v.at >= TTL_MS || recent.size > MAX_ENTRIES) recent.delete(k)
            }
          }
          return r
        })
        .finally(() => inflight.delete(url))
      inflight.set(url, p)
    }
    return toResponse(await p)
  }
}

install()
module.exports = { install }
