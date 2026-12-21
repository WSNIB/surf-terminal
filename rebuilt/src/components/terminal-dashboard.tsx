'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApiResponse, AuthBillingHint } from '@/lib/api-types.ts';
import type { AssetKind, TerminalSnapshot, TerminalTimeRange } from '@/lib/terminal-types.ts';
import { TERMINAL_SYMBOLS, TERMINAL_TIME_RANGES } from '@/lib/terminal-types.ts';
import { biasClass, fmtPct, fmtPx, fmtUsd } from '@/lib/format-cn.ts';
import { ThemeToggle } from '@/components/shell/theme-toggle';
import { EntryGuidancePanel } from '@/components/entry-guidance-panel';
import { LiqBandsImage } from '@/components/liq-bands-image';

type TabKey =
  | 'guidance'
  | 'liq'
  | 'liq-img'
  | 'layers'
  | 'playbook'
  | 'plan'
  | 'venues'
  | 'contract'
  | 'sources';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'guidance', label: '开仓指导' },
  { key: 'liq', label: '清算点·强平带' },
  { key: 'liq-img', label: '强平带图片' },
  { key: 'layers', label: '五层分析' },
  { key: 'playbook', label: '主力套路' },
  { key: 'plan', label: '订单计划' },
  { key: 'venues', label: '多所持仓' },
  { key: 'contract', label: '输出契约' },
  { key: 'sources', label: '数据源' },
];

const STOCK_PRESETS = ['SNDK', 'AAPL', 'NVDA', 'TSLA', 'META'];
const XSTOCK_PRESETS = ['TSLAX', 'NVDX', 'AAPLX'];
const AUTO_REFRESH_MS = 15_000;

const NO_AUTO_RETRY_CODES = new Set([
  'UNAUTHORIZED',
  'QUOTA_EXCEEDED',
  'FREE_QUOTA_EXHAUSTED',
  'PAID_BALANCE_ZERO',
  'RATE_LIMITED',
]);

function detectKind(symbol: string): AssetKind {
  const s = symbol.toUpperCase();
  if (
    XSTOCK_PRESETS.includes(s) ||
    (/X$/.test(s) && s.length > 2 && !(TERMINAL_SYMBOLS as readonly string[]).includes(s))
  ) {
    return 'xstock';
  }
  if ((TERMINAL_SYMBOLS as readonly string[]).includes(s)) return 'perp';
  if (/^[A-Z]{1,5}$/.test(s)) return 'stock';
  return 'perp';
}

function kindLabel(kind: AssetKind): string {
  return kind === 'perp' ? '加密永续' : kind === 'stock' ? '美股' : 'xStock';
}

function authBadgeLabel(hint: AuthBillingHint | null): string {
  if (hint === 'api-key') return 'Max API Key';
  if (hint === 'anonymous') return '匿名额度';
  return '自动模式';
}

function fmtClock(ts: number | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return '—';
  }
}

