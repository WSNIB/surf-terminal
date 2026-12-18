// 3. 派生指标 + 「价格 / OI / 费率」四读数组合判读
//   basis        = 盘中 perp_mark / 现价 − 1；非盘中 perp_mark / 盘前盘后价 − 1（另列 basis_vs_close_pct / basis_vs_ext_pct）
//   funding_ann  = funding_rate * (24 / funding_interval_hours) * 365
//   density      = Σ 多头近场档 usd / Σ 空头近场档 usd（与展示的数同一组；分母 0 → null）
//   fuel_pm5     = sum(fuel where |liq/px - 1| <= 0.05)
//   cum_at(P)    = sum(fuel with liq >= P) / total
//   oi_delta_24h = 同一所 oi_usd_now - oi_usd_24h_ago（附 oi_venue = oi_delta_venue）
//   lsr          = 多头账户数 / 空头账户数（账户数，不是名义额）
//   book_imbal   = bid_depth / (bid_depth + ask_depth)
const { basisSplit } = require('./basis')
const { createAsserts } = require('./asserts')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('./pair')

const H = 3600
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data) ?? null

// 判读阈值：变化不到阈值视为"持平"，不硬套规则
const TH = {
  '24h': { price: 0.5, oi: 1.0 },
  '4h': { price: 0.3, oi: 0.5 },
}

// 用户给定的判读表（前 5 条），外加表里没有的组合（标为"表外"）
const RULES = [
  { key: 'short_cover', price: 'up', oi: 'down', funding: 'any', meaning: '空头回补（不可持续）', tone: 'warn', in_table: true },
  { key: 'new_longs', price: 'up', oi: 'up', funding: 'pos', meaning: '新多进场（可持续）', tone: 'bull', in_table: true },
  { key: 'new_shorts', price: 'down', oi: 'up', funding: 'neg', meaning: '新空进场（下跌延续）', tone: 'bear', in_table: true },
  { key: 'longs_trapped', price: 'down', oi: 'up', funding: 'pos', meaning: '多头扛单（危险）', tone: 'danger', in_table: true },
  { key: 'capitulation', price: 'down', oi: 'down', funding: 'any', meaning: '多头投降（接近尾声）', tone: 'neutral', in_table: true },
  { key: 'shorts_fighting', price: 'up', oi: 'up', funding: 'neg', meaning: '涨势中空头逆势加仓（表外组合：有轧空燃料，但需确认）', tone: 'warn', in_table: false },
]

const fetchJson = async (url, ms = 8000) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const r = await fetch(url, { signal: ac.signal })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

// 1000PEPE → PEPE ×1000
function splitBase(b) {
  const m = String(b).match(/^(1000+)(.+)$/)
  return m ? { coin: m[2], mult: Number(m[1]) } : { coin: b, mult: 1 }
}

// OI 历史：Surf 没有逐所 OI 历史，Binance / Bybit 公共接口在本环境被地区限制 → 用 OKX、Gate 公共接口
async function oiHistOkx(coin) {
  const url = `https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instId=${coin}-USDT-SWAP&period=1H&limit=30`
  const j = await fetchJson(url)
  const rows = (Array.isArray(j?.data) ? j.data : [])
    .map((r) => ({ t: Math.floor(Number(r[0]) / 1000), qty: num(r[2]), usd: num(r[3]) }))
    .filter((r) => r.t && r.qty != null && r.usd != null)
    .sort((a, b) => a.t - b.t)
  return rows.length ? { venue: 'OKX', market: `${coin}-USDT-SWAP`, url, rows } : null
}
async function oiHistGate(coin) {
  const url = `https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=${coin}_USDT&interval=1h&limit=30`
  const j = await fetchJson(url)
  const rows = (Array.isArray(j) ? j : [])
    .map((r) => {
      const usd = num(r.open_interest_usd)
      const mk = num(r.mark_price)
      return { t: num(r.time), usd, qty: usd != null && mk ? usd / mk : null }
    })
    .filter((r) => r.t && r.qty != null)
    .sort((a, b) => a.t - b.t)
  return rows.length ? { venue: 'Gate', market: `${coin}_USDT`, url, rows } : null
}
// 取 now 与 now−hours 两个点（允许 ±1 根的偏差）
function deltaOf(rows, hours) {
  if (!rows?.length) return null
  const now = rows[rows.length - 1]
  const target = now.t - hours * H
  let ago = null
  for (const r of rows) if (r.t <= target + H / 2) ago = r
  if (!ago || now.t - ago.t < (hours - 1) * H) return null
  return {
    usd_now: now.usd,
    usd_ago: ago.usd,
    delta_usd: now.usd != null && ago.usd != null ? now.usd - ago.usd : null,
    usd_pct: now.usd && ago.usd ? (now.usd / ago.usd - 1) * 100 : null,
    qty_pct: now.qty && ago.qty ? (now.qty / ago.qty - 1) * 100 : null,
    t_now: now.t,
    t_ago: ago.t,
  }
}

