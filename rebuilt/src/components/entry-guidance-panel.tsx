'use client';

import type { EntryGuidance, TerminalTimeRange } from '@/lib/terminal-types.ts';
import { biasClass, fmtPx, fmtUsd } from '@/lib/format-cn.ts';

interface Props {
  guidance: EntryGuidance;
  range: TerminalTimeRange;
  accountEquity: number;
  riskPct: number;
  onAccountEquityChange: (v: number) => void;
  onRiskPctChange: (v: number) => void;
}

export function EntryGuidancePanel({
  guidance,
  range,
  accountEquity,
  riskPct,
  onAccountEquityChange,
  onRiskPctChange,
}: Props) {
  const safeEquity = Number.isFinite(accountEquity) && accountEquity > 0 ? accountEquity : 0;
  const safeRiskPct = Number.isFinite(riskPct) && riskPct > 0 ? Math.min(riskPct, 20) : 0;

  const isActionable = guidance.direction !== 'wait' && guidance.entryIdeal != null && guidance.stopLossPct != null && guidance.stopLossPct > 0;
  const maxLossUsd = safeEquity * (safeRiskPct / 100);
  const lev = Math.max(1, guidance.suggestedLeverage);
  const slFrac = (guidance.stopLossPct ?? 0) / 100;

  // Risk-bounded notional vs margin-cap notional
  const riskBasedNotional = isActionable && slFrac > 0 ? maxLossUsd / slFrac : 0;
  const marginCapNotional = safeEquity * (guidance.suggestedMarginPct / 100) * lev;
  const suggestedNotional = isActionable ? Math.min(riskBasedNotional, marginCapNotional || riskBasedNotional) : 0;
  const suggestedMargin = lev > 0 ? suggestedNotional / lev : 0;
  const suggestedQty = isActionable && guidance.entryIdeal ? suggestedNotional / guidance.entryIdeal : 0;
  const estProfit1 = isActionable && guidance.riskReward1 ? (suggestedNotional * slFrac) * guidance.riskReward1 : 0;
  const estProfit2 = isActionable && guidance.riskReward2 ? (suggestedNotional * slFrac) * guidance.riskReward2 : 0;

  return (
    <div className="guidance-layout">
      <article className={'card guidance-hero ' + biasClass(guidance.direction === 'wait' ? 'neutral' : guidance.direction)}>
        <header>
          <span>
            Surf 开仓指导 · {guidance.symbol} · 窗口 {range}
          </span>
          <em>{guidance.signalLabel} · 置信度 {guidance.confidence}%</em>
        </header>
        <div className="guidance-hero-top">
          <div className="card-value guidance-dir">{guidance.directionLabel}</div>
          <div className="pill">
            综合分 {guidance.score > 0 ? '+' + guidance.score : guidance.score} · 建议杠杆 {guidance.suggestedLeverage}x
          </div>
        </div>
        <p>{guidance.summary}</p>
        {guidance.isEquityMode ? (
          <p className="note warn">
            当前为美股 / xStock 模式：仅参考 Surf 现货价格与涨跌幅，永续资金费率与多空比不适用，杠杆锁定 1x。
          </p>
        ) : null}
      </article>

      <div className="grid-4">
        <article className="card">
          <header>建议入场区间</header>
          <div className="card-value">
            {guidance.entryLow != null && guidance.entryHigh != null
              ? fmtPx(guidance.entryLow) + ' ~ ' + fmtPx(guidance.entryHigh)
              : '观望'}
          </div>
          <p>参考入场：{fmtPx(guidance.entryIdeal)} · 当前标记价：{fmtPx(guidance.markPrice)}</p>
        </article>
        <article className="card bias-short">
          <header>建议止损价</header>
          <div className="card-value">{fmtPx(guidance.stopLoss)}</div>
          <p>止损幅度：{guidance.stopLossPct == null ? '—' : guidance.stopLossPct.toFixed(2) + '%'}</p>
        </article>
        <article className="card bias-long">
          <header>第一止盈 (TP1)</header>
          <div className="card-value">{fmtPx(guidance.takeProfit1)}</div>
          <p>盈亏比：{guidance.riskReward1 == null ? '—' : '1 : ' + guidance.riskReward1.toFixed(2)}</p>
        </article>
        <article className="card bias-long">
          <header>第二止盈 (TP2)</header>
          <div className="card-value">{fmtPx(guidance.takeProfit2)}</div>
          <p>盈亏比：{guidance.riskReward2 == null ? '—' : '1 : ' + guidance.riskReward2.toFixed(2)}</p>
        </article>
      </div>

      <article className="card guidance-sizing">
        <header>
          <span>仓位与风控测算（与「订单计划」实时同步）</span>
          <em>建议保证金 ≤ {guidance.suggestedMarginPct}% · 单笔风险 ≤ {guidance.maxRiskPct}%</em>
        </header>
        <div className="sizing-inputs">
          <label>
            账户权益 (USD)
            <input
              type="number"
              min={100}
              step={500}
              value={accountEquity}
              onChange={(e) => onAccountEquityChange(Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <label>
            单笔最大风险 (%)
            <input
              type="number"
              min={0.1}
              max={10}
              step={0.1}
              value={riskPct}
              onChange={(e) => onRiskPctChange(Math.min(20, Math.max(0, Number(e.target.value) || 0)))}
            />
          </label>
        </div>
        {isActionable ? (
          <div className="grid-4 sizing-results">
            <div className="stat">
              <span>建议开仓名义价值</span>
              <strong>{fmtUsd(suggestedNotional)}</strong>
            </div>
            <div className="stat">
              <span>建议保证金 ({lev}x)</span>
              <strong>{fmtUsd(suggestedMargin)}</strong>
            </div>
            <div className="stat">
              <span>建议合约数量</span>
              <strong>
                {suggestedQty >= 1 ? suggestedQty.toFixed(3) : suggestedQty.toFixed(5)} {guidance.symbol}
              </strong>
            </div>
            <div className="stat">
              <span>最大止损 / TP1 / TP2</span>
              <strong>
                -{fmtUsd(suggestedNotional * slFrac)} / +{fmtUsd(estProfit1)} / +{fmtUsd(estProfit2)}
              </strong>
            </div>
          </div>
        ) : (
          <p className="hint">当前为观望信号，建议空仓等待（保证金 0%），待 Surf 多维度共振后再开仓。</p>
        )}
      </article>

      <h3>Surf 实时数据依据</h3>
      <div className="grid-2">
        {guidance.factors.map((f) => (
          <article key={f.label} className={'card ' + biasClass(f.bias)}>
            <header>
              <span>{f.label}</span>
              <em>{f.bias === 'long' ? '偏多' : f.bias === 'short' ? '偏空' : '中性'}</em>
            </header>
            <div className="card-value">{f.value}</div>
            <p>{f.detail}</p>
          </article>
        ))}
      </div>

      <p className="note warn">{guidance.disclaimer}</p>
    </div>
  );
}
