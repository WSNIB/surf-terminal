import 'server-only';
import type { LayerRow, ProfilePlan } from '../terminal-types.ts';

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
        : '多头带 ' + (nl == null ? '—' : nl.toFixed(2) + '%') + ' · 空头带 ' + (ns == null ? '—' : '+' + ns.toFixed(2) + '%'),
    bias:
      nl != null && ns != null ? (Math.abs(nl) < Math.abs(ns) ? 'short' : 'long') : 'neutral',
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

export function buildProfiles(input: { price: number | null; layers: LayerRow[] }): ProfilePlan[] {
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

  return defs.map((d) => {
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
