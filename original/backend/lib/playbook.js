// 主力套路识别引擎 (smart-money playbook detector).
// Classifies live primary-market (一级：现货盘口 + ETF 机构流) and secondary-market
// (二级：永续持仓/资金费/强平) data into named trading tactics, each with the data
// evidence and the logic behind it. Models the MicroStrategy accumulation playbook
// (借款囤 BTC、永不卖) as a first-class 一级市场 detector.

function fmtUsd(v) {
  if (v == null || !isFinite(v)) return '—'
  const a = Math.abs(v)
  const s = v < 0 ? '-' : ''
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(1)}M`
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(0)}K`
  return `${s}$${a.toFixed(0)}`
}
const pct = (v, dp = 1) => (v == null || !isFinite(v) ? '—' : `${(v * 100).toFixed(dp)}%`)
const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v))

// Collapse the ETF daily flow items (newest-first) into a compact institutional read.
function summarizeEtf(etfItems) {
  const arr = Array.isArray(etfItems) ? etfItems : []
  if (!arr.length) return null
  // items are timestamp desc; take latest settled day + trailing 5d cumulative.
  const latest = arr[0]
  const last5 = arr.slice(0, 5)
  const cum5 = last5.reduce((a, x) => a + (x?.flow_usd || 0), 0)
  // Biggest single-fund inflow on the latest day (usually IBIT for BTC).
  let topFund = null
  for (const e of latest?.etfs || []) {
    if (!topFund || (e?.flow_usd || 0) > (topFund.flow_usd || 0)) topFund = e
  }
  return {
    latest_flow_usd: latest?.flow_usd ?? null,
    cum5_usd: cum5,
    price_usd: latest?.price_usd ?? null,
    top_fund: topFund ? { ticker: topFund.ticker, flow_usd: topFund.flow_usd } : null,
    days: last5.map((x) => ({ t: x?.timestamp ?? null, flow_usd: x?.flow_usd ?? 0 })).reverse(),
  }
}

// Detect a burst: within the most recent `windowSec`, are liquidations clustered?
function liqBurst(liqOrders, windowSec = 3600) {
  const arr = Array.isArray(liqOrders) ? liqOrders : []
  if (!arr.length) return { long_usd: 0, short_usd: 0, count: 0, biggest: null }
  const now = Math.max(...arr.map((o) => o?.timestamp || 0))
  let longUsd = 0, shortUsd = 0, count = 0, biggest = null
  for (const o of arr) {
    if (!o || now - (o.timestamp || 0) > windowSec) continue
    count++
    if (o.side === 'long') longUsd += o.usd_value || 0
    else if (o.side === 'short') shortUsd += o.usd_value || 0
    if (!biggest || (o.usd_value || 0) > (biggest.usd_value || 0)) biggest = o
  }
  return { long_usd: longUsd, short_usd: shortUsd, count, biggest }
}

