import 'server-only';
import type {
  AssetKind,
  EntryGuidance,
  EntryGuidanceFactor,
  LayerRow,
  LiqBandsModel,
  ProfilePlan,
} from '../terminal-types.ts';

function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n));
}

function fmtUsd(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  return '$' + v.toFixed(0);
}

export function buildLayers(input: {
  price: number | null;
  change24hPct: number | null;
  fundingRate: number | null;
  lsr: number | null;
  oiUsd: number | null;
  fearGreed: number | null;
  longLiq24h: number | null;
  shortLiq24h: number | null;
  nearestLongDistPct: number | null;
  nearestShortDistPct: number | null;
}): LayerRow[] {
  const layers: LayerRow[] = [];
  const ch = input.change24hPct;
  layers.push({
    key: 'trend',
    label: '趋势层',
    value: ch == null ? '—' : (ch >= 0 ? '+' : '') + ch.toFixed(2) + '% / 24h',
    bias: ch == null ? 'neutral' : ch > 1 ? 'long' : ch < -1 ? 'short' : 'neutral',
    detail: '近 24h 涨跌（Surf market price）',
    source: 'surf',
  });

  const fr = input.fundingRate;
  layers.push({
    key: 'funding',
    label: '资金费率',
    value: fr == null ? '—' : (fr * 100).toFixed(4) + '%',
    bias: fr == null ? 'neutral' : fr > 0.0003 ? 'short' : fr < -0.0002 ? 'long' : 'neutral',
    detail: '费率偏高偏空（拥挤多头）；取多所可用快照',
    source: 'surf',
  });

  const lsr = input.lsr;
  layers.push({
    key: 'lsr',
    label: '多空比',
    value: lsr == null ? '—' : lsr.toFixed(3),
    bias: lsr == null ? 'neutral' : lsr > 1.2 ? 'short' : lsr < 0.85 ? 'long' : 'neutral',
    detail: '账户/持仓多空比（逆向参考）',
    source: 'surf',
  });

  const longL = input.longLiq24h;
  const shortL = input.shortLiq24h;
  let liqBias: 'long' | 'short' | 'neutral' = 'neutral';
  let liqVal = '—';
  if (longL != null && shortL != null) {
    liqVal = '多 ' + fmtUsd(longL) + ' / 空 ' + fmtUsd(shortL);
    if (shortL > longL * 1.25) liqBias = 'long';
    else if (longL > shortL * 1.25) liqBias = 'short';
  }
  layers.push({
    key: 'liq_flow',
    label: '清算流向',
    value: liqVal,
    bias: liqBias,
    detail: 'Surf 分所/全网真实清算量',
    source: 'surf',
  });

  const nl = input.nearestLongDistPct;
  const ns = input.nearestShortDistPct;
  layers.push({
    key: 'liq_magnet',
    label: '强平磁吸',
    value:
      nl == null && ns == null
        ? '—'
        : '多头带 ' +
          (nl == null ? '—' : nl.toFixed(2) + '%') +
          ' · 空头带 ' +
          (ns == null ? '—' : '+' + ns.toFixed(2) + '%'),
    bias:
      nl != null && ns != null && Math.abs(Math.abs(nl) - Math.abs(ns)) > 0.05
        ? Math.abs(nl) < Math.abs(ns)
          ? 'short'
          : 'long'
        : 'neutral',
    detail: '距最近估算强平带（派生模型）',
    source: 'derived',
  });

  const fg = input.fearGreed;
  layers.push({
    key: 'sentiment',
    label: '情绪层',
    value: fg == null ? '—' : fg.toFixed(0),
    bias: fg == null ? 'neutral' : fg > 70 ? 'short' : fg < 30 ? 'long' : 'neutral',
    detail: 'Fear & Greed（若可用）',
    source: 'surf',
  });

  layers.push({
    key: 'oi',
    label: '持仓量',
    value: input.oiUsd == null ? '—' : fmtUsd(input.oiUsd),
    bias: 'neutral',
    detail: '多所永续 OI 合计（可用快照）',
    source: 'surf',
  });

  return layers;
}

