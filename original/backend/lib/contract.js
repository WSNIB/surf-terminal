// 5. 输出契约：把各层结果压成一个固定形状的 JSON（字段名 / 单位 / 口径固定，便于下游机器读）
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')
const { getDataLayers } = require('./dataLayers')
const { getLiqLadder } = require('./liqLadder')
const { etParts } = require('./equitySession')
const { getVenueOi } = require('./oiVenues')
const { createAsserts } = require('./asserts')
const { checkContract, mergeInvariants } = require('./invariants')
const { basisSplit } = require('./basis')
const { getFuturesBoard, getFuturesRow, buildLiquidation24h } = require('./marketFlow')

const CONTRACT_VERSION = '1.1'
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data && typeof r.data === 'object' ? r.data : null)
// 价格：至少 6 位有效数字、至少 2 位小数（旧版 ≥$1 一律 2 位小数，ATOM 1.16 只剩 3 位有效数字，基差无法复算）
const rPx = (v) => (v == null ? null : Math.abs(v) >= 10_000 ? +v.toFixed(2) : +v.toPrecision(6))
const r2 = (v) => (v == null ? null : +v.toFixed(2))
const rUsd = (v) => (v == null ? null : Math.round(v))
const rSig = (v, n = 6) => (v == null ? null : +v.toPrecision(n))

// 契约字段说明（同时用于前端"字段口径"表）
const FIELDS = [
  ['symbol', 'string', '标的代码', '请求参数'],
  ['as_of', 'ISO8601 UTC', '本次快照生成时间', '服务器时钟'],
  ['spot.last', 'number', '美股：盘中 = 最新成交，非盘中 = 官方收盘（盘前/盘后价见 meta.ext_hours）；加密：现货最新价', 'equity-meta / equity-candles；exchange-price --type spot'],
  ['spot.close', 'number|null', '最近一个交易日官方收盘（加密 24/7 为 null）', 'equity-candles'],
  ['spot.chg_pct', '%', '美股按官方收盘口径；加密 = 现货 24h 涨跌', 'equity-candles；exchange-price'],
  ['spot.high / low / volume', 'number', '正股现货口径（不是永续）：美股 = 最近完整日线（盘中 = 当日未完成日线）；加密 = 现货 24h；见 meta.day_range_source', 'equity-candles；exchange-price'],
  ['perp.mark', 'number', '永续标记价', 'exchange-perp'],
  ['perp.basis_vs_close_pct', '%', 'mark / spot.close − 1（最近官方收盘）', '派生'],
  ['perp.basis_vs_ext_pct', '%|null', 'mark / meta.ext_hours.last − 1（盘前 / 盘后价；盘中为 null）', '派生'],
  ['perp.basis_anchor', 'last|ext|close', 'basis_pct 用的锚价：盘中 last（现价）；盘前 / 盘后 ext（盘后价）；拿不到盘后价时 close', '派生'],
  ['perp.basis_session', 'regular|pre|post', '锚价所属时段（由 spot_session 决定）', '派生'],
  ['perp.basis_pct', '%', '兼容字段 = 当前展示口径（basis_label）', '派生'],
  ['perp.funding_rate', '小数/期', '当期资金费率（交易所见 perp.funding_venue；每期 = meta.funding_interval_h 小时）', 'exchange-perp'],
  ['perp.funding_ann_pct', '%', 'funding_rate × (24 / 间隔小时) × 365 × 100', '派生'],
  ['perp.oi_usd', 'USD', '全网单边 OI = Σ 各所 open_interest_usd（见 perp.oi_venue / meta.oi_venues）', 'exchange-perp × 各所'],
  ['perp.oi_change', '对象', '24h OI 变化，OI 与变化来自同一家交易所：{oi_venue, oi_delta_venue, oi_usd, oi_delta_24h_<venue>, usd_pct, qty_pct}', 'OKX rubik'],
  ['positioning.account_lsr', '比值', '多头账户数 / 空头账户数（账户数，非名义额；交易所见 account_lsr_venue）', 'exchange-long-short-ratio'],
  ['positioning.position_lsr', '比值', '多头持仓额 / 空头持仓额（看板口径）', 'market-futures'],
  ['positioning.density', '比值|null', 'Σladder.long.usd / Σladder.short.usd（就是展示出来的档相除；任一侧为空 → null，并给 density_reason = long_unavailable | short_unavailable）', '清算阶梯（估算）'],
  ['positioning.density_pm10', '比值|null', 'long_fuel_pm10_usd / short_fuel_pm10_usd（±10% 全部档，不受 levels 影响）', '清算阶梯（估算）'],
  ['positioning.long/short_fuel_pm10_usd', 'USD', '现价 ±10% 内多头 / 空头强平燃料（= 近场各档 usd 之和）', '清算阶梯（估算）'],
  ['ladder.long/short[]', '数组', '近场细档（±10%），按离现价由近到远；优先选 ≥2 所确认的档，不够时补未确认档（confirmed: false）', '清算阶梯（估算）'],
  ['ladder.long/short_unavailable', 'string|null', '该侧不发布的原因（对账超出 [0.2, 5] 或原始燃料 / OI > 5）', '清算阶梯 checks'],
  ['ladder[].xv / xv_venues / confirmed', '扩展', '三所校验：Binance / OKX / Bybit 各自跑同一模型，该价位（±1 档）在几所是显著档；≥2 所才算 confirmed', 'exchange-klines + exchange-long-short-ratio + exchange-perp × 3 所'],
  ['ladder[].book_usd / fuel_x_book', '扩展', 'book_usd = 现价到该档之间三所可见挂单（超出盘口可见范围时为 null）；fuel_x_book = 该档燃料 ÷ 挂单（超出范围时除以可见挂单合计，是上限参考）', 'exchange-depth × 3 所（各 100 档）'],
  ['realized_liq.today_*_usd', 'USD', '今日已实现强平，聚合口径（美股按美东 00:00 起，加密按 UTC 00:00 起，见 meta.today_tz）', 'market-liquidation-chart'],
  ['realized_liq.venue / scope_label', 'string', 'today_*_usd 的口径：小时清算图默认只覆盖 Binance 单所，不是全市场', 'market-liquidation-chart'],
  ['realized_liq.all_market_24h', '对象|null', '全市场滚动 24h 清算（各所清算榜 All 行）：long_usd / short_usd / total_usd / venues_n', 'market-liquidation-exchange-list'],
  ['meta.lev_cap', 'number', '模型允许的最高杠杆档：股票永续 = min(20x, 合约上限)；加密 = 模型档位最高 50x。ladder 每档 lev_mix 不得超过它', '清算阶梯'],
  ['realized_liq.largest', '对象|null', '今日最大一笔强平（逐笔接口，仅用于看大单）', 'market-liquidation-order'],
  ['meta.model / window_days', 'string / 天', '模型版本与回看窗口（校准后）', '清算阶梯'],
  ['meta.is_estimate', 'bool', 'positioning / ladder 是模型估算，不是交易所逐仓数据', '—'],
  ['meta.confidence', 'high|medium|low', '两侧置信度取较低者；每侧见 meta.confidence_by_side，原因见 meta.confidence_reasons', '清算阶梯 checks'],
  ['asserts', '对象', '返回前断言：Σ多 ≤ OI、Σ空 ≤ OI、OI = Σ各所、oi_delta_venue = oi_venue、density 可复算', '—'],
]

