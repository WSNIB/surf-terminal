// Shared strategy builder: turns a directional bias + volatility into a
// concrete, profitable-by-design trade plan (scale-in zone, TP ladder,
// volatility-adaptive stop, R:R, $ P&L, position sizing, confidence & EV).
//
// Used by BOTH the crypto and xStock signal engines so the two surfaces share
// identical, battle-tested money-management logic.

// Map an absolute |score| (0–100) and how many independent signals agree into
// a 0–100 confidence number. Confluence matters more than raw score: 5 signals
// pointing the same way at score 30 is more trustworthy than 1 signal at 60.
function computeConfidence({ score, alignedCount, totalSignals }) {
  const s = Math.min(100, Math.abs(score))
  const scorePart = s * 0.6 // up to 60 from magnitude
  const agreement = totalSignals > 0 ? alignedCount / totalSignals : 0
  const aggPart = agreement * 40 // up to 40 from breadth of agreement
  return Math.round(Math.max(0, Math.min(100, scorePart + aggPart)))
}

// Confidence → rough historical-style win-rate band. Deliberately conservative:
// even a strong confluence signal in crypto rarely exceeds ~62% hit rate.
function confidenceToWinRate(confidence) {
  // 0→42%, 100→64%
  return 0.42 + (confidence / 100) * 0.22
}

// Expected value per $1 risked, given a win-rate and reward:risk ratio.
// EV = winRate * R - (1-winRate) * 1   (loss is 1R by definition)
function expectedValueR(winRate, rr) {
  if (rr == null) return null
  return winRate * rr - (1 - winRate)
}

