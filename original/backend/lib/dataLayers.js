// 数据层总线：按用户给定的 10 层（命令 / 用途 / 频率）统一抓取、缓存、汇总，
// 每条结论提示都带上它的数据来源命令，前端可直接标注"来源"。
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout, resolvePerpPair } = require('./pair')
const { isUSMarketOpen } = require('./stockQuote')
const { equitySnapshot } = require('./equitySession')
const { getPerpRobust, perpStats } = require('./perpSafe')
const { isStock } = require('./stocks')
const { isXStock, getXStock } = require('./xstocks')

const MIN = 60_000
const H = 60 * MIN

// 层定义 —— 与用户提供的表一一对应
const LAYERS = [
  { key: 'equity', layer: '正股行情', commands: ['equity-meta', 'equity-candles'], purpose: '现价、涨跌、日线 OHLCV', freq: 'RTH 60s', equityOnly: true },
  { key: 'perp', layer: '永续快照', commands: ['exchange-perp'], purpose: 'mark、资金费率、OI', freq: '60s' },
  { key: 'klines', layer: '永续 K 线', commands: ['exchange-klines'], purpose: '建模基础（小时级）', freq: '5min' },
  { key: 'lsr', layer: '多空账户比', commands: ['exchange-long-short-ratio'], purpose: '散户拥挤度', freq: '1h' },
  { key: 'funding', layer: '资金费率历史', commands: ['exchange-funding-history'], purpose: '费率趋势/翻正翻负', freq: '1h' },
  { key: 'liq_chart', layer: '已实现清算（Binance 单所小时图）', commands: ['market-liquidation-chart'], purpose: '每小时多/空强平金额', freq: '5min' },
  { key: 'liq_order', layer: '已实现清算（逐笔）', commands: ['market-liquidation-order'], purpose: '大单明细（保留期短）', freq: '5min' },
  { key: 'depth', layer: '盘口深度', commands: ['exchange-depth'], purpose: '买卖挂单厚度', freq: '60s' },
  { key: 'fundamentals', layer: '基本面', commands: ['equity-income-statement', 'equity-balance-sheet', 'equity-financial-metrics'], purpose: '毛利率、负债、估值', freq: '季度', equityOnly: true },
  { key: 'news', layer: '新闻', commands: ['search-web'], purpose: '催化剂/事件', freq: '按需' },
]

function ttlFor(key) {
  switch (key) {
    case 'equity': return isUSMarketOpen().open ? MIN : 15 * MIN
    case 'perp': case 'depth': return MIN
    case 'klines': case 'liq_chart': case 'liq_order': return 5 * MIN
    case 'lsr': case 'funding': return H
    case 'fundamentals': return 12 * H
    case 'news': return 30 * MIN
    default: return 5 * MIN
  }
}

const cache = new Map() // `${SYM}:${key}` -> { at, ttl, value }
const inflight = new Map()

async function cached(sym, key, fn, force = false) {
  const k = `${sym}:${key}`
  const hit = cache.get(k)
  const now = Date.now()
  if (!force && hit && now - hit.at < hit.ttl) return { ...hit.value, fetched_at: hit.at, next_at: hit.at + hit.ttl, cached: true }
  if (inflight.has(k)) return inflight.get(k)
  const p = (async () => {
    const t0 = Date.now()
    let value
    try {
      value = await fn()
    } catch (e) {
      value = { status: 'error', error: String(e?.message || e).slice(0, 160) }
    }
    value.latency_ms = Date.now() - t0
    // 失败时短缓存 30s，避免把错误钉住整个周期；有旧值则保留旧值并标注 stale
    let ttl = ttlFor(key)
    if (value.status === 'error') {
      ttl = 30_000
      if (hit?.value?.status === 'ok') {
        value = { ...hit.value, stale: true, error: value.error, latency_ms: value.latency_ms }
      }
    }
    const at = value.stale ? hit.at : Date.now()
    cache.set(k, { at: value.stale ? Date.now() : at, ttl, value })
    return { ...value, fetched_at: at, next_at: Date.now() + ttl, cached: false }
  })().finally(() => inflight.delete(k))
  inflight.set(k, p)
  return p
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const cell = (row, f) => {
  const c = row?.[f]
  if (c && typeof c === 'object') return c.status === 'available' ? num(c.value) : null
  return num(c)
}
const unwrapList = (r) => (Array.isArray(r?.data) ? r.data : [])
// SDK 对单对象接口有时返回 [obj]，有时返回 obj —— 统一取第一项
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data) ?? null
const fmtUsd = (v) => {
  if (v == null) return '—'
  const a = Math.abs(v)
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`
  return `$${v.toFixed(0)}`
}
const pct = (v, d = 2) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`)

// ---------- 精确调用参数（照抄用户给定的调用方式） ----------
// exchange 枚举（小写）；hyperliquid 是 USDC 结算，交易对写成 BASE/USDC:USDC
const PERP_EXCHANGES = ['binance', 'okx', 'bybit', 'bitget', 'htx', 'bitfinex', 'bitmex', 'hyperliquid']
const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d']
const IV_SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 }
// market-liquidation-order 的 exchange 首字母大写
const LIQ_EX = { binance: 'Binance', okx: 'OKX', bybit: 'Bybit', bitget: 'Bitget', gate: 'Gate' }
const pairFor = (base, ex) => (ex === 'hyperliquid' ? `${base}/USDC:USDC` : `${base}/USDT`)
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10)

const P = {
  equityMeta: (t) => ({ symbol: t }),
  equityCandles: (t) => ({ symbol: t, interval: 'day', start_date: ymd(Date.now() - 120 * 86400_000), end_date: ymd(Date.now() + 86400_000) }),
  perp: (c) => ({ pair: c.pair, exchange: c.exchange }),
  klines: (c, iv) => ({ pair: c.pair, type: 'perp', exchange: c.exchange, interval: iv, limit: 300 }),
  lsr: (c) => ({ pair: c.pair, exchange: c.exchange, interval: '1h', limit: 300 }),
  funding: (c) => ({ pair: c.pair, exchange: c.exchange, limit: 8 }),
  liqChart: (b) => ({ symbol: b, interval: '1h', limit: 24 }),
  liqOrder: (b, c) => ({ symbol: b, exchange: LIQ_EX[c?.exchange] ?? 'Binance', min_amount: 500, limit: 100 }),
  depth: (c) => ({ pair: c.pair, type: 'perp', exchange: c.exchange, limit: 20 }),
  income: (t) => ({ symbol: t, period: 'quarterly', limit: 8 }),
  balance: (t) => ({ symbol: t, period: 'quarterly', limit: 2 }),
  metrics: (t) => ({ symbol: t, period: 'quarterly', limit: 4 }),
  news: (q) => ({ q, limit: 8 }),
}
// 清算接口上游偶尔 429（限流），失败后等 2.5s 再试一次
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const retry1 = async (mk, ms) => (await safeTimeout(mk(), ms)) ?? (await sleep(2500), await safeTimeout(mk(), ms))
const cli = (cmd, params) =>
  `surf ${cmd} ${Object.entries(params).filter(([, v]) => v != null && v !== '').map(([k, v]) => `--${k.replace(/_/g, '-')} ${/\s/.test(String(v)) ? `"${v}"` : v}`).join(' ')} --json`

