'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApiResponse } from '@/lib/api-types.ts';
import type { AssetKind, TerminalSnapshot, TerminalTimeRange } from '@/lib/terminal-types.ts';
import { TERMINAL_SYMBOLS, TERMINAL_TIME_RANGES } from '@/lib/terminal-types.ts';
import { biasClass, fmtPct, fmtPx, fmtUsd } from '@/lib/format-cn.ts';
import { ThemeToggle } from '@/components/shell/theme-toggle';

type TabKey =
  | 'layers'
  | 'liq'
  | 'playbook'
  | 'plan'
  | 'venues'
  | 'contract'
  | 'sources';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'layers', label: '五层分析' },
  { key: 'liq', label: '清算点·强平带' },
  { key: 'playbook', label: '主力套路' },
  { key: 'plan', label: '订单计划' },
  { key: 'venues', label: '多所持仓' },
  { key: 'contract', label: '输出契约' },
  { key: 'sources', label: '数据源' },
];

const STOCK_PRESETS = ['SNDK', 'AAPL', 'NVDA', 'TSLA', 'META'];
const XSTOCK_PRESETS = ['TSLAX', 'NVDX', 'AAPLX'];

function detectKind(symbol: string): AssetKind {
  const s = symbol.toUpperCase();
  if (XSTOCK_PRESETS.includes(s) || (/X$/.test(s) && s.length > 2 && !(TERMINAL_SYMBOLS as readonly string[]).includes(s))) {
    return 'xstock';
  }
  if ((TERMINAL_SYMBOLS as readonly string[]).includes(s)) return 'perp';
  if (/^[A-Z]{1,5}$/.test(s)) return 'stock';
  return 'perp';
}