// Main engine.
function detectPlaybook({ symbol, perp, spotFlow, perpFlow, liq24h, liqOrders, etf, change24h }) {
  const tactics = []
  const funding = perp?.funding_rate ?? null
  const oiUsd = perp?.oi_usd ?? null
  const longShare = perp?.long_share ?? null
  const spotImb = spotFlow?.imbalance ?? null
  const burst = liqBurst(liqOrders, 3600)

  // ---- 1) 微策略式囤币 (MicroStrategy-style accumulation) · 一级市场 · 多 ----
  if (etf) {
    const inflow = etf.latest_flow_usd ?? 0
    const cum5 = etf.cum5_usd ?? 0
    if (inflow > 0 || cum5 > 0) {
      const mag = Math.max(inflow, cum5 / 3)
      const conf = clamp(35 + Math.log10(Math.max(mag, 1e6) / 1e6) * 22 + (spotImb > 0.05 ? 10 : 0))
      const ev = [
        `现货 ETF 单日净流入 ${fmtUsd(inflow)}`,
        `近 5 日累计 ${fmtUsd(cum5)}`,
      ]
      if (etf.top_fund) ev.push(`主力买盘 ${etf.top_fund.ticker} ${fmtUsd(etf.top_fund.flow_usd)}`)
      if (spotImb != null && spotImb > 0.03) ev.push(`现货盘口买盘占优 ${pct(spotImb)}`)
      tactics.push({
        key: 'mstr_accumulation',
        name: '微策略式囤币 (机构现货吸筹)',
        market_layer: '一级',
        side: 'long',
        confidence: conf,
        evidence: ev,
        logic: '机构通过现货 ETF 持续净流入吸筹并长期持有，复刻 MicroStrategy「用低成本负债囤 BTC、永不卖出」的国库策略。这是一级市场真实买盘，供给被锁仓、慢牛支撑，而非杠杆炒作。',
        playbook: '顺势偏多、逢回调分批低吸；重仓合约风险在于机构买盘是慢变量，别用高杠杆赌短线爆发。',
      })
    } else if (inflow < 0 || cum5 < 0) {
      // ETF outflow feeds the distribution detector below (handled there).
    }
  }

  // ---- 2) 期现套利 / Cash-and-Carry (基差套利) · 一二级联动 · 中性 ----
  if (funding != null && funding > 0.00015 && oiUsd) {
    const annualized = funding * 3 * 365 // Binance 8h funding → APR
    const conf = clamp(30 + (funding / 0.0005) * 40)
    tactics.push({
      key: 'cash_and_carry',
      name: '期现套利 (Cash-and-Carry 基差套利)',
      market_layer: '一二级联动',
      side: 'neutral',
      confidence: conf,
      evidence: [
        `资金费率 ${pct(funding, 4)}（年化约 ${pct(annualized, 1)}）`,
        `全网持仓 OI ${fmtUsd(oiUsd)}`,
        longShare != null ? `永续多头持仓占比 ${pct(longShare)}` : null,
      ].filter(Boolean),
      logic: '资金费率显著为正时，套利台在一级市场买入现货、同时在二级市场做空永续，赚取资金费与基差。方向中性，但会提供现货买盘、压制资金费；一旦基差收敛，套利平仓会同时卖现货、买回永续。',
      playbook: '把高资金费当「拥挤度」而非「看涨」信号；跟随现货趋势，避免在高费率时高杠杆追多被反向收割。',
    })
  }

  // ---- 3) 多头猎杀 / 踩踏 (long liquidation cascade) · 二级市场 · 反弹偏多 ----
  const longLiqShare = liq24h?.long_share ?? null
  if ((longLiqShare != null && longLiqShare > 0.6 && (liq24h?.total_usd || 0) > 1e6) ||
      (burst.long_usd > burst.short_usd * 2 && burst.long_usd > 5e5)) {
    const conf = clamp(30 + (longLiqShare ?? 0.6) * 45 + (burst.biggest?.usd_value > 1e6 ? 12 : 0))
    tactics.push({
      key: 'long_hunt',
      name: '多头猎杀 · 强平踩踏',
      market_layer: '二级',
      side: 'long',
      confidence: conf,
      evidence: [
        liq24h ? `24h 多头爆仓 ${fmtUsd(liq24h.long_usd)}（占比 ${pct(longLiqShare)}）` : null,
        burst.count ? `近 1h 多头强平 ${fmtUsd(burst.long_usd)} · ${burst.count} 笔` : null,
        burst.biggest ? `最大单笔强平 ${fmtUsd(burst.biggest.usd_value)} @ ${burst.biggest.exchange}` : null,
      ].filter(Boolean),
      logic: '价格下插集中触发杠杆多头强平，主力「猎杀止损」——先打穿多头密集止损区制造恐慌抛压，再在低位反手接货。爆仓越集中，超跌反弹的弹性越强。',
      playbook: '踩踏尾声（爆仓量骤减 + 下影线）分批接多、止损放在插针低点下方；不要在瀑布中段追空。',
    })
  }

  // ---- 4) 空头逼空 (short squeeze) · 二级市场 · 动能偏多 ----
  const shortLiqShare = liq24h?.short_share ?? null
  if ((shortLiqShare != null && shortLiqShare > 0.6 && (liq24h?.total_usd || 0) > 1e6 && (change24h ?? 0) >= 0) ||
      (burst.short_usd > burst.long_usd * 2 && burst.short_usd > 5e5)) {
    const conf = clamp(30 + (shortLiqShare ?? 0.6) * 45)
    tactics.push({
      key: 'short_squeeze',
      name: '空头逼空 · Short Squeeze',
      market_layer: '二级',
      side: 'long',
      confidence: conf,
      evidence: [
        liq24h ? `24h 空头爆仓 ${fmtUsd(liq24h.short_usd)}（占比 ${pct(shortLiqShare)}）` : null,
        burst.count ? `近 1h 空头强平 ${fmtUsd(burst.short_usd)}` : null,
        change24h != null ? `24h 价格 ${pct(change24h, 2)}` : null,
      ].filter(Boolean),
      logic: '空头被集中强平、被迫买入平仓，形成自我强化的上涨螺旋（逼空）。上涨越快、空头爆仓越多，动能越猛，但也越接近力竭。',
      playbook: '逼空可顺势短多但要快进快出、追高设紧止损；资金费飙高、爆仓枯竭时警惕见顶回落。',
    })
  }

  // ---- 5) 诱多派发 / 出货 (distribution / bull trap) · 一二级背离 · 偏空 ----
  const etfOut = etf && ((etf.latest_flow_usd ?? 0) < 0 || (etf.cum5_usd ?? 0) < 0)
  const crowdedLong = (longShare != null && longShare > 0.58) || (funding != null && funding > 0.0004)
  if (etfOut && crowdedLong) {
    const conf = clamp(35 + (crowdedLong ? 20 : 0) + (Math.abs(etf.cum5_usd || 0) / 1e9) * 15)
    tactics.push({
      key: 'distribution',
      name: '诱多派发 · 机构出货',
      market_layer: '一二级背离',
      side: 'short',
      confidence: conf,
      evidence: [
        `现货 ETF 净流出（近 5 日 ${fmtUsd(etf.cum5_usd)}）`,
        longShare != null ? `二级永续多头拥挤 ${pct(longShare)}` : null,
        funding != null ? `资金费率 ${pct(funding, 4)}` : null,
      ].filter(Boolean),
      logic: '一级市场机构在净流出（派发/减仓），二级市场散户却高杠杆做多接盘——典型的「一级出货、二级接盘」背离。价格常在派发完成后向下补跌。',
      playbook: '警惕高位多头陷阱：减多、或轻仓反手做空，止损放在前高上方；不要因为「机构曾经买过」而无脑追多。',
    })
  }

  // ---- 6) 盘口诱导 (spoofing / iceberg 挂单墙) · 一级市场 ----
  const wallSide = spotFlow
    ? (spotFlow.top_bid_wall_usd >= spotFlow.top_ask_wall_usd ? 'bid' : 'ask')
    : null
  const bookUsd = spotFlow ? (spotFlow.bid_usd + spotFlow.ask_usd) : 0
  const wallUsd = spotFlow ? Math.max(spotFlow.top_bid_wall_usd, spotFlow.top_ask_wall_usd) : 0
  const wallShare = bookUsd > 0 ? wallUsd / bookUsd : 0
  if ((spotImb != null && Math.abs(spotImb) > 0.25) || wallShare > 0.12) {
    const bullish = wallSide === 'bid'
    const conf = clamp(25 + Math.abs(spotImb ?? 0) * 60 + wallShare * 120)
    tactics.push({
      key: 'spoofing',
      name: '盘口诱导 · 挂单墙',
      market_layer: '一级',
      side: bullish ? 'long' : 'short',
      confidence: conf,
      evidence: [
        spotImb != null ? `现货盘口${spotImb > 0 ? '买盘' : '卖盘'}占优 ${pct(Math.abs(spotImb))}` : null,
        `最大${bullish ? '买' : '卖'}单墙 ${fmtUsd(wallUsd)}（占盘口 ${pct(wallShare)}）`,
      ].filter(Boolean),
      logic: '单侧出现异常大额挂单，制造「有强支撑/强压力」的假象，诱导跟风盘。这类挂单常在价格接近时撤单（spoof）或分批吃单（iceberg），是主力操纵盘口情绪的手法。',
      playbook: '别把大挂单当真支撑/压力；观察墙是否随价格移动或撤单，确认成交后再动作。',
    })
  }

  // ---- 7) 杠杆多头拥挤 (crowded leverage long) · 二级市场 · 风险提示 ----
  if (longShare != null && longShare > 0.62 && funding != null && funding > 0.0003 && !etfOut) {
    tactics.push({
      key: 'crowded_long',
      name: '杠杆多头拥挤 (挤兑风险)',
      market_layer: '二级',
      side: 'short',
      confidence: clamp(20 + (longShare - 0.62) * 200 + (funding / 0.0005) * 20),
      evidence: [
        `永续多头持仓占比 ${pct(longShare)}`,
        `资金费率 ${pct(funding, 4)}（多头付费）`,
      ],
      logic: '二级市场多头高度拥挤且持续付资金费，一旦价格回调易引发连环多头强平（去杠杆瀑布）。属于反向指标。',
      playbook: '控制多头仓位与杠杆，止损收紧；可等一次多头去杠杆后再低吸。',
    })
  }

  // Sort by confidence; dominant = strongest signal.
  tactics.sort((a, b) => b.confidence - a.confidence)
  const dominant = tactics[0] ?? null

  // 一级 vs 二级 净方向汇总
  const dirScore = (side) => (side === 'long' ? 1 : side === 'short' ? -1 : 0)
  const primaryNet = tactics.filter((t) => t.market_layer.includes('一级'))
    .reduce((a, t) => a + dirScore(t.side) * t.confidence, 0)
  const secondaryNet = tactics.filter((t) => t.market_layer === '二级')
    .reduce((a, t) => a + dirScore(t.side) * t.confidence, 0)

  return {
    tactics,
    dominant: dominant ? { key: dominant.key, name: dominant.name, side: dominant.side, confidence: dominant.confidence } : null,
    market_split: {
      primary_bias: primaryNet > 20 ? 'long' : primaryNet < -20 ? 'short' : 'neutral',
      secondary_bias: secondaryNet > 20 ? 'long' : secondaryNet < -20 ? 'short' : 'neutral',
      primary_score: Math.round(primaryNet),
      secondary_score: Math.round(secondaryNet),
    },
    etf,
  }
}

module.exports = { detectPlaybook, summarizeEtf, liqBurst, fmtUsd }