// ---------- 交易对解析：按 exchange 枚举顺序找第一个有永续的 ----------
const pairCache = new Map()
async function resolvePair(base, equity) {
  const k = base
  const hit = pairCache.get(k)
  if (hit && Date.now() - hit.at < (hit.v ? 6 * H : 10 * MIN)) return hit.v
  let v = null
  let transient = false // 有请求失败/超时（多为限流）→ "找不到"不可信，不能缓存成"没有永续"
  if (!equity) {
    const r = await resolvePerpPair(base, 'binance')
    if (r?.perp?.data) v = { pair: r.pair, exchange: 'binance', perp: r.perp }
    else if (!r?.perp) transient = true
  }
  if (!v) {
    for (const ex of PERP_EXCHANGES) {
      const pair = pairFor(base, ex)
      let r = await safeTimeout(dataApi.exchange.perp({ pair, exchange: ex }), 6000)
      if (r == null && ex === PERP_EXCHANGES[0]) { await sleep(2500); r = await safeTimeout(dataApi.exchange.perp({ pair, exchange: ex }), 6000) }
      if (r == null) transient = true
      const d = one(r)
      if (d && (num(d.funding?.mark_price) != null || num(d.open_interest?.open_interest_usd) != null)) {
        v = { pair, exchange: ex, perp: r }
        break
      }
    }
  }
  // 成功缓存 6h；确认无永续缓存 10min；因限流/超时没找到 → 不缓存，下次请求立即重试
  if (v || !transient) pairCache.set(k, { at: Date.now(), v: v ? { pair: v.pair, exchange: v.exchange } : null })
  else { pairCache.delete(k); console.warn('[resolvePair]', base, '上游请求失败，未缓存空结果') }
  return v ? { pair: v.pair, exchange: v.exchange, perp: v.perp } : null
}

// ---------- 各层抓取 ----------
async function layerEquity(ticker) {
  const [meta, candles] = await Promise.all([
    safeTimeout(dataApi.get('equity/meta', P.equityMeta(ticker)), 9000),
    safeTimeout(dataApi.get('equity/candles', P.equityCandles(ticker)), 12_000),
  ])
  const m = one(meta)
  const cd = one(candles)
  const raw = Array.isArray(cd?.candles) ? cd.candles : unwrapList(candles).filter((b) => b && b.close != null)
  const bars = raw
    .map((b) => ({ t: num(b.timestamp ?? b.t), o: num(b.open), h: num(b.high), l: num(b.low), c: num(b.close), v: num(b.volume) }))
    .filter((b) => b.t && b.c != null)
    .sort((a, b) => a.t - b.t)
  if (!m && !bars.length) return { status: 'empty', note: `${ticker} 无正股行情` }
  // 坑 1–3：官方收盘 / 盘前盘后 / 当日日线为空 —— 统一由 equitySnapshot 处理
  const snap = equitySnapshot(m, bars, cd)
  const ob = snap.official_bars
  const last = ob[ob.length - 1]
  const prev = ob[ob.length - 2]
  const hi20 = ob.slice(-20).reduce((a, b) => Math.max(a, b.h ?? -Infinity), -Infinity)
  const lo20 = ob.slice(-20).reduce((a, b) => Math.min(a, b.l ?? Infinity), Infinity)
  const avgVol20 = ob.slice(-21, -1).reduce((a, b) => a + (b.v || 0), 0) / Math.max(1, Math.min(20, ob.length - 1))
  const rth = isUSMarketOpen()
  return {
    status: 'ok',
    summary: {
      name: m?.name ?? null,
      price: num(m?.price) ?? last?.c ?? null,
      change_pct: snap.change_pct,
      change_basis: snap.change_basis,
      change_quality: snap.change_quality,
      price_ts: num(m?.price_timestamp),
      price_session: snap.price_session,
      price_session_label: snap.price_session_label,
      official_close: snap.official_close,
      official_date: snap.official_date,
      ext: snap.ext,
      meta_change_pct: snap.meta_change_pct,
      meta_mixed: snap.meta_mixed,
      today_bar: snap.today_bar,
      rth_open: rth.open,
      rth_label: rth.label,
      last_bar: last ?? null,
      prev_close: snap.prev_official_close ?? prev?.c ?? null,
      hi20: Number.isFinite(hi20) ? hi20 : null,
      lo20: Number.isFinite(lo20) ? lo20 : null,
      vol_ratio: last?.v && avgVol20 ? last.v / avgVol20 : null,
      bars: bars.length,
    },
    series: ob.slice(-60).map((b) => [b.t, b.c]),
  }
}

// 坑：OI 是单所口径（Binance $320M，全市场约 $500M）→ 同时取 Binance / OKX / Bybit 求和
const OI_VENUES = ['binance', 'okx', 'bybit']
async function oiAcrossVenues(ctx, ownOi) {
  const b = ctx.pair.split('/')[0]
  const coin = b.replace(/^1000+/, '')
  const rows = await Promise.all(OI_VENUES.map(async (ex) => {
    if (ex === ctx.exchange) return { exchange: ex, pair: ctx.pair, oi_usd: ownOi }
    const pairs = ex === 'okx' ? [`${coin}/USDT`] : [`${b}/USDT`, ...(b !== coin ? [`${coin}/USDT`] : [])]
    for (const pair of pairs) {
      const r = await safeTimeout(dataApi.exchange.perp({ pair, exchange: ex }), 6000)
      const v = num(one(r)?.open_interest?.open_interest_usd)
      if (v != null) return { exchange: ex, pair, oi_usd: v }
    }
    return { exchange: ex, pair: null, oi_usd: null }
  }))
  const live = rows.filter((x) => x.oi_usd != null)
  const own = ctx.exchange && !OI_VENUES.includes(ctx.exchange) && ownOi != null ? [{ exchange: ctx.exchange, pair: ctx.pair, oi_usd: ownOi, extra: true }] : []
  return { venues: [...rows, ...own], sum3: live.length ? live.reduce((a, x) => a + x.oi_usd, 0) : null, live: live.length }
}