// 选档：近场细档中 ≥ 本侧最大档 10% 的候选里，先取离现价最近的一档，再按金额补足 n 档；输出按距离排序
function pickLevels(near, mark, n) {
  if (!near?.length) return []
  const max = Math.max(...near.map((x) => x.usd))
  // P0-6：优先输出 ≥2 所确认的档；不够 n 档时用未确认档补足（标 confirmed: false），不再把整侧清空
  const pos = near.filter((x) => x.usd > 0)
  const confAll = pos.filter((x) => x.xv?.confirmed)
  const cands = confAll.filter((x) => x.usd >= max * 0.1)
  const byDist = [...cands].sort((a, b) => Math.abs(a.price - mark) - Math.abs(b.price - mark))
  const picked = new Set(byDist.slice(0, 1))
  for (const x of [...cands].sort((a, b) => b.usd - a.usd)) {
    if (picked.size >= n) break
    picked.add(x)
  }
  for (const x of [...confAll].sort((a, b) => b.usd - a.usd)) {
    if (picked.size >= n) break
    picked.add(x)
  }
  for (const x of [...pos].sort((a, b) => b.usd - a.usd)) {
    if (picked.size >= n) break
    picked.add(x)
  }
  return [...picked]
    .sort((a, b) => Math.abs(a.price - mark) - Math.abs(b.price - mark))
    .map((x) => {
      const top = Object.entries(x.lev_mix ?? {})[0]
      return {
        lo: rPx(x.low),
        hi: rPx(x.high),
        usd: rUsd(x.usd),
        lev_mix: top ? { [top[0]]: +top[1].toFixed(2) } : {},
        // 扩展：三所校验 + 盘口
        xv: x.xv ? `${x.xv.confirmed_by}/${x.xv.of}` : null,
        xv_venues: x.xv?.venues ?? [],
        confirmed: !!x.xv?.confirmed,
        book_usd: x.book?.covered ? rUsd(x.book.book_usd) : null,
        fuel_x_book: x.book?.fuel_x_book ?? null,
      }
    })
}

