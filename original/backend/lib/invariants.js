// 不变量检查（纯函数）：只断言"关系"，不断言"数值"。
// 输入 = 接口原样响应；输出 = 违反项列表（空数组 = 通过）。测试与录制器共用。
//
//  1. Σ多头各档 ≤ OI，Σ空头各档 ≤ OI
//  2. total_usd == Σrows.usd（表头 = 行之和）
//  3. oi_delta 的交易所 == 同一对象里 oi_usd 的交易所
//  4. basis_pct == (mark / anchor − 1) × 100，误差 < 0.05pp（盘中锚 = 现价，盘前/盘后锚 = ext_hours.last）
//  5. density == Σlong / Σshort（展示出来的同一组数字）；任一侧为 0 → null
//  6. long_fuel == 0 ⇒ ladder.long 为空且 density 为 null（空头同理）
//  7. remaining_usd == usd × (1 − swept_frac)
//  8. |dist_pct| ≤ range_pct（档中点到现价）
//  9. 全网 OI == Σ各所 open_interest_usd（单边，不乘 2）；跨接口一致（< 5%）

const sum = (a, k = 'usd') => (a ?? []).reduce((x, r) => x + (Number(r?.[k]) || 0), 0)
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-9)
const venueSum = (venues) => sum((venues ?? []).filter((v) => v.included && v.usd > 0))

function collector() {
  const v = []
  return {
    ok: (cond, msg) => {
      if (!cond) v.push(msg)
    },
    out: () => v,
  }
}