async function layerPerp(ctx) {
  // 坑：exchange-perp 偶发缺 data → 重试一次，仍失败用 exchange-price + exchange-klines 兜底
  const r = (one(ctx.perpRaw) ? ctx.perpRaw : null) ?? (await getPerpRobust(P.perp(ctx), 8000))
  ctx.perpRaw = null
  const d = one(r)
  if (!d) return { status: 'error', error: 'exchange-perp 重试后仍无 data，兜底的 exchange-price / exchange-klines 也失败' }
  const f = d.funding || {}
  const oi = d.open_interest || {}
  const fr = num(f.funding_rate)
  const ivh = num(f.funding_interval_hours)
  const xo = r._fallback ? null : await oiAcrossVenues(ctx, num(oi.open_interest_usd))
  return {
    status: 'ok',
    note: r._fallback ? `exchange-perp 重试后仍缺 data，mark 用 ${r._fallback.source} 兜底；费率 / OI 本轮缺失` : r._retried ? 'exchange-perp 首次缺 data，重试成功' : undefined,
    summary: {
      fallback: r._fallback ?? null,
      retried: !!r._retried,
      // 坑：费率不一定 8h 一次 → 日成本 = rate × (24 / 间隔)，年化 = 日成本 × 365（8h 时即 rate × 3 × 365）
      funding_daily: fr != null && ivh ? fr * (24 / ivh) : null,
      funding_ann: fr != null && ivh ? fr * (24 / ivh) * 365 : null,
      oi_venues: xo?.venues ?? null,
      oi_sum3: xo?.sum3 ?? null,
      oi_sum3_live: xo?.live ?? 0,
      exchange: d.exchange,
      pair: f.pair ?? ctx.pair,
      mark: num(f.mark_price),
      index: num(f.index_price),
      funding_rate: num(f.funding_rate),
      funding_8h: num(f.funding_rate_8h) ?? (num(f.funding_rate) != null && num(f.funding_interval_hours) ? (num(f.funding_rate) * 8) / num(f.funding_interval_hours) : null),
      funding_apr: num(f.funding_rate_annualized),
      interval_h: num(f.funding_interval_hours),
      interval: f.interval ?? null,
      next_funding: f.next_funding ?? null,
      oi_usd: num(oi.open_interest_usd),
      oi_amount: num(oi.open_interest_amount),
    },
  }
}

async function layerKlines(ctx, iv) {
  const r = await safeTimeout(dataApi.exchange.klines(P.klines(ctx, iv)), 10_000)
  // → data[0].candles[] 或 data.candles[]
  const c = one(r)?.candles ?? r?.data?.candles ?? []
  const bars = c.map((b) => ({ t: num(b.timestamp), o: num(b.open), h: num(b.high), l: num(b.low), c: num(b.close), v: num(b.volume) }))
    .filter((b) => b.t && b.c != null).sort((a, b) => a.t - b.t)
  if (!bars.length) return { status: r ? 'empty' : 'error', error: r ? undefined : 'exchange-klines 无响应' }
  const last = bars[bars.length - 1]
  // 按时间戳取 24h 窗口（任何间隔都成立）；不足 24h 时用全部并标出实际跨度
  const cut = last.t - 86400
  const win = bars.filter((b) => b.t > cut)
  const ref = [...bars].reverse().find((b) => b.t <= cut) ?? bars[0]
  const spanH = (last.t - ref.t) / 3600
  const trs = bars.slice(-15).map((b, i, a) => (i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - a[i - 1].c), Math.abs(b.l - a[i - 1].c))))
  const atr = trs.slice(1).reduce((a, b) => a + b, 0) / Math.max(1, trs.length - 1)
  return {
    status: 'ok',
    summary: {
      interval: iv,
      bars: bars.length,
      span_h: (last.t - bars[0].t) / 3600 + IV_SEC[iv] / 3600,
      close: last.c,
      change_24h: ref?.c ? (last.c / ref.c - 1) * 100 : null,
      change_span_h: spanH,
      high_24h: Math.max(...win.map((b) => b.h)),
      low_24h: Math.min(...win.map((b) => b.l)),
      atr_pct: last.c ? (atr / last.c) * 100 : null,
      atr_1h_pct: last.c ? (atr / last.c) * 100 : null,
      vol_24h: win.reduce((a, b) => a + (b.v || 0), 0),
      last_ts: last.t,
    },
    series: bars.map((b) => [b.t, b.c]),
  }
}

async function layerLsr(ctx) {
  const r = await safeTimeout(dataApi.exchange.long_short_ratio(P.lsr(ctx)), 8000)
  const rows = unwrapList(r).map((x) => ({ t: num(x.timestamp), v: num(x.long_short_ratio) })).filter((x) => x.t && x.v != null).sort((a, b) => a.t - b.t)
  if (!rows.length) return { status: r ? 'empty' : 'error', error: r ? undefined : 'exchange-long-short-ratio 无响应' }
  const last = rows[rows.length - 1].v
  const d24 = rows[Math.max(0, rows.length - 25)].v
  const r48 = rows.slice(-48)
  const avg = r48.reduce((a, b) => a + b.v, 0) / r48.length
  const all = rows.map((x) => x.v)
  const pctRank = (all.filter((v) => v <= last).length / all.length) * 100
  const longPct = (last / (1 + last)) * 100
  const crowd = last >= 3 ? '散户极度偏多' : last >= 1.8 ? '散户偏多拥挤' : last <= 0.6 ? '散户偏空拥挤' : last <= 0.85 ? '散户略偏空' : '多空均衡'
  return {
    status: 'ok',
    summary: {
      last, change_24h: d24 ? last - d24 : null, avg_48h: avg, long_pct: longPct, crowd, last_ts: rows[rows.length - 1].t,
      points: rows.length, max: Math.max(...all), min: Math.min(...all), pct_rank: pctRank,
    },
    series: rows.map((x) => [x.t, x.v]),
  }
}