// 置信度：每侧由对账给（P1-14），再叠加闭合 / 跨所 / 点位三项；整体取两侧较低者
const RANK = { high: 3, medium: 2, low: 1 }
const minLevel = (...xs) => xs.filter(Boolean).reduce((a, x) => (RANK[x] < RANK[a] ? x : a), 'high')
function confidenceOf(ladder) {
  const c = ladder?.checks
  if (!c) return { level: 'low', by_side: { long: 'low', short: 'low' }, reasons: ['清算阶梯不可用'] }
  const reasons = [...(ladder.confidence_reasons ?? [])]
  let common = 'high'
  if (c.closure?.status !== 'pass') { common = minLevel(common, 'medium'); reasons.push('总量闭合未通过') }
  if (!c.cross_venue?.confirmed) { common = minLevel(common, 'medium'); reasons.push('跨所高低点未对齐') }
  if (c.levels?.status === 'na') { common = minLevel(common, 'medium'); reasons.push('点位三所校验：可用交易所不足 2 家') }
  else if (c.levels?.status !== 'pass') { common = minLevel(common, 'medium'); reasons.push('最近显著档未获 ≥2 所确认') }
  const by_side = {
    long: minLevel(ladder.sides?.long?.confidence ?? 'medium', common),
    short: minLevel(ladder.sides?.short?.confidence ?? 'medium', common),
  }
  return { level: minLevel(by_side.long, by_side.short), by_side, reasons }
}

