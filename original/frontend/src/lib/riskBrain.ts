// ============================================================================
// AI 风控大脑 (Risk Brain)
// ----------------------------------------------------------------------------
// 把真实永续合约衍生品数学接进自动交易决策。这一层是让机器人「更聪明」的核心：
// 不再只看信号方向，而是在下单前用合约机制对每一笔交易做风险评级。
//
// 依据的公开机制（已核实）：
//  • 爆仓价（逐仓近似）：Long Liq ≈ Entry·(1 − 1/Lev + MMR)，Short 取镜像。
//    20x → 约 5% 反向即爆仓；30x → 约 3.3%。止损必须落在爆仓价「之内」，
//    否则会先被强平再触发止损（高杠杆最常见的爆仓死法）。
//    来源：MetaMask/MEXC/BingX 永续强平规则。
//  • 资金费率：正费率 = 多头付空头，约每 8h 结算一次；高杠杆下会持续侵蚀保证金。
//    来源：Coinbase / OSL / Bitget 永续资金费率说明。
//  • 凯利公式：f* = p − (1−p)/b，用胜率 p 与盈亏比 b 反推「该不该上这么高杠杆」。
//  • 风险预算：单笔风险占用 ≤ 账户的一小部分；连亏要熔断。
// ============================================================================

// 多数交易所/Decibel 小仓位维持保证金率约 0.5%。为「保守假设爆仓更近」，
// 计算缓冲时我们额外留出安全垫，不依赖该值的精确度。
export const DEFAULT_MMR = 0.005
export const FUNDING_INTERVAL_HOURS = 8

export interface MarketCtx {
  symbol: string
  markPrice: number
  /** 单结算周期资金费率，例如 0.0001 = 0.01% / 8h */
  fundingRate: number | null
  fundingIntervalHours?: number
  /** ATR / 价格，波动率占比 */
  atrPct: number | null
}

export interface TradePlanInput {
  isLong: boolean
  entry: number
  sl: number | null
  tp: number | null
  leverage: number
  marginUsd: number
  confidence: number | null // 0-100
  winRate: number | null // 0-1
  rr: number | null // 盈亏比
}

export type Verdict = 'go' | 'caution' | 'block'

export interface RiskAssessment {
  verdict: Verdict
  grade: 'A' | 'B' | 'C' | 'D' | 'F'
  score: number // 0-100 综合质量分
  notional: number
  liq: {
    price: number
    distancePct: number // 入场到爆仓的距离（正数）
    /** 止损与爆仓价之间的安全余量（占价格%）。<=0 表示止损在爆仓价之外 = 危险 */
    stopBufferPct: number | null
    stopInsideLiq: boolean
  }
  /** 保护性止损：保证落在爆仓价之内（带安全垫）。下单时应优先用它。 */
  protectiveStop: number | null
  /** 期望值（逻辑思维核心）：每单位风险的数学期望，单位 R。<=0 表示长期必亏。 */
  ev: { r: number | null }
  /** 波动率生存检查：爆仓距离相当于多少根「常态 ATR 波动」。<1 = 一根 K 线即可强平。 */
  vol: { atrPct: number | null; liqInAtr: number | null; survivable: boolean | null }
  funding: {
    rate: number | null
    /** 本方向是否要付资金费（true=付/逆风，false=收/顺风） */
    headwind: boolean | null
    /** 折算每小时占保证金的成本% */
    costPctPerHourOnMargin: number | null
    /** 持仓 8h 预计资金费成本（USD，正=支出） */
    cost8hUsd: number | null
  }
  kelly: {
    fraction: number | null // 凯利建议的资金占比 f*
    /** 在当前胜率/盈亏比下，凯利能支撑的「理论杠杆上限」（半凯利，封顶50x） */
    suggestedMaxLeverage: number | null
    leverageOk: boolean | null // 当前杠杆是否在建议范围内
  }
  notes: string[] // 人类可读的风控说明
}

/** 逐仓爆仓价近似。 */
export function liquidationPrice(entry: number, leverage: number, isLong: boolean, mmr = DEFAULT_MMR): number {
  const d = 1 / leverage - mmr
  return isLong ? entry * (1 - d) : entry * (1 + d)
}

/** 入场到爆仓的距离（正数，占价格%）。 */
export function liqDistancePct(leverage: number, mmr = DEFAULT_MMR): number {
  return Math.max(0, 1 / leverage - mmr)
}

/** 凯利仓位比例 f* = p − (1−p)/b。无效输入返回 null。 */
export function kellyFraction(winRate: number | null, rr: number | null): number | null {
  if (winRate == null || rr == null || rr <= 0) return null
  const f = winRate - (1 - winRate) / rr
  return f
}

/**
 * 计算落在爆仓价「之内」的保护性止损。
 * 取策略止损与（爆仓价向入场方向拉回 safetyFrac）二者中更靠近入场的那个，
 * 保证无论策略止损多宽，都不会等到强平。
 */