async function layerFunding(ctx) {
  const r = await safeTimeout(dataApi.exchange.funding_history(P.funding(ctx)), 8000)
  const rows = unwrapList(r).map((x) => ({ t: num(x.timestamp), v: num(x.funding_rate_8h ?? x.funding_rate) })).filter((x) => x.t && x.v != null).sort((a, b) => a.t - b.t)
  if (!rows.length) return { status: r ? 'empty' : 'error', error: r ? undefined : 'exchange-funding-history 无响应' }
  const last = rows[rows.length - 1]
  // 翻正/翻负：找到最近一次符号变化
  let flip = null
  for (let i = rows.length - 1; i > 0; i--) {
    if (Math.sign(rows[i].v) !== Math.sign(rows[i - 1].v) && rows[i].v !== 0) {
      flip = { t: rows[i].t, to: rows[i].v > 0 ? 'positive' : 'negative', periods_ago: rows.length - 1 - i }
      break
    }
  }
  const recent = rows.slice(-3).reduce((a, b) => a + b.v, 0) / Math.min(3, rows.length)
  const older = rows.slice(0, -3)
  const olderAvg = older.length ? older.reduce((a, b) => a + b.v, 0) / older.length : null
  const trend = olderAvg == null ? 'flat' : recent > olderAvg * 1.25 + 1e-6 ? 'rising' : recent < olderAvg * 0.75 - 1e-6 ? 'falling' : 'flat'
  const avg = rows.reduce((a, b) => a + b.v, 0) / rows.length
  return {
    status: 'ok',
    summary: { last: last.v, last_ts: last.t, avg, recent_avg: recent, trend, flip, periods: rows.length, positive_share: rows.filter((x) => x.v > 0).length / rows.length },
    series: rows.map((x) => [x.t, x.v]),
  }
}

async function layerLiqChart(base) {
  const r = await retry1(() => dataApi.market.liquidation_chart(P.liqChart(base)), 20_000)
  const rows = unwrapList(r).map((x) => ({ t: num(x.timestamp), long: num(x.long_liquidation_usd) || 0, short: num(x.short_liquidation_usd) || 0, ex: x.contributing_exchanges || [] }))
    .filter((x) => x.t).sort((a, b) => a.t - b.t)
  if (!rows.length) return { status: r ? 'empty' : 'error', error: r ? undefined : 'market-liquidation-chart 上游数据源限流或超时，30 秒后自动重试' }
  const L = rows.reduce((a, b) => a + b.long, 0)
  const S = rows.reduce((a, b) => a + b.short, 0)
  const peak = rows.reduce((a, b) => (b.long + b.short > a.long + a.short ? b : a), rows[0])
  const last4 = rows.slice(-4)
  const exs = [...new Set(rows.flatMap((x) => x.ex))]
  return {
    status: 'ok',
    summary: {
      hours: rows.length,
      long_24h: L, short_24h: S, total_24h: L + S,
      long_share: L + S > 0 ? (L / (L + S)) * 100 : null,
      peak: { t: peak.t, long: peak.long, short: peak.short },
      long_4h: last4.reduce((a, b) => a + b.long, 0), short_4h: last4.reduce((a, b) => a + b.short, 0),
      exchanges: exs,
      scope_label: exs.length === 1 ? `${exs[0]} 单所` : exs.length ? exs.join('+') : 'Binance 单所（接口默认）',
    },
    series: rows.map((x) => [x.t, x.long, x.short]),
  }
}

async function layerLiqOrder(base, ctx) {
  const params = P.liqOrder(base, ctx)
  const r = await retry1(() => dataApi.market.liquidation_order(params), 20_000)
  const rows = unwrapList(r).map((x) => ({ id: x.order_id, t: num(x.timestamp), side: x.side, price: num(x.price), usd: num(x.usd_value), exchange: x.exchange }))
    .filter((x) => x.t && x.usd != null)
  if (!rows.length) return { status: r ? 'empty' : 'error', note: r ? `${params.exchange} 最近没有 ≥$${params.min_amount} 的强平单（逐笔数据保留期较短）` : undefined, error: r ? undefined : 'market-liquidation-order 上游数据源限流或超时，30 秒后自动重试' }
  const top = [...rows].sort((a, b) => b.usd - a.usd).slice(0, 12)
  const byT = [...rows].sort((a, b) => b.t - a.t)
  const latest = byT[0]
  const oldest = byT[byT.length - 1]
  const longs = rows.filter((x) => x.side === 'long')
  const shorts = rows.filter((x) => x.side === 'short')
  return {
    status: 'ok',
    summary: {
      exchange: params.exchange,
      min_amount: params.min_amount,
      count: rows.length,
      has_more: !!r?.meta?.has_more || rows.length >= params.limit,
      span_h: (latest.t - oldest.t) / 3600,
      long_usd: longs.reduce((a, b) => a + b.usd, 0),
      short_usd: shorts.reduce((a, b) => a + b.usd, 0),
      long_n: longs.length,
      short_n: shorts.length,
      largest: top[0],
      latest,
    },
    rows: top,
  }
}

async function layerDepth(ctx) {
  const r = await safeTimeout(dataApi.exchange.depth(P.depth(ctx)), 8000)
  const d = one(r)
  if (!d?.bids?.length || !d?.asks?.length) return { status: r ? 'empty' : 'error', error: r ? undefined : 'exchange-depth 无响应' }
  const mid = num(d.mid_price) ?? (num(d.bids[0].price) + num(d.asks[0].price)) / 2
  const usd = (x) => num(x.price) * num(x.amount)
  const within = (side, p) => side.filter((x) => Math.abs(num(x.price) / mid - 1) <= p).reduce((a, x) => a + usd(x), 0)
  const b1 = within(d.bids, 0.01), a1 = within(d.asks, 0.01)
  const b2 = within(d.bids, 0.02), a2 = within(d.asks, 0.02)
  const bAll = d.bids.reduce((a, x) => a + usd(x), 0), aAll = d.asks.reduce((a, x) => a + usd(x), 0)
  // 订单簿失衡：优先用接口给的 bid_depth / ask_depth
  const bd = num(d.bid_depth), ad = num(d.ask_depth)
  const imb = bd != null && ad != null && bd + ad > 0 ? ((bd - ad) / (bd + ad)) * 100 : bAll + aAll > 0 ? ((bAll - aAll) / (bAll + aAll)) * 100 : null
  const wall = (side) => side.reduce((a, x) => (usd(x) > a.usd ? { price: num(x.price), usd: usd(x) } : a), { price: null, usd: 0 })
  const lastBid = num(d.bids[d.bids.length - 1].price), lastAsk = num(d.asks[d.asks.length - 1].price)
  return {
    status: 'ok',
    summary: {
      exchange: d.exchange, mid, spread_pct: num(d.spread_pct),
      bid_depth: bd, ask_depth: ad,
      bid_usd: bAll, ask_usd: aAll,
      bid_1pct_usd: b1, ask_1pct_usd: a1, bid_2pct_usd: b2, ask_2pct_usd: a2,
      range_pct: mid ? Math.max(1 - lastBid / mid, lastAsk / mid - 1) * 100 : null,
      imbalance_pct: imb,
      bid_wall: wall(d.bids), ask_wall: wall(d.asks),
      levels: d.bids.length + d.asks.length,
    },
  }
}