async function buildContract(symbol, { levels = 2 } = {}) {
  const d = await getDataLayers(symbol)
  const base = d.base
  const lay = Object.fromEntries(d.layers.map((l) => [l.key, l]))
  const eq = lay.equity?.status === 'ok' ? lay.equity.summary : null
  const pp = lay.perp?.status === 'ok' ? lay.perp.summary : null
  const ls = lay.lsr?.status === 'ok' ? lay.lsr.summary : null
  const lc = lay.liq_chart?.status === 'ok' ? lay.liq_chart : null
  const lo = lay.liq_order?.status === 'ok' ? lay.liq_order.summary : null
  const dv = d.derived?.available ? d.derived : null
  const metric = (k) => dv?.metrics?.find((m) => m.key === k) ?? null
  const [ladder, venueOi, futRow] = await Promise.all([
    d.pair ? safeTimeout(getLiqLadder(base), 25_000) : null,
    d.pair ? safeTimeout(getVenueOi(d.pair.split('/')[0], { mark: lay.perp?.summary?.mark }), 15_000).catch(() => null) : null,
    safeTimeout(getFuturesBoard(), 10_000).then((arr) => getFuturesRow(arr, base)).catch(() => null),
  ])
  const L = ladder?.available ? ladder : null
  const isStock = d.kind !== 'perp'
  const notes = []

  // ── spot ──
  let spot = { last: null, close: null, chg_pct: null, high: null, low: null, volume: null }
  let ext = null
  if (isStock && eq) {
    const bar = eq.price_session === 'regular' ? null : eq.last_bar
    spot = {
      last: rPx(eq.price_session === 'regular' ? eq.price : eq.official_close ?? eq.price),
      close: rPx(eq.official_close),
      chg_pct: r2(eq.change_pct),
      high: rPx(bar?.h ?? null),
      low: rPx(bar?.l ?? null),
      volume: bar?.v != null ? Math.round(bar.v) : null,
    }
    if (eq.price_session === 'regular') notes.push('盘中：spot.high/low/volume 需等当日日线完成，暂为 null')
    if (eq.change_quality === 'approx') notes.push(`spot.chg_pct 为近似值：${eq.change_basis}`)
    if (eq.ext) ext = { session: eq.ext.session, last: rPx(eq.ext.price), vs_close_pct: r2(eq.ext.vs_close_pct), ts: new Date(eq.ext.ts * 1000).toISOString().replace(/\.\d+Z$/, 'Z') }
  } else if (d.pair) {
    const coinBase = d.pair.split('/')[0]
    const coin = coinBase.replace(/^1000+/, '')
    const mult = coinBase === coin ? 1 : Number(coinBase.slice(0, coinBase.length - coin.length))
    const ex = d.exchange === 'hyperliquid' ? 'binance' : d.exchange
    const p = one(await safeTimeout(dataApi.exchange.price({ pair: `${coin}/USDT`, type: 'spot', exchange: ex }), 8000))
    if (p) {
      spot = {
        last: rPx(num(p.last) != null ? num(p.last) * mult : null),
        close: null,
        chg_pct: r2(num(p.change_24h_pct)),
        high: rPx(num(p.high_24h) != null ? num(p.high_24h) * mult : null),
        low: rPx(num(p.low_24h) != null ? num(p.low_24h) * mult : null),
        volume: num(p.volume_24h_base) != null ? Math.round(num(p.volume_24h_base) / mult) : null,
      }
      if (mult !== 1) notes.push(`spot 已按 ×${mult} 换算到合约 ${coinBase} 的价格单位`)
    } else notes.push('现货价格暂不可用')
  }

  // ── perp ──
  const bs = basisSplit(isStock
    ? { mark: pp?.mark ?? null, last: eq?.price_session === 'regular' ? eq.price : null, close: eq?.official_close ?? null, ext: ext ? { last: ext.last } : null, session: eq?.price_session ?? 'closed' }
    : { mark: pp?.mark ?? null, last: spot.last })
  // OI：全网单边 = Σ 各所 open_interest_usd（P0-1）；拿不到才退回单所并标注
  const netOk = venueOi?.n >= 1 && venueOi.oi_usd > 0
  const oiUsd = netOk ? venueOi.oi_usd : pp?.oi_usd ?? null
  const oiVenue = netOk ? venueOi.oi_venue : pp?.exchange ?? null
  if (!netOk && pp?.oi_usd) notes.push(`全网 OI 暂不可用，perp.oi_usd 退回 ${pp.exchange} 单所`)
  // OI 变化：只有 OKX 有公开小时级历史 → 单独成一个对象，OI 与变化都取 OKX（P0-5，不与全网 OI 混在一起）
  const okx = dv?.oi_venues?.find((v) => v.d24) ?? null
  const dv24 = okx?.d24 ?? null
  const dVenue = okx?.venue?.toLowerCase() ?? null
  const oi_change = dv24
    ? {
        oi_venue: dVenue,
        oi_delta_venue: dVenue,
        oi_usd: rUsd(dv24.usd_now),
        oi_usd_24h_ago: rUsd(dv24.usd_ago),
        [`oi_delta_24h_${dVenue}`]: rUsd(dv24.delta_usd),
        usd_pct: r2(dv24.usd_pct),
        qty_pct: r2(dv24.qty_pct),
        note: `${okx.venue} 单所：OI 与 24h 变化同一家交易所；全网 OI 没有公开的小时级历史`,
      }
    : null
  const perp = {
    mark: rPx(pp?.mark ?? null),
    basis_vs_close_pct: bs.basis_vs_close_pct != null ? r2(bs.basis_vs_close_pct) : null,
    basis_vs_ext_pct: bs.basis_vs_ext_pct != null ? r2(bs.basis_vs_ext_pct) : null,
    basis_anchor: bs.basis_anchor,
    basis_anchor_px: bs.basis_anchor_px != null ? rPx(bs.basis_anchor_px) : null,
    basis_session: bs.basis_session,
    basis_label: bs.basis_label,
    basis_pct: bs.basis_pct != null ? r2(bs.basis_pct) : null,
    funding_rate: rSig(pp?.funding_rate ?? null, 6),
    funding_venue: pp?.exchange ?? null,
    funding_ann_pct: pp?.funding_ann != null ? r2(pp.funding_ann * 100) : null,
    oi_usd: rUsd(oiUsd),
    oi_venue: oiVenue,
    oi_change,
  }

  const sumUsd = (a) => (Array.isArray(a) ? a.reduce((x, y) => x + (y.usd || 0), 0) : null)
  // ── ladder（先出档，density 用这里展示的同一组数字）──
  const n = Math.max(1, Math.min(10, Number(levels) || 2))
  const ladderOut = {
    long: L && !L.long_unavailable ? pickLevels(L.long_near, L.mark, n) : [],
    short: L && !L.short_unavailable ? pickLevels(L.short_near, L.mark, n) : [],
    long_bands_total: L && !L.long_unavailable ? (L.long_near ?? []).filter((x) => x.usd > 0).length : 0,
    short_bands_total: L && !L.short_unavailable ? (L.short_near ?? []).filter((x) => x.usd > 0).length : 0,
    long_unavailable: L?.long_unavailable ?? null,
    short_unavailable: L?.short_unavailable ?? null,
  }
  ladderOut.long_sum_usd = sumUsd(ladderOut.long)
  ladderOut.short_sum_usd = sumUsd(ladderOut.short)

  // ── positioning（density = Σladder.long / Σladder.short，就是上面展示的档；任一侧为空 → null + 原因）──
  // 阶梯为空（不发布 / 不可用）→ fuel = 0
  const fuelL = L && !L.long_unavailable ? sumUsd(L.long_near) ?? 0 : 0
  const fuelS = L && !L.short_unavailable ? sumUsd(L.short_near) ?? 0 : 0
  const fuelLr = rUsd(fuelL)
  const fuelSr = rUsd(fuelS)
  const positionLsr = num(futRow?.long_short_ratio)
  const emptySide = !ladderOut.long.length ? 'long' : !ladderOut.short.length ? 'short' : null
  const emptyWhy = (side) =>
    !L ? '清算阶梯整体不可用（上游取数失败）'
      : L[`${side}_unavailable`] ? `对账后不发布：${L[`${side}_unavailable`]}`
      : !(L[`${side}_near`] ?? []).some((x) => x.usd > 0) ? '±10% 内模型没有任何档（先查三所校验阈值 / 近场归一化）'
      : '近场有档但选档后为空（先查三所校验阈值死锁）'
  const positioning = {
    account_lsr: ls?.last != null ? r2(ls.last) : null,
    account_lsr_label: '账户数比（多头账户 / 空头账户，按人头）',
    account_lsr_venue: d.exchange ?? null,
    position_lsr: positionLsr != null ? r2(positionLsr) : null,
    position_lsr_label: '持仓额比（多头持仓额 / 空头持仓额，看板口径）',
    lsr: ls?.last != null ? r2(ls.last) : null, // 兼容字段 = account_lsr
    density: emptySide ? null : +(ladderOut.long_sum_usd / ladderOut.short_sum_usd).toFixed(4),
    density_formula: 'Σladder.long.usd / Σladder.short.usd（任一侧为空 → null，并给 density_reason）',
    density_reason: emptySide ? `${emptySide}_unavailable` : null,
    density_reason_detail: emptySide ? emptyWhy(emptySide) : null,
    density_pm10: fuelLr > 0 && fuelSr > 0 ? +(fuelLr / fuelSr).toFixed(4) : null,
    long_fuel_pm10_usd: fuelLr,
    short_fuel_pm10_usd: fuelSr,
  }

  // ── realized_liq（今日：美股 = 美东 00:00 起，和交易日一致；加密 = UTC 00:00 起；合计只用聚合口径）──
  const nowSec = Math.floor(Date.now() / 1000)
  const day0 = isStock ? nowSec - etParts(nowSec).mins * 60 - (nowSec % 60) : Math.floor(nowSec / 86400) * 86400
  const todayTz = isStock ? 'America/New_York' : 'UTC'
  const today = (lc?.series ?? []).filter((r) => r[0] >= day0)
  const lg = lo?.largest && lo.largest.t >= day0 ? lo.largest : null
  const realized_liq = {
    today_long_usd: lc ? rUsd(today.reduce((a, r) => a + r[1], 0)) : null,
    today_short_usd: lc ? rUsd(today.reduce((a, r) => a + r[2], 0)) : null,
    largest: lg ? { ex: lg.exchange ?? lo.exchange, side: lg.side, px: rPx(lg.price), usd: rUsd(lg.usd) } : null,
    // 口径：today_* 来自小时清算图，接口默认只覆盖 Binance 单所——不是全市场
    venue: (lc?.summary?.exchanges ?? []).join('+').toLowerCase() || 'binance',
    scope_label: `${(lc?.summary?.exchanges ?? []).join('+') || 'Binance'} 单所 · 今日（${isStock ? '美东' : 'UTC'} 00:00 起）`,
    all_market_24h: null,
  }
  // 全市场 24h（各所清算榜 All 行），与上面单所口径并列展示
  try {
    const exR = await safeTimeout(dataApi.market.liquidation_exchange_list({ symbol: base, time_range: '24h', sort_by: 'liquidation_usd', order: 'desc' }), 6000)
    const agg = buildLiquidation24h(exR?.data)
    if (agg) {
      realized_liq.all_market_24h = {
        long_usd: rUsd(agg.long_usd), short_usd: rUsd(agg.short_usd), total_usd: rUsd(agg.long_usd + agg.short_usd),
        venues_n: agg.venues_n ?? agg.venues?.length ?? 0,
        scope_label: `全市场 ${agg.venues_n ?? agg.venues?.length ?? 0} 所 · 滚动 24h`,
      }
    }
  } catch { /* 拿不到就保持 null，前端显示"未知" */ }

  if (!lc) notes.push('realized_liq 本次未取到（上游限流/超时），today_*_usd 为 null，表示"未知"而不是 0')
  if (!L) notes.push('清算阶梯不可用：positioning.density / fuel 与 ladder 为空')
  else if (!L.calibrated) notes.push('清算阶梯本次用默认参数（校准所需的真实清算数据暂缺），ladder 档位可能与校准后不同，下次刷新自动重试')
  const conf = confidenceOf(L)
  const pipeline = buildPipeline({ L, eq, pp, isStock, spot, perp, metric, d, okx, lc, ladderOut, venueOi })

  // 返回前断言（验收）
  const A = createAsserts('contract')
  const nearOi = L?.oi_usd ?? perp.oi_usd
  A.sideLeOi('long_fuel_pm10', fuelL, nearOi)
  A.sideLeOi('short_fuel_pm10', fuelS, nearOi)
  A.sideLeOi('ladder.long', sumUsd(ladderOut.long), perp.oi_usd)
  A.sideLeOi('ladder.short', sumUsd(ladderOut.short), perp.oi_usd)
  if (netOk) A.oiEqVenues(venueOi.oi_usd, venueOi.venues)
  if (oi_change) A.sameVenue('perp.oi_change', oi_change.oi_venue, oi_change.oi_delta_venue)
  A.check('density 可复算', positioning.density != null && Math.abs(positioning.density - ladderOut.long_sum_usd / ladderOut.short_sum_usd) < 1e-3, emptySide ? `${emptySide} ladder 为空：${positioning.density_reason_detail}` : `density ${positioning.density} ≠ Σladder`)
  A.check('ladder ⊆ fuel', sumUsd(ladderOut.long) <= fuelLr + Math.max(1, ladderOut.long.length) && sumUsd(ladderOut.short) <= fuelSr + Math.max(1, ladderOut.short.length), 'ladder 各档之和 > fuel')
  A.check('fuel=0 ⇒ ladder 空', (fuelLr > 0 || !ladderOut.long.length) && (fuelSr > 0 || !ladderOut.short.length), 'fuel 为 0 但 ladder 有档')
  const asserts = A.result()
  const out = {
    symbol: base,
    as_of: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    spot,
    perp,
    positioning,
    ladder: ladderOut,
    realized_liq,
    meta: {
      model: 'newpos_lsr_lev_v2',
      window_days: L?.params?.window_days ?? null,
      is_estimate: true,
      confidence: conf.level,
      // —— 以下为扩展字段（契约核心字段之外，向后兼容）——
      contract_version: CONTRACT_VERSION,
      confidence_by_side: conf.by_side,
      confidence_reasons: conf.reasons,
      calibrated: !!L?.calibrated,
      perp_venue: d.exchange ? `${d.exchange} ${d.pair}` : null,
      oi_venue: oiVenue,
      oi_venues: venueOi?.venues?.map((v) => ({ venue: v.venue, usd: rUsd(v.usd), included: v.included, note: v.note ?? null })) ?? null,
      oi_delta_venue: dVenue,
      oi_sum_usd: netOk ? rUsd(venueOi.oi_usd) : null,
      oi_sum3_usd: netOk ? rUsd(venueOi.venues.filter((v) => v.included && ['binance', 'okx', 'bybit'].includes(v.venue)).reduce((a, v) => a + v.usd, 0)) : null,
      funding_venue: pp?.exchange ?? null,
      funding_interval_h: pp?.interval_h ?? null,
      basis_anchor: bs.basis_anchor,
      basis_session: bs.basis_session,
      basis_label: bs.basis_label,
      day_range_source: isStock ? 'spot:equity-candles' : `spot:${d.exchange === 'hyperliquid' ? 'binance' : d.exchange}`,
      day_range_label: isStock ? '正股日线高低（现货，不是永续）' : '现货 24h 高低（不是永续）',
      spot_session: isStock ? eq?.price_session ?? null : '24/7',
      ext_hours: ext,
      ladder_bucket: L?.params?.near_bucket ?? null,
      ladder_range_pct: L?.params?.near_range_pct ?? null,
      lev_cap: L?.lev_cap ?? null,
      lev_cap_source: L?.lev_cap_source ?? null,
      today_tz: todayTz,
      xv_rule: L?.checks?.levels?.rule ?? null,
      xv_bias: L?.checks?.levels?.bias ?? null,
      today_since: new Date(day0 * 1000).toISOString().replace(/\.\d+Z$/, 'Z'),
      notes,
    },
    asserts,
  }
  for (const side of ['long', 'short']) {
    const got = ladderOut[side].length
    const unc = ladderOut[side].filter((x) => !x.confirmed).length
    if (ladderOut[`${side}_unavailable`]) notes.push(`ladder.${side} 不发布：${ladderOut[`${side}_unavailable`]}`)
    else if (L && got < n) notes.push(`ladder.${side} ±10% 内只有 ${got} 档`)
    if (unc) notes.push(`ladder.${side} 有 ${unc} 档未获 ≥2 所确认（confirmed: false）`)
  }
  // 标的根本不存在（没有永续、也不是有报价的股票）：不跑不变量——否则会把"代码不存在"误报成"上游取数失败"
  if (!d.pair && !eq) {
    const why = `${base} 没有可用的永续合约，也没有正股报价——请确认代码是否正确`
    out.available = false
    out.unavailable_reason = why
    out.meta.confidence = 'low'
    out.meta.confidence_by_side = { long: 'low', short: 'low' }
    out.meta.confidence_reasons = [why]
    out.asserts = { ok: null, skipped: true, reason: why, passed: 0, failures: [] }
    return { contract: out, validation: { ok: false, errors: [why], missing: [] }, pipeline }
  }
  out.available = true
  out.asserts = mergeInvariants(out.asserts, checkContract(out), `contract ${base}`)
  // 自检未通过时不允许继续显示"高置信"：整体与两侧都降为 low，并写明原因
  if (out.asserts.ok === false) {
    const fails = (out.asserts.failures ?? []).map((f) => (typeof f === 'string' ? f : f?.name ?? String(f)))
    out.meta.confidence = 'low'
    out.meta.confidence_by_side = { long: 'low', short: 'low' }
    out.meta.confidence_reasons = [...(out.meta.confidence_reasons ?? []), `自检未通过 ${fails.length} 条（${fails.slice(0, 2).join('；')}${fails.length > 2 ? '…' : ''}），置信度强制降为低`]
  }
  return { contract: out, validation: validate(out), pipeline }
}