export function protectiveStopPrice(
  entry: number, leverage: number, isLong: boolean,
  strategySl: number | null, mmr = DEFAULT_MMR, safetyFrac = 0.7,
): number {
  const liq = liquidationPrice(entry, leverage, isLong, mmr)
  // 爆仓价向入场方向回拉 safetyFrac：留出 (1-safetyFrac) 的强平缓冲
  const cappedStop = isLong
    ? entry - (entry - liq) * safetyFrac
    : entry + (liq - entry) * safetyFrac
  if (strategySl == null) return cappedStop
  // 取「更靠近入场」(更紧) 的止损：long 取较大值，short 取较小值
  return isLong ? Math.max(strategySl, cappedStop) : Math.min(strategySl, cappedStop)
}

/**
 * 核心：对一笔拟开的高杠杆合约做全面风控评级。
 */
export function assessTrade(market: MarketCtx, plan: TradePlanInput, mmr = DEFAULT_MMR): RiskAssessment {
  const notes: string[] = []
  const entry = plan.entry || market.markPrice
  const notional = plan.marginUsd * plan.leverage

  // ---- 1. 爆仓与止损安全 ----
  const liq = liquidationPrice(entry, plan.leverage, plan.isLong, mmr)
  const liqDist = liqDistancePct(plan.leverage, mmr)
  let stopBufferPct: number | null = null
  let stopInsideLiq = true
  if (plan.sl != null) {
    // 止损到爆仓价之间的距离（占价格）。>0 表示止损先于强平触发（安全）。
    stopBufferPct = plan.isLong ? (plan.sl - liq) / entry : (liq - plan.sl) / entry
    stopInsideLiq = stopBufferPct > 0
  }
  const protectiveStop = protectiveStopPrice(entry, plan.leverage, plan.isLong, plan.sl, mmr)

  if (plan.sl != null && !stopInsideLiq) {
    notes.push(`⚠ 策略止损落在爆仓价之外（${plan.leverage}x 仅 ${(liqDist * 100).toFixed(1)}% 即强平）—— 已自动收紧为保护性止损，先离场再说`)
  } else {
    notes.push(`爆仓价 ${fmtPx(liq)}（距入场 ${(liqDist * 100).toFixed(1)}%）· 保护性止损 ${fmtPx(protectiveStop)}`)
  }

  // ---- 2. 资金费率 ----
  let headwind: boolean | null = null
  let costPctPerHourOnMargin: number | null = null
  let cost8hUsd: number | null = null
  if (market.fundingRate != null) {
    const interval = market.fundingIntervalHours ?? FUNDING_INTERVAL_HOURS
    // 正费率：多头付钱。本方向是否付费：long&正 → 付；short&负 → 付
    const pay = plan.isLong ? market.fundingRate > 0 : market.fundingRate < 0
    headwind = pay
    const absRate = Math.abs(market.fundingRate)
    cost8hUsd = (pay ? 1 : -1) * absRate * notional // 正=支出
    // 占保证金的每小时成本（杠杆放大）
    costPctPerHourOnMargin = (absRate / interval) * plan.leverage * (pay ? 1 : -1)
    if (pay && absRate > 0.0005) {
      notes.push(`⚠ 资金费率逆风 ${(market.fundingRate * 100).toFixed(4)}%/${interval}h，${plan.leverage}x 放大后持仓成本高，宜快进快出`)
    } else if (!pay && absRate > 0.0003) {
      notes.push(`✓ 资金费率顺风（持仓反而收费 ${fmtUsd(Math.abs(cost8hUsd))}/${interval}h）`)
    }
  }

  // ---- 3. 凯利 / 杠杆合理性 ----
  const f = kellyFraction(plan.winRate, plan.rr)
  let suggestedMaxLeverage: number | null = null
  let leverageOk: boolean | null = null
  if (f != null) {
    if (f <= 0) {
      // 负凯利 = 期望为负，根本不该开
      suggestedMaxLeverage = 0
      leverageOk = false
      notes.push(`⚠ 凯利为负（胜率 ${pct(plan.winRate)} · 盈亏比 ${plan.rr?.toFixed(2)}）—— 该信号长期期望为负，建议跳过`)
    } else {
      // 半凯利更稳健；映射到「可承受的杠杆」：以单笔风险≈半凯利占用为锚，封顶 50x
      const halfKelly = f / 2
      suggestedMaxLeverage = Math.min(50, Math.max(1, Math.round(halfKelly * 100)))
      leverageOk = plan.leverage <= suggestedMaxLeverage * 1.5 // 给高杠杆策略留 50% 容忍
      if (!leverageOk) {
        notes.push(`半凯利建议杠杆≈${suggestedMaxLeverage}x，当前 ${plan.leverage}x 偏激进（小额可接受，但注意控量）`)
      }
    }
  }

  // ---- 4. 期望值 EV(R)（逻辑思维核心）----
  // 每承担 1 个单位风险(R)，数学期望回报 = p·rr − (1−p)。<=0 = 长期必亏，无论杠杆多低。
  const evR = (plan.winRate != null && plan.rr != null)
    ? plan.winRate * plan.rr - (1 - plan.winRate)
    : null
  if (evR != null) {
    if (evR <= 0) notes.push(`⚠ 期望值为负（EV ${evR.toFixed(2)}R/单）—— 这套胜率×盈亏比长期不赚钱，方向再对也不该上`)
    else if (evR >= 0.4) notes.push(`✓ 期望值优秀（EV +${evR.toFixed(2)}R/单）—— 数学上长期占优`)
  }

  // ---- 5. 波动率生存检查（逻辑思维）----
  // 爆仓距离 ÷ 单根常态波动(ATR%)。<1 = 一根 K 线的常态波动就足以击穿爆仓线。
  let liqInAtr: number | null = null
  let survivable: boolean | null = null
  if (market.atrPct != null && market.atrPct > 0) {
    liqInAtr = liqDist / market.atrPct
    survivable = liqInAtr >= 1.5
    if (liqInAtr < 1) {
      notes.push(`☠ 致命：单根 K 线常态波动 (ATR ${(market.atrPct * 100).toFixed(2)}%) 即可击穿 ${plan.leverage}x 爆仓线 (${(liqDist * 100).toFixed(1)}%)，杠杆过高`)
    } else if (liqInAtr < 1.5) {
      notes.push(`⚠ 爆仓线仅 ${liqInAtr.toFixed(1)}× ATR，波动稍放大就可能强平，建议降杠杆`)
    }
  }

  // ---- 6. 综合质量分 (0-100) ----
  let score = 0
  // 置信度占 40
  score += ((plan.confidence ?? 0) / 100) * 40
  // 盈亏比占 25（rr=2 给满）
  if (plan.rr != null) score += Math.min(1, plan.rr / 2) * 25
  // 止损安全占 20（缓冲越大越好，2% 缓冲给满）
  if (stopBufferPct != null) score += Math.max(0, Math.min(1, stopBufferPct / 0.02)) * 20
  else score += 8
  // 资金费顺风占 15
  if (headwind === false) score += 15
  else if (headwind === true) score += Math.max(0, 15 - (Math.abs(market.fundingRate ?? 0) * 100) * 30)
  else score += 8
  // 期望值为负 → 质量分清零（与凯利互相印证）
  if ((f != null && f <= 0) || (evR != null && evR <= 0)) score = Math.min(score, 15)
  // 波动率生存：一根K线即可强平 → 重罚；不够安全 → 轻罚
  if (survivable === false && liqInAtr != null) {
    score = liqInAtr < 1 ? Math.min(score, 18) : Math.round(score * 0.8)
  }
  score = Math.round(Math.max(0, Math.min(100, score)))

  const grade: RiskAssessment['grade'] =
    score >= 80 ? 'A' : score >= 65 ? 'B' : score >= 50 ? 'C' : score >= 35 ? 'D' : 'F'
  // 评级 → 是否放行：F / 负期望 / 一根K线即爆仓 → 拦截；D → 谨慎(仍可手动)；其余放行
  const lethalVol = liqInAtr != null && liqInAtr < 1
  const verdict: Verdict =
    grade === 'F' || (f != null && f <= 0) || (evR != null && evR <= 0) || lethalVol
      ? 'block'
      : grade === 'D' ? 'caution' : 'go'

  if (verdict === 'go') notes.unshift(`✓ 风控通过 · 评级 ${grade}（质量分 ${score}）`)
  else if (verdict === 'caution') notes.unshift(`△ 信号偏弱 · 评级 ${grade}（质量分 ${score}）—— 自动模式将跳过，可手动斟酌`)
  else notes.unshift(`✕ 风控拦截 · 评级 ${grade}（质量分 ${score}）`)

  return {
    verdict, grade, score, notional,
    liq: { price: liq, distancePct: liqDist, stopBufferPct, stopInsideLiq },
    protectiveStop,
    ev: { r: evR },
    vol: { atrPct: market.atrPct, liqInAtr, survivable },
    funding: { rate: market.fundingRate, headwind, costPctPerHourOnMargin, cost8hUsd },
    kelly: { fraction: f, suggestedMaxLeverage, leverageOk },
    notes,
  }
}

function fmtPx(v: number): string {
  return v >= 1000 ? v.toFixed(1) : v.toFixed(4)
}
function fmtUsd(v: number): string {
  return `$${v.toFixed(2)}`
}
function pct(v: number | null): string {
  return v == null ? '—' : `${(v * 100).toFixed(0)}%`
}
