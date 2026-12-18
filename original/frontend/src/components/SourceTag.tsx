import { Database } from 'lucide-react'

// 数据来源登记表 —— 与「数据源」页签的 10 层一致；外加本应用里另外用到的真实来源
export const SOURCES: Record<string, { layer: string; cmd: string; purpose: string; freq: string }> = {
  equity: { layer: '正股行情', cmd: 'equity-meta / equity-candles', purpose: '现价、涨跌、日线 OHLCV', freq: 'RTH 60s' },
  perp: { layer: '永续快照', cmd: 'exchange-perp', purpose: 'mark、资金费率、OI', freq: '60s' },
  klines: { layer: '永续 K 线', cmd: 'exchange-klines', purpose: '建模基础（小时级）', freq: '5min' },
  lsr: { layer: '多空账户比', cmd: 'exchange-long-short-ratio', purpose: '散户拥挤度', freq: '1h' },
  funding: { layer: '资金费率历史', cmd: 'exchange-funding-history', purpose: '费率趋势/翻正翻负', freq: '1h' },
  liq_chart: { layer: '已实现清算（Binance 单所小时图）', cmd: 'market-liquidation-chart', purpose: '每小时多/空强平金额', freq: '5min' },
  liq_order: { layer: '已实现清算（逐笔）', cmd: 'market-liquidation-order', purpose: '大单明细（保留期短）', freq: '5min' },
  depth: { layer: '盘口深度', cmd: 'exchange-depth', purpose: '买卖挂单厚度', freq: '60s' },
  fundamentals: { layer: '基本面', cmd: 'equity-income-statement / equity-balance-sheet / equity-financial-metrics', purpose: '毛利率、负债、估值', freq: '季度' },
  news: { layer: '新闻', cmd: 'search-web', purpose: '催化剂/事件', freq: '按需' },
  // 其他已接入的真实来源
  indicator: { layer: '技术指标', cmd: 'market-price-indicator', purpose: 'RSI / MACD', freq: '15s' },
  fear_greed: { layer: '情绪', cmd: 'market-fear-greed', purpose: '恐惧贪婪指数', freq: '1d' },
  onchain: { layer: '链上', cmd: 'market-onchain-indicator', purpose: 'MVRV', freq: '1d' },
  futures_board: { layer: '全网持仓', cmd: 'market-futures', purpose: '全网 OI 规模（用于换算）', freq: '5min' },
  liq_exchange: { layer: '清算分布', cmd: 'market-liquidation-exchange-list', purpose: '各交易所 24h 强平', freq: '20s' },
  liq_ladder: { layer: '清算阶梯（估算）', cmd: '估算模型：exchange-klines × exchange-long-short-ratio × exchange-perp', purpose: '成交量 × 多空账户比 × 杠杆分布假设，反推未被扫的强平燃料（非交易所数据）', freq: '5min' },
  gate_model: { layer: '清算带模型', cmd: 'Gate 公共接口 contract_stats + candlesticks', purpose: '逐小时 OI 增量推算未触发仓位', freq: '5min' },
  yahoo: { layer: '股票盘中 K 线', cmd: 'Yahoo Finance chart', purpose: '盘中分钟/小时 K 线（日线由 equity-candles 提供）', freq: '20s' },
  okx: { layer: '备用行情', cmd: 'OKX 公共接口', purpose: '主源超时时的 K 线 / 盘口兜底', freq: '同主源' },
  search_news: { layer: '新闻', cmd: 'search-news', purpose: '加密/财经新闻事件', freq: '10min' },
  equity_profile: { layer: '公司画像', cmd: 'equity-meta / equity-company-profile / equity-financial-metrics', purpose: '公司背景、估值', freq: '10min' },
  equity_candles: { layer: '正股日线', cmd: 'equity-candles', purpose: '近一年日线 → 相关性 / 周期', freq: '10min' },
  equity_metrics: { layer: '基本面', cmd: 'equity-financial-metrics', purpose: '负债、现金流、估值', freq: '季度' },
  crypto_profile: { layer: '资产画像', cmd: 'market-price / token-tokenomics / market-tge', purpose: '价格、供应、发行', freq: '10min' },
  okx_daily: { layer: '日线', cmd: 'OKX 公共接口 日线 K', purpose: '近一年日线 → 相关性 / 周期', freq: '10min' },
  crypto_leverage: { layer: '杠杆热度', cmd: 'OKX 合约持仓 + market-etf', purpose: '持仓杠杆、ETF 资金流', freq: '10min' },
  nasdaq: { layer: '股票行情', cmd: 'Nasdaq 报价 + Yahoo 日线 / 15m', purpose: '股价、均线、RSI/MACD、52 周高低', freq: '15s' },
  playbook: { layer: '主力套路', cmd: 'exchange-depth / market-liquidation-order / market-liquidation-exchange-list / market-etf', purpose: '主力行为识别', freq: '15s' },
  jupiter: { layer: '链上 DEX', cmd: 'Jupiter DEX 报价', purpose: 'xStock 链上成交价', freq: '15s' },
  okx_oi_hist: { layer: 'OI 历史', cmd: 'OKX rubik open-interest-history + Gate contract_stats', purpose: '逐小时持仓 → oi_delta_24h、四读数判读的 OI 方向', freq: '60s' },
  derived: { layer: '派生指标', cmd: '由各层数据计算', purpose: 'basis / 年化费率 / 燃料密度 / 盘口失衡等', freq: '60s' },
  stock_oi: { layer: '股票永续 OI', cmd: 'Hyperliquid / Gate / Bitget / Aster 公共接口', purpose: '各场所股票永续持仓', freq: '60s' },
}

