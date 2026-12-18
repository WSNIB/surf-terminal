// ============================================================================
// 全局数据闸门 (Brain Gate)
// ----------------------------------------------------------------------------
// 把整套应用的「数据 + 思维」接进自动交易大脑：
//   • 输出契约 /api/contract —— 清算阶梯（三所校验确认的点位）、持仓结构、
//     现货对齐、已发生清算、数据可信度（四项校验）
//   • 派生指标 /api/derived —— 价格 × OI × 费率「四读数判读」市场状态
// 每一项都给出 pass / warn / block，自动模式遇到 block 一律不下单。
// 所有清算点位都是模型估算（is_estimate: true），只作为风控参考，不是确定价位。
// ============================================================================

export interface ContractLevel {
  lo: number; hi: number; usd: number
  lev_mix?: Record<string, number>
  xv?: string; confirmed?: boolean
}
export interface BrainContract {
  symbol: string
  spot?: { last?: number | null }
  perp?: {
    mark?: number | null; basis_pct?: number | null; basis_vs_close_pct?: number | null; basis_vs_ext_pct?: number | null
    basis_anchor?: 'last' | 'ext' | 'close' | null; basis_session?: 'regular' | 'pre' | 'post'; basis_label?: string
    funding_rate?: number | null; funding_ann_pct?: number | null; oi_usd?: number | null
  }
  positioning?: { lsr?: number | null; account_lsr?: number | null; long_fuel_pm10_usd?: number | null; short_fuel_pm10_usd?: number | null }
  ladder?: { long?: ContractLevel[]; short?: ContractLevel[] }
  realized_liq?: { today_long_usd?: number | null; today_short_usd?: number | null } | null
  meta?: {
    is_estimate?: boolean
    confidence?: 'high' | 'medium' | 'low'
    confidence_reasons?: string[]
    basis_anchor?: string
    basis_session?: string
    spot_session?: string | null
    xv_bias?: Record<string, { consistent?: boolean; agree?: number; of?: number }>
  }
}
export interface RegimeWindow { window: string; meaning?: string; tone?: string; rule?: string | null }
export interface BrainDerived { available?: boolean; regime?: Record<string, RegimeWindow> }

export type GateStatus = 'pass' | 'warn' | 'block' | 'na'
export interface GateCheck { key: string; label: string; status: GateStatus; text: string; source: string }
export interface GateResult {
  checks: GateCheck[]
  /** 自动模式否决（任一 block） */
  autoVeto: boolean
  vetoReason: string | null
  /** 建议把止损挪到清算带之外（仍须在爆仓价之内）；null = 不需要或做不到 */
  suggestedSl: number | null
  /** 目标前方最近的反向清算燃料（磁铁） */
  magnet: { lo: number; hi: number; usd: number } | null
}

export interface GatePlan {
  isLong: boolean
  entry: number
  sl: number | null
  tp: number | null
  /** 止损最远允许到哪里（爆仓价向入场回拉后的保护线），建议止损不能越过它 */
  stopLimit: number
}

const usd = (v: number | null | undefined) => {
  if (v == null || !isFinite(v)) return '—'
  const a = Math.abs(v)
  return a >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : `$${v.toFixed(0)}`
}
const px = (v: number) => (v >= 1000 ? v.toFixed(0) : v >= 1 ? v.toFixed(2) : v.toPrecision(4))
const band = (l: { lo: number; hi: number }) => `${px(l.lo)}–${px(l.hi)}`