async function layerFundamentals(ticker) {
  const [inc, bal, met] = await Promise.all([
    safeTimeout(dataApi.get('equity/income-statement', P.income(ticker)), 12_000),
    safeTimeout(dataApi.get('equity/balance-sheet', P.balance(ticker)), 12_000),
    // equity-financial-metrics 对应的接口路径是 equity/metrics
    safeTimeout(dataApi.get('equity/metrics', P.metrics(ticker)), 12_000),
  ])
  const i = unwrapList(inc)
  const bs = unwrapList(bal)
  const ms = unwrapList(met)
  const b = bs[0], b1 = bs[1]
  const m = ms[0]
  if (!i.length && !b && !m) {
    return { status: 'empty', note: `${ticker} 没有标准化财报（ETF / 基金通常没有财报）` }
  }
  const i0 = i[0]
  const rev = cell(i0, 'revenue'), gp = cell(i0, 'gross_profit')
  const revYA = cell(i[4], 'revenue')
  const debt0 = cell(b, 'total_debt'), debt1 = cell(b1, 'total_debt')
  return {
    status: 'ok',
    summary: {
      fiscal_period: i0?.fiscal_period ?? m?.fiscal_period ?? b?.fiscal_period ?? null,
      report_period: i0?.report_period ?? m?.report_period ?? b?.report_period ?? null,
      revenue: rev,
      revenue_yoy: cell(i0, 'revenue_yoy') ?? cell(m, 'revenue_growth') ?? (rev != null && revYA ? rev / revYA - 1 : null),
      net_income: cell(i0, 'net_income'),
      net_income_yoy: cell(i0, 'net_income_yoy'),
      eps_diluted: cell(i0, 'eps_diluted'),
      gross_margin: cell(m, 'gross_margin') ?? (rev && gp != null ? gp / rev : null),
      operating_margin: cell(m, 'operating_margin'),
      net_margin: cell(m, 'net_margin'),
      total_debt: debt0,
      debt_qoq: debt0 != null && debt1 ? debt0 / debt1 - 1 : null,
      net_debt: cell(b, 'net_debt') ?? cell(m, 'net_debt'),
      cash: cell(b, 'cash_and_equivalents'),
      debt_to_equity: cell(m, 'debt_to_equity'),
      current_ratio: cell(m, 'current_ratio'),
      market_cap: cell(m, 'market_cap'),
      pe: cell(m, 'price_to_earnings_ratio'),
      ps: cell(m, 'price_to_sales_ratio'),
      pb: cell(m, 'price_to_book_ratio'),
      ev_ebitda: cell(m, 'enterprise_value_to_ebitda_ratio'),
      peg: cell(m, 'peg_ratio'),
      roe: cell(m, 'return_on_equity'),
      fcf_margin: cell(m, 'free_cash_flow_margin'),
      quarters_n: i.length,
    },
    // 近 8 季营收 / 毛利率趋势 + 近 4 季估值指标
    quarters: i.map((q) => ({
      period: q.fiscal_period ?? q.report_period,
      revenue: cell(q, 'revenue'),
      gross_margin: cell(q, 'revenue') ? (cell(q, 'gross_profit') ?? 0) / cell(q, 'revenue') : null,
      net_income: cell(q, 'net_income'),
    })).reverse(),
    metrics_hist: ms.map((x) => ({
      period: x.fiscal_period ?? x.report_period,
      gross_margin: cell(x, 'gross_margin'),
      pe: cell(x, 'price_to_earnings_ratio'),
      ps: cell(x, 'price_to_sales_ratio'),
      debt_to_equity: cell(x, 'debt_to_equity'),
    })).reverse(),
  }
}

async function layerNews(base, equity, name) {
  const q = equity ? `${base} ${name ? name + ' ' : ''}stock news catalyst` : `${base} crypto news`
  const r = await safeTimeout(dataApi.get('search/web', P.news(q)), 12_000)
  const rows = unwrapList(r).map((x) => ({ title: x.title, url: x.url, description: (x.description || x.content || '').slice(0, 220) }))
    .filter((x) => x.title && x.url)
  if (!rows.length) return { status: r ? 'empty' : 'error', error: r ? undefined : 'search-web 无响应' }
  let host = (u) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' } }
  return { status: 'ok', summary: { query: q, count: rows.length }, rows: rows.map((x) => ({ ...x, site: host(x.url) })) }
}

