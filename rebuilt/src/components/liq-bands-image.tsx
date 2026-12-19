'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AssetKind, LiqTierRow, TerminalTimeRange } from '@/lib/terminal-types.ts';
import { fmtPx } from '@/lib/format-cn.ts';

type ViewMode = 'both' | 'upper' | 'lower';

interface Props {
  symbol: string;
  kind: AssetKind;
  range: TerminalTimeRange;
  exchangeScopeLabel: string;
  scaleFactor: number;
  markPrice: number | null;
  asOf: number;
  upper15: LiqTierRow[];
  lower15: LiqTierRow[];
  disclaimer: string;
}

function fmtExactUsd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0';
  return '$' + Math.round(v).toLocaleString('en-US');
}

function fmtTierPrice(price: number): string {
  if (!Number.isFinite(price)) return '—';
  if (price >= 1000) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (price >= 1) return price.toFixed(2);
  if (price >= 0.01) return price.toFixed(4);
  return price.toFixed(6);
}

function fmtTimeLocal(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawLadderCard(
  ctx: CanvasRenderingContext2D,
  opts: {
    x: number;
    y: number;
    width: number;
    title: string;
    accent: string;
    barTint: string;
    wallBg: string;
    rows: LiqTierRow[];
  },
) {
  const { x, y, width, title, accent, barTint, wallBg, rows } = opts;
  const pillH = 34;
  const cardY = y + pillH + 12;
  const headerH = 40;
  const rowH = 38;
  const cardH = headerH + rows.length * rowH + 8;

  // Top pill badge (matching screenshot style: "下方 15 档（多头强平）")
  ctx.font = '600 15px "Geist", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  const titleW = ctx.measureText(title).width;
  const pillW = Math.min(width, titleW + 44);
  roundRect(ctx, x, y, pillW, pillH, 17);
  ctx.fillStyle = '#1c1c20';
  ctx.fill();
  ctx.strokeStyle = '#2d2d34';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Accent dot inside pill
  ctx.beginPath();
  ctx.arc(x + 18, y + pillH / 2, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();

  ctx.fillStyle = '#f4f4f6';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, x + 30, y + pillH / 2 + 0.5);

  // Dark rounded card container
  roundRect(ctx, x, cardY, width, cardH, 16);
  ctx.fillStyle = '#131316';
  ctx.fill();
  ctx.strokeStyle = '#27272e';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Column x positions
  const colRankX = x + 20;
  const colPriceX = x + 104;
  const colAmtX = x + width - 20;

  // Table header
  ctx.font = '600 13px "Geist", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  ctx.fillStyle = '#a1a1aa';
  ctx.textAlign = 'left';
  ctx.fillText('#', colRankX, cardY + headerH / 2);
  ctx.fillText('档位', colPriceX, cardY + headerH / 2);
  ctx.textAlign = 'right';
  ctx.fillText('金额', colAmtX, cardY + headerH / 2);

  // Header divider
  ctx.beginPath();
  ctx.moveTo(x + 1, cardY + headerH);
  ctx.lineTo(x + width - 1, cardY + headerH);
  ctx.strokeStyle = '#24242b';
  ctx.lineWidth = 1;
  ctx.stroke();

  const maxAmt = Math.max(1, ...rows.map((r) => r.amountUsd));

  rows.forEach((row, idx) => {
    const ry = cardY + headerH + idx * rowH;
    const midY = ry + rowH / 2;

    if (row.isWall) {
      ctx.fillStyle = wallBg;
      ctx.fillRect(x + 1, ry, width - 2, rowH);
    }

    // Subtle horizontal fuel bar from right side
    const ratio = Math.max(0, Math.min(1, row.amountUsd / maxAmt));
    if (ratio > 0.01) {
      const barW = Math.round((width - 28) * ratio);
      ctx.fillStyle = barTint;
      ctx.fillRect(x + width - 14 - barW, ry + 5, barW, rowH - 10);
    }

    // Row divider
    if (idx > 0) {
      ctx.beginPath();
      ctx.moveTo(x + 1, ry);
      ctx.lineTo(x + width - 1, ry);
      ctx.strokeStyle = '#1e1e24';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Rank tag (上1..上15 / 下1..下15)
    ctx.font = row.isWall
      ? '700 14px "Geist", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
      : '500 14px "Geist", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    ctx.fillStyle = row.isWall ? accent : '#e4e4e7';
    ctx.textAlign = 'left';
    ctx.fillText(row.tag, colRankX, midY);

    // Price tier
    ctx.font = row.isWall
      ? '700 14px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace'
      : '500 14px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = row.isWall ? '#ffffff' : '#e4e4e7';
    ctx.fillText(fmtTierPrice(row.price), colPriceX, midY);

    // Amount USD
    ctx.textAlign = 'right';
    ctx.fillStyle = row.isWall ? accent : row.amountUsd > 0 ? '#f4f4f5' : '#71717a';
    ctx.fillText(fmtExactUsd(row.amountUsd), colAmtX, midY);
  });

  return cardY + cardH;
}

export function LiqBandsImage({
  symbol,
  kind,
  range,
  exchangeScopeLabel,
  scaleFactor,
  markPrice,
  asOf,
  upper15,
  lower15,
  disclaimer,
}: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>('both');
  const [pngUrl, setPngUrl] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  const scaledUpper = useMemo(() => {
    const rows = upper15.map((r) => ({ ...r, amountUsd: Math.round(r.amountUsd * scaleFactor) }));
    const maxAmt = Math.max(0, ...rows.map((r) => r.amountUsd));
    return rows.map((r) => ({ ...r, isWall: maxAmt > 0 && r.amountUsd === maxAmt }));
  }, [upper15, scaleFactor]);

  const scaledLower = useMemo(() => {
    const rows = lower15.map((r) => ({ ...r, amountUsd: Math.round(r.amountUsd * scaleFactor) }));
    const maxAmt = Math.max(0, ...rows.map((r) => r.amountUsd));
    return rows.map((r) => ({ ...r, isWall: maxAmt > 0 && r.amountUsd === maxAmt }));
  }, [lower15, scaleFactor]);

  const hasData = scaledUpper.length > 0 && scaledLower.length > 0;

  useEffect(() => {
    if (!hasData) {
      setPngUrl(null);
      return;
    }

    const dpr = 2;
    const pad = 24;
    const colGap = 24;
    const singleColW = 360;
    const canvasW = viewMode === 'both' ? pad * 2 + singleColW * 2 + colGap : pad * 2 + singleColW;
    const headerH = 74;
    const ladderBlockH = 34 + 12 + 40 + 15 * 38 + 8; // 664
    const footerH = 42;
    const canvasH = pad + headerH + ladderBlockH + footerH + pad;

    const canvas = document.createElement('canvas');
    canvas.width = canvasW * dpr;
    canvas.height = canvasH * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // Top title
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 18px "Geist", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    ctx.fillStyle = '#fafafa';
    ctx.fillText(symbol + ' 上下方 15 档强平带（估算）', pad, pad);

    // Context subtitle
    ctx.font = '500 12px "JetBrains Mono", "PingFang SC", ui-monospace, sans-serif';
    ctx.fillStyle = '#a1a1aa';
    const kindLabel = kind === 'perp' ? '加密永续' : kind === 'stock' ? '美股' : 'xStock';
    const sub =
      kindLabel +
      ' · 标记价 ' +
      fmtPx(markPrice) +
      ' · 窗口 ' +
      range +
      ' · 范围 ' +
      exchangeScopeLabel +
      ' · ' +
      fmtTimeLocal(asOf);
    ctx.fillText(sub, pad, pad + 30);

    // Subtle divider under header
    ctx.beginPath();
    ctx.moveTo(pad, pad + headerH - 12);
    ctx.lineTo(canvasW - pad, pad + headerH - 12);
    ctx.strokeStyle = '#222228';
    ctx.lineWidth = 1;
    ctx.stroke();

    const startY = pad + headerH;

    if (viewMode === 'both') {
      drawLadderCard(ctx, {
        x: pad,
        y: startY,
        width: singleColW,
        title: '上方 15 档（空头强平）',
        accent: '#f87171',
        barTint: 'rgba(248, 113, 113, 0.14)',
        wallBg: 'rgba(248, 113, 113, 0.08)',
        rows: scaledUpper,
      });
      drawLadderCard(ctx, {
        x: pad + singleColW + colGap,
        y: startY,
        width: singleColW,
        title: '下方 15 档（多头强平）',
        accent: '#34d399',
        barTint: 'rgba(52, 211, 153, 0.14)',
        wallBg: 'rgba(52, 211, 153, 0.08)',
        rows: scaledLower,
      });
    } else if (viewMode === 'upper') {
      drawLadderCard(ctx, {
        x: pad,
        y: startY,
        width: singleColW,
        title: '上方 15 档（空头强平）',
        accent: '#f87171',
        barTint: 'rgba(248, 113, 113, 0.14)',
        wallBg: 'rgba(248, 113, 113, 0.08)',
        rows: scaledUpper,
      });
    } else {
      drawLadderCard(ctx, {
        x: pad,
        y: startY,
        width: singleColW,
        title: '下方 15 档（多头强平）',
        accent: '#34d399',
        barTint: 'rgba(52, 211, 153, 0.14)',
        wallBg: 'rgba(52, 211, 153, 0.08)',
        rows: scaledLower,
      });
    }

    // Footer disclaimer
    ctx.font = '400 11px "Geist", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    ctx.fillStyle = '#71717a';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      'Surf 清算终端 · 估算模型（OI × 多空比 × 杠杆分布），非逐仓热力图 · 非投资建议',
      pad,
      canvasH - pad + 4,
    );

    setPngUrl(canvas.toDataURL('image/png'));
  }, [hasData, viewMode, symbol, kind, range, exchangeScopeLabel, markPrice, asOf, scaledUpper, scaledLower]);

  const handleDownload = useCallback(() => {
    if (!pngUrl) return;
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = 'surf-liq-15tiers-' + symbol.toLowerCase() + '-' + range + '-' + viewMode + '.png';
    a.click();
  }, [pngUrl, symbol, range, viewMode]);

  const handleCopy = useCallback(async () => {
    if (!pngUrl) return;
    try {
      const res = await fetch(pngUrl);
      const blob = await res.blob();
      if (navigator.clipboard && 'ClipboardItem' in window) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setCopyStatus('已复制 PNG 到剪贴板');
      } else {
        setCopyStatus('当前浏览器不支持直接复制图片，请右键图片或点击保存');
      }
    } catch {
      setCopyStatus('复制失败，请右键图片另存为或点击保存 PNG');
    }
    window.setTimeout(() => setCopyStatus(null), 3000);
  }, [pngUrl]);

  if (!hasData) {
    return (
      <article className="card">
        <header>上下方 15 档强平带图片（估算）</header>
        <p className="hint">
          当前标的（{symbol} / {kind}）暂无可用永续 OI 或标记价格数据，无法生成 15 档强平带图片。请切换至加密永续标的（如 BTC、ETH、SOL）。
        </p>
      </article>
    );
  }

  return (
    <section className="liq-img-section">
      <div className="liq-img-toolbar">
        <div className="liq-img-modes">
          <button
            type="button"
            className={viewMode === 'both' ? 'active' : 'ghost'}
            onClick={() => setViewMode('both')}
          >
            多/空双列合图
          </button>
          <button
            type="button"
            className={viewMode === 'upper' ? 'active' : 'ghost'}
            onClick={() => setViewMode('upper')}
          >
            仅上方 15 档（空头强平）
          </button>
          <button
            type="button"
            className={viewMode === 'lower' ? 'active' : 'ghost'}
            onClick={() => setViewMode('lower')}
          >
            仅下方 15 档（多头强平）
          </button>
        </div>
        <div className="liq-img-actions">
          <button type="button" onClick={handleDownload} disabled={!pngUrl}>
            保存图片 (PNG)
          </button>
          <button type="button" className="ghost" onClick={() => void handleCopy()} disabled={!pngUrl}>
            复制图片
          </button>
        </div>
      </div>

      {copyStatus ? <p className="hint">{copyStatus}</p> : null}

      <div className="liq-img-frame">
        {pngUrl ? (
          <img
            src={pngUrl}
            alt={symbol + ' 上下方 15 档多空强平带估算图'}
            className="liq-img-preview"
          />
        ) : (
          <p className="hint">正在渲染 PNG 图片…</p>
        )}
      </div>

      <p className="note warn">{disclaimer}（右键或长按上方 PNG 图片可直接保存/转发）</p>
    </section>
  );
}