export function evaluateGate(
  plan: GatePlan,
  contract: BrainContract | null | undefined,
  derived: BrainDerived | null | undefined,
  state: { contractLoading: boolean; contractError: boolean },
): GateResult {
  const checks: GateCheck[] = []
  let suggestedSl: number | null = null
  let magnet: GateResult['magnet'] = null
  const { isLong, entry, sl, tp, stopLimit } = plan

  // ---- 0. 契约是否可用 ----
  if (!contract) {
    checks.push({
      key: 'contract', label: '数据快照', status: 'block', source: '输出契约',
      text: state.contractLoading ? '正在汇总三家交易所数据（首次约 20–40 秒），汇总完成前自动模式不下单'
        : state.contractError ? '数据快照获取失败 —— 大脑看不到清算阶梯，自动模式不下单' : '暂无数据快照',
    })
    return { checks, autoVeto: true, vetoReason: checks[0].text, suggestedSl, magnet }
  }
  const m = contract.meta ?? {}

  // ---- 1. 数据可信度（四项校验）----
  const conf = m.confidence
  const why = (m.confidence_reasons ?? []).join('；')
  checks.push({
    key: 'confidence', label: '数据可信度', source: '四项校验（闭合 / 对账 / 三所高低点 / 三所点位）',
    status: conf === 'high' ? 'pass' : conf === 'medium' ? 'warn' : 'block',
    text: conf === 'high' ? `高 · ${why || '四项校验通过'}`
      : conf === 'medium' ? `中 · ${why}（可以下单，但点位参考价值打折）`
      : `低 · ${why || '校验未通过'} —— 数据互相矛盾时不交易`,
  })

  // ---- 2. 止损 vs 己方清算带（扫损风险）----
  const own = ((isLong ? contract.ladder?.long : contract.ladder?.short) ?? []).filter((l) => l.confirmed !== false)
  if (sl == null) {
    checks.push({ key: 'sl_wall', label: '止损 vs 清算带', status: 'na', source: '清算阶梯 · 三所确认', text: '策略未给止损' })
  } else if (own.length === 0) {
    checks.push({ key: 'sl_wall', label: '止损 vs 清算带', status: 'pass', source: '清算阶梯 · 三所确认', text: `±10% 内没有三所确认的${isLong ? '多头' : '空头'}清算带，止损附近无明显扫损燃料` })
  } else {
    // 止损落在某个确认带内（含 0.2% 容差）→ 连环清算扫过时最容易被打掉
    const tol = entry * 0.002
    const hit = own.find((l) => sl >= l.lo - tol && sl <= l.hi + tol)
    if (hit) {
      const beyond = isLong ? hit.lo * 0.997 : hit.hi * 1.003
      const safe = isLong ? beyond >= stopLimit : beyond <= stopLimit
      if (safe) suggestedSl = beyond
      checks.push({
        key: 'sl_wall', label: '止损 vs 清算带', status: 'warn', source: '清算阶梯 · 三所确认',
        text: `止损 ${px(sl)} 落在 ${hit.xv ?? ''} 所确认的清算带 ${band(hit)}（${usd(hit.usd)}）里，连环清算扫过时最容易被打掉` +
          (safe ? `；建议挪到带外 ${px(beyond)}` : '；挪到带外会越过爆仓保护线，说明杠杆偏高，建议降杠杆'),
      })
    } else {
      const between = own.filter((l) => (isLong ? l.hi < entry && l.lo > sl : l.lo > entry && l.hi < sl))
      checks.push({
        key: 'sl_wall', label: '止损 vs 清算带', status: 'pass', source: '清算阶梯 · 三所确认',
        text: between.length
          ? `止损在清算带之外；入场与止损之间有 ${between.map(band).join('、')}，那里可能先出现插针`
          : `止损 ${px(sl)} 不在任何确认清算带内`,
      })
    }
  }

  // ---- 3. 目标 vs 反向清算燃料（磁铁）----
  const opp = ((isLong ? contract.ladder?.short : contract.ladder?.long) ?? [])
    .filter((l) => l.confirmed !== false && (isLong ? l.lo > entry : l.hi < entry))
    .sort((a, b) => (isLong ? a.lo - b.lo : b.hi - a.hi))
  if (opp.length) {
    const n = opp[0]
    magnet = { lo: n.lo, hi: n.hi, usd: n.usd }
    const reach = tp == null ? null : isLong ? tp >= n.lo : tp <= n.hi
    checks.push({
      key: 'magnet', label: '目标 vs 反向燃料', status: 'pass', source: '清算阶梯 · 三所确认',
      text: `${isLong ? '上方' : '下方'}最近的${isLong ? '空头' : '多头'}清算带 ${band(n)}（${usd(n.usd)}，${n.xv ?? ''} 所确认）是价格「磁铁」` +
        (reach == null ? '' : reach ? '；止盈已覆盖到这里' : `；止盈 ${px(tp!)} 在磁铁之前，偏保守`),
    })
  } else {
    checks.push({ key: 'magnet', label: '目标 vs 反向燃料', status: 'warn', source: '清算阶梯 · 三所确认', text: `${isLong ? '上方' : '下方'} ±10% 内没有三所确认的反向清算燃料，推动行情的「燃料」不足` })
  }

  // ---- 4. 方向 vs 燃料分布 ----
  const lf = contract.positioning?.long_fuel_pm10_usd ?? null
  const sf = contract.positioning?.short_fuel_pm10_usd ?? null
  const biasOk = m.xv_bias?.['10%']?.consistent
  if (lf != null && sf != null && lf + sf > 0) {
    // 顺方向燃料 / 逆方向燃料：做多时上方空头燃料是助推，下方多头燃料是风险
    const fwd = isLong ? sf : lf
    const back = isLong ? lf : sf
    const ratio = back > 0 ? fwd / back : Infinity
    const status: GateStatus = ratio < 1 / 3 && biasOk !== false ? 'block' : ratio < 0.6 ? 'warn' : 'pass'
    const rTxt = isFinite(ratio) ? `顺方向燃料是逆方向的 ${ratio.toFixed(2)} 倍` : '反方向没有燃料'
    checks.push({
      key: 'fuel', label: '方向 vs 燃料分布', status, source: '持仓结构 ±10% · 三所偏置一致性',
      text: `±10% 内 下方多头 ${usd(lf)} / 上方空头 ${usd(sf)}，${rTxt}` +
        (status === 'block' ? ' —— 逆着燃料方向开仓，自动模式否决' : status === 'warn' ? '，逆风' : ratio < 1 ? '，略偏逆风但可接受' : '，顺风') +
        (biasOk === false ? '（三所偏置不一致，仅供参考）' : ''),
    })
  } else {
    checks.push({ key: 'fuel', label: '方向 vs 燃料分布', status: 'na', source: '持仓结构', text: '燃料数据不足' })
  }

  // ---- 5. 拥挤度（多空账户比 + 年化资金费）----
  const lsr = contract.positioning?.account_lsr ?? contract.positioning?.lsr ?? null
  const fa = contract.perp?.funding_ann_pct ?? null
  const crowd: string[] = []
  if (lsr != null && isLong && lsr > 3) crowd.push(`多空账户比 ${lsr.toFixed(2)}，散户已严重偏多`)
  if (lsr != null && !isLong && lsr < 0.7) crowd.push(`多空账户比 ${lsr.toFixed(2)}，散户已严重偏空`)
  if (fa != null && ((isLong && fa > 30) || (!isLong && fa < -30))) crowd.push(`年化资金费 ${fa.toFixed(1)}%，持仓成本高`)
  checks.push({
    key: 'crowd', label: '拥挤度', status: crowd.length ? 'warn' : lsr == null && fa == null ? 'na' : 'pass', source: '多空账户比 · 资金费率',
    text: crowd.length ? crowd.join('；') : `多空账户比 ${lsr?.toFixed(2) ?? '—'} · 年化资金费 ${fa?.toFixed(1) ?? '—'}%，未到拥挤区`,
  })

  // ---- 6. 现货对齐（美股/xStocks 休市期无锚）----
  // 基差：盘中 vs 现价；盘前 / 盘后 vs 盘后价（另看 vs 官方收盘）
  const anchor = contract.perp?.basis_session ?? (m.basis_session as 'regular' | 'pre' | 'post' | undefined)
  const basis = contract.perp?.basis_pct ?? null
  const vsClose = contract.perp?.basis_vs_close_pct ?? null
  const isCrypto = m.spot_session === '24/7'
  if (!isCrypto && anchor && anchor !== 'regular') {
    const worst = Math.max(Math.abs(basis ?? 0), Math.abs(vsClose ?? 0))
    const big = worst > 1.5
    checks.push({
      key: 'spot', label: '现货对齐', status: big ? 'block' : 'warn', source: '现货行情 · 交易时段',
      text: `正股${anchor === 'pre' ? '盘前' : '盘后 / 休市'}，永续没有套利锚：基差 ${contract.perp?.basis_label ?? 'vs 盘后价'} ${basis?.toFixed(2) ?? '—'}%，vs 官方收盘 ${vsClose?.toFixed(2) ?? '—'}%` +
        (big ? ' —— 偏离过大，开盘可能直接回归，自动模式否决' : '，开盘时可能跳空回归'),
    })
  } else {
    const big = basis != null && Math.abs(basis) > 1
    checks.push({
      key: 'spot', label: '现货对齐', status: big ? 'warn' : 'pass', source: '现货行情',
      text: `基差 ${basis?.toFixed(2) ?? '—'}%（${isCrypto ? 'vs 现货' : 'vs 盘中现价'}）${big ? '，永续与现货偏离较大' : '，贴合现货'}`,
    })
  }

  // ---- 7. 市场状态（价格 × OI × 费率 四读数）----
  const rg = derived?.available ? derived.regime : null
  const w24 = rg?.['24h']
  if (!w24) {
    checks.push({ key: 'regime', label: '市场状态', status: 'na', source: '派生指标 · 四读数判读', text: '派生指标加载中或不可用' })
  } else {
    const tone = w24.tone
    // 空头回补 = 上涨不可持续（对多单不利）；多头投降 = 下跌接近尾声（对空单不利）
    const against = (isLong && (tone === 'bear' || tone === 'danger' || w24.rule === 'short_cover'))
      || (!isLong && (tone === 'bull' || w24.rule === 'capitulation'))
    checks.push({
      key: 'regime', label: '市场状态', status: against ? 'warn' : 'pass', source: '派生指标 · 四读数判读（24h）',
      text: `${w24.meaning ?? '—'}${against ? ` —— 与拟${isLong ? '开多' : '开空'}方向相反` : ''}`,
    })
  }

  const blocks = checks.filter((c) => c.status === 'block')
  return {
    checks,
    autoVeto: blocks.length > 0,
    vetoReason: blocks.length ? `${blocks[0].label}：${blocks[0].text}` : null,
    suggestedSl,
    magnet,
  }
}