const dirOf = (v, th) => (v == null ? null : v > th ? 'up' : v < -th ? 'down' : 'flat')
const ARROW = { up: '↑', down: '↓', flat: '→' }

function classify(pricePct, oiPct, fr, w) {
  const th = TH[w]
  const p = dirOf(pricePct, th.price)
  const o = dirOf(oiPct, th.oi)
  const f = fr == null ? null : fr > 0 ? 'pos' : fr < 0 ? 'neg' : 'zero'
  const base = { window: w, price_pct: pricePct, oi_pct: oiPct, funding_rate: fr, price_dir: p, oi_dir: o, funding_sign: f, thresholds: th }
  if (p == null || o == null) return { ...base, rule: null, meaning: '数据不足，无法判读', tone: 'na' }
  if (p === 'flat' || o === 'flat') {
    return { ...base, rule: null, meaning: `${p === 'flat' ? '价格' : 'OI'}变化未超过阈值（±${p === 'flat' ? th.price : th.oi}%）→ 不硬套规则，信号不明确`, tone: 'na' }
  }
  const hit = RULES.find((r) => r.price === p && r.oi === o && (r.funding === 'any' || r.funding === f || (f === 'zero' && r.funding === 'neg')))
  if (!hit) return { ...base, rule: null, meaning: '不在判读表内的组合', tone: 'na' }
  return { ...base, rule: hit.key, meaning: hit.meaning, tone: hit.tone, in_table: hit.in_table }
}

const cache = new Map()
const TTL = 60_000

/**
 * @param o.base   标的（SNDK / BTC）
 * @param o.ctx    {pair, exchange}
 * @param o.equity 是否美股永续
 * @param o.L      getDataLayers 的各层结果
 * @param o.ladder getLiqLadder 结果（可为 null）
 * @param o.cli    命令格式化
 */
