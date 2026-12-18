// 多 / 空清算带距离研判 —— 把「未触发清算带」地图翻译成开仓判断。
//
// 思路（灵活而非死规则）：
//   • 远近：用现价到最近一块「有分量」清算带的距离，同时按 % 和 ATR 倍数衡量（不同币波动不同）。
//   • 燃料：近处清算带金额 / 距离 = 吸引力；哪边吸引力大，短线价格更容易先去哪边「扫」。
//   • 空间：做多时上方空头带是目标、下方多头带是风险锚，反之亦然 → 清算空间盈亏比。
//   • 形态：
//       squeeze  两侧都近 → 双向插针区，轻仓、不在中间追
//       magnet   一侧明显更近更厚 → 先扫那一侧的概率大
//       vacuum   两侧都远 → 清算燃料不在附近，走势由趋势/资金主导
//       balanced 介于其间
//   • 今日已扫：一侧的燃料今天已被扫掉，该方向继续推进的动力减弱（燃料耗尽 → 反抽概率上升）。
//   • 最终给出每个方向的「开仓时机」：go / wait_sweep / light / avoid，以及挂单参考价与杠杆上限。

const fmt = (v) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 0 })
  if (a >= 10) return v.toFixed(2)
  if (a >= 1) return v.toFixed(3)
  return v.toPrecision(4)
}
const usd = (v) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(0)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(0)}K`
  return `$${v.toFixed(0)}`
}
const pct = (v, dp = 1) => `${v >= 0 ? '+' : ''}${v.toFixed(dp)}%`

function bandOf(r, side, px) {
  return {
    low: r.low,
    high: r.high,
    usd: r.usd,
    share_pct: r.share_pct,
    // 到带的「近边」距离（多头带看上沿，空头带看下沿），单位 %
    dist_pct: side === 'long' ? ((Math.min(r.high, px) - px) / px) * 100 : ((Math.max(r.low, px) - px) / px) * 100,
    // 到带「远边」距离：插针通常会刺穿整块带
    far_pct: side === 'long' ? ((r.low - px) / px) * 100 : ((r.high - px) / px) * 100,
    comp: (r.composition ?? []).map((c) => `${c.lev}x ${Math.round(c.pct)}%`).join(' / '),
  }
}

function analyzeLiqDistance({ px, map, atrPct }) {
  if (!map?.available || !(px > 0)) return { available: false }
  const atr = atrPct && atrPct > 0.0005 ? atrPct * 100 : 1.5 // 4h ATR，单位 %
  const NEAR = Math.max(1.5 * atr, 1.2)
  const FAR = Math.max(4 * atr, 5)

  const live = (rows) => (rows ?? []).filter((r) => !r.cleared && r.usd > 0)
  const longRows = live(map.long?.rows)
  const shortRows = live(map.short?.rows)
  const significant = (rows) => rows.filter((r) => r.major || r.share_pct >= 4)

  const nearestSig = (rows, side) => {
    const s = significant(rows)
    if (!s.length) return null
    // 行本身已按离现价由近到远排列
    return bandOf(s[0], side, px)
  }
  const biggestWithin = (rows, side, lim) => {
    const s = rows.filter((r) => Math.abs(bandOf(r, side, px).dist_pct) <= lim)
    if (!s.length) return null
    return bandOf(s.reduce((a, b) => (b.usd > a.usd ? b : a)), side, px)
  }

  const nL = nearestSig(longRows, 'long')
  const nS = nearestSig(shortRows, 'short')
  const bigL = biggestWithin(longRows, 'long', 12)
  const bigS = biggestWithin(shortRows, 'short', 12)

  // 吸引力：Σ 金额 / max(距离, 0.3%)，只看 12% 以内
  const pull = (rows, side) =>
    rows.reduce((s, r) => {
      const d = Math.abs(bandOf(r, side, px).dist_pct)
      return d <= 12 ? s + r.usd / Math.max(d, 0.3) : s
    }, 0)
  const pullDown = pull(longRows, 'long')
  const pullUp = pull(shortRows, 'short')
  const pullRatio = pullDown > 0 ? pullUp / pullDown : pullUp > 0 ? 9 : 1

  // 附近燃料（NEAR × 2 以内累计金额）
  const fuel = (rows, side) => rows.filter((r) => Math.abs(bandOf(r, side, px).dist_pct) <= NEAR * 2).reduce((s, r) => s + r.usd, 0)
  const fuelDown = fuel(longRows, 'long')
  const fuelUp = fuel(shortRows, 'short')

  const sweptLong = (map.long?.rows ?? []).reduce((s, r) => s + (r.swept_today_usd || 0), 0)
  const sweptShort = (map.short?.rows ?? []).reduce((s, r) => s + (r.swept_today_usd || 0), 0)

  const dL = nL ? Math.abs(nL.dist_pct) : null
  const dS = nS ? nS.dist_pct : null
  const near = (d) => d != null && d <= NEAR
  const far = (d) => d == null || d >= FAR

  let regime = 'balanced'
  let magnet = 'none'
  if (near(dL) && near(dS)) regime = 'squeeze'
  else if (far(dL) && far(dS)) regime = 'vacuum'
  else if (pullRatio >= 1.6 || (near(dS) && !near(dL))) {
    regime = 'magnet'
    magnet = 'up'
  } else if (pullRatio <= 1 / 1.6 || (near(dL) && !near(dS))) {
    regime = 'magnet'
    magnet = 'down'
  }

  // 今日某侧燃料已被大量扫掉 → 该方向的吸引力打折（燃料耗尽，反抽概率上升）
  let exhausted = null
  if (sweptLong > 0 && sweptLong >= Math.max(fuelDown * 0.5, 1)) exhausted = 'down'
  if (sweptShort > 0 && sweptShort >= Math.max(fuelUp * 0.5, 1) && sweptShort > sweptLong) exhausted = 'up'
  if (regime === 'magnet' && exhausted === magnet && !near(magnet === 'up' ? dS : dL)) {
    regime = 'balanced'
    magnet = 'none'
  }

  const strength =
    regime === 'magnet' ? Math.min(1, Math.abs(Math.log(Math.max(pullRatio, 1e-6))) / Math.log(4)) : 0

  // 投票：磁吸方向带来短线拉力（不超过 ±8），燃料耗尽给反向 ±4
  let vote = null
  if (regime === 'magnet') vote = { key: 'liq_magnet', v: (magnet === 'up' ? 1 : -1) * Math.round(3 + 5 * strength), dir: magnet === 'up' ? 1 : -1 }
  else if (exhausted === 'down') vote = { key: 'liq_exhaust', v: 4, dir: 1 }
  else if (exhausted === 'up') vote = { key: 'liq_exhaust', v: -4, dir: -1 }

  // 清算空间盈亏比：做多 = 上方空头带距离 / 下方多头带远边距离（止损需放在带外）
  // 目标：反向最近一块有分量的带；若 12% 内更远处有明显更厚的带（≥1.5 倍），目标看那块
  const targetOf = (side) => {
    const n = side === 'long' ? nS : nL
    const b = side === 'long' ? bigS : bigL
    if (n && b && b.usd >= n.usd * 1.5 && Math.abs(b.dist_pct) > Math.abs(n.dist_pct)) return b
    return n ?? b
  }
  // 风险：参考止损 1.5×ATR；若同向带近边落在止损距离内，止损必须挪到带外（远边 + 0.2%）
  const REF_SL = Math.max(1.5 * atr, 1)
  const riskOf = (side) => {
    const mine = side === 'long' ? nL : nS
    if (mine && Math.abs(mine.dist_pct) <= REF_SL) return { d: Math.abs(mine.far_pct) + 0.2, beyondBand: true }
    return { d: REF_SL, beyondBand: false }
  }
  const spaceRR = (side) => {
    const tgt = targetOf(side)
    if (!tgt) return null
    const r = riskOf(side)
    return r.d > 0 ? Math.abs(tgt.dist_pct) / r.d : null
  }

  const titles = {
    squeeze: '多空清算带夹击 · 双向插针区',
    magnet: `${magnet === 'up' ? '上方空头' : '下方多头'}清算带${(magnet === 'up' ? pullRatio : 1 / pullRatio) >= 1.6 ? '更近更厚' : '更近'} · ${magnet === 'up' ? '向上' : '向下'}磁吸`,
    vacuum: '两侧清算燃料都远 · 真空区',
    balanced: '两侧清算带分布均衡',
  }
  const bandTxt = (b, side) =>
    b ? `${side === 'long' ? '下方多头带' : '上方空头带'} ${fmt(b.low)}–${fmt(b.high)}（${usd(b.usd)}，距 ${pct(b.dist_pct)}，约 ${(Math.abs(b.dist_pct) / atr).toFixed(1)} 个 ATR）` : `${side === 'long' ? '下方' : '上方'} 12% 内没有成块的清算带`

  let summary = ''
  if (regime === 'squeeze') {
    const width = (dL ?? 0) + (dS ?? 0)
    summary = `${bandTxt(nS, 'short')}，${bandTxt(nL, 'long')}。价格夹在宽约 ${width.toFixed(1)}% 的区间里，两侧都在 ${NEAR.toFixed(1)}% 的近距离内，主力可以低成本来回扫，容易先插一侧再反向。`
  } else if (regime === 'magnet') {
    const b = magnet === 'up' ? nS ?? bigS : nL ?? bigL
    const ratio = magnet === 'up' ? pullRatio : 1 / pullRatio
    const why =
      ratio >= 1.6
        ? `${magnet === 'up' ? '上方' : '下方'}清算吸引力（金额 ÷ 距离）约为另一侧的 ${ratio.toFixed(1)} 倍`
        : `${magnet === 'up' ? '上方' : '下方'}带只有 ${b ? Math.abs(b.dist_pct).toFixed(1) : '—'}% 远（${NEAR.toFixed(1)}% 近距离内），另一侧在近距离之外，距离优势让它更容易先被扫`
    summary = `${bandTxt(nS, 'short')}；${bandTxt(nL, 'long')}。${why}，按模型推断短线更可能先去扫 ${b ? `${fmt(b.low)}–${fmt(b.high)}` : '该侧'}。`
  } else if (regime === 'vacuum') {
    summary = `${bandTxt(nS, 'short')}；${bandTxt(nL, 'long')}。两侧都超过 ${FAR.toFixed(1)}%，附近没有大额清算燃料，行情由趋势和现货资金主导，插针扫损的概率较低。`
  } else {
    summary = `${bandTxt(nS, 'short')}；${bandTxt(nL, 'long')}。两侧吸引力相差不大（上/下 ≈ ${pullRatio.toFixed(2)}），清算带不构成明显方向，按趋势信号执行。`
  }
  if (exhausted === 'down') summary += ` 今日已扫掉约 ${usd(sweptLong)} 多头清算，下方燃料被消耗，继续砸盘的动力减弱。`
  if (exhausted === 'up') summary += ` 今日已扫掉约 ${usd(sweptShort)} 空头清算，上方燃料被消耗，继续拉升的动力减弱。`

  // 每个方向的开仓时机
  const play = (side) => {
    const mine = side === 'long' ? nL : nS // 同向清算带：风险区
    const opp = targetOf(side) // 反向清算带：目标区
    const risk = riskOf(side)
    const rr = spaceRR(side)
    const towardMine = magnet === (side === 'long' ? 'down' : 'up')
    const towardOpp = magnet === (side === 'long' ? 'up' : 'down')
    const word = side === 'long' ? '多' : '空'
    let verdict = 'go'
    let text = ''
    let entryHint = null

    if (regime === 'squeeze') {
      verdict = 'light'
      text = `两侧都很近：不在区间中间追${word}；降低杠杆、轻仓试单，或等${side === 'long' ? '下方' : '上方'}带被扫后在带外 ${mine ? fmt(side === 'long' ? mine.low : mine.high) : ''} 附近接，止损放在带外。`
      if (mine) entryHint = { price: side === 'long' ? mine.low * 0.999 : mine.high * 1.001, label: `等扫完 ${fmt(mine.low)}–${fmt(mine.high)} 后接${word}` }
    } else if (towardMine && mine && Math.abs(mine.dist_pct) <= Math.max(NEAR * 2, 2.5)) {
      verdict = 'wait_sweep'
      text = `同向清算带更近（${pct(mine.dist_pct)}，${usd(mine.usd)}），价格大概率先去扫 ${fmt(mine.low)}–${fmt(mine.high)}。不建议现在市价开${word}，挂单在带外 ${fmt(side === 'long' ? mine.low * 0.999 : mine.high * 1.001)} 附近，扫完再接，胜率和盈亏比都更好。`
      entryHint = { price: side === 'long' ? mine.low * 0.999 : mine.high * 1.001, label: `扫完 ${fmt(mine.low)}–${fmt(mine.high)} 再接${word}` }
    } else if (rr != null && rr < 0.7) {
      verdict = 'avoid'
      text = `清算空间不对称：到目标带 ${opp ? pct(opp.dist_pct) : '—'}，${risk.beyondBand ? `止损却要放到同向带外 ${mine ? pct(mine.far_pct) : '—'}` : `参考止损约 ${risk.d.toFixed(1)}%`}，盈亏比仅约 ${rr.toFixed(2)}。此价位开${word}不划算，等${side === 'long' ? '回落' : '反弹'}靠近${mine ? ` ${fmt(mine.low)}–${fmt(mine.high)}` : '同向带'} 再考虑。`
      if (mine) entryHint = { price: side === 'long' ? mine.high : mine.low, label: `靠近 ${fmt(mine.low)}–${fmt(mine.high)} 再考虑` }
    } else if (towardOpp && opp) {
      verdict = 'go'
      text = `顺着磁吸方向：${fmt(opp.low)}–${fmt(opp.high)} 的${side === 'long' ? '空头' : '多头'}清算带（${usd(opp.usd)}）就是燃料和目标，可按计划开${word}，止盈放在带前缘，扫到后注意反抽、分批了结。`
    } else if (regime === 'vacuum') {
      verdict = 'go'
      text = `附近没有清算带干扰，止损不易被插针扫掉，可按趋势信号正常开${word}；目标可以放远，按 ATR 移动止盈。`
    } else {
      verdict = 'go'
      text = rr != null ? `清算空间盈亏比约 ${rr.toFixed(2)}，${rr >= 2 ? '空间充足' : '空间一般'}，可按信号开${word}，止损放在同向带外。` : `按信号开${word}，止损放在同向带外。`
    }
    if (exhausted === (side === 'long' ? 'down' : 'up') && verdict !== 'avoid') {
      text += ` 今日${side === 'long' ? '下方多头' : '上方空头'}燃料已被扫过，这一侧的插针风险降低。`
    }
    return {
      verdict,
      verdict_label: { go: '可以开仓', wait_sweep: '等扫带再进', light: '轻仓 / 降杠杆', avoid: '暂不开仓' }[verdict],
      text,
      entry_hint: entryHint,
      space_rr: rr,
      // 杠杆上限：强平价要落在同向清算带远边之外（插针一般会刺穿整块带）
      risk_band: mine,
      target_band: opp,
    }
  }

  const toPlanBands = (rows) => significant(rows).map((r) => ({ low: r.low, high: r.high, usd: r.usd, count: 0 }))

  return {
    available: true,
    source: 'liq_map',
    // 这些金额是模型估算的「潜在强平位置」，不是交易所真实挂单
    is_estimate: true,
    model_name: '清算地图模型（liq-map）',
    model_desc: `${map.model?.source ?? 'Gate 永续 1h 持仓 + 1h K 线'} × 杠杆分布假设，按全网 OI 缩放`,
    disclaimer: '模型估算的潜在强平金额，不是真实挂单；与「清算阶梯」（newpos_lsr_lev_v2）是两套独立模型，同一价位金额可能相差数倍，方向一致时才更可信',
    price: px,
    atr_pct: atr,
    near_pct: NEAR,
    far_pct: FAR,
    regime,
    magnet,
    strength,
    title: titles[regime],
    summary,
    nearest_long: nL,
    nearest_short: nS,
    biggest_long: bigL,
    biggest_short: bigS,
    pull_ratio: pullRatio,
    fuel_down_usd: fuelDown,
    fuel_up_usd: fuelUp,
    swept_today: { long_usd: sweptLong, short_usd: sweptShort },
    exhausted,
    vote,
    play: { long: play('long'), short: play('short') },
    plan_bands: { long: toPlanBands(longRows), short: toPlanBands(shortRows) },
    mmr_pct: map.model?.mmr_pct ?? 0.5,
  }
}

module.exports = { analyzeLiqDistance }