// ---------- 由各层生成"提示"，每条都带来源 ----------
function buildHints(L, equity) {
  const H = []
  const add = (layer, source, tone, text) => H.push({ layer, source, tone, text })
  const eq = L.equity?.status === 'ok' ? L.equity.summary : null
  const pp = L.perp?.status === 'ok' ? L.perp.summary : null
  if (eq?.price != null) {
    const md = (d) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '')
    const head = eq.price_session === 'regular'
      ? `正股盘中 ${eq.price.toFixed(2)}（${pct(eq.change_pct)}，${eq.change_basis}）`
      : eq.official_close != null
        ? `正股 ${md(eq.official_date)} 官方收盘 ${eq.official_close.toFixed(2)}（${pct(eq.change_pct)}${eq.change_quality === 'approx' ? '，' + eq.change_basis : ''}）`
        : `正股 ${eq.price.toFixed(2)}`
    const ext = eq.ext ? `；${eq.ext.label}价 ${eq.ext.price.toFixed(2)}（相对 ${md(eq.ext.close_date)} 收盘 ${pct(eq.ext.vs_close_pct)}，按 price_timestamp 判定时段，单独列出不计入涨跌幅）` : ''
    add('正股行情', eq.today_bar === 'ok' || eq.price_session !== 'regular' ? 'equity-candles + equity-meta' : 'equity-meta', eq.change_pct > 0 ? 'bull' : eq.change_pct < 0 ? 'bear' : 'neutral',
      `${head}${ext} · 现在${eq.rth_label || (eq.rth_open ? '盘中' : '休市')}`)
    if (eq.hi20 != null && eq.last_bar?.c >= eq.hi20 * 0.995) add('正股行情', 'equity-candles', 'bull', `日线收在 20 日高点附近（${eq.hi20.toFixed(2)}），趋势偏强`)
    else if (eq.lo20 != null && eq.last_bar?.c <= eq.lo20 * 1.005) add('正股行情', 'equity-candles', 'bear', `日线收在 20 日低点附近（${eq.lo20.toFixed(2)}），趋势偏弱`)
    if (eq.vol_ratio != null && eq.vol_ratio >= 1.5) add('正股行情', 'equity-candles', 'neutral', `最新日线成交量是 20 日均量的 ${eq.vol_ratio.toFixed(1)} 倍，有资金异动`)
  }
  if (pp) {
    if (eq?.price && pp.mark) {
      const basis = (pp.mark / eq.price - 1) * 100
      if (Math.abs(basis) >= 0.3) add('永续快照', 'exchange-perp + equity-meta', basis > 0 ? 'bear' : 'bull',
        `永续 mark ${pp.mark.toFixed(2)} 相对正股${eq.price_session_label ?? ''}价${basis > 0 ? '溢价' : '折价'} ${Math.abs(basis).toFixed(2)}%${eq.rth_open ? '' : '（⚠ 无套利锚定期：正股休市，永续独自定价，基差可能拉到 ±3%）'}`)
    }
    if (pp.funding_8h != null) {
      const f = pp.funding_8h * 100
      const tone = f >= 0.05 ? 'bear' : f <= -0.02 ? 'bull' : 'neutral'
      const ann = pp.funding_ann ?? pp.funding_apr
      add('永续快照', 'exchange-perp', tone, `当前资金费率 ${((pp.funding_rate ?? 0) * 100).toFixed(4)}%/${pp.interval_h ?? 8}h（日成本 ${pp.funding_daily != null ? (pp.funding_daily * 100).toFixed(3) + '%' : '—'} = 费率 × ${pp.interval_h ? 24 / pp.interval_h : 3}，年化 ${ann != null ? (ann * 100).toFixed(1) + '%' : '—'}）${f >= 0.05 ? '，多头付费偏贵' : f <= -0.02 ? '，空头付费，空头拥挤' : ''}`)
    }
    if (pp.oi_usd != null) {
      const vs = (pp.oi_venues ?? []).filter((x) => x.oi_usd != null)
      add('永续快照', 'exchange-perp ×3 所', 'neutral', `${pp.exchange} 永续持仓 ${fmtUsd(pp.oi_usd)}（单所口径）${pp.oi_sum3 != null && vs.length > 1 ? `；${vs.map((x) => `${x.exchange} ${fmtUsd(x.oi_usd)}`).join(' + ')} = 三所合计 ${fmtUsd(pp.oi_sum3)}` : ''}`)
    }
  }
  const k = L.klines?.status === 'ok' ? L.klines.summary : null
  if (k) add('永续 K 线', 'exchange-klines', k.change_24h > 0 ? 'bull' : k.change_24h < 0 ? 'bear' : 'neutral',
    `永续 ${k.change_span_h >= 23 ? '24h' : `近 ${k.change_span_h.toFixed(1)}h`} ${pct(k.change_24h)}，区间 ${k.low_24h}–${k.high_24h}，${k.interval} ATR ${k.atr_pct?.toFixed(2) ?? '—'}%（${k.bars} 根 ${k.interval}）`)
  const ls = L.lsr?.status === 'ok' ? L.lsr.summary : null
  if (ls) add('多空账户比', 'exchange-long-short-ratio', ls.last >= 1.8 ? 'bear' : ls.last <= 0.85 ? 'bull' : 'neutral',
    `多空账户比 ${ls.last.toFixed(2)}（${ls.long_pct.toFixed(0)}% 账户做多）· ${ls.crowd}${ls.change_24h != null ? `，24h ${ls.change_24h >= 0 ? '+' : ''}${ls.change_24h.toFixed(2)}` : ''}${ls.points >= 100 ? `，处于近 ${ls.points}h 的 ${ls.pct_rank.toFixed(0)}% 分位` : ''}${ls.last >= 1.8 ? '；散户拥挤时反向风险更大' : ''}`)
  const fu = L.funding?.status === 'ok' ? L.funding.summary : null
  if (fu) {
    const tr = fu.trend === 'rising' ? '走高' : fu.trend === 'falling' ? '走低' : '平稳'
    let t = `近 ${fu.periods} 期资金费率均值 ${(fu.avg * 100).toFixed(4)}%，最近 3 期${tr}`
    if (fu.flip && fu.flip.periods_ago <= 3) t += `；${fu.flip.periods_ago === 0 ? '本期' : fu.flip.periods_ago + ' 期前'}刚${fu.flip.to === 'positive' ? '翻正（多头开始付费）' : '翻负（空头开始付费）'}`
    add('资金费率历史', 'exchange-funding-history', fu.flip && fu.flip.periods_ago <= 3 ? (fu.flip.to === 'negative' ? 'bull' : 'bear') : fu.trend === 'rising' ? 'bear' : fu.trend === 'falling' ? 'bull' : 'neutral', t)
  }
  const lc = L.liq_chart?.status === 'ok' ? L.liq_chart.summary : null
  if (lc && lc.total_24h > 0) {
    const dom = lc.long_share >= 65 ? '多头被清为主（下杀洗多）' : lc.long_share <= 35 ? '空头被清为主（上攻轧空）' : '多空双向清算'
    add('已实现清算（聚合）', 'market-liquidation-chart', lc.long_share >= 65 ? 'bear' : lc.long_share <= 35 ? 'bull' : 'neutral',
      `近 ${lc.hours}h 已实现强平 ${fmtUsd(lc.total_24h)}：多 ${fmtUsd(lc.long_24h)} / 空 ${fmtUsd(lc.short_24h)} · ${dom}`)
  }
  const lo = L.liq_order?.status === 'ok' ? L.liq_order.summary : null
  // 坑：逐笔接口有保留期（7% 波动期间只返回 $4K）→ 只看大单明细，金额合计一律用 market-liquidation-chart
  if (lo?.largest) add('已实现清算（逐笔）', 'market-liquidation-order', lo.largest.side === 'long' ? 'bear' : 'bull',
    `${lo.exchange} 最大一笔强平：${lo.largest.side === 'long' ? '多单' : '空单'} ${fmtUsd(lo.largest.usd)} @ ${lo.largest.price}（逐笔只覆盖 ${lo.span_h < 1 ? Math.max(1, Math.round(lo.span_h * 60)) + ' 分钟' : lo.span_h.toFixed(1) + 'h'}、${lo.count} 笔，有保留期，金额合计以聚合清算为准）`)
  const dp = L.depth?.status === 'ok' ? L.depth.summary : null
  if (dp?.imbalance_pct != null) add('盘口深度', 'exchange-depth', dp.imbalance_pct >= 15 ? 'bull' : dp.imbalance_pct <= -15 ? 'bear' : 'neutral',
    `前 20 档订单簿：买 ${fmtUsd(dp.bid_usd)} / 卖 ${fmtUsd(dp.ask_usd)}（${dp.imbalance_pct >= 0 ? '买盘厚' : '卖盘厚'} ${Math.abs(dp.imbalance_pct).toFixed(0)}%，覆盖 ±${dp.range_pct?.toFixed(2) ?? '—'}%）${dp.ask_wall?.price ? `，卖墙 ${dp.ask_wall.price}` : ''}${dp.bid_wall?.price ? `，买墙 ${dp.bid_wall.price}` : ''}`)
  const fd = L.fundamentals?.status === 'ok' ? L.fundamentals.summary : null
  if (fd) {
    const parts = []
    if (fd.gross_margin != null) parts.push(`毛利率 ${(fd.gross_margin * 100).toFixed(1)}%`)
    if (fd.revenue_yoy != null) parts.push(`营收同比 ${pct(fd.revenue_yoy * 100, 0)}`)
    if (fd.debt_to_equity != null) parts.push(`负债/权益 ${fd.debt_to_equity.toFixed(2)}`)
    if (fd.pe != null) parts.push(`PE ${fd.pe.toFixed(0)}`)
    if (fd.ps != null) parts.push(`PS ${fd.ps.toFixed(1)}`)
    if (parts.length) add('基本面', 'equity-income-statement / balance-sheet / financial-metrics',
      fd.revenue_yoy != null && fd.revenue_yoy > 0.2 ? 'bull' : fd.revenue_yoy != null && fd.revenue_yoy < 0 ? 'bear' : 'neutral',
      `${fd.fiscal_period ?? '最新季度'}：${parts.join(' · ')}`)
  }
  const nw = L.news?.status === 'ok' ? L.news.rows : null
  if (nw?.length) add('新闻', 'search-web', 'neutral', `最新相关：${nw[0].title}（${nw[0].site}）`)
  return H
}

