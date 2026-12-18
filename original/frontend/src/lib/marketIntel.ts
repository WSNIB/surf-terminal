// ============================================================================
//  市场情报引擎 (Market Intel) — 合约的「逻辑思维 + 非逻辑思维」
// ----------------------------------------------------------------------------
//  两套并行的推理，把已抓到的数据榨出更多信号：
//
//  ① 逻辑思维（顺势/演绎）：趋势、动能、盘口、量能、估值各自投票，加权求净偏向。
//     —— 「证据指向哪边，就站哪边」。
//
//  ② 非逻辑思维（反身性/逆向直觉）：市场常在共识最强时反转。资金费率极端、
//     多空比拥挤、单边爆仓、贪婪/恐惧到顶、RSI 衰竭、价量背离 —— 这些是
//     「聪明钱反着做」的直觉信号，用来给顺势结论纠偏。
//
//  最后对照策略方向，给出「印证 / 分歧 / 冲突」与综合信心，作为风控大脑的二次意见。
//  指标阈值采用业内通行解读（RSI 30/70、F&G 25/75、资金费率 ±0.05%/8h 等）。
// ============================================================================

export interface IntelCtx {
  symbol: string
  strategyAction: 'open_long' | 'open_short' | 'wait'
  rsi1h: number | null
  rsi4h: number | null
  macdHist: number | null
  fundingRate: number | null
  fundingRising: boolean | null
  lsr: number | null // 最新多空比
  lsrDelta: number | null // 近端 - 远端，>0 = 多头在加仓
  fearGreed: number | null // 0-100
  mvrv: number | null
  trendStrength: number | null // -1..1
  trendLabel: string | null
  atrPct: number | null
  volRatio: number | null // 当前量 / 均量
  obImbalance: number | null // -1..1，正=买盘厚
  liqLongUsd: number | null
  liqShortUsd: number | null
  change24h: number | null // 比例
  // 主力套路识别（后端 detectPlaybook 引擎）——一级/二级主力方向
  playbookSide?: 'long' | 'short' | 'neutral' | null
  playbookConfidence?: number | null // 0-100
  playbookName?: string | null
  primaryBias?: 'long' | 'short' | 'neutral' | null // 一级市场净偏向
  secondaryBias?: 'long' | 'short' | 'neutral' | null // 二级市场净偏向
}

export interface IntelSignal {
  label: string
  weight: number // 有符号，+多 / -空，量级≈强度
  kind: 'logic' | 'intuition'
}

export interface Playbook {
  archetype: string // 策略画像（对齐知识库 A3 策略表）
  fit: string // 为什么当前市况适配它
  caution: string // 主要风险
}

export interface MarketIntel {
  regime: { vol: 'high' | 'normal' | 'low' | null; trend: string | null; strength: number | null }
  bias: { score: number; label: string } // -100..100
  conviction: number // 0-100
  confluence: { bull: number; bear: number }
  alignment: 'aligned' | 'mixed' | 'conflict' | 'n/a'
  playbook: Playbook
  logic: string[]
  intuition: string[]
  signals: IntelSignal[]
}

function clamp(v: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, v)) }