async function computeDerived({ base, ctx, equity, L, ladder, cli }) {
  if (!ctx) return { available: false, reason: `${base} 没有可用的永续合约` }
  const key = `${base}|${ctx.exchange}`
  const hit = cache.get(key)
  const perpS = L.perp?.summary ?? {}
  const calls = []
  const ctxBase = ctx.pair.split('/')[0]
  const { coin, mult } = splitBase(ctxBase)

  let ext = hit && Date.now() - hit.at < TTL ? hit.v : null
  if (!ext) {
    const kParams = { pair: ctx.pair, type: 'perp', exchange: ctx.exchange, interval: '1h', limit: 30 }
    const spotParams = { pair: `${coin}/USDT`, type: 'spot', exchange: ctx.exchange === 'hyperliquid' ? 'binance' : ctx.exchange }
    const [kR, spotR, okx, gate] = await Promise.all([
      safeTimeout(dataApi.exchange.klines(kParams), 10_000).catch(() => null),
      equity ? Promise.resolve(null) : safeTimeout(dataApi.exchange.price(spotParams), 8000).catch(() => null),
      oiHistOkx(coin),
      oiHistGate(coin),
    ])
    const bars = (one(kR)?.candles ?? []).map((b) => ({ t: num(b.timestamp), c: num(b.close) })).filter((b) => b.t && b.c != null).sort((a, b) => a.t - b.t)
    ext = { kParams, spotParams, bars, spot: one(spotR), okx, gate }
    cache.set(key, { at: bars.length ? Date.now() : Date.now() - TTL + 10_000, v: ext }) // K 线为空（多为限流）只缓存 10s
  }
  calls.push(cli('exchange-klines', ext.kParams))
  if (!equity) calls.push(cli('exchange-price', ext.spotParams))

  // ── 1. basis ──
  const mark = num(perpS.mark)
  let cash = null
  let cashSrc = null
  if (equity) {
    cash = num(L.equity?.summary?.price)
    cashSrc = `正股 ${base}（equity-meta · 价格时段按 price_timestamp 判定为「${L.equity?.summary?.price_session_label ?? '—'}」）`
  } else if (ext.spot) {
    cash = num(ext.spot.last) != null ? num(ext.spot.last) * mult : null
    cashSrc = `${ext.spotParams.exchange} 现货 ${ext.spotParams.pair}${mult !== 1 ? ` ×${mult}` : ''}`
  }
  // P0-4：基差拆成 vs 收盘 / vs 盘前盘后价；展示值随时段切换（盘中 vs 现价，非盘中 vs 盘后价）
  const eqS = L.equity?.summary ?? null
  const bs = equity
    ? basisSplit({ mark, last: eqS?.price_session === 'regular' ? cash : null, close: num(eqS?.official_close), ext: eqS?.ext ? { last: num(eqS.ext.price) } : null, session: eqS?.price_session ?? 'closed' })
    : basisSplit({ mark, last: cash })
  const basis = bs.basis_pct != null ? bs.basis_pct / 100 : null

  // ── 2. funding_ann ──
  const fr = num(perpS.funding_rate)
  const ivh = num(perpS.interval_h) ?? 8
  const funding_ann = fr != null ? fr * (24 / ivh) * 365 : null

  // ── 3/4/5. density / fuel_pm5 / cum_at（来自清算阶梯估算）──
  // P0-7：density 用展示出来的近场档位金额直接算：Σ多头档 usd / Σ空头档 usd；分母为 0 → null
  const sumUsd = (a) => (Array.isArray(a) ? a.reduce((x, y) => x + (y.usd || 0), 0) : 0)
  const nearL = ladder?.available ? sumUsd(ladder.long_near) : null
  const nearS = ladder?.available ? sumUsd(ladder.short_near) : null
  const density = nearL != null && nearS > 0 ? nearL / nearS : null
  const c5x = ladder?.available ? ladder.cum?.['5%'] : null
  const density_pm5 = c5x && c5x.long != null && c5x.short > 0 ? c5x.long / c5x.short : null
  const c5 = ladder?.available ? ladder.cum?.['5%'] : null
  const fuel_pm5 = c5 ? c5.long + c5.short : null
  const curve = ladder?.available ? ladder.cum_curve : null
  const at = (side, pct) => curve?.[side]?.find((x) => Math.abs(x.pct - pct) < 1e-9) ?? null

  // ── 6. oi_delta_24h ──
  const venues = [ext.okx, ext.gate].filter(Boolean).map((v) => ({
    venue: v.venue,
    market: v.market,
    url: v.url,
    d24: deltaOf(v.rows, 24),
    d4: deltaOf(v.rows, 4),
    last_t: v.rows[v.rows.length - 1].t,
  }))
  const primary = venues.find((v) => v.d24) ?? null
  const secondary = venues.find((v) => v !== primary && v.d24) ?? null
  for (const v of venues) calls.push(`curl -s "${v.url}"`)

  // ── 7. lsr / 8. book_imbal ──
  const lsr = num(L.lsr?.summary?.last)
  const bd = num(L.depth?.summary?.bid_depth)
  const ad = num(L.depth?.summary?.ask_depth)
  const book_imbal = bd != null && ad != null && bd + ad > 0 ? bd / (bd + ad) : null

  // ── 价格变化（同一永续合约 1h K 线）──
  const bars = ext.bars
  const pxChg = (hours) => {
    if (bars.length < 2) return null
    const last = bars[bars.length - 1]
    const ago = [...bars].reverse().find((b) => b.t <= last.t - hours * H)
    return ago ? (last.c / ago.c - 1) * 100 : null
  }
  const p24 = pxChg(24)
  const p4 = pxChg(4)

  // ── 四读数判读：OI 方向用持仓数量（币 / 股），剔除价格涨跌对美元 OI 的影响 ──
  const regime = {
    '24h': classify(p24, primary?.d24?.qty_pct ?? null, fr, '24h'),
    '4h': classify(p4, primary?.d4?.qty_pct ?? null, fr, '4h'),
  }
  // 第二家交易所方向是否一致
  for (const [w, k] of [['24h', 'd24'], ['4h', 'd4']]) {
    const a = primary?.[k]?.qty_pct
    const b = secondary?.[k]?.qty_pct
    const th = TH[w].oi
    regime[w].oi_venue = primary?.venue?.toLowerCase() ?? null
    regime[w].oi_delta_venue = primary?.venue?.toLowerCase() ?? null
    regime[w].oi_basis = 'qty'
    regime[w].oi_label = primary ? `${primary.venue} 持仓数量（币 / 股）${w} 变化` : null
    regime[w].confirm = secondary && b != null && a != null ? confirmOf(secondary.venue, a, b, th) : null
  }

  const metrics = [
    {
      key: 'basis', label: `基差 basis（${bs.basis_label}）`, formula: equity ? (bs.basis_session === 'regular' ? 'perp_mark / 盘中现价 − 1' : 'perp_mark / 盘前盘后价 − 1；另列 vs 官方收盘') : 'perp_mark / 现货 − 1', value: basis,
      display: basis == null ? '—' : `${basis >= 0 ? '+' : ''}${(basis * 100).toFixed(3)}%`,
      anchor: bs.basis_session,
      basis_anchor: bs.basis_anchor,
      basis_session: bs.basis_session,
      basis_label: bs.basis_label,
      basis_vs_close_pct: bs.basis_vs_close_pct,
      basis_vs_ext_pct: bs.basis_vs_ext_pct,
      read: basis == null ? '拿不到现货 / 正股价格' : equity && !L.equity?.summary?.rth_open ? `⚠ 无套利锚定期（${L.equity?.summary?.rth_label ?? '正股休市'}）：永续独自定价，${basis > 0 ? '溢价' : '折价'}不代表可套利价差` : basis > 0.0005 ? '永续溢价：多头愿意付更高价' : basis < -0.0005 ? '永续折价：空头更主动' : '基本贴合现货',
      inputs: equity
        ? `mark ${mark ?? '—'}；vs 收盘 ${eqS?.official_close ?? '—'} = ${bs.basis_vs_close_pct != null ? `${bs.basis_vs_close_pct >= 0 ? '+' : ''}${bs.basis_vs_close_pct}%` : '—'}；vs ${eqS?.ext ? `${eqS.ext.label ?? '盘后'}价 ${eqS.ext.price}` : '盘后价 —'} = ${bs.basis_vs_ext_pct != null ? `${bs.basis_vs_ext_pct >= 0 ? '+' : ''}${bs.basis_vs_ext_pct}%` : '—'}`
        : `mark ${mark ?? '—'} ÷ ${cash != null ? +cash.toPrecision(8) : '—'}（${cashSrc ?? '—'}）`,
      source: equity ? 'exchange-perp + equity-meta' : 'exchange-perp + exchange-price(spot)',
    },
    {
      key: 'funding_ann', label: '年化资金费率 funding_ann', formula: 'funding_rate × (24 / 结算间隔小时) × 365', value: funding_ann,
      display: funding_ann == null ? '—' : `${funding_ann >= 0 ? '+' : ''}${(funding_ann * 100).toFixed(2)}%`,
      read: funding_ann == null ? '—' : funding_ann > 0.3 ? '多头付费很重，拥挤' : funding_ann > 0 ? '多头付费' : funding_ann < -0.3 ? '空头付费很重，拥挤' : '空头付费',
      inputs: `费率 ${fr != null ? (fr * 100).toFixed(4) + '%' : '—'} / ${ivh}h 一次`,
      source: 'exchange-perp',
    },
    {
      key: 'density', label: '燃料密度 density', formula: 'Σ 多头近场档 usd / Σ 空头近场档 usd（±10%，与展示的档位同一组数）', value: density,
      display: density == null ? '—' : `${density.toFixed(2)}×`,
      read: density == null ? '清算阶梯不可用' : density > 1.2 ? '下方多头燃料更多' : density < 0.83 ? '上方空头燃料更多' : '两侧相当',
      inputs: density == null ? (nearS === 0 ? '空头近场档合计为 0（或该侧未发布），无法计算' : '—') : `多头 ${usdFmt(nearL)} ÷ 空头 ${usdFmt(nearS)}；±5% 内：${density_pm5 != null ? density_pm5.toFixed(2) + '×' : '—'}`,
      source: '清算阶梯（估算）',
      extra: { density_pm5, long_near_usd: nearL, short_near_usd: nearS },
    },
    {
      key: 'fuel_pm5', label: '±5% 燃料 fuel_pm5', formula: 'sum(fuel where |liq/px − 1| ≤ 0.05)', value: fuel_pm5,
      display: fuel_pm5 == null ? '—' : usdFmt(fuel_pm5),
      read: c5 ? `下方多头 ${usdFmt(c5.long)} / 上方空头 ${usdFmt(c5.short)}` : '—',
      inputs: ladder?.available && ladder.oi_usd ? `占 OI ${((fuel_pm5 / ladder.oi_usd) * 100).toFixed(1)}%` : '—',
      source: '清算阶梯（估算）',
    },
    {
      key: 'cum_at', label: '累计清算 cum_at(P)', formula: 'sum(fuel with liq ≥ P) / total', value: at('long', -5)?.share ?? null,
      display: curve ? `−5%：${pctFmt(at('long', -5)?.share)} · −10%：${pctFmt(at('long', -10)?.share)}` : '—',
      read: curve ? `向上 +5%：空头 ${pctFmt(at('short', 5)?.share)} · +10%：${pctFmt(at('short', 10)?.share)}` : '—',
      inputs: '跌到 P 时多头已被清算的比例（涨到 P 时空头同理）',
      source: '清算阶梯（估算）',
    },
    {
      key: 'oi_delta_24h', label: `OI 24h 变化（${primary?.venue ?? '—'} 单所）`, formula: `${primary?.venue ?? '同一所'} oi_usd_now − oi_usd_24h_ago（OI 与变化同一家交易所）`, value: primary?.d24?.delta_usd ?? null,
      oi_venue: primary?.venue?.toLowerCase() ?? null,
      oi_delta_venue: primary?.venue?.toLowerCase() ?? null,
      oi_usd: primary?.d24?.usd_now ?? null,
      display: primary?.d24?.delta_usd == null ? '—' : `${primary.d24.delta_usd >= 0 ? '+' : '−'}${usdFmt(Math.abs(primary.d24.delta_usd))}`,
      read: primary?.d24 ? `美元 ${sgn(primary.d24.usd_pct)}，持仓数量 ${sgn(primary.d24.qty_pct)}` : 'OI 历史暂不可用',
      inputs: primary ? `${primary.venue} ${primary.market}：${usdFmt(primary.d24.usd_ago)} → ${usdFmt(primary.d24.usd_now)}${secondary?.d24 ? `；${secondary.venue} 持仓数量 ${sgn(secondary.d24.qty_pct)}` : ''}` : '—',
      source: primary ? `${primary.venue} 公共接口` : '—',
    },
    {
      key: 'lsr', label: '多空账户比 lsr', formula: '多头账户数 / 空头账户数（不是名义额）', value: lsr,
      display: lsr == null ? '—' : lsr.toFixed(2),
      read: L.lsr?.summary?.crowd ?? '—',
      inputs: L.lsr?.summary?.long_pct != null ? `多头账户占 ${L.lsr.summary.long_pct.toFixed(1)}%（按人头，不代表资金方向）` : '—',
      source: 'exchange-long-short-ratio',
    },
    {
      key: 'book_imbal', label: '盘口失衡 book_imbal', formula: 'bid_depth / (bid_depth + ask_depth)', value: book_imbal,
      display: book_imbal == null ? '—' : book_imbal.toFixed(3),
      read: book_imbal == null ? '—' : book_imbal > 0.55 ? '买盘更厚' : book_imbal < 0.45 ? '卖盘更厚' : '基本均衡（0.5）',
      inputs: bd != null ? `买 ${+bd.toPrecision(6)} / 卖 ${+ad.toPrecision(6)}（盘口前 20 档，±${num(L.depth?.summary?.range_pct)?.toFixed(2) ?? '—'}%）` : '—',
      source: 'exchange-depth',
    },
  ]

  return {
    available: true,
    is_estimate: true, // density / fuel / cum_at 来自清算阶梯估算
    base,
    pair: ctx.pair,
    exchange: ctx.exchange,
    mark,
    metrics,
    cum_curve: curve,
    regime: {
      ...regime,
      rules: RULES,
      thresholds: TH,
      oi_basis: 'OI 方向按持仓数量（币 / 股）判断，剔除价格涨跌对美元 OI 的机械影响；美元口径同时列出',
      price_source: `${ctx.exchange} ${ctx.pair} 1h K 线`,
    },
    oi_venues: venues.map(({ url, ...v }) => v),
    asserts: (() => {
      const A = createAsserts('derived')
      for (const w of ['24h', '4h']) A.sameVenue(`regime.${w}`, regime[w].oi_venue, regime[w].oi_delta_venue)
      const od = metrics.find((m) => m.key === 'oi_delta_24h')
      A.sameVenue('oi_delta_24h', od?.oi_venue, od?.oi_delta_venue)
      if (density != null) A.check('density=Σlong/Σshort', Math.abs(density - nearL / nearS) < 1e-9, { density, nearL, nearS })
      return A.result()
    })(),
    calls,
    generated_at: Date.now(),
  }
}