const equityProbe = new Map() // base -> { at, v }
// 永续 mark 与正股现价相差多少以内视为同一标的：高波动股盘前/盘后溢价可达 3–10%（SNDK 曾 3.0% 被误判为加密资产）
const EQUITY_MATCH_TOL = 0.15
async function detectEquityPerp(base, ctx) {
  const hit = equityProbe.get(base)
  if (hit && Date.now() - hit.at < 12 * H) return hit.v
  const perpR = ctx.perpRaw ?? (await getPerpRobust(P.perp(ctx), 6000))
  ctx.perpRaw = perpR?._fallback ? null : perpR
  const mark = num(one(perpR)?.funding?.mark_price)
  let meta = mark ? await safeTimeout(dataApi.get('equity/meta', P.equityMeta(base)), 8000) : null
  if (mark && meta == null) { await sleep(2500); meta = await safeTimeout(dataApi.get('equity/meta', P.equityMeta(base)), 8000) } // 限流退避重试一次
  const m = one(meta)
  const px = num(m?.price)
  const v = !!(mark && px && String(m?.symbol || '').toUpperCase() === base && Math.abs(mark / px - 1) < EQUITY_MATCH_TOL)
  // 只有两边都真的拿到了才缓存结论：正股报价请求失败（限流/超时，meta=null）时判"不是股票"不可信，
  // 旧版会把这个误判缓存 12h，SNDK 期间被当成 24/7 加密资产（基差锚点为空、自检报红）
  const decided = perpR && (!mark || meta != null)
  if (decided) equityProbe.set(base, { at: Date.now(), v })
  else if (mark) {
    console.warn('[detectEquityPerp]', base, '正股报价请求失败，本次不缓存股票判定')
    if (hit) return hit.v // 沿用上一次（已过期）的确定结论，避免一次失败把股票当成加密资产
  }
  return v
}

