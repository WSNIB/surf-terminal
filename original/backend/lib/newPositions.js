// 「新增持仓量」估计（P1-9）：取代「成交量 × 固定开仓比例」
//
// 旧模型把每小时成交量的 50% 都当成会一直存活的新仓，只靠"被价格扫到"才移除，
// 结果原始燃料是 OI 的 16–78 倍，只能靠归一化硬压。
//
// 新模型（单边口径，单位 = 币 / 股）：
//   成交拆分：每小时成交 V 中只有 κ 比例形成「过夜仓位」，其余是当小时开当小时平的换手。
//     κ 由「平均持仓时长 HOLD_H 小时」反推：κ = 平均 OI ÷ (平均小时成交 × HOLD_H)
//   新开仓 opens_k  = max(0, ΔOI_k) + κ·V_k
//   主动平仓 closes_k = max(0, −ΔOI_k) + κ·V_k        → opens − closes = ΔOI（与 OI 变化闭合）
//   平仓对存量同比例生效：c_k = closes_k / OI_{k−1}，存活系数 D_k = Π(1 − c_j)
//   第 i 小时开的仓到第 k 小时还剩 opens_i × D_k / D_i（再叠加"价格扫到即强平"）
// 这样存量 ≈ OI（扣掉被扫部分），raw_to_oi 落在 0.5–3。
// OI 历史：主所（Binance / Bybit）的 OI 历史接口在本环境不可用，用 Gate 1h 持仓的「相对变化」代理；
// 拿不到时 ΔOI = 0（只保留成交拆分部分）。

const HOLD_H = 5 * 24 // 平均持仓 5 天
const MAX_DECAY = 0.3 // 单小时最多平掉 30% 存量（防极端值）

/**
 * @param bars    [{t, v}]，升序
 * @param oiNow   当前 OI（币 / 股，单边）
 * @param relAt   (t) => 该小时 OI 相对当前的比值（拿不到返回 null）
 * @returns {opens: Float64Array, logD: Float64Array, oi: Float64Array, kappa, hasOiHist, coverage}
 */
function newPositionModel(bars, { oiNow, relAt = () => null, holdH = HOLD_H } = {}) {
  const n = bars.length
  const oi = new Float64Array(n)
  let have = 0
  let last = null
  for (let k = n - 1; k >= 0; k--) {
    const r = relAt(bars[k].t)
    if (r != null && r > 0) {
      oi[k] = oiNow * r
      last = oi[k]
      have++
    } else oi[k] = last ?? oiNow
  }
  // 早于 OI 历史起点的小时：沿用最早一个已知值
  let first = null
  for (let k = 0; k < n; k++) {
    if (relAt(bars[k].t) != null) { first = oi[k]; break }
  }
  if (first != null) for (let k = 0; k < n && relAt(bars[k].t) == null; k++) oi[k] = first

  const vMean = bars.reduce((a, b) => a + (b.v || 0), 0) / Math.max(1, n)
  const oiMean = oi.reduce((a, x) => a + x, 0) / Math.max(1, n)
  const kappa = vMean > 0 ? Math.min(1, oiMean / (vMean * holdH)) : 0

  const opens = new Float64Array(n)
  const logD = new Float64Array(n)
  let acc = 0
  for (let k = 0; k < n; k++) {
    const d = k > 0 ? oi[k] - oi[k - 1] : 0
    const churn = kappa * (bars[k].v || 0)
    opens[k] = Math.max(0, d) + churn
    const closes = Math.max(0, -d) + churn
    const base = k > 0 ? oi[k - 1] : oi[k]
    const c = base > 0 ? Math.min(MAX_DECAY, closes / base) : 0
    acc += Math.log(1 - c)
    logD[k] = acc
  }
  return { opens, logD, oi, kappa, hasOiHist: have > 0, coverage: n ? have / n : 0 }
}

/** 第 i 小时开的仓活到第 k 小时的存活系数 D_k / D_i */
const survival = (logD, i, k) => Math.exp(logD[k] - logD[i])

/** Gate 1h contract_stats → (t) => qty_t / qty_now（Gate 口径双边，只取相对变化，不影响） */
function relFromGateStats(stats) {
  const m = new Map()
  for (const s of Array.isArray(stats) ? stats : []) {
    const usd = Number(s.open_interest_usd)
    const mk = Number(s.mark_price)
    const t = Number(s.time)
    if (usd > 0 && mk > 0 && t) m.set(t, usd / mk)
  }
  if (!m.size) return { relAt: () => null, points: 0, last_t: null }
  const lastT = Math.max(...m.keys())
  const now = m.get(lastT)
  return { relAt: (t) => (m.has(t) ? m.get(t) / now : null), points: m.size, last_t: lastT }
}

module.exports = { newPositionModel, survival, relFromGateStats, HOLD_H, MAX_DECAY }