function usdFmt(v) {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  return a >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : a >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(0)}`
}
const pctFmt = (v) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`)
const sgn = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`)

// 第二家交易所确认：分三态，不把"同向但幅度不够"说成"方向不一致"
function confirmOf(venue, a, b, th) {
  const da = dirOf(a, th)
  const db = dirOf(b, th)
  const word = (x) => (x > 0 ? '上升' : '下降')
  let status, text
  if (da === db) { status = 'agree'; text = '方向一致' }
  else if (a !== 0 && b !== 0 && Math.sign(a) === Math.sign(b)) {
    status = 'weak'
    text = `同向${word(b)}，但${Math.abs(b) < Math.abs(a) ? venue : '主所'}幅度未达确认阈值（±${th}%），确认力度弱`
  } else if (Math.abs(a) < th && Math.abs(b) < th) { status = 'agree'; text = '两所均在阈值内，视为持平' }
  else { status = 'conflict'; text = '方向相反，结论打折' }
  return { venue, oi_pct: b, threshold_pct: th, agree: status === 'agree', status, text }
}

function regimeText(d) {
  if (!d?.available) return null
  const one = (w) => {
    const r = d.regime[w]
    if (!r) return null
    const parts = `价格 ${ARROW[r.price_dir] ?? '?'}${r.price_pct != null ? sgn(r.price_pct) : ''} · OI ${ARROW[r.oi_dir] ?? '?'}${r.oi_pct != null ? sgn(r.oi_pct) : ''} · 费率 ${r.funding_sign === 'pos' ? '+' : r.funding_sign === 'neg' ? '−' : '0'}`
    const conf = r.confirm ? (r.confirm.status === 'agree' ? `，${r.confirm.venue} 同向` : r.confirm.status === 'weak' ? `，${r.confirm.venue} ${r.confirm.text}` : `，⚠ ${r.confirm.venue} OI 方向相反`) : ''
    return `${w}：${parts} → ${r.meaning}${conf}`
  }
  return [one('24h'), one('4h')].filter(Boolean).join('；')
}

module.exports = { computeDerived, regimeText, RULES, TH }