export function SourceTag({ k, freq, extra, className = '' }: { k: keyof typeof SOURCES | string; freq?: string; extra?: string; className?: string }) {
  const s = SOURCES[k]
  if (!s) return null
  const f = freq ?? s.freq
  return (
    <span
      title={`${s.layer} · ${s.purpose}\n命令：${s.cmd}\n刷新：${f}${extra ? `\n${extra}` : ''}`}
      className={`inline-flex items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-1.5 py-[1px] text-[10px] leading-4 text-zinc-500 font-mono whitespace-nowrap max-w-full overflow-hidden ${className}`}
    >
      <Database className="h-2.5 w-2.5 shrink-0" />
      <span className="truncate">来源 {s.cmd}{extra ? ` · ${extra}` : ''}</span>
      <span className="text-zinc-600">· {f}</span>
    </span>
  )
}

// 一个板块用到多个来源时的一行汇总
export function SourceLine({ keys, className = '' }: { keys: { k: string; freq?: string; extra?: string }[]; className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-1 ${className}`}>
      {keys.map((x) => (
        <SourceTag key={x.k + (x.extra ?? '')} k={x.k} freq={x.freq} extra={x.extra} />
      ))}
    </div>
  )
}

// AI 指导「触发依据」每条理由 → 对应的数据来源
export function reasonSource(text: string, kind: 'perp' | 'xstock' | 'stock'): string | null {
  const t = text || ''
  const perp = kind === 'perp'
  if (/四读数|空头回补|新多进场|新空进场|多头扛单|多头投降/.test(t)) return 'okx_oi_hist'
  if (/清算阶梯|强平燃料/.test(t)) return 'liq_ladder'
  if (/清算带研判|开仓时机|清算空间/.test(t)) return 'gate_model'
  if (/OI 回升|OI 回落|OI 增|持仓/.test(t) && !perp) return 'stock_oi'
  if (/主力套路|一二级|一级\(/.test(t)) return 'playbook'
  if (/爆仓占比|洗多|轧空\)/.test(t)) return 'liq_chart'
  if (/资金费率(走高|走低)/.test(t)) return 'funding'
  if (/资金费率/.test(t)) return 'perp'
  if (/多空比|全网偏多|全网偏空/.test(t)) return 'lsr'
  if (/恐惧贪婪|F&G/.test(t)) return 'fear_greed'
  if (/MVRV/.test(t)) return 'onchain'
  if (/盘口/.test(t)) return 'depth'
  if (/DEX/.test(t)) return 'jupiter'
  if (/RSI|MACD/.test(t)) return perp ? 'indicator' : 'nasdaq'
  if (/趋势|EMA20|ATR|放量/.test(t)) return perp ? 'klines' : 'nasdaq'
  if (/SMA200|52 周|动量|相对 SPY|24h (涨|跌)/.test(t)) return 'nasdaq'
  return null
}