export function buildEntryGuidance(input: {
  symbol: string;
  kind: AssetKind;
  price: number | null;
  change24hPct: number | null;
  fundingRate: number | null;
  lsr: number | null;
  oiUsd: number | null;
  fearGreed: number | null;
  layers: LayerRow[];
  bands: LiqBandsModel;
}): EntryGuidance {
  const { symbol, kind, price, change24hPct, bands, layers } = input;
  const isEquityMode = kind === 'stock' || kind === 'xstock';
  const disclaimer = isEquityMode
    ? '美股 / xStock 仅基于 Surf 现货与涨跌数据生成参考，不含永续资金费率与多空比；非投资建议。'
    : '基于 Surf 实时行情、资金费率、多空比、清算流向与估算强平带的量化参考，非投资建议。请严格执行止损。';

  const factors: EntryGuidanceFactor[] = layers.map((l) => ({
    label: l.label,
    value: l.value,
    bias: l.bias,
    detail: l.detail,
  }));

  // Weighted composite score from live layers
  const weights: Record<string, number> = {
    trend: isEquityMode ? 32 : 18,
    funding: 18,
    lsr: 18,
    liq_flow: 20,
    liq_magnet: 14,
    sentiment: 12,
    oi: 0,
  };

  let rawScore = 0;
  let activeWeight = 0;
  for (const l of layers) {
    const w = weights[l.key] ?? 10;
    if (w <= 0) continue;
    if (l.value !== '—') activeWeight += w;
    if (l.bias === 'long') rawScore += w;
    else if (l.bias === 'short') rawScore -= w;
  }

  // Add subtle magnet bias from 15-tier upper vs lower wall fuel when perp data exists
  if (!isEquityMode && bands.upper15.length && bands.lower15.length) {
    const upperSum = bands.upper15.reduce((s, r) => s + r.amountUsd, 0);
    const lowerSum = bands.lower15.reduce((s, r) => s + r.amountUsd, 0);
    if (upperSum > lowerSum * 1.15) {
      rawScore += 8;
      factors.push({
        label: '15档强平墙对比',
        value: '上方 ' + fmtUsd(upperSum) + ' > 下方 ' + fmtUsd(lowerSum),
        bias: 'long',
        detail: '上方空头强平燃料更厚，存在向上扫流动性动能（估算）',
      });
    } else if (lowerSum > upperSum * 1.15) {
      rawScore -= 8;
      factors.push({
        label: '15档强平墙对比',
        value: '下方 ' + fmtUsd(lowerSum) + ' > 上方 ' + fmtUsd(upperSum),
        bias: 'short',
        detail: '下方多头强平燃料更厚，存在向下扫流动性风险（估算）',
      });
    }
  }

  const score = clamp(Math.round(rawScore), -100, 100);
  const absScore = Math.abs(score);
  const threshold = isEquityMode ? 20 : 18;
  const hasPrice = price != null && price > 0;

  const direction: 'long' | 'short' | 'wait' =
    !hasPrice || absScore < threshold ? 'wait' : score > 0 ? 'long' : 'short';

  const signalStrength: 'strong' | 'moderate' | 'weak' =
    direction === 'wait' ? 'weak' : absScore >= 42 ? 'strong' : 'moderate';

  const directionLabel =
    direction === 'long' ? '建议做多 (LONG)' : direction === 'short' ? '建议做空 (SHORT)' : '建议观望 (WAIT)';
  const signalLabel =
    signalStrength === 'strong' ? '强共振信号' : signalStrength === 'moderate' ? '中等共振信号' : '信号不足 / 观望';

  const confidence =
    !hasPrice || activeWeight === 0
      ? 0
      : clamp(Math.round((absScore / Math.max(40, activeWeight)) * 100), 15, 92);

  // Volatility-aware stop-loss distance (1.2% to 3.5% for perp, 2% to 5% for equity)
  const volProxy = Math.abs(change24hPct ?? 2.2);
  const baseSlPct = isEquityMode
    ? clamp(volProxy * 0.65, 2.0, 5.0) / 100
    : clamp(volProxy * 0.45 + 1.0, 1.2, 3.5) / 100;

  let entryLow: number | null = null;
  let entryHigh: number | null = null;
  let entryIdeal: number | null = null;
  let stopLoss: number | null = null;
  let stopLossPct: number | null = null;
  let takeProfit1: number | null = null;
  let takeProfit2: number | null = null;
  let riskReward1: number | null = null;
  let riskReward2: number | null = null;

  if (hasPrice && direction !== 'wait') {
    if (direction === 'long') {
      entryLow = price * (1 - 0.004);
      entryHigh = price * (1 + 0.0015);
      entryIdeal = price * (1 - 0.0015);
      // Place SL just beyond baseSlPct or nearest long wall if sensibly close
      const nearestLongPx = bands.nearestLong?.price;
      const wallSl =
        !isEquityMode && nearestLongPx != null && nearestLongPx < entryIdeal
          ? nearestLongPx * 0.996
          : null;
      const rawSl = entryIdeal * (1 - baseSlPct);
      stopLoss =
        wallSl != null &&
        Math.abs((entryIdeal - wallSl) / entryIdeal) >= 0.01 &&
        Math.abs((entryIdeal - wallSl) / entryIdeal) <= 0.045
          ? wallSl
          : rawSl;

      const risk = Math.max(entryIdeal - stopLoss, entryIdeal * 0.008);
      stopLossPct = (risk / entryIdeal) * 100;

      const wallTp =
        !isEquityMode && bands.nearestShort?.price && bands.nearestShort.price > entryIdeal + risk * 1.4
          ? bands.nearestShort.price * 0.997
          : null;
      takeProfit1 = wallTp ?? entryIdeal + risk * 1.85;
      takeProfit2 = Math.max(takeProfit1 + risk * 1.15, entryIdeal + risk * 3.1);
      riskReward1 = Number(((takeProfit1 - entryIdeal) / risk).toFixed(2));
      riskReward2 = Number(((takeProfit2 - entryIdeal) / risk).toFixed(2));
    } else {
      entryLow = price * (1 - 0.0015);
      entryHigh = price * (1 + 0.004);
      entryIdeal = price * (1 + 0.0015);
      const nearestShortPx = bands.nearestShort?.price;
      const wallSl =
        !isEquityMode && nearestShortPx != null && nearestShortPx > entryIdeal
          ? nearestShortPx * 1.004
          : null;
      const rawSl = entryIdeal * (1 + baseSlPct);
      stopLoss =
        wallSl != null &&
        Math.abs((wallSl - entryIdeal) / entryIdeal) >= 0.01 &&
        Math.abs((wallSl - entryIdeal) / entryIdeal) <= 0.045
          ? wallSl
          : rawSl;

      const risk = Math.max(stopLoss - entryIdeal, entryIdeal * 0.008);
      stopLossPct = (risk / entryIdeal) * 100;

      const wallTp =
        !isEquityMode && bands.nearestLong?.price && bands.nearestLong.price < entryIdeal - risk * 1.4
          ? bands.nearestLong.price * 1.003
          : null;
      takeProfit1 = wallTp ?? entryIdeal - risk * 1.85;
      takeProfit2 = Math.max(0.000001, Math.min(takeProfit1 - risk * 1.15, entryIdeal - risk * 3.1));
      riskReward1 = Number(((entryIdeal - takeProfit1) / risk).toFixed(2));
      riskReward2 = Number(((entryIdeal - takeProfit2) / risk).toFixed(2));
    }
  }

  // Position & leverage sizing calibrated to volatility and signal strength
  const highVol = volProxy >= 5;
  const suggestedLeverage =
    direction === 'wait'
      ? 1
      : isEquityMode
        ? 1
        : signalStrength === 'strong'
          ? highVol
            ? 3
            : 5
          : highVol
            ? 2
            : 3;

  const suggestedMarginPct =
    direction === 'wait' ? 0 : signalStrength === 'strong' ? 15 : 8;
  const maxRiskPct = direction === 'wait' ? 0 : signalStrength === 'strong' ? 1.5 : 1.0;

  const aligned = factors.filter((f) => f.bias === direction).map((f) => f.label);
  const summary = !hasPrice
    ? '当前标的价格不可用，暂无法生成开仓价格区间。'
    : direction === 'wait'
      ? 'Surf 多维度指标尚未形成单边共振（综合分 ' + score + '），建议观望等待流动性方向明确。'
      : (direction === 'long' ? '多头共振占优' : '空头共振占优') +
        '（综合分 ' +
        (score > 0 ? '+' + score : score) +
        '）：' +
        (aligned.length ? aligned.join('、') + ' 同向支持；' : '') +
        '建议 ' +
        suggestedLeverage +
        'x 杠杆、保证金不超过 ' +
        suggestedMarginPct +
        '%，单笔止损控制在 ' +
        maxRiskPct +
        '% 以内。';

  return {
    symbol,
    kind,
    direction,
    directionLabel,
    signalStrength,
    signalLabel,
    score,
    confidence,
    markPrice: price,
    entryLow,
    entryHigh,
    entryIdeal,
    stopLoss,
    stopLossPct,
    takeProfit1,
    takeProfit2,
    riskReward1,
    riskReward2,
    suggestedLeverage,
    suggestedMarginPct,
    maxRiskPct,
    summary,
    factors,
    disclaimer,
    isEquityMode,
  };
}