// Build the full trade plan.
//   px        - reference (mark) price
//   biasDir   - 'long' | 'short'
//   profile   - { leverage, slPct, tpPct, atrSlMult, atrTpMult, sizePct }
//   atrVal    - ATR in price units (null → fall back to fixed % stops)
//   keyLevels - object of named reference levels for the UI
//   confidence/winRate - for sizing + EV
function buildPricePlan({ px, biasDir, profile, atrVal, keyLevels = {}, confidence = 50, accountUsd = 1000, liqLongBands = [], liqShortBands = [], mmrPct = 0.5, derivatives = true, liqPlay = null }) {
  // derivatives=false（美股正股 / xStock 现货）：没有永续强平机制，
  // 因此跳过清算带校准、不输出强平价，避免把合约参数套到现货上。
  if (!px || px <= 0) return null
  const s = biasDir === 'long' ? 1 : -1
  const lev = parseFloat(profile.leverage) || 1

  // --- Stop distance: ATR-adaptive when we have volatility, else fixed % ---
  const atrPct = atrVal && px ? atrVal / px : null
  const useAtr = atrPct != null && atrPct > 0.0005 // ignore degenerate ATR
  const slDistPct = useAtr
    ? Math.max(profile.slPct * 0.6, Math.min(profile.slPct * 2.2, atrPct * (profile.atrSlMult || 1.5)))
    : profile.slPct

  // TP rungs scale off the SAME volatility unit so R:R stays controlled.
  // Three rungs at ~1R / 2R / 3.2R against the stop.
  const rMultiples = [1.0, 2.0, 3.2]
  const tpDistPcts = rMultiples.map((r) => slDistPct * r)

  const entry = px
  // Three-tier scale-in: aggressive near mark, then deeper limit fills.
  const entryZone = [
    { label: '激进入场', price: px * (1 - s * 0.0015), off_pct: 0.0015, weight: 0.5 },
    { label: '中位入场', price: px * (1 - s * slDistPct * 0.35), off_pct: slDistPct * 0.35, weight: 0.3 },
    { label: '保守入场', price: px * (1 - s * slDistPct * 0.7), off_pct: slDistPct * 0.7, weight: 0.2 },
  ]

  let sl = px * (1 - s * slDistPct)
  const tpPrices = tpDistPcts.map((d) => px * (1 + s * d))

  // ---- 清算点校准：用交易所爆仓密集价位修正止损与目标 ----
  // 同向清算带 = 危险区（价格常被插针扫过去）；反向清算带 = 磁吸目标（轧空/杀多）。
  let slSource = useAtr ? 'atr' : 'fixed'
  let dangerBand = null
  let slShifted = false
  let targetBand = null
  let liqPrice = null
  let conflict = null
  let suggestedLev = null
  const mmr = (mmrPct ?? 0.5) / 100

  if (derivatives) {
    const norm = (b) => (b && b.low > 0 && b.high > 0 ? { low: Math.min(b.low, b.high), high: Math.max(b.low, b.high), usd: b.usd ?? 0, count: b.count ?? 0 } : null)
    const myBands = (biasDir === 'long' ? liqLongBands : liqShortBands).map(norm).filter(Boolean)
    const oppBands = (biasDir === 'long' ? liqShortBands : liqLongBands).map(norm).filter(Boolean)
    const nearest = (arr, dir) => {
      const c = dir === 'down' ? arr.filter((b) => b.high <= px) : arr.filter((b) => b.low >= px)
      return c.sort((a, b) => (dir === 'down' ? b.high - a.high : a.low - b.low))[0] ?? null
    }

    // 止损落在同向清算带内（或紧贴其上方，易被插针扫掉）→ 下移到带外
    const danger = s > 0 ? nearest(myBands, 'down') : nearest(myBands, 'up')
    if (danger) {
      const inside = s > 0
        ? sl >= danger.low * 0.998 && sl <= danger.high * 1.0015
        : sl <= danger.high * 1.002 && sl >= danger.low * 0.9985
      const wide = s > 0 ? danger.low * (1 - 0.002) : danger.high * (1 + 0.002)
      const newDist = Math.abs(wide - px) / px
      if (inside && newDist <= slDistPct * 1.8) {
        sl = wide
        slShifted = true
        slSource = 'liq_band'
        dangerBand = danger
      } else if (inside) {
        dangerBand = danger // 记下冲突但不强行放宽止损
      }
    }

    // 首个止盈对齐反向清算带（磁吸位），仅在 0.8R–3R 范围内生效
    const target = s > 0 ? nearest(oppBands, 'up') : nearest(oppBands, 'down')
    if (target) {
      const edge = s > 0 ? target.low * (1 - 0.001) : target.high * (1 + 0.001)
      const dist = Math.abs(edge - px) / px
      const r = slDistPct > 0 ? dist / slDistPct : 0
      // 把最近的反向清算带对齐到最接近的一档止盈（0.8R–3.4R 内），保持 TP 阶梯有序
      if (r >= 0.8 && r <= 3.4) {
        const idx = r <= 1.6 ? 0 : r <= 2.6 ? 1 : 2
        const prevOk = idx === 0 || Math.abs(tpPrices[idx - 1] - px) / px < dist - 0.0005
        const nextOk = idx === tpPrices.length - 1 || Math.abs(tpPrices[idx + 1] - px) / px > dist + 0.0005
        if (prevOk && nextOk) {
          tpPrices[idx] = edge
          targetBand = target
        }
      }
    }

    // 你的强平价是否正好落在同向清算带里（会被同一根插针同时扫掉）→ 降杠杆建议
    const levNow = parseFloat(profile.leverage) || 1
    liqPrice = px * (1 - s / levNow + s * mmr)
    conflict = myBands.find((b) => liqPrice >= b.low * 0.998 && liqPrice <= b.high * 1.002) ?? null
    if (conflict) {
      const floorEdge = s > 0 ? conflict.low * 0.997 : conflict.high * 1.003
      const denom = s > 0 ? 1 + mmr - floorEdge / px : floorEdge / px - 1 + mmr
      if (denom > 0.001) suggestedLev = Math.max(1, Math.min(levNow, Math.floor(0.95 / denom)))
    }

    // 清算距离研判：强平价必须落在「最近同向清算带」远边之外 —— 插针通常会刺穿整块带
    const rb = liqPlay?.risk_band
    if (rb && Math.abs(rb.far_pct) <= 15) {
      const farEdge = s > 0 ? rb.low * 0.997 : rb.high * 1.003
      const inside = s > 0 ? liqPrice >= farEdge : liqPrice <= farEdge
      if (inside) {
        const denom = s > 0 ? 1 + mmr - farEdge / px : farEdge / px - 1 + mmr
        if (denom > 0.001) {
          const cap = Math.max(1, Math.min(levNow, Math.floor(0.95 / denom)))
          suggestedLev = suggestedLev == null ? cap : Math.min(suggestedLev, cap)
          if (!conflict) conflict = { low: rb.low, high: rb.high }
        }
      }
    }
  }

  const slDistFinal = Math.abs(sl - px) / px
  const tpDistFinal = tpPrices.map((p) => Math.abs(p - px) / px)
  const rrRatio = slDistFinal > 0 ? tpDistFinal[1] / slDistFinal : null // R:R vs TP2

  // --- Position sizing by risk budget ---
  // Risk per trade scales with confidence × profile appetite, capped.
  const riskPctOfAccount = Math.min(profile.sizePct / 100, (profile.sizePct / 100) * (0.5 + confidence / 200))
  const riskUsd = accountUsd * riskPctOfAccount
  // notional so that a stop-out loses ~riskUsd
  const positionUsd = slDistFinal > 0 ? riskUsd / slDistFinal : accountUsd * lev
  const marginUsd = positionUsd / lev
  const pnlAt = (tgt) => positionUsd * Math.abs(tgt - px) / px * (s > 0 ? Math.sign(tgt - px) : Math.sign(px - tgt))
  // Simplified directional P&L (positive when trade goes our way):
  const pnlDir = (tgt) => positionUsd * ((tgt - px) / px) * s

  const tpLabels = ['TP1', 'TP2', 'TP3']
  const tpWeights = [0.4, 0.35, 0.25] // partial-exit plan
  const tpLevels = tpPrices.map((p, i) => ({
    label: tpLabels[i],
    price: p,
    pct: tpDistFinal[i],
    r_multiple: rMultiples[i],
    exit_weight: tpWeights[i],
    gain_usd: Math.abs(pnlDir(p)),
  }))

  return {
    bias: biasDir,
    stop_mode: useAtr ? 'atr' : 'fixed',
    atr_pct: atrPct,
    entry_zone: entryZone,
    tp_levels: tpLevels,
    sl: { price: sl, pct: slDistFinal, loss_usd: Math.abs(pnlDir(sl)) },
    rr_ratio: rrRatio,
    liq_context: derivatives ? {
      mmr_pct: mmrPct ?? 0.5,
      sl_source: slSource,
      sl_band: dangerBand ? { low: dangerBand.low, high: dangerBand.high, usd: dangerBand.usd } : null,
      sl_shifted: slShifted,
      tp_band: targetBand ? { low: targetBand.low, high: targetBand.high, usd: targetBand.usd } : null,
      liq_price_at_lev: liqPrice,
      liq_conflict: conflict ? { low: conflict.low, high: conflict.high } : null,
      suggested_lev: suggestedLev,
      play: liqPlay
        ? {
            verdict: liqPlay.verdict,
            verdict_label: liqPlay.verdict_label,
            text: liqPlay.text,
            entry_hint: liqPlay.entry_hint,
            space_rr: liqPlay.space_rr,
          }
        : null,
    } : null,
    key_levels: { mark: px, ...keyLevels },
    sizing: {
      account_usd: accountUsd,
      risk_pct: riskPctOfAccount,
      risk_usd: riskUsd,
      position_usd: positionUsd,
      margin_usd: marginUsd,
      leverage: lev,
    },
    // legacy single-target fields kept for any old UI bindings
    notional_example_usd: accountUsd,
    position_size_usd: positionUsd,
  }
}

module.exports = { computeConfidence, confidenceToWinRate, expectedValueR, buildPricePlan }