export function TerminalDashboard() {
  const [symbolInput, setSymbolInput] = useState('BTC');
  const [symbol, setSymbol] = useState('BTC');
  const [kind, setKind] = useState<AssetKind>('perp');
  const [range, setRange] = useState<TerminalTimeRange>('24h');
  const [exchangeFilter, setExchangeFilter] = useState<string>('ALL');
  const [tab, setTab] = useState<TabKey>('guidance');
  const [autoRefresh, setAutoRefresh] = useState(true);

  // Shared risk sizing context synced between 开仓指导 and 订单计划
  const [accountEquityRaw, setAccountEquity] = useState<number>(10000);
  const accountEquity = Number.isFinite(accountEquityRaw) && accountEquityRaw > 0 ? accountEquityRaw : 0;
  const [riskPctRaw, setRiskPct] = useState<number>(1.5);
  const riskPct = Number.isFinite(riskPctRaw) && riskPctRaw > 0 ? Math.min(riskPctRaw, 20) : 0;

  const [data, setData] = useState<TerminalSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cached, setCached] = useState(false);
  const [authHint, setAuthHint] = useState<AuthBillingHint | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [cacheTtlSec, setCacheTtlSec] = useState<number>(60);

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError(null);
      setErrorCode(null);
      try {
        const qs = new URLSearchParams({
          symbol,
          kind,
          range,
          ...(refresh ? { refresh: '1' } : {}),
        });
        const res = await fetch('/api/terminal?' + qs.toString(), {
          headers: { 'x-surf-request': 'terminal-ui' },
        });
        const body = (await res.json()) as ApiResponse<TerminalSnapshot>;
        if (!body.ok) {
          setData(null);
          setError(body.error.message);
          setErrorCode(body.error.code);
          if (NO_AUTO_RETRY_CODES.has(body.error.code)) {
            setAutoRefresh(false);
          }
          return;
        }
        setData(body.data);
        setCached(body.cached);
        setAuthHint(body.authModeHint);
        setFetchedAt(body.fetchedAt);
        setCacheTtlSec(Math.max(1, Math.round(body.cacheTtlMs / 1000)));
      } catch (e) {
        setData(null);
        setError(e instanceof Error ? e.message : '网络错误');
      } finally {
        setLoading(false);
      }
    },
    [symbol, kind, range],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  // Auto-refresh aligned to server cache TTL (15s), skipped when tab hidden
  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load(false);
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [autoRefresh, load]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const up = symbolInput.trim().toUpperCase();
      if (!up || up === symbol) return;
      setSymbol(up);
      setKind(detectKind(up));
      setExchangeFilter('ALL');
    }, 450);
    return () => window.clearTimeout(timer);
  }, [symbolInput, symbol]);

  const onSymbol = (s: string) => {
    setSymbolInput(s.toUpperCase());
  };

  const liq = data?.liquidation;

  // Build available exchange options from current snapshot
  const exchangeOptions = useMemo(() => {
    const names = new Set<string>();
    for (const r of liq?.onchain ?? []) names.add(r.exchange);
    for (const r of liq?.cex ?? []) names.add(r.exchange);
    for (const v of data?.venues ?? []) names.add(v.exchange);
    return Array.from(names);
  }, [liq, data?.venues]);

  const exchangeScopeLabel = useMemo(() => {
    if (exchangeFilter === 'ALL') return '全网汇总';
    if (exchangeFilter === 'ONCHAIN') return '一级链上';
    if (exchangeFilter === 'CEX') return '二级CEX';
    return exchangeFilter;
  }, [exchangeFilter]);

  // Compute proportional scale factor when filtering liquidation bands to a specific exchange or tier
  const exchangeScaleFactor = useMemo(() => {
    if (!liq || exchangeFilter === 'ALL') return 1;
    const allTotal = liq.all?.liquidationUsd ?? 0;
    if (exchangeFilter === 'ONCHAIN') {
      const sum = liq.onchain.reduce((s, r) => s + r.liquidationUsd, 0);
      return allTotal > 0 && sum > 0 ? Math.min(1, sum / allTotal) : 1;
    }
    if (exchangeFilter === 'CEX') {
      const sum = liq.cex.reduce((s, r) => s + r.liquidationUsd, 0);
      return allTotal > 0 && sum > 0 ? Math.min(1, sum / allTotal) : 1;
    }
    const row = [...liq.onchain, ...liq.cex, ...liq.unknown].find(
      (r) => r.exchange.toLowerCase() === exchangeFilter.toLowerCase(),
    );
    if (row?.shareOfAll && row.shareOfAll > 0) return Math.min(1, row.shareOfAll);
    const venue = data?.venues.find((v) => v.exchange.toLowerCase() === exchangeFilter.toLowerCase());
    if (venue?.openInterestUsd && data?.oiUsd && data.oiUsd > 0) {
      return Math.min(1, venue.openInterestUsd / data.oiUsd);
    }
    return 1;
  }, [liq, data?.venues, data?.oiUsd, exchangeFilter]);

  const filteredOnchain = useMemo(() => {
    if (!liq) return [];
    if (exchangeFilter === 'ALL' || exchangeFilter === 'ONCHAIN') return liq.onchain;
    if (exchangeFilter === 'CEX') return [];
    return liq.onchain.filter((r) => r.exchange.toLowerCase() === exchangeFilter.toLowerCase());
  }, [liq, exchangeFilter]);

  const filteredCex = useMemo(() => {
    if (!liq) return [];
    if (exchangeFilter === 'ALL' || exchangeFilter === 'CEX') return liq.cex;
    if (exchangeFilter === 'ONCHAIN') return [];
    return liq.cex.filter((r) => r.exchange.toLowerCase() === exchangeFilter.toLowerCase());
  }, [liq, exchangeFilter]);

  const filteredOrders = useMemo(() => {
    if (!liq) return [];
    if (exchangeFilter === 'ALL') return liq.recentOrders;
    if (exchangeFilter === 'ONCHAIN') return liq.recentOrders.filter((o) => o.tier === 'onchain');
    if (exchangeFilter === 'CEX') return liq.recentOrders.filter((o) => o.tier === 'cex');
    return liq.recentOrders.filter((o) => o.exchange.toLowerCase() === exchangeFilter.toLowerCase());
  }, [liq, exchangeFilter]);

  const filteredVenues = useMemo(() => {
    if (!data) return [];
    if (exchangeFilter === 'ALL') return data.venues;
    if (exchangeFilter === 'ONCHAIN') return data.venues.filter((v) => v.tier === 'onchain');
    if (exchangeFilter === 'CEX') return data.venues.filter((v) => v.tier === 'cex');
    return data.venues.filter((v) => v.exchange.toLowerCase() === exchangeFilter.toLowerCase());
  }, [data, exchangeFilter]);

  const bandMax = useMemo(() => {
    const bands = liq?.bands.bands ?? [];
    return Math.max(1, ...bands.map((b) => b.oiFuelUsd * exchangeScaleFactor));
  }, [liq, exchangeScaleFactor]);

  return (
    <div className="terminal-root">
      <header className="terminal-header">
        <div>
          <div className="terminal-title">Surf 清算终端</div>
          <div className="terminal-sub">
            开仓指导 · 全网一级链上 + 二级交易所清算点 · 上下方 15 档强平带图片 · 仅 Surf 实时数据
          </div>
        </div>
        <ThemeToggle />
      </header>

      <section className="terminal-controls">
        <label>
          标的
          <input
            value={symbolInput}
            onChange={(e) => onSymbol(e.target.value)}
            list="sym-list"
            spellCheck={false}
          />
          <datalist id="sym-list">
            {TERMINAL_SYMBOLS.map((s) => (
              <option key={s} value={s} />
            ))}
            {STOCK_PRESETS.map((s) => (
              <option key={s} value={s} />
            ))}
            {XSTOCK_PRESETS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label>
          类型
          <select value={kind} onChange={(e) => setKind(e.target.value as AssetKind)}>
            <option value="perp">加密永续</option>
            <option value="stock">美股</option>
            <option value="xstock">xStock</option>
          </select>
        </label>
        <label>
          清算窗口
          <select value={range} onChange={(e) => setRange(e.target.value as TerminalTimeRange)}>
            {TERMINAL_TIME_RANGES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label>
          交易所范围
          <select value={exchangeFilter} onChange={(e) => setExchangeFilter(e.target.value)}>
            <option value="ALL">全网汇总 (All)</option>
            <option value="ONCHAIN">仅一级链上</option>
            <option value="CEX">仅二级 CEX</option>
            {exchangeOptions.map((ex) => (
              <option key={ex} value={ex}>
                {ex}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void load(false)} disabled={loading}>
          {loading ? '加载中…' : '刷新'}
        </button>
        <button type="button" className="ghost" onClick={() => void load(true)} disabled={loading}>
          强制刷新
        </button>
        <button
          type="button"
          className={autoRefresh ? 'pill-btn active' : 'ghost'}
          onClick={() => setAutoRefresh((v) => !v)}
          title="与服务端 15s 缓存对齐，每 15 秒自动拉取最新 Surf 数据"
        >
          {autoRefresh ? '自动刷新: 开 (15s)' : '自动刷新: 关'}
        </button>
      </section>

      <div className="context-strip">
        <span className="pill">
          {cached ? '缓存 (' + cacheTtlSec + 's TTL)' : '实时直拉'}
        </span>
        <span className={'pill ' + (authHint === 'api-key' ? 'pill-ok' : '')}>
          {authBadgeLabel(authHint)}
        </span>
        <span className="context-meta">
          当前上下文：{symbol} · {kindLabel(kind)} · 窗口 {range} · 范围 {exchangeScopeLabel} · 更新于{' '}
          {fmtClock(fetchedAt ?? data?.asOf ?? null)}
        </span>
      </div>

      {error ? (
        <div className="terminal-error" role="alert">
          <strong>{errorCode ?? '错误'}</strong>
          <p>{error}</p>
          {(errorCode === 'UNAUTHORIZED' ||
            errorCode === 'QUOTA_EXCEEDED' ||
            errorCode === 'FREE_QUOTA_EXHAUSTED' ||
            errorCode === 'PAID_BALANCE_ZERO') && (
            <p className="hint">
              401/402 不会自动重试。请检查额度或明日再试匿名额度；付费请自备 Max API key 到 .env.local。
            </p>
          )}
        </div>
      ) : null}

      {data && data.gaps.some((g) => g.includes('不适用')) ? (
        <div className="terminal-error" role="alert">
          <strong>类型不匹配</strong>
          {data.gaps.filter((g) => g.includes('不适用')).map((g) => (
            <p key={g}>{g}</p>
          ))}
        </div>
      ) : null}

      {data ? (
        <>
          <section className="terminal-stats">
            <Stat label="价格" value={fmtPx(data.price)} />
            <Stat label="24h" value={fmtPct(data.change24hPct)} tone={data.change24hPct ?? 0} />
            <Stat
              label="资金费率(8h)"
              value={data.fundingRate == null ? '—' : (data.fundingRate * 100).toFixed(4) + '%'}
            />
            <Stat label="多空比" value={data.lsr == null ? '—' : data.lsr.toFixed(3)} />
            <Stat label="OI 合计" value={fmtUsd(data.oiUsd)} />
            <Stat label="全网清算" value={fmtUsd(data.liquidation.all?.liquidationUsd)} />
            <Stat
              label="开仓方向"
              value={
                data.guidance.direction === 'long'
                  ? '偏多 · ' + data.guidance.suggestedLeverage + 'x'
                  : data.guidance.direction === 'short'
                    ? '偏空 · ' + data.guidance.suggestedLeverage + 'x'
                    : '观望'
              }
              tone={
                data.guidance.direction === 'long'
                  ? 1
                  : data.guidance.direction === 'short'
                    ? -1
                    : 0
              }
            />
          </section>

          <nav className="terminal-tabs">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={tab === t.key ? 'active' : ''}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <main className="terminal-main">
            {tab === 'guidance' ? (
              <EntryGuidancePanel
                guidance={data.guidance}
                range={range}
                accountEquity={accountEquity}
                riskPct={riskPct}
                onAccountEquityChange={setAccountEquity}
                onRiskPctChange={setRiskPct}
                marketContext={{
                  markPrice: data.price,
                  change24hPct: data.change24hPct,
                  fundingRate: data.fundingRate,
                  lsr: data.lsr,
                  oiUsd: data.oiUsd,
                  fearGreed: data.fearGreed,
                  localDirection: data.guidance.directionLabel,
                  localSummary: data.guidance.summary,
                }}
              />
            ) : null}

            {tab === 'liq' && liq ? (
              <div className="liq-layout">
                <p className="note">{liq.coverageNote}</p>
                <p className="note warn">{liq.bands.disclaimer}</p>

                <div className="grid-3">
                  <article className="card">
                    <header>全网汇总 ({range})</header>
                    <div className="card-value">{fmtUsd(liq.all?.liquidationUsd)}</div>
                    <p>
                      多 {fmtUsd(liq.all?.longLiquidationUsd)} · 空 {fmtUsd(liq.all?.shortLiquidationUsd)}
                    </p>
                  </article>
                  <article className="card bias-long">
                    <header>最近多头强平带（估算）</header>
                    <div className="card-value">{fmtPx(liq.bands.nearestLong?.price)}</div>
                    <p>
                      {fmtPct(liq.bands.nearestLong?.distancePct)} · 燃料{' '}
                      {fmtUsd(
                        liq.bands.nearestLong
                          ? liq.bands.nearestLong.oiFuelUsd * exchangeScaleFactor
                          : null,
                      )}
                    </p>
                  </article>
                  <article className="card bias-short">
                    <header>最近空头强平带（估算）</header>
                    <div className="card-value">{fmtPx(liq.bands.nearestShort?.price)}</div>
                    <p>
                      {fmtPct(liq.bands.nearestShort?.distancePct)} · 燃料{' '}
                      {fmtUsd(
                        liq.bands.nearestShort
                          ? liq.bands.nearestShort.oiFuelUsd * exchangeScaleFactor
                          : null,
                      )}
                    </p>
                  </article>
                </div>

                <h3>一级·链上永续交易所清算点（范围：{exchangeScopeLabel}）</h3>
                <VenueTable rows={filteredOnchain} />

                <h3>二级·中心化交易所清算点（范围：{exchangeScopeLabel}）</h3>
                <VenueTable rows={filteredCex} />

                {liq.unknown.length && exchangeFilter === 'ALL' ? (
                  <>
                    <h3>未分类</h3>
                    <VenueTable rows={liq.unknown} />
                  </>
                ) : null}

                <h3>估算强平带（OI × 杠杆分布 · {exchangeScopeLabel}）</h3>
                <div className="bands">
                  {liq.bands.bands.map((b) => {
                    const scaledFuel = b.oiFuelUsd * exchangeScaleFactor;
                    return (
                      <div key={b.side + b.leverage} className={'band-row ' + biasClass(b.side)}>
                        <span className="band-label">{b.label}</span>
                        <span>{fmtPx(b.price)}</span>
                        <span>{fmtPct(b.distancePct)}</span>
                        <span className="bar-wrap">
                          <span className="bar" style={{ width: (100 * scaledFuel) / bandMax + '%' }} />
                        </span>
                        <span>{fmtUsd(scaledFuel)}</span>
                      </div>
                    );
                  })}
                </div>

                <h3>大额清算单（Surf · {exchangeScopeLabel}）</h3>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>交易所</th>
                        <th>层级</th>
                        <th>方向</th>
                        <th>金额</th>
                        <th>价格</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredOrders.length === 0 ? (
                        <tr>
                          <td colSpan={5}>本筛选范围暂无大额清算单</td>
                        </tr>
                      ) : (
                        filteredOrders.map((o, i) => (
                          <tr key={i}>
                            <td>{o.exchange}</td>
                            <td>
                              {o.tier === 'onchain' ? '一级链上' : o.tier === 'cex' ? '二级CEX' : o.tier}
                            </td>
                            <td>{o.side ?? '—'}</td>
                            <td>{fmtUsd(o.amountUsd)}</td>
                            <td>{fmtPx(o.price)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {tab === 'liq-img' && liq ? (
              <LiqBandsImage
                symbol={data.symbol}
                kind={data.kind}
                range={liq.timeRange}
                exchangeScopeLabel={exchangeScopeLabel}
                scaleFactor={exchangeScaleFactor}
                markPrice={liq.bands.markPrice}
                asOf={data.asOf}
                upper15={liq.bands.upper15}
                lower15={liq.bands.lower15}
                disclaimer={liq.bands.disclaimer}
              />
            ) : null}

            {tab === 'layers' ? (
              <div className="grid-2">
                {data.layers.map((l) => (
                  <article key={l.key} className={'card ' + biasClass(l.bias)}>
                    <header>
                      <span>{l.label}</span>
                      <em>{l.source === 'surf' ? 'Surf' : '估算'}</em>
                    </header>
                    <div className="card-value">{l.value}</div>
                    <p>{l.detail}</p>
                  </article>
                ))}
              </div>
            ) : null}

            {tab === 'playbook' ? (
              <article
                className={
                  'card ' + biasClass(data.playbook.side === 'neutral' ? 'neutral' : data.playbook.side)
                }
              >
                <header>主力套路 · 置信度 {data.playbook.confidence}</header>
                <div className="card-value">
                  {data.playbook.side === 'long'
                    ? '偏多'
                    : data.playbook.side === 'short'
                      ? '偏空'
                      : '中性'}
                </div>
                <p>{data.playbook.summary}</p>
                <ul>
                  {data.playbook.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </article>
            ) : null}

            {tab === 'plan' ? (
              <div>
                <p className="hint">
                  当前账户权益同步自「开仓指导」：{fmtUsd(accountEquity)} · 单笔风险上限 {riskPct}%
                </p>
                <div className="grid-3">
                  {data.profiles.map((p) => {
                    const estMargin = accountEquity * (p.sizePct / 100);
                    return (
                      <article key={p.key} className={'card ' + (p.passes ? biasClass(p.direction) : '')}>
                        <header>
                          {p.name} · {p.leverage}
                        </header>
                        <div className="card-value">
                          {p.passes ? (p.action === 'open_long' ? '开多' : '开空') : '观望'}
                        </div>
                        <p>{p.desc}</p>
                        <ul className="kv">
                          <li>入场 {fmtPx(p.entry)}</li>
                          <li>止损 {fmtPx(p.stopLoss)}</li>
                          <li>止盈1 {fmtPx(p.takeProfit1)}</li>
                          <li>止盈2 {fmtPx(p.takeProfit2)}</li>
                          <li>
                            仓位 {p.sizePct}%（约 {fmtUsd(estMargin)} 保证金）
                          </li>
                          <li>分数 {p.score}</li>
                        </ul>
                        <p className="hint">纯计划计算器，不含自动下单。</p>
                      </article>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {tab === 'venues' ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>交易所</th>
                      <th>层级</th>
                      <th>标记价</th>
                      <th>资金费(8h)</th>
                      <th>OI</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredVenues.map((v) => (
                      <tr key={v.exchange}>
                        <td>{v.exchange}</td>
                        <td>{v.tierLabel}</td>
                        <td>{fmtPx(v.markPrice)}</td>
                        <td>{(v.fundingRate8h ?? v.fundingRate) == null ? '—' : ((v.fundingRate8h ?? v.fundingRate)! * 100).toFixed(4) + '%'}</td>
                        <td>{fmtUsd(v.openInterestUsd)}</td>
                        <td>{v.ok ? 'OK' : v.error === 'skipped' ? '本模式不请求' : (v.error ?? '—')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <h3>OI 历史（Surf）</h3>
                <p className="hint">
                  最近 {data.oiHistory.length} 根；内存 ring {data.oiRing.length} 点（替代原 DB oi_samples）。
                </p>
              </div>
            ) : null}

            {tab === 'contract' ? (
              <article className="card">
                <header>输出契约</header>
                <ul className="kv">
                  <li>标的 {data.contract.symbol}</li>
                  <li>类型 {data.contract.kind}</li>
                  <li>窗口 {data.liquidation.timeRange}</li>
                  <li>标记价 {fmtPx(data.contract.mark)}</li>
                  <li>方向 {data.contract.direction}</li>
                  <li>近多头强平价 {fmtPx(data.contract.nearestLiqLong)}</li>
                  <li>近空头强平价 {fmtPx(data.contract.nearestLiqShort)}</li>
                </ul>
                <p className="note warn">{data.contract.disclaimer}</p>
              </article>
            ) : null}

            {tab === 'sources' ? (
              <div>
                <h3>已调用数据源</h3>
                <ul>
                  {data.sources.map((s) => (
                    <li key={s.label}>
                      <strong>{s.label}</strong> — {s.detail}
                    </li>
                  ))}
                </ul>
                <h3>数据更新机制</h3>
                <ul>
                  <li>服务端每次缓存过期后直连 Surf 实时接口拉取最新数据。</li>
                  <li>/api/terminal 与 /api/liquidation 内存缓存 TTL 为 {cacheTtlSec} 秒，强制刷新冷却 3 秒。</li>
                  <li>前端默认每 15 秒自动轮询（页面隐藏或遇 401/402/429 时自动暂停），也可随时手动刷新。</li>
                </ul>
                <h3>已知缺口 / 已删除能力</h3>
                <ul>
                  {data.gaps.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </main>
        </>
      ) : null}

      <footer className="terminal-footer">
        本地 127.0.0.1 · @surf-ai/sdk 仅服务端 · Surf 清算终端（正式版）
      </footer>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: number }) {
  const cls = tone == null ? '' : tone > 0 ? 'up' : tone < 0 ? 'down' : '';
  return (
    <div className={'stat ' + cls}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function VenueTable({
  rows,
}: {
  rows: {
    exchange: string;
    tierLabel: string;
    liquidationUsd: number;
    longLiquidationUsd: number;
    shortLiquidationUsd: number;
    shareOfAll: number | null;
  }[];
}) {
  if (!rows.length) return <p className="hint">本筛选范围暂无数据</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>交易所</th>
            <th>层级</th>
            <th>总清算</th>
            <th>多头清算</th>
            <th>空头清算</th>
            <th>占比</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.exchange}>
              <td>{r.exchange}</td>
              <td>{r.tierLabel}</td>
              <td>{fmtUsd(r.liquidationUsd)}</td>
              <td>{fmtUsd(r.longLiquidationUsd)}</td>
              <td>{fmtUsd(r.shortLiquidationUsd)}</td>
              <td>{r.shareOfAll == null ? '—' : (r.shareOfAll * 100).toFixed(1) + '%'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