export function analyzeMarket(c: IntelCtx): MarketIntel {
  const signals: IntelSignal[] = []
  const logic: string[] = []
  const intuition: string[] = []
  const push = (label: string, weight: number, kind: 'logic' | 'intuition') => {
    if (weight !== 0) signals.push({ label, weight, kind })
  }

  // ---------------- ① 逻辑思维：顺势证据投票 ----------------
  // 趋势（4H EMA 结构）
  if (c.trendStrength != null) {
    push(`趋势 ${c.trendLabel ?? ''}`.trim(), clamp(c.trendStrength, -1, 1) * 30, 'logic')
    if (Math.abs(c.trendStrength) > 0.6) logic.push(`4H 趋势${c.trendStrength > 0 ? '强势上行' : '强势下行'}（强度 ${(c.trendStrength * 100).toFixed(0)}），顺势方向偏${c.trendStrength > 0 ? '多' : '空'}`)
  }
  // MACD 动能
  if (c.macdHist != null) {
    push('MACD 动能', clamp(c.macdHist > 0 ? 1 : -1, -1, 1) * 12, 'logic')
  }
  // 4H RSI 动能区（55+ 多头占优 / 45- 空头占优）
  if (c.rsi4h != null) {
    if (c.rsi4h > 55) push('4H RSI 偏强', 10, 'logic')
    else if (c.rsi4h < 45) push('4H RSI 偏弱', -10, 'logic')
  }
  // 盘口失衡（买盘厚 = 短线支撑）
  if (c.obImbalance != null && Math.abs(c.obImbalance) > 0.15) {
    push('盘口' + (c.obImbalance > 0 ? '买盘厚' : '卖盘厚'), clamp(c.obImbalance, -1, 1) * 14, 'logic')
    logic.push(`盘口${c.obImbalance > 0 ? '买盘明显偏厚（短线有支撑）' : '卖盘明显偏厚（短线有压制）'}：失衡 ${(c.obImbalance * 100).toFixed(0)}%`)
  }
  // 量能确认
  if (c.volRatio != null && c.volRatio > 1.5 && c.trendStrength != null) {
    push('放量确认趋势', Math.sign(c.trendStrength) * 8, 'logic')
    logic.push(`成交放大至均量 ${c.volRatio.toFixed(1)}×，为当前方向提供量能确认`)
  }
  // 估值（仅 BTC/ETH 有 MVRV）
  if (c.mvrv != null) {
    if (c.mvrv < 1) push('MVRV 低估', 8, 'logic')
    else if (c.mvrv > 3) push('MVRV 过热', -8, 'logic')
  }
  // 主力套路识别（一级现货+ETF / 二级永续·资金费·强平的综合主力方向）
  if (c.playbookSide && c.playbookSide !== 'neutral' && (c.playbookConfidence ?? 0) >= 30) {
    const s = c.playbookSide === 'long' ? 1 : -1
    // 置信度 0-100 → 最多 ±22（结构性主力信号，权重接近趋势）
    push(`主力套路 ${c.playbookName ?? ''}`.trim(), s * Math.min(c.playbookConfidence ?? 0, 100) * 0.22, 'logic')
    logic.push(`主力套路识别：${c.playbookName ?? '—'}（${c.playbookSide === 'long' ? '偏多' : '偏空'} · 置信 ${Math.round(c.playbookConfidence ?? 0)}）—— 一级/二级实时数据指向主力正在${c.playbookSide === 'long' ? '吸筹/逼空推涨' : '派发/诱多出货'}`)
  }
  // 一二级市场共振 / 背离
  if (c.primaryBias && c.secondaryBias && c.primaryBias !== 'neutral') {
    if (c.primaryBias === c.secondaryBias) {
      const s = c.primaryBias === 'long' ? 1 : -1
      push('一二级市场共振', s * 8, 'logic')
      logic.push(`一级市场(现货/ETF)与二级市场(永续)同向偏${c.primaryBias === 'long' ? '多' : '空'}，主力方向一致、可信度更高`)
    } else if (c.secondaryBias !== 'neutral') {
      // 背离本身是逆向直觉：一级往往先行，二级散户接盘
      const s = c.primaryBias === 'long' ? 1 : -1
      push('一二级背离(以一级为准)', s * 5, 'intuition')
      intuition.push(`一级市场偏${c.primaryBias === 'long' ? '多' : '空'}但二级市场偏${c.secondaryBias === 'long' ? '多' : '空'} —— 常见「机构一级${c.primaryBias === 'long' ? '吸筹' : '出货'}、散户二级${c.secondaryBias === 'long' ? '追多' : '杀跌'}」背离，以一级方向为准`)
    }
  }

  // ---------------- ② 非逻辑思维：反身性 / 逆向直觉 ----------------
  // 资金费率极端 → 一侧拥挤，易被反向收割
  if (c.fundingRate != null) {
    const fr = c.fundingRate
    if (fr > 0.0005) { push('资金费率过热(多头拥挤)', -12, 'intuition'); intuition.push(`资金费率 ${(fr * 100).toFixed(3)}%/8h 偏高 → 多头过度拥挤，警惕逼空式回落（逆向偏空）`) }
    else if (fr < -0.0003) { push('资金费率为负(空头拥挤)', 10, 'intuition'); intuition.push(`资金费率 ${(fr * 100).toFixed(3)}%/8h 为负 → 空头拥挤，易触发轧空反弹（逆向偏多）`) }
  }
  // 多空比拥挤
  if (c.lsr != null) {
    if (c.lsr > 2.3) { push('多空比过高(散户追多)', -10, 'intuition'); intuition.push(`多空比 ${c.lsr.toFixed(2)} 偏极端 → 散户过度追多，常为阶段顶（逆向偏空）`) }
    else if (c.lsr < 0.8) { push('多空比过低(过度看空)', 9, 'intuition'); intuition.push(`多空比 ${c.lsr.toFixed(2)} 偏低 → 过度看空，反弹一触即发（逆向偏多）`) }
  }
  // ★ 多空比 × 价格 背离：全网偏多却下跌 = 诱多派发/多头踩踏（这是「全网开单偏多但却跌」的核心解释）
  if (c.change24h != null) {
    const crowdedLong = (c.lsr != null && c.lsr > 1.2) || (c.fundingRate != null && c.fundingRate > 0.0001)
    const crowdedShort = (c.lsr != null && c.lsr < 0.85) || (c.fundingRate != null && c.fundingRate < -0.0001)
    if (crowdedLong && c.change24h < -0.005) {
      const mag = Math.min(1, Math.abs(c.change24h) / 0.03)
      push('全网偏多却下跌(诱多派发)', -(12 + mag * 10), 'intuition')
      intuition.push(`⚠ 全网偏多${c.lsr != null ? `（多空比 ${c.lsr.toFixed(2)}）` : ''}${c.fundingRate != null && c.fundingRate > 0.0001 ? `、资金费为正` : ''}但价格 24h ${(c.change24h * 100).toFixed(1)}% —— 典型「散户追多、主力出货」背离。多空比是反向指标，拥挤多头正是下跌燃料（连环强平踩踏）。应顺势偏空或观望，别抄底接刀。`)
    } else if (crowdedShort && c.change24h > 0.005) {
      const mag = Math.min(1, Math.abs(c.change24h) / 0.03)
      push('全网偏空却上涨(轧空)', 10 + mag * 8, 'intuition')
      intuition.push(`全网偏空${c.lsr != null ? `（多空比 ${c.lsr.toFixed(2)}）` : ''}但价格 24h +${(c.change24h * 100).toFixed(1)}% —— 空头拥挤被迫平仓，易触发轧空螺旋（逆向偏多），可顺势快进快出。`)
    }
  }
  // 单边爆仓 → 清洗结束后反向
  if (c.liqLongUsd != null && c.liqShortUsd != null) {
    const tot = c.liqLongUsd + c.liqShortUsd
    if (tot > 0) {
      const longShare = c.liqLongUsd / tot
      if (longShare > 0.72 && tot > 2e6) { push('多头被血洗(超卖)', 12, 'intuition'); intuition.push(`24h 爆仓多为多头（$${(c.liqLongUsd / 1e6).toFixed(1)}M，占 ${(longShare * 100).toFixed(0)}%）→ 杠杆多头出清，常见技术性反弹（逆向偏多）`) }
      else if (longShare < 0.28 && tot > 2e6) { push('空头被轧(超买)', -10, 'intuition'); intuition.push(`24h 爆仓多为空头（$${(c.liqShortUsd / 1e6).toFixed(1)}M）→ 轧空后接力乏力，提防回调（逆向偏空）`) }
    }
  }
  // 恐惧贪婪极值
  if (c.fearGreed != null) {
    if (c.fearGreed >= 78) { push('极度贪婪', -10, 'intuition'); intuition.push(`恐惧贪婪 ${c.fearGreed}（极度贪婪）→ 情绪见顶区，逆向偏空`) }
    else if (c.fearGreed <= 22) { push('极度恐惧', 10, 'intuition'); intuition.push(`恐惧贪婪 ${c.fearGreed}（极度恐惧）→ 情绪见底区，逆向偏多`) }
  }
  // RSI 衰竭
  if (c.rsi1h != null) {
    if (c.rsi1h > 78) { push('1H RSI 超买衰竭', -8, 'intuition') }
    else if (c.rsi1h < 22) { push('1H RSI 超卖衰竭', 8, 'intuition') }
  }
  // 价量/情绪背离：价格上涨但资金费率回落 = 上涨动能虚
  if (c.change24h != null && c.change24h > 0.02 && c.fundingRising === false) {
    push('涨势资金费背离', -6, 'intuition'); intuition.push(`价格 24h +${(c.change24h * 100).toFixed(1)}% 但资金费率走弱 → 上涨缺乏杠杆跟随，反身性背离（偏空）`)
  }
  if (c.change24h != null && c.change24h < -0.02 && c.fundingRising === true) {
    push('跌势资金费背离', 6, 'intuition'); intuition.push(`价格 24h ${(c.change24h * 100).toFixed(1)}% 但资金费率回升 → 下跌中多头逆势加仓，止跌信号（偏多）`)
  }

  // ---------------- 汇总 ----------------
  const score = clamp(signals.reduce((s, x) => s + x.weight, 0), -100, 100)
  let bull = 0, bear = 0
  for (const s of signals) { if (s.weight > 0) bull += s.weight; else bear += -s.weight }

  const a = Math.abs(score)
  let label: string
  if (a < 12) label = '多空均衡 / 观望'
  else if (score > 0) label = a > 45 ? '强烈偏多' : '偏多'
  else label = a > 45 ? '强烈偏空' : '偏空'

  // 波动率分区
  let vol: 'high' | 'normal' | 'low' | null = null
  if (c.atrPct != null) vol = c.atrPct >= 0.025 ? 'high' : c.atrPct <= 0.008 ? 'low' : 'normal'

  // 信心：证据一致性越高、对立面越小 → 信心越高
  const agreement = bull + bear > 0 ? Math.abs(bull - bear) / (bull + bear) : 0
  const conviction = Math.round(clamp(agreement * 70 + Math.min(30, a * 0.4), 0, 100))

  // 与策略方向对照
  let alignment: MarketIntel['alignment'] = 'n/a'
  if (c.strategyAction !== 'wait') {
    const stratLong = c.strategyAction === 'open_long'
    const intelLong = score > 0
    if (a < 12) alignment = 'mixed'
    else if (stratLong === intelLong) alignment = 'aligned'
    else alignment = 'conflict'
  }

  // ---------------- 策略画像（对齐知识库 A3：网格/趋势/资金费率套利/做市/逆向）----------------
  const playbook = derivePlaybook(c, { vol, score, strength: c.trendStrength })

  return {
    regime: { vol, trend: c.trendLabel, strength: c.trendStrength },
    bias: { score: Math.round(score), label },
    conviction,
    confluence: { bull: Math.round(bull), bear: Math.round(bear) },
    alignment,
    playbook,
    logic,
    intuition,
    signals: signals.sort((x, y) => Math.abs(y.weight) - Math.abs(x.weight)),
  }
}

