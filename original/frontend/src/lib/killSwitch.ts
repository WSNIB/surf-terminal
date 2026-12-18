// ============================================================================
// Kill Switch（熔断）—— 永续合约机器人的最后一道硬约束
// ----------------------------------------------------------------------------
// 知识库 A4「风险管理」明确要求：日内最大亏损阈值触发即停机（kill switch）。
// 单笔风控（爆仓价/凯利/EV）管的是「这一笔该不该开」；熔断管的是「今天是不是
// 该收手」——即使每一笔都通过评级，连续踩雷或当日回撤过大也必须强制停机，
// 避免情绪化/程序化连环加仓把账户打穿。这是与单笔评级正交、不可省略的一层。
//
// 触发条件（任一命中即停机）：
//   1. 当日已实现亏损累计 ≥ maxDailyLossUsd
//   2. 连续亏损笔数 ≥ maxConsecLosses
// 停机后自动交易引擎会被强制关闭，手动下单也被拦截，直到用户手动「解除熔断」
// 或跨自然日自动重置。
// ============================================================================

const STATE_KEY = 'vs:decibel:killswitch'
const CFG_KEY = 'vs:decibel:killcfg'

export interface KillSwitchConfig {
  /** 当日已实现亏损累计达到此值（USD，正数）即停机 */
  maxDailyLossUsd: number
  /** 连续亏损笔数达到此值即停机 */
  maxConsecLosses: number
}

export interface KillSwitchState {
  dayKey: string // 本地自然日 YYYY-MM-DD，跨日自动重置
  realizedUsd: number // 当日已实现盈亏累计（负=亏损）
  wins: number
  losses: number
  consecLosses: number // 当前连亏计数
  trades: number
  halted: boolean
  haltReason: string | null
  haltedAt: number | null
}

export const DEFAULT_KILL_CONFIG: KillSwitchConfig = {
  maxDailyLossUsd: 200,
  maxConsecLosses: 3,
}

export function dayKeyNow(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function freshState(): KillSwitchState {
  return {
    dayKey: dayKeyNow(),
    realizedUsd: 0,
    wins: 0,
    losses: 0,
    consecLosses: 0,
    trades: 0,
    halted: false,
    haltReason: null,
    haltedAt: null,
  }
}

export function loadKillConfig(): KillSwitchConfig {
  try {
    const raw = localStorage.getItem(CFG_KEY)
    if (!raw) return { ...DEFAULT_KILL_CONFIG }
    const p = JSON.parse(raw)
    return {
      maxDailyLossUsd: Number(p.maxDailyLossUsd) > 0 ? Number(p.maxDailyLossUsd) : DEFAULT_KILL_CONFIG.maxDailyLossUsd,
      maxConsecLosses: Number(p.maxConsecLosses) > 0 ? Math.round(Number(p.maxConsecLosses)) : DEFAULT_KILL_CONFIG.maxConsecLosses,
    }
  } catch { return { ...DEFAULT_KILL_CONFIG } }
}

export function saveKillConfig(cfg: KillSwitchConfig): void {
  try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)) } catch { /* noop */ }
}

/** 读取熔断状态；若已跨自然日则自动重置为新的一天（清零盈亏与连亏，解除停机）。 */
export function loadKillSwitch(): KillSwitchState {
  try {
    const raw = localStorage.getItem(STATE_KEY)
    if (!raw) return freshState()
    const s = JSON.parse(raw) as KillSwitchState
    if (s.dayKey !== dayKeyNow()) return freshState()
    return s
  } catch { return freshState() }
}

export function saveKillSwitch(s: KillSwitchState): void {
  try { localStorage.setItem(STATE_KEY, JSON.stringify(s)) } catch { /* noop */ }
}

/**
 * 记录一笔已实现盈亏并重新评估是否需要停机。
 * @param prev 当前状态
 * @param pnlUsd 本笔已实现盈亏（负=亏损），可为 null（无法估算时不计入胜负、仅计 trades）
 * @param cfg 熔断阈值
 */
export function recordOutcome(prev: KillSwitchState, pnlUsd: number | null, cfg: KillSwitchConfig): KillSwitchState {
  // 跨日先重置
  let s: KillSwitchState = prev.dayKey === dayKeyNow() ? { ...prev } : freshState()
  s.trades += 1
  if (pnlUsd != null && Number.isFinite(pnlUsd)) {
    s.realizedUsd += pnlUsd
    if (pnlUsd < 0) { s.losses += 1; s.consecLosses += 1 }
    else if (pnlUsd > 0) { s.wins += 1; s.consecLosses = 0 }
    // pnl==0 视为不影响连亏
  }

  // 评估停机（已停机则保留原因）
  if (!s.halted) {
    if (-s.realizedUsd >= cfg.maxDailyLossUsd) {
      s.halted = true
      s.haltReason = `当日已实现亏损 $${Math.abs(s.realizedUsd).toFixed(2)} ≥ 熔断线 $${cfg.maxDailyLossUsd}`
      s.haltedAt = Date.now()
    } else if (s.consecLosses >= cfg.maxConsecLosses) {
      s.halted = true
      s.haltReason = `连续亏损 ${s.consecLosses} 笔 ≥ 熔断线 ${cfg.maxConsecLosses} 笔`
      s.haltedAt = Date.now()
    }
  }
  return s
}

/** 手动解除熔断（保留当日盈亏统计，仅清除停机标志与连亏计数）。 */
export function resetHalt(prev: KillSwitchState): KillSwitchState {
  return { ...prev, halted: false, haltReason: null, haltedAt: null, consecLosses: 0 }
}

/** 估算一笔仓位的已实现盈亏（USD）。价格移动 × 名义 × 方向，扣除资金费成本（可选）。 */
export function estimateRealizedPnl(opts: {
  isLong: boolean
  entry: number
  exit: number
  notionalUsd: number
  fundingCostUsd?: number | null // 正=支出，会从盈亏中扣除
}): number {
  const move = (opts.exit - opts.entry) / opts.entry
  const gross = move * opts.notionalUsd * (opts.isLong ? 1 : -1)
  const funding = opts.fundingCostUsd != null && Number.isFinite(opts.fundingCostUsd) ? opts.fundingCostUsd : 0
  return gross - funding
}