// 规范流水线：每一步用了哪些调用、本次结果、是否达标
function buildPipeline({ L, eq, pp, isStock, spot, perp, metric, d, okx, lc, ladderOut, venueOi }) {
  const ck = L?.checks ?? {}
  const pctS = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`)
  const usdS = (v) => (v == null ? '—' : Math.abs(v) >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : `$${(v / 1e6).toFixed(2)}M`)
  const steps = []
  // 1 阶梯
  steps.push({
    key: 'ladder',
    title: '杠杆分布模型出阶梯',
    calls: ['exchange-klines（1h，30 天）', 'exchange-long-short-ratio'],
    status: !L ? 'fail' : L.params?.window_days === 30 ? 'pass' : 'warn',
    result: L
      ? `${L.exchange} ${L.pair}：${L.coverage?.bars ?? '—'} 根 1h K 线（窗口 ${L.params?.window_days} 天），多空比覆盖 ${L.coverage?.lsr_coverage_pct?.toFixed(0) ?? '—'}%；杠杆分布 多=${L.params?.profile_long} / 空=${L.params?.profile_short}${L.calibrated ? '（按真实清算校准）' : '（原始参数）'}`
      : '清算阶梯不可用',
  })
  // 2 OI → USD
  const cl = ck.closure
  steps.push({
    key: 'oi_usd',
    title: 'OI 换算成美元',
    calls: ['exchange-perp'],
    status: !perp.oi_usd ? 'fail' : cl?.status === 'pass' ? 'pass' : 'warn',
    result: perp.oi_usd
      ? `全网 OI ${usdS(perp.oi_usd)}（${(venueOi?.venues ?? []).filter((v) => v.included).map((v) => `${v.name ?? v.venue} ${usdS(v.usd)}`).join(' + ') || perp.oi_venue}）；多空阶梯按同一个 OI 归一，总量闭合${cl?.status === 'pass' ? '通过' : '未通过'}${okx ? `；24h 变化单列，取 ${okx.venue} 自己的 OI 与变化` : ''}`
      : 'OI 拿不到，无法换算',
  })
  // 3 对账
  const rc = ck.reconcile
  const rr = (x) => (x?.ratio == null ? '—' : `${x.ratio.toFixed(2)}×`)
  steps.push({
    key: 'reconcile',
    title: '用真实清算对账',
    calls: ['market-liquidation-chart'],
    status: !rc ? 'fail' : rc.status === 'pass' ? 'pass' : rc.status === 'na' ? 'na' : 'warn',
    result: !rc ? '—' : rc.status === 'na' ? rc.reason ?? '近 7 天清算太少，无法对账' : `近 ${rc.hours} 小时 实际 / 模型：多头 ${rr(rc.long)}，空头 ${rr(rc.short)}（1/3–3× 内为通过）`,
  })
  // 4 盘口
  const bk = L?.book
  const near = [...ladderOut.long, ...ladderOut.short].filter((x) => x.fuel_x_book != null)
  steps.push({
    key: 'depth',
    title: '盘口补充',
    calls: ['exchange-depth（Binance / OKX / Bybit 永续，各 100 档）'],
    status: bk?.venues?.length ? (bk.venues.length >= 2 ? 'pass' : 'warn') : 'fail',
    result: bk?.venues?.length
      ? `${bk.venues.join(' / ')} 可见买盘 ${usdS(bk.bid_usd)}（覆盖下方 ${bk.cover_down_pct}%）、卖盘 ${usdS(bk.ask_usd)}（覆盖上方 ${bk.cover_up_pct}%）${near.length ? `；契约档位燃料是可见挂单的 ${near.map((x) => `${x.fuel_x_book}×`).join(' / ')}` : ''}`
      : bk?.reason ?? '盘口拿不到',
  })
  // 5 现货对齐
  const basis = metric('basis')
  steps.push({
    key: 'spot',
    title: '对齐现货',
    calls: isStock ? ['equity-meta', 'equity-candles'] : ['exchange-price（spot）'],
    status: spot.last == null ? 'fail' : isStock && eq?.change_quality === 'approx' ? 'warn' : 'pass',
    result:
      spot.last == null
        ? '现货价格拿不到'
        : isStock
          ? `官方收盘 ${spot.close}（${eq?.official_date ?? '—'}），${eq?.price_session_label ?? eq?.price_session ?? ''}；基差 vs 收盘 ${pctS(perp.basis_vs_close_pct)}${perp.basis_vs_ext_pct != null ? `，vs 盘后价 ${pctS(perp.basis_vs_ext_pct)}` : ''}（展示：${perp.basis_label}）；今日 K 线：${eq?.today_bar ?? '—'}`
          : `现货 ${spot.last}，永续基差 ${pctS(perp.basis_pct)}`,
  })
  // 6 三所校验
  const xv = ck.cross_venue
  const lv = ck.levels
  const unconf = [...ladderOut.long, ...ladderOut.short].filter((x) => !x.confirmed).length
  steps.push({
    key: 'xvenue',
    title: '点位先跨 Binance / OKX / Bybit 校验',
    calls: ['exchange-klines × 3 所', 'exchange-long-short-ratio × 3 所', 'exchange-perp × 3 所'],
    status: !xv || !lv ? 'fail' : xv.status === 'pass' && lv.status === 'pass' && !unconf ? 'pass' : lv.status === 'na' ? 'na' : 'warn',
    result: `高低点：${xv?.summary ?? '—'}；点位：${lv?.summary ?? '—'}；契约输出 ${ladderOut.long.length + ladderOut.short.length} 档${unconf ? `，其中 ${unconf} 档未获确认（标 confirmed: false）` : '，全部 ≥2 所确认'}`,
  })
  // 7 is_estimate
  steps.push({
    key: 'estimate',
    title: '输出带 is_estimate: true',
    calls: [],
    status: L?.is_estimate === true ? 'pass' : 'warn',
    result: '契约 meta.is_estimate = true；清算阶梯 / 清算地图 / 派生指标接口同样带 is_estimate: true',
  })
  return steps
}

// 契约校验：必填字段存在且类型正确（null 允许，但会列为 missing）
function validate(c) {
  const errors = []
  const missing = []
  const need = (path, type) => {
    const v = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), c)
    if (v === undefined) errors.push(`${path} 缺失`)
    else if (v === null) missing.push(path)
    else if (type === 'array' ? !Array.isArray(v) : typeof v !== type) errors.push(`${path} 类型应为 ${type}`)
  }
  need('symbol', 'string'); need('as_of', 'string')
  for (const k of ['last', 'close', 'chg_pct', 'high', 'low', 'volume']) need(`spot.${k}`, 'number')
  for (const k of ['mark', 'basis_vs_close_pct', 'basis_pct', 'funding_rate', 'funding_ann_pct', 'oi_usd']) need(`perp.${k}`, 'number')
  need('perp.basis_anchor', 'string'); need('perp.oi_venue', 'string')
  const oc = c.perp?.oi_change
  if (oc && oc.oi_venue !== oc.oi_delta_venue) errors.push('perp.oi_change 的 oi_venue ≠ oi_delta_venue')
  for (const k of ['account_lsr', 'density', 'long_fuel_pm10_usd', 'short_fuel_pm10_usd']) need(`positioning.${k}`, 'number')
  need('ladder.long', 'array'); need('ladder.short', 'array')
  for (const side of ['long', 'short']) (c.ladder?.[side] ?? []).forEach((x, i) => {
    if (!(x.lo < x.hi)) errors.push(`ladder.${side}[${i}] lo 应小于 hi`)
    if (typeof x.usd !== 'number') errors.push(`ladder.${side}[${i}].usd 类型应为 number`)
  })
  need('realized_liq.today_long_usd', 'number'); need('realized_liq.today_short_usd', 'number')
  need('meta.model', 'string'); need('meta.window_days', 'number'); need('meta.is_estimate', 'boolean'); need('meta.confidence', 'string')
  // 自检（asserts / 不变量）失败 = 契约不可用，validation 不能单独报 ok
  if (c.asserts && c.asserts.ok === false) {
    for (const f of c.asserts.failures ?? []) errors.push(`asserts：${typeof f === 'string' ? f : f?.name ?? String(f)}`)
  }
  return { ok: errors.length === 0, errors, missing }
}

module.exports = { buildContract, FIELDS, CONTRACT_VERSION, rPx }