// 依据当前市况（趋势强度 / 波动率 / 情绪与费率极端）映射到最适配的策略原型。
// 这是把知识库「A3 策略类型表」变成实时可用的建议，而非死记硬背。
function derivePlaybook(
  c: IntelCtx,
  ctx: { vol: 'high' | 'normal' | 'low' | null; score: number; strength: number | null },
): Playbook {
  const st = ctx.strength ?? 0
  const fr = c.fundingRate
  const fundingExtreme = fr != null && (fr > 0.0005 || fr < -0.0003)
  const sentimentExtreme =
    (c.fearGreed != null && (c.fearGreed >= 78 || c.fearGreed <= 22)) ||
    (c.lsr != null && (c.lsr > 2.3 || c.lsr < 0.8))
  const volConfirmed = c.volRatio != null && c.volRatio > 1.5

  // 1. 强趋势 + 放量 → 趋势/CTA 顺势
  if (Math.abs(st) >= 0.5) {
    return {
      archetype: `趋势 / CTA · 顺势${st > 0 ? '做多' : '做空'}`,
      fit: `4H 趋势强度 ${(st * 100).toFixed(0)}${volConfirmed ? ' + 放量确认' : ''}，方向明确，宜顺势持有、移动止损。`,
      caution: '震荡假突破会反复打止损；避免逆势抄底摸顶。',
    }
  }
  // 2. 资金费率极端 → 资金费率套利 / 逆向
  if (fundingExtreme) {
    const crowdedLong = fr! > 0
    return {
      archetype: crowdedLong ? '资金费率套利 · 现货多+永续空（吃正费）' : '逆向 · 空头拥挤轧空博弈',
      fit: crowdedLong
        ? `资金费率 ${(fr! * 100).toFixed(3)}%/8h 偏高，多头付费给空头：可现货多+永续空吃资金费，或逆向轻仓博回落。`
        : `资金费率 ${(fr! * 100).toFixed(3)}%/8h 为负，空头拥挤，易触发轧空反弹。`,
      caution: '资金费率随时翻转，腿差与滑点会吃掉套利收益；逆向单要小仓+硬止损。',
    }
  }
  // 3. 情绪极端且趋势弱 → 逆向反身
  if (sentimentExtreme && Math.abs(st) < 0.35) {
    return {
      archetype: '逆向 / 反身性 · 情绪极端反打',
      fit: '情绪或多空比到极端而趋势不强 —— 共识最强处常见反转，逆向轻仓博均值回归。',
      caution: '极端可以更极端（趋势市里逆向=送钱）；务必等衰竭确认 + 小仓 + 硬止损。',
    }
  }
  // 4. 低波动 + 弱趋势 → 网格 / 做市（区间高抛低吸）
  if ((ctx.vol === 'low' || ctx.vol === 'normal') && Math.abs(st) < 0.3) {
    return {
      archetype: ctx.vol === 'low' ? '做市 / 网格 · 区间高抛低吸' : '网格 · 震荡区间套利',
      fit: `波动${ctx.vol === 'low' ? '偏低' : '正常'}、趋势弱，价格大概率区间震荡，适合网格分批高抛低吸。`,
      caution: '单边趋势一旦启动会穿破网格上下沿；需设区间失效的总止损。',
    }
  }
  // 5. 高波动无方向 → 观望
  if (ctx.vol === 'high' && Math.abs(st) < 0.3) {
    return {
      archetype: '观望 / 降杠杆等待',
      fit: '高波动但无明确方向，噪声大、爆仓风险高，最优解常是空仓等结构清晰。',
      caution: '高波动下勉强进场，止损极易被扫；宁可错过不可做错。',
    }
  }
  // 6. 默认：温和趋势
  return {
    archetype: st >= 0 ? '温和顺势 · 逢回调做多' : '温和顺势 · 逢反弹做空',
    fit: '趋势温和、无极端信号，宜等回调/反弹的顺势入场点，控制仓位。',
    caution: '信号强度一般，严格执行止损，避免重仓。',
  }
}