export function TerminalDashboard() {
  const [symbolInput, setSymbolInput] = useState('BTC');
  const [symbol, setSymbol] = useState('BTC');
  const [kind, setKind] = useState<AssetKind>('perp');
  const [range, setRange] = useState<TerminalTimeRange>('24h');
  const [tab, setTab] = useState<TabKey>('liq');
  const [data, setData] = useState<TerminalSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cached, setCached] = useState(false);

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
          return;
        }
        setData(body.data);
        setCached(body.cached);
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

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const up = symbolInput.trim().toUpperCase();
      if (!up || up === symbol) return;
      setSymbol(up);
      setKind(detectKind(up));
    }, 450);
    return () => window.clearTimeout(timer);
  }, [symbolInput, symbol]);

  const onSymbol = (s: string) => {
    setSymbolInput(s.toUpperCase());
  };

  const liq = data?.liquidation;

  const bandMax = useMemo(() => {
    const bands = liq?.bands.bands ?? [];
    return Math.max(1, ...bands.map((b) => b.oiFuelUsd));
  }, [liq]);

  return (
    <div className="terminal-root">
      <header className="terminal-header">
        <div>
          <div className="terminal-title">Surf 清算终端</div>
          <div className="terminal-sub">
            全网一级链上 + 二级交易所清算点 / 强平带 · 仅 Surf 数据 · 已移除外部交易所直连与自动交易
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
        <button type="button" onClick={() => void load(false)} disabled={loading}>
          {loading ? '加载中…' : '刷新'}
        </button>
        <button type="button" className="ghost" onClick={() => void load(true)} disabled={loading}>
          强制刷新
        </button>
        <div className="pill">{cached ? '缓存' : '实时'} · {kind}</div>
      </section>

      {error ? (
        <div className="terminal-error" role="alert">
          <strong>{errorCode ?? '错误'}</strong>
          <p>{error}</p>
          {(errorCode === 'UNAUTHORIZED' ||
            errorCode === 'QUOTA_EXCEEDED' ||
            errorCode === 'FREE_QUOTA_EXHAUSTED' ||
            errorCode === 'PAID_BALANCE_ZERO') && (
            <p className="hint">401/402 不会自动重试。请检查额度或明日再试匿名额度；付费请自备 Max API key 到 .env.local。</p>
          )}
        </div>
      ) : null}

      {data ? (
        <>
          <section className="terminal-stats">
            <Stat label="价格" value={fmtPx(data.price)} />
            <Stat label="24h" value={fmtPct(data.change24hPct)} tone={data.change24hPct ?? 0} />
            <Stat label="资金费率(8h)" value={data.fundingRate == null ? '—' : (data.fundingRate * 100).toFixed(4) + '%'} />
            <Stat label="多空比" value={data.lsr == null ? '—' : data.lsr.toFixed(3)} />
            <Stat label="OI 合计" value={fmtUsd(data.oiUsd)} />
            <Stat label="全网清算" value={fmtUsd(data.liquidation.all?.liquidationUsd)} />
            <Stat label="Fear&Greed" value={data.fearGreed == null ? '—' : String(Math.round(data.fearGreed))} />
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

            {tab === 'liq' && liq ? (
              <div className="liq-layout">
                <p className="note">{liq.coverageNote}</p>
                <p className="note warn">{liq.bands.disclaimer}</p>

                <div className="grid-3">
                  <article className="card">
                    <header>全网汇总</header>
                    <div className="card-value">{fmtUsd(liq.all?.liquidationUsd)}</div>
                    <p>
                      多 {fmtUsd(liq.all?.longLiquidationUsd)} · 空 {fmtUsd(liq.all?.shortLiquidationUsd)}
                    </p>
                  </article>
                  <article className="card bias-long">
                    <header>最近多头强平带（估算）</header>
                    <div className="card-value">{fmtPx(liq.bands.nearestLong?.price)}</div>
                    <p>{fmtPct(liq.bands.nearestLong?.distancePct)} · 燃料 {fmtUsd(liq.bands.nearestLong?.oiFuelUsd)}</p>
                  </article>
                  <article className="card bias-short">
                    <header>最近空头强平带（估算）</header>
                    <div className="card-value">{fmtPx(liq.bands.nearestShort?.price)}</div>
                    <p>{fmtPct(liq.bands.nearestShort?.distancePct)} · 燃料 {fmtUsd(liq.bands.nearestShort?.oiFuelUsd)}</p>
                  </article>
                </div>

                <h3>一级·链上永续交易所清算点</h3>
                <VenueTable rows={liq.onchain} />

                <h3>二级·中心化交易所清算点</h3>
                <VenueTable rows={liq.cex} />

                {liq.unknown.length ? (
                  <>
                    <h3>未分类</h3>
                    <VenueTable rows={liq.unknown} />
                  </>
                ) : null}

                <h3>估算强平带（OI × 杠杆分布）</h3>
                <div className="bands">
                  {liq.bands.bands.map((b) => (
                    <div key={b.side + b.leverage} className={'band-row ' + biasClass(b.side)}>
                      <span className="band-label">{b.label}</span>
                      <span>{fmtPx(b.price)}</span>
                      <span>{fmtPct(b.distancePct)}</span>
                      <span className="bar-wrap">
                        <span className="bar" style={{ width: (100 * b.oiFuelUsd) / bandMax + '%' }} />
                      </span>
                      <span>{fmtUsd(b.oiFuelUsd)}</span>
                    </div>
                  ))}
                </div>

                <h3>大额清算单（Surf）</h3>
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
                      {liq.recentOrders.length === 0 ? (
                        <tr>
                          <td colSpan={5}>暂无大额清算单</td>
                        </tr>
                      ) : (
                        liq.recentOrders.map((o, i) => (
                          <tr key={i}>
                            <td>{o.exchange}</td>
                            <td>{o.tier === 'onchain' ? '一级链上' : o.tier === 'cex' ? '二级CEX' : o.tier}</td>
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

            {tab === 'playbook' ? (
              <article className={'card ' + biasClass(data.playbook.side === 'neutral' ? 'neutral' : data.playbook.side)}>
                <header>主力套路 · 置信度 {data.playbook.confidence}</header>
                <div className="card-value">
                  {data.playbook.side === 'long' ? '偏多' : data.playbook.side === 'short' ? '偏空' : '中性'}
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
              <div className="grid-3">
                {data.profiles.map((p) => (
                  <article key={p.key} className={'card ' + (p.passes ? biasClass(p.direction) : '')}>
                    <header>
                      {p.name} · {p.leverage}
                    </header>
                    <div className="card-value">{p.passes ? (p.action === 'open_long' ? '开多' : '开空') : '观望'}</div>
                    <p>{p.desc}</p>
                    <ul className="kv">
                      <li>入场 {fmtPx(p.entry)}</li>
                      <li>止损 {fmtPx(p.stopLoss)}</li>
                      <li>止盈1 {fmtPx(p.takeProfit1)}</li>
                      <li>止盈2 {fmtPx(p.takeProfit2)}</li>
                      <li>仓位 {p.sizePct}%</li>
                      <li>分数 {p.score}</li>
                    </ul>
                    <p className="hint">纯计划计算器，不含自动下单。</p>
                  </article>
                ))}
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
                      <th>资金费</th>
                      <th>OI</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.venues.map((v) => (
                      <tr key={v.exchange}>
                        <td>{v.exchange}</td>
                        <td>{v.tierLabel}</td>
                        <td>{fmtPx(v.markPrice)}</td>
                        <td>{v.fundingRate == null ? '—' : (v.fundingRate * 100).toFixed(4) + '%'}</td>
                        <td>{fmtUsd(v.openInterestUsd)}</td>
                        <td>{v.ok ? 'OK' : v.error ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <h3>OI 历史（Surf）</h3>
                <p className="hint">最近 {data.oiHistory.length} 根；内存 ring {data.oiRing.length} 点（替代原 DB oi_samples）。</p>
              </div>
            ) : null}

            {tab === 'contract' ? (
              <article className="card">
                <header>输出契约</header>
                <ul className="kv">
                  <li>标的 {data.contract.symbol}</li>
                  <li>类型 {data.contract.kind}</li>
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
        本地 127.0.0.1 · @surf-ai/sdk 仅服务端 · 启动：cd /workspace/surf-terminal && npm run dev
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
  if (!rows.length) return <p className="hint">本窗口暂无数据</p>;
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
