'use client';

import { useEffect, useRef, useState } from 'react';
import type { ApiResponse } from '@/lib/api-types.ts';
import type { EntryGuidance, TerminalTimeRange } from '@/lib/terminal-types.ts';
import {
  SURF_AI_MODE_LABELS,
  SURF_AI_MODES,
  SURF_AI_REQUEST_TAG,
  type SurfAiJudgment,
  type SurfAiMode,
  type SurfAiMarketContext,
} from '@/lib/surf-ai-types.ts';
import { biasClass, fmtPx, fmtUsd } from '@/lib/format-cn.ts';

interface Props {
  guidance: EntryGuidance;
  range: TerminalTimeRange;
  accountEquity: number;
  riskPct: number;
  onAccountEquityChange: (v: number) => void;
  onRiskPctChange: (v: number) => void;
  marketContext?: SurfAiMarketContext;
}

function formatShanghai(ts: number): string {
  try {
    return (
      new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(ts)) + ' (Asia/Shanghai)'
    );
  } catch {
    return new Date(ts).toISOString();
  }
}

function directionClass(hint: SurfAiJudgment['directionHint']): string {
  if (hint === 'long') return biasClass('long');
  if (hint === 'short') return biasClass('short');
  return biasClass('neutral');
}

function directionLabel(hint: SurfAiJudgment['directionHint']): string {
  if (hint === 'long') return '偏多 / 做多';
  if (hint === 'short') return '偏空 / 做空';
  if (hint === 'wait') return '观望';
  return '方向待解读';
}