async function getDataLayers(symbol, opts = {}) {
  const SYM = String(symbol || '').trim()
  const xs = isXStock(SYM) ? getXStock(SYM) : null
  const base = (xs?.underlying ?? SYM).toUpperCase()
  let equity = !!xs || isStock(SYM) || isStock(base) || !!opts.equity
  const force = opts.refresh ? new Set(String(opts.refresh).split(',')) : new Set()
  const iv = INTERVALS.includes(opts.interval) ? opts.interval : '1h'

  const res = await resolvePair(base, equity)
  const ctx = res ? { pair: res.pair, exchange: res.exchange, perpRaw: res.perp ?? null } : null
  // 不在内置股票表里的代码（如 SNDK）：永续 mark 与正股现价相差 <3% 即视为"美股永续"，补上正股 / 财报层
  if (!equity && ctx) equity = await detectEquityPerp(base, ctx)

  const na = (why) => async () => ({ status: 'n/a', note: why })
  const noPerp = na(`${base} 没有可用的 USDT 永续合约`)
  const tasks = {
    equity: equity ? () => layerEquity(base) : na('加密资产没有正股行情层'),
    perp: ctx ? () => layerPerp(ctx) : noPerp,
    klines: ctx ? () => layerKlines(ctx, iv) : noPerp,
    lsr: ctx ? () => layerLsr(ctx) : noPerp,
    funding: ctx ? () => layerFunding(ctx) : noPerp,
    // 1000PEPE 这类合约名：清算聚合要用合约 base 查询
    liq_chart: async () => {
      const r = await layerLiqChart(base)
      const alt = ctx?.pair?.split('/')[0]
      if (r.status === 'ok' || !alt || alt === base) return r
      const r2 = await layerLiqChart(alt)
      return r2.status === 'ok' ? { ...r2, note: `按合约名 ${alt} 查询` } : r
    },
    liq_order: () => layerLiqOrder(base, ctx),
    depth: ctx ? () => layerDepth(ctx) : noPerp,
    fundamentals: equity ? () => layerFundamentals(base) : na('加密资产没有财报'),
    news: null, // 依赖正股名称，稍后
  }
  const keys = Object.keys(tasks).filter((k) => tasks[k])
  // K 线按间隔分别缓存
  const results = await Promise.all(keys.map((k) => cached(k === 'klines' ? `${base}@${iv}` : base, k, tasks[k], force.has(k) || force.has('all'))))
  const L = Object.fromEntries(keys.map((k, i) => [k, results[i]]))
  const name = L.equity?.summary?.name ?? xs?.name ?? null
  L.news = await cached(base, 'news', () => layerNews(base, equity, name), force.has('news') || force.has('all'))

  // 每层实际执行的命令（照抄格式，可直接在终端复现）
  const cmds = {
    equity: equity ? [cli('equity-meta', P.equityMeta(base)), cli('equity-candles', P.equityCandles(base))] : [],
    perp: ctx ? [cli('exchange-perp', P.perp(ctx))] : [],
    klines: ctx ? [cli('exchange-klines', P.klines(ctx, iv))] : [],
    lsr: ctx ? [cli('exchange-long-short-ratio', P.lsr(ctx))] : [],
    funding: ctx ? [cli('exchange-funding-history', P.funding(ctx))] : [],
    liq_chart: [cli('market-liquidation-chart', P.liqChart(base))],
    liq_order: [cli('market-liquidation-order', P.liqOrder(base, ctx))],
    depth: ctx ? [cli('exchange-depth', P.depth(ctx))] : [],
    fundamentals: equity ? [cli('equity-income-statement', P.income(base)), cli('equity-balance-sheet', P.balance(base)), cli('equity-financial-metrics', P.metrics(base))] : [],
    news: L.news?.summary?.query ? [cli('search-web', P.news(L.news.summary.query))] : [],
  }
  // 清算阶梯（估算）提示 —— 延迟加载避免循环依赖；结果自带 5 分钟缓存
  let ladder = null
  if (ctx) {
    const { getLiqLadder } = require('./liqLadder')
    ladder = await safeTimeout(getLiqLadder(base), 25_000)
  }
  const ladderHints = []
  const ladderCheckText = (c) => {
    if (!c) return ''
    const r = c.reconcile
    const ratio = (x) => (x?.ratio != null ? `实际≈模型×${x.ratio.toFixed(2)}` : x?.model_zero ? '模型为 0' : '—')
    const rec = r?.status === 'na' || !r?.long ? '对账：数据不足' : `对账：多头 ${ratio(r.long)}、空头 ${ratio(r.short)}`
    return ` ${ladder?.calibrated ? '（参数已按真实清算校准）' : ''}校验：总量闭合${c.closure?.status === 'pass' ? '✓' : '✗'}；${rec}；${c.cross_venue?.summary ?? ''}`
  }
  if (ladder?.available) {
    const fu = (v) => fmtUsd(v)
    const nl = ladder.nearest_long, ns = ladder.nearest_short
    const parts = []
    const band = (x) => `${x.low}–${x.high}${x.coarse ? `（${x.step} 点细档，所在 ${x.coarse.step} 点粗档 ${x.coarse.low}–${x.coarse.high} 共 ${fu(x.coarse.usd)}）` : ''}`
    if (nl) parts.push(`下方多头燃料 ${band(nl)}（${pct(nl.dist_pct, 1)}，约 ${fu(nl.usd)}）`)
    if (ns) parts.push(`上方空头燃料 ${band(ns)}（${pct(ns.dist_pct, 1)}，约 ${fu(ns.usd)}）`)
    ladderHints.push({
      layer: '清算阶梯（估算）',
      source: '估算模型：exchange-klines × exchange-long-short-ratio × exchange-perp',
      tone: ladder.skew_10pct >= 0.2 ? 'bull' : ladder.skew_10pct <= -0.2 ? 'bear' : 'neutral',
      text: `${parts.join('；')}。${ladder.bias}（估算，非交易所数据）${ladderCheckText(ladder.checks)}`,
    })
  }
  // 3. 派生指标 + 四读数判读（价格 / OI / 费率）
  let derived = null
  try {
    const { computeDerived, regimeText } = require('./derived')
    derived = await safeTimeout(computeDerived({ base, ctx, equity, L, ladder, cli }), 15_000)
    const txt = regimeText(derived)
    if (txt) {
      const r = derived.regime['24h']
      derived.hint = {
        layer: '四读数判读',
        source: '派生：exchange-klines × OKX/Gate OI 历史 × exchange-perp 费率',
        tone: { bull: 'bull', bear: 'bear', danger: 'bear', warn: 'neutral', neutral: 'neutral' }[r?.tone] ?? 'neutral',
        text: txt,
      }
    }
  } catch (e) {
    derived = { available: false, reason: String(e?.message || e) }
  }
  const layers = LAYERS.map((d) => ({
    ...d,
    cli: cmds[d.key] ?? [],
    ttl_s: Math.round(ttlFor(d.key) / 1000),
    venue: ['perp', 'klines', 'lsr', 'funding', 'depth'].includes(d.key) && ctx ? `${ctx.exchange} · ${ctx.pair}` : d.key.startsWith('liq_') ? '全网聚合' : d.key === 'news' ? 'Web' : equity ? '美股' : null,
    ...(L[d.key] || { status: 'n/a' }),
  }))
  return {
    symbol: SYM,
    base,
    kind: xs ? 'xstock' : equity ? 'stock' : 'perp',
    pair: ctx?.pair ?? null,
    exchange: ctx?.exchange ?? null,
    interval: iv,
    intervals: INTERVALS,
    exchanges: PERP_EXCHANGES,
    generated_at: Date.now(),
    layers,
    hints: [...(derived?.hint ? [derived.hint] : []), ...buildHints(L, equity), ...ladderHints],
    derived,
    pitfalls: (() => {
      try { return require('./pitfalls').buildPitfalls({ L, equity, ladder, derived, ctx }) } catch (e) { return [] }
    })(),
  }
}

// 1.1 正股实时：批量（最多 20 个）
async function getEquityBatch(symbols) {
  const list = [...new Set(symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean))].slice(0, 20)
  if (!list.length) return { data: [], cli: null }
  const params = { symbol: list.join(',') }
  const r = await safeTimeout(dataApi.get('equity/meta', params), 12_000)
  const rows = unwrapList(r).map((x) => ({
    symbol: x.symbol, name: x.name ?? null, price: num(x.price), day_change_percent: num(x.day_change_percent), price_timestamp: num(x.price_timestamp),
  }))
  return { data: rows, cli: cli('equity-meta', params), rth: isUSMarketOpen() }
}

module.exports = { getDataLayers, getEquityBatch, resolvePair, detectEquityPerp, cli, P, LAYERS, INTERVALS, PERP_EXCHANGES, EQUITY_MATCH_TOL }