export function buildProfiles(input: { price: number | null; layers: LayerRow[]; kind?: AssetKind }): ProfilePlan[] {
  const price = input.price;
  let score = 0;
  const reasons: string[] = [];
  for (const layer of input.layers) {
    if (layer.bias === 'long') {
      score += 12;
      reasons.push(layer.label + '偏多');
    } else if (layer.bias === 'short') {
      score -= 12;
      reasons.push(layer.label + '偏空');
    }
  }
  score = clamp(score, -100, 100);
  const direction: 'long' | 'short' | 'wait' =
    score >= 18 ? 'long' : score <= -18 ? 'short' : 'wait';
  const confidence = clamp(Math.abs(score), 0, 100);

  const defs = [
    { key: 'conservative', name: '保守型', icon: 'shield' as const, desc: '强共振才动手，低杠杆', threshold: 35, leverage: '3x', slPct: 0.012, tp1: 0.018, tp2: 0.03, sizePct: 5 },
    { key: 'balanced', name: '稳健型', icon: 'target' as const, desc: '趋势+情绪确认，中杠杆', threshold: 18, leverage: '5x', slPct: 0.022, tp1: 0.044, tp2: 0.07, sizePct: 15 },
    { key: 'aggressive', name: '激进型', icon: 'flame' as const, desc: '费率/多空逆向博弈', threshold: 8, leverage: '10x', slPct: 0.035, tp1: 0.075, tp2: 0.12, sizePct: 25 },
  ];

  const equity = input.kind === 'stock' || input.kind === 'xstock';
  return defs.map((def) => {
    const d = equity ? { ...def, leverage: '1x' } : def;
    const passes = direction !== 'wait' && Math.abs(score) >= d.threshold && price != null && price > 0;
    const action = !passes ? 'wait' : direction === 'long' ? 'open_long' : 'open_short';
    const entry = passes && price != null ? price : null;
    const stopLoss = entry == null ? null : direction === 'long' ? entry * (1 - d.slPct) : entry * (1 + d.slPct);
    const takeProfit1 = entry == null ? null : direction === 'long' ? entry * (1 + d.tp1) : entry * (1 - d.tp1);
    const takeProfit2 = entry == null ? null : direction === 'long' ? entry * (1 + d.tp2) : entry * (1 - d.tp2);
    return {
      key: d.key,
      name: d.name,
      icon: d.icon,
      desc: d.desc,
      threshold: d.threshold,
      leverage: d.leverage,
      score,
      direction: passes ? direction : 'wait',
      action,
      passes,
      confidence,
      entry,
      stopLoss,
      takeProfit1,
      takeProfit2,
      sizePct: d.sizePct,
      reasons: passes ? reasons.slice(0, 6) : ['信号未达阈值，观望'],
    };
  });
}

export function buildPlaybook(layers: LayerRow[]) {
  let longVotes = 0;
  let shortVotes = 0;
  const reasons: string[] = [];
  for (const l of layers) {
    if (l.bias === 'long') {
      longVotes += 1;
      reasons.push(l.label + '→多');
    } else if (l.bias === 'short') {
      shortVotes += 1;
      reasons.push(l.label + '→空');
    }
  }
  if (longVotes === shortVotes) {
    return { side: 'neutral' as const, confidence: 20, summary: '多空力量接近，主力方向不清晰，宜观望。', reasons };
  }
  const side = longVotes > shortVotes ? ('long' as const) : ('short' as const);
  const confidence = clamp(Math.abs(longVotes - shortVotes) * 18, 25, 95);
  return {
    side,
    confidence,
    summary:
      side === 'long'
        ? '共振偏多：资金/清算/情绪层更支持向上寻找流动性。'
        : '共振偏空：拥挤多头或上方强平带更可能吸引价格。',
    reasons,
  };
}