export function EntryGuidancePanel({
  guidance,
  range,
  accountEquity,
  riskPct,
  onAccountEquityChange,
  onRiskPctChange,
  marketContext,
}: Props) {
  const safeEquity = Number.isFinite(accountEquity) && accountEquity > 0 ? accountEquity : 0;
  const safeRiskPct = Number.isFinite(riskPct) && riskPct > 0 ? Math.min(riskPct, 20) : 0;

  const isActionable =
    guidance.direction !== 'wait' &&
    guidance.entryIdeal != null &&
    guidance.stopLossPct != null &&
    guidance.stopLossPct > 0;
  const maxLossUsd = safeEquity * (safeRiskPct / 100);
  const lev = Math.max(1, guidance.suggestedLeverage);
  const slFrac = (guidance.stopLossPct ?? 0) / 100;

  const riskBasedNotional = isActionable && slFrac > 0 ? maxLossUsd / slFrac : 0;
  const marginCapNotional = safeEquity * (guidance.suggestedMarginPct / 100) * lev;
  const suggestedNotional = isActionable ? Math.min(riskBasedNotional, marginCapNotional || riskBasedNotional) : 0;
  const suggestedMargin = lev > 0 ? suggestedNotional / lev : 0;
  const suggestedQty = isActionable && guidance.entryIdeal ? suggestedNotional / guidance.entryIdeal : 0;
  const estProfit1 = isActionable && guidance.riskReward1 ? suggestedNotional * slFrac * guidance.riskReward1 : 0;
  const estProfit2 = isActionable && guidance.riskReward2 ? suggestedNotional * slFrac * guidance.riskReward2 : 0;

  const [aiMode, setAiMode] = useState<SurfAiMode>('instant');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiElapsedMs, setAiElapsedMs] = useState(0);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<SurfAiJudgment | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!aiLoading) {
      setAiElapsedMs(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => setAiElapsedMs(Date.now() - started), 250);
    return () => window.clearInterval(id);
  }, [aiLoading]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const contextKey = `${guidance.symbol}|${guidance.kind}|${range}`;
  const resultKey = aiResult ? `${aiResult.symbol}|${aiResult.kind}|${aiResult.range}` : null;
  const isStaleResult = Boolean(aiResult && resultKey !== contextKey);

  async function callSurfAi() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setAiLoading(true);
    setAiError(null);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const context: SurfAiMarketContext = {
      markPrice: marketContext?.markPrice ?? guidance.markPrice,
      change24hPct: marketContext?.change24hPct ?? null,
      fundingRate: marketContext?.fundingRate ?? null,
      lsr: marketContext?.lsr ?? null,
      oiUsd: marketContext?.oiUsd ?? null,
      fearGreed: marketContext?.fearGreed ?? null,
      localDirection: guidance.directionLabel,
      localSummary: guidance.summary,
    };

    try {
      const res = await fetch('/api/surf-ai', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-surf-request': SURF_AI_REQUEST_TAG,
        },
        body: JSON.stringify({
          symbol: guidance.symbol,
          kind: guidance.kind,
          range,
          mode: aiMode,
          context,
        }),
        signal: controller.signal,
      });
      const body = (await res.json()) as ApiResponse<SurfAiJudgment>;
      if (!body.ok) {
        setAiError(
          [body.error.title, body.error.message, body.error.hint].filter(Boolean).join(' — '),
        );
        return;
      }
      setAiResult(body.data);
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') return;
      setAiError('无法完成 Surf AI 研判请求，请检查网络后重试。');
    } finally {
      inFlightRef.current = false;
      setAiLoading(false);
    }
  }

  return (
    <div className="guidance-layout">
      <article className={'card guidance-hero ' + biasClass(guidance.direction === 'wait' ? 'neutral' : guidance.direction)}>
        <header>
          <span>
            本地规则参考（15s 刷新）· {guidance.symbol} · 窗口 {range}
          </span>
          <em>
            {guidance.signalLabel} · 置信度 {guidance.confidence}%
          </em>
        </header>
        <div className="guidance-hero-top">
          <div className="card-value guidance-dir">{guidance.directionLabel}</div>
          <div className="pill">
            综合分 {guidance.score > 0 ? '+' + guidance.score : guidance.score} · 建议杠杆 {guidance.suggestedLeverage}x
          </div>
        </div>
        <p>{guidance.summary}</p>
        <p className="note">
          上方为本地固定规则加权打分，随终端 15 秒自动刷新；下方 Surf AI 仅在你手动点击时调用。
        </p>
        {guidance.isEquityMode ? (
          <p className="note warn">
            当前为美股 / xStock 模式：仅参考 Surf 现货价格与涨跌幅，永续资金费率与多空比不适用，杠杆锁定 1x。
          </p>
        ) : null}
      </article>

      <article className="card surf-ai-panel">
        <header>
          <span>Surf AI 亲自研判（手动触发）</span>
          <em>Research 2.0 · /v1/responses</em>
        </header>
        <p className="note">
          仅在你手动点击时调用，不随 15 秒自动刷新运行（避免消耗 Max 额度）。Surf 会用自己的数据与分析思维给出方向和理由。
        </p>

        <div className="surf-ai-controls">
          <div className="surf-ai-modes" role="radiogroup" aria-label="Surf AI 模式">
            {SURF_AI_MODES.map((mode) => (
              <label key={mode} className={'surf-ai-mode' + (aiMode === mode ? ' active' : '')}>
                <input
                  type="radio"
                  name="surf-ai-mode"
                  value={mode}
                  checked={aiMode === mode}
                  disabled={aiLoading}
                  onChange={() => setAiMode(mode)}
                />
                <span>{SURF_AI_MODE_LABELS[mode]}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            className="surf-ai-btn"
            disabled={aiLoading}
            onClick={() => void callSurfAi()}
          >
            {aiLoading
              ? 'Surf AI 正在研判中… ' + (aiElapsedMs / 1000).toFixed(1) + 's'
              : aiResult
                ? '重新调用 Surf AI 研判'
                : '调用 Surf AI 研判'}
          </button>
        </div>

        {aiLoading ? (
          <p className="hint surf-ai-status">正在请求 Surf Research 2.0，请稍候（快捷通常约 10–30 秒）…</p>
        ) : null}

        {aiError ? <p className="note warn surf-ai-error">{aiError}</p> : null}

        {aiResult ? (
          <div className={'surf-ai-result ' + directionClass(aiResult.directionHint)}>
            {isStaleResult ? (
              <p className="note warn">
                旧上下文（{aiResult.symbol} · {aiResult.kind} · {aiResult.range}），当前已切换至{' '}
                {guidance.symbol} · {guidance.kind} · {range}，请重新点击研判。
              </p>
            ) : null}
            <div className="surf-ai-meta">
              <span>
                {aiResult.symbol} · {aiResult.kind} · {aiResult.range}
              </span>
              <span>{directionLabel(aiResult.directionHint)}</span>
              <span>{aiResult.model}</span>
              <span>{formatShanghai(aiResult.generatedAt)}</span>
              {aiResult.usage.totalTokens != null ? <span>tokens {aiResult.usage.totalTokens}</span> : null}
            </div>
            <div className="surf-ai-sections">
              {aiResult.sections.map((section, idx) => (
                <section key={section.heading + '-' + idx} className="surf-ai-section">
                  <h4>{section.heading}</h4>
                  {section.paragraphs.map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                  {section.bullets.length ? (
                    <ul>
                      {section.bullets.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ))}
            </div>
            <p className="note warn">Surf AI 研判仅供参考，不构成投资建议；下单前请自行确认风险。</p>
          </div>
        ) : !aiLoading && !aiError ? (
          <p className="hint">尚未调用。需要做决定时再点上方按钮，让 Surf 亲自给方向和理由。</p>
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
          <p>
            参考入场：{fmtPx(guidance.entryIdeal)} · 当前标记价：{fmtPx(guidance.markPrice)}
          </p>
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
          <em>
            建议保证金 ≤ {guidance.suggestedMarginPct}% · 单笔风险 ≤ {guidance.maxRiskPct}%
          </em>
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

      <h3>本地规则 · Surf 实时数据依据</h3>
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