/** /api/contract 的 contract 对象 */
function checkContract(c) {
  const t = collector()
  const oi = c?.perp?.oi_usd
  const L = c?.ladder?.long ?? []
  const S = c?.ladder?.short ?? []
  const sL = sum(L)
  const sS = sum(S)
  const pos = c?.positioning ?? {}
  const fL = pos.long_fuel_pm10_usd
  const fS = pos.short_fuel_pm10_usd
  // 1
  t.ok(oi > 0, `#1 perp.oi_usd 缺失`)
  t.ok(sL <= oi * 1.001 && (fL ?? 0) <= oi * 1.001, `#1 多头燃料 ${Math.round(Math.max(sL, fL ?? 0))} > OI ${oi}`)
  t.ok(sS <= oi * 1.001 && (fS ?? 0) <= oi * 1.001, `#1 空头燃料 ${Math.round(Math.max(sS, fS ?? 0))} > OI ${oi}`)
  // 展示的档是 fuel 的子集
  // 容差：每档金额单独取整，N 档最多累积 N 美元误差（SOL 线上曾因 +$2 误报）
  const tolL = Math.max(1, L.length), tolS = Math.max(1, S.length)
  t.ok(sL <= (fL ?? 0) + tolL && sS <= (fS ?? 0) + tolS, `#5 ladder 各档之和超过 fuel（多 ${sL}/${fL}，空 ${sS}/${fS}）`)
  // 5 + 6 合并，区分真假零：两侧都有档 → density = ΣL/ΣS；任一侧为空 → density 必须 null 且给原因，
  //   但"空"本身就是失败（SNDK 这类有持仓的品种不该走到这里，多半是三所校验阈值死锁）
  if (L.length > 0 && S.length > 0) {
    t.ok(pos.density != null && Math.abs(pos.density - sL / sS) < 0.05, `#5 density ${pos.density} ≠ Σladder.long/Σladder.short ${(sL / sS).toFixed(3)}`)
  } else {
    const side = L.length === 0 ? 'long' : 'short'
    t.ok(pos.density === null, `#6 ${side} ladder 为空但 density = ${pos.density}（应为 null）`)
    t.ok(['long_unavailable', 'short_unavailable'].includes(pos.density_reason), `#6 density 为 null 时必须给出 density_reason（现为 ${pos.density_reason}）`)
    const why = pos.density_reason_detail ?? c?.ladder?.[`${side}_unavailable`] ?? '未给出'
    t.ok(false, `#6 ${side} ladder 为空——先查三所校验的阈值死锁（≥ 本侧最大档 25%）/ 对账不发布；根因：${why}`)
  }
  // 假零：fuel 为 0 却还有档
  if (fL !== undefined && !(fL > 0)) t.ok(L.length === 0, `#6 long_fuel = ${fL} 但 ladder.long 有 ${L.length} 档`)
  if (fS !== undefined && !(fS > 0)) t.ok(S.length === 0, `#6 short_fuel = ${fS} 但 ladder.short 有 ${S.length} 档`)
  // 3：不允许"全网 OI + 单所变化"并列；变化必须自带同所 OI
  const oc = c?.perp?.oi_change
  if (c?.perp?.oi_delta_24h != null) t.ok(c?.meta?.oi_delta_venue === c?.meta?.oi_venue, `#3 perp.oi_delta_24h 来自 ${c?.meta?.oi_delta_venue}，perp.oi_usd 来自 ${c?.meta?.oi_venue}`)
  if (oc) {
    t.ok(oc.oi_venue && oc.oi_venue === oc.oi_delta_venue, `#3 oi_change.oi_venue ${oc.oi_venue} ≠ oi_delta_venue ${oc.oi_delta_venue}`)
    t.ok(oc[`oi_delta_24h_${oc.oi_delta_venue}`] !== undefined, `#3 oi_change 缺少 oi_delta_24h_${oc.oi_delta_venue}`)
    const dv = oc[`oi_delta_24h_${oc.oi_delta_venue}`]
    if (dv != null && oc.oi_usd != null && oc.oi_usd_24h_ago != null) t.ok(Math.abs(oc.oi_usd - oc.oi_usd_24h_ago - dv) < 2, `#3 oi_change：now − ago ≠ delta`)
  }
  // 4：锚点从 spot_session 反推（不能用实现自己填的 basis_anchor，否则永远通过）
  const mark = c?.perp?.mark
  const sess = c?.meta?.spot_session
  const regular = sess == null || sess === 'regular' || sess === '24/7'
  const extPx = c?.meta?.ext_hours?.last
  const expAnchor = regular ? (c?.spot?.last > 0 ? 'last' : 'close') : extPx > 0 ? 'ext' : 'close'
  const ref = expAnchor === 'last' ? c?.spot?.last : expAnchor === 'ext' ? extPx : c?.spot?.close
  const anc = c?.perp?.basis_anchor
  t.ok(['last', 'ext', 'close'].includes(anc), `#4 basis_anchor = ${JSON.stringify(anc)}，应 ∈ {last, ext, close}`)
  t.ok(anc === expAnchor, `#4 spot_session = ${sess} 应锚 ${expAnchor}，实现填的是 ${anc}`)
  if (mark > 0 && ref > 0) {
    const b = (mark / ref - 1) * 100
    t.ok(c?.perp?.basis_pct != null && Math.abs(b - c.perp.basis_pct) < 0.05, `#4 basis_pct ${c?.perp?.basis_pct} ≠ mark/${expAnchor} −1 = ${b.toFixed(3)}（${sess}，锚 ${ref}）`)
  }
  if (mark > 0 && c?.spot?.close > 0 && c?.perp?.basis_vs_close_pct != null) {
    const b = (mark / c.spot.close - 1) * 100
    t.ok(Math.abs(b - c.perp.basis_vs_close_pct) < 0.05, `#4 basis_vs_close_pct ${c.perp.basis_vs_close_pct} ≠ mark/close −1 = ${b.toFixed(3)}`)
  }
  // 8 + 杠杆上限
  const range = c?.meta?.ladder_range_pct ?? 10
  // 杠杆上限必须由实现给出（股票永续 ≤20x，加密按模型档位最高 50x），不能在校验侧默认 20x
  const cap = c?.meta?.lev_cap
  const hasLev = [...L, ...S].some((b) => b.lev_mix && Object.keys(b.lev_mix).length)
  if (hasLev) t.ok(Number.isFinite(cap) && cap > 0, `meta.lev_cap 缺失（${cap}），无法核对档位杠杆——实现须给出本标的的杠杆上限`)
  for (const b of [...L, ...S]) {
    const dist = ((b.lo + b.hi) / 2 / mark - 1) * 100
    t.ok(Math.abs(dist) <= range + 1, `#8 档 ${b.lo}-${b.hi} 距现价 ${dist.toFixed(1)}% 超出 ±${range}%`)
    if (Number.isFinite(cap)) for (const k of Object.keys(b.lev_mix ?? {})) t.ok(parseInt(k, 10) <= cap, `杠杆 ${k} 超过上限 ${cap}x（档 ${b.lo}-${b.hi}）`)
  }
  // 9
  const vs = c?.meta?.oi_venues
  if (vs?.length) t.ok(Math.abs(oi - venueSum(vs)) < 1e6, `#9 perp.oi_usd ${oi} ≠ Σ各所 ${venueSum(vs)}`)
  return t.out()
}

/** /api/liq-map */
function checkLiqMap(m) {
  const t = collector()
  const oi = m?.oi_usd ?? m?.closure?.oi_usd
  for (const s of ['long', 'short']) {
    const side = m?.[s]
    if (!side) continue
    const rows = side.rows ?? []
    t.ok(Math.abs(side.total_usd - sum(rows)) < 1, `#2 ${s}.total_usd ${side.total_usd} ≠ Σrows.usd ${sum(rows)}`)
    if (side.remaining_usd != null) t.ok(Math.abs(side.remaining_usd - sum(rows, 'remaining_usd')) < 1, `#2 ${s}.remaining_usd ≠ Σrows.remaining_usd`)
    if (oi > 0) t.ok(side.total_usd <= oi * 1.001, `#1 ${s} 合计 ${side.total_usd} > OI ${oi}`)
    const range = side.range_pct ?? m?.range_pct ?? 10
    for (const r of rows) {
      const frac = r.swept_frac ?? 0
      t.ok(r.remaining_usd != null && Math.abs(r.remaining_usd - r.usd * (1 - frac)) < 1, `#7 ${s} ${r.low}-${r.high} remaining ${r.remaining_usd} ≠ usd×(1−frac) ${r.usd * (1 - frac)}`)
      t.ok(Math.abs(r.dist_pct) <= range + 0.5, `#8 ${s} ${r.low}-${r.high} dist ${r.dist_pct}% 超出 ±${range}%`)
    }
  }
  if (m?.model?.oi_venues?.length && oi > 0) {
    const vs = m.model.oi_venues
    t.ok(rel(oi, venueSum(vs)) < 0.01, `#9 liq-map OI ${oi} ≠ Σ各所 ${venueSum(vs)}`)
  }
  return t.out()
}

/** /api/longshort */
function checkLongShort(ls) {
  const t = collector()
  const p = ls?.perp_positions
  if (!p) return t.out()
  t.ok(p.oi_usd > 0, '#9 perp_positions.oi_usd 缺失')
  if (p.oi_venues?.length) t.ok(Math.abs(p.oi_usd - venueSum(p.oi_venues)) < 1e6, `#9 全网 OI ${p.oi_usd} ≠ Σ各所 ${venueSum(p.oi_venues)}`)
  // 双计特征：OI ≈ 2 × Σ各所（把多头名义 + 空头名义当成 OI）
  if (p.oi_venues?.length) t.ok(rel(p.oi_usd, 2 * venueSum(p.oi_venues)) > 0.1, `#9 全网 OI ${p.oi_usd} ≈ 2 × Σ各所（多 + 空双计）`)
  // 多 / 空拆分是同一份 OI 按多空比切开，两者之和不得超过 OI
  if (p.long_usd != null && p.short_usd != null) t.ok(p.long_usd + p.short_usd <= p.oi_usd * 1.001, `#1 多 ${p.long_usd} + 空 ${p.short_usd} > OI ${p.oi_usd}`)
  return t.out()
}

/** /api/positioning */
function checkPositioning(p) {
  const t = collector()
  const n = p?.network
  if (n?.oi_venues?.length) t.ok(Math.abs(n.oi_usd - venueSum(n.oi_venues)) < 1e6, `#9 network.oi_usd ${n.oi_usd} ≠ Σ各所 ${venueSum(n.oi_venues)}`)
  // 清算带时间窗：最早一笔不得早于窗口起点（旧版 24h 实际跨 6.3 天）
  const lv = p?.liq_levels
  if (lv?.available && lv.window?.oldest_ts && lv.window_hours) {
    const nowSec = (p.timestamp ?? Date.now()) / 1000
    const spanH = (nowSec - lv.window.oldest_ts) / 3600
    t.ok(spanH <= lv.window_hours + 0.5, `liq_levels 标称 ${lv.window_hours}h，实际最早一笔在 ${spanH.toFixed(1)}h 前（${(spanH / 24).toFixed(2)} 天）——窗口未生效`)
  }
  // 真假零：有所取数失败时，"少/空"不等于"没爆仓"，必须报红并给根因
  if (lv && Array.isArray(lv.venues_failed)) {
    t.ok(lv.venues_failed.length === 0, `liq_levels ${lv.venues_failed.length} 所取数失败（${lv.venues_failed.join('、')}，多为上游限流）——样本${lv.available ? '不完整' : '为空是假零，不代表没有爆仓'}`)
  }
  // 已实现清算：总额必须是全市场合计，且 ≥ 任一单所
  const lq = p?.liquidation
  if (lq?.total_24h?.total != null && lq?.venues?.length) {
    const maxV = Math.max(...lq.venues.map((v) => v.total_usd ?? 0))
    t.ok(lq.total_24h.total + 1 >= maxV, `24h 清算合计 ${lq.total_24h.total} < 单所 ${maxV}——合计口径错`)
  }
  return t.out()
}

/** 跨接口：同一时刻各接口的全网 OI 必须一致（< 5%），且 ≈ 主流三所之和 */
function checkCross({ contract, longshort, liqMap, positioning }) {
  const t = collector()
  const ref = contract?.perp?.oi_usd
  const net = longshort?.perp_positions?.oi_usd
  // 同分母：按 longshort 自报的交易所集合，在 contract 各所明细里求和再比（BTC 有 HTX，不能拿三所和比四所和）
  const set = String(longshort?.perp_positions?.oi_venue ?? '').split('+').filter(Boolean)
  const vs = (contract?.meta?.oi_venues ?? []).filter((v) => v.included !== false && v.usd > 0 && (!set.length || set.includes(v.venue)))
  const same = vs.length ? vs.reduce((a, v) => a + v.usd, 0) : null
  if (net && same) t.ok(rel(net, same) < 0.05, `#9 longshort 全网 OI ${net} ≠ 同口径各所之和 ${same}（${set.join('+') || '全部'}；疑似多+空双计或口径不一致）`)
  for (const [n, v] of [['longshort', net], ['liq-map', liqMap?.oi_usd], ['positioning', positioning?.network?.oi_usd]])
    if (v && ref) t.ok(rel(v, ref) < 0.05, `#9 ${n} OI ${v} 与 contract OI ${ref} 相差 > 5%`)
  return t.out()
}

/** 与交易所原始值（truth）对比：各所 OI 误差 < tol */
function checkAgainstTruth(contract, truth, tol = 0.03) {
  const t = collector()
  const by = Object.fromEntries((contract?.meta?.oi_venues ?? []).map((v) => [v.venue, v.usd]))
  for (const [venue, usd] of Object.entries(truth?.oi_usd_by_venue ?? {})) {
    if (!(usd > 0) || !(by[venue] > 0)) continue
    t.ok(rel(by[venue], usd) < tol, `truth ${venue} OI 交易所 ${usd} vs 网站 ${by[venue]}`)
  }
  if (truth?.oi_usd_total_one_side > 0) t.ok(rel(contract?.perp?.oi_usd, truth.oi_usd_total_one_side) < tol, `truth 全网 OI ${truth.oi_usd_total_one_side} vs 网站 ${contract?.perp?.oi_usd}`)
  if (truth?.perp?.mark > 0) t.ok(rel(contract?.perp?.mark, truth.perp.mark) < 0.01, `truth mark ${truth.perp.mark} vs 网站 ${contract?.perp?.mark}`)
  if (truth?.spot?.close > 0 && contract?.spot?.close > 0) t.ok(rel(contract.spot.close, truth.spot.close) < 0.002, `truth close ${truth.spot.close} vs 网站 ${contract.spot.close}`)
  return t.out()
}

/** 把不变量违反项并入接口的 asserts（失败 → ok=false，并打 warn 日志） */
function mergeInvariants(asserts, violations, scope) {
  const a = asserts ?? { ok: true, passed: 0, failures: [] }
  a.invariants = { checked: true, violations }
  if (violations.length) {
    a.ok = false
    a.failures = [...(a.failures ?? []), ...violations]
    console.warn(`[invariant] ${scope} 违反 ${violations.length} 条：`, violations.join(' | '))
  }
  return a
}

module.exports = { mergeInvariants, checkContract, checkLiqMap, checkLongShort, checkPositioning, checkCross, checkAgainstTruth, venueSum }
