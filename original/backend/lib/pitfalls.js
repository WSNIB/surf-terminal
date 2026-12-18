// 4. 已知坑（FAQ）—— 每条都给出：现象 / 处理 / 本标的此刻的实时检测结果
const { perpStats } = require('./perpSafe')

const FAQ = [
  { key: 'empty_today_candle', title: '当日 K 线为空', scope: 'stock', symptom: 'equity-candles 当天返回 candles: []、latest_price_available: false', handling: '当天用 equity-meta，日线等收盘后取' },
  { key: 'official_close', title: '官方收盘 ≠ 最后成交', scope: 'stock', symptom: '11/6 官方收 835.06，盘后最后 841.46', handling: '统一用官方收盘算涨跌幅；盘后价单独存' },
  { key: 'premarket_mixed', title: '盘前价混入', scope: 'stock', symptom: 'equity-meta 的 price 在盘前/盘后仍更新', handling: '用 price_timestamp 判断时段' },
  { key: 'liq_order_retention', title: '清算逐笔接口有保留期', scope: 'all', symptom: '一次 7% 波动期间只返回 $4K 记录', handling: '聚合统计一律用 market-liquidation-chart' },
  { key: 'perp_no_data', title: 'exchange-perp 偶发无 data', scope: 'all', symptom: '返回体缺 data 字段', handling: '重试一次，仍失败则用 exchange-price + exchange-klines 兜底' },
  { key: 'oi_single_venue', title: 'OI 是单所口径', scope: 'all', symptom: 'Binance $320M，全市场约 $500M', handling: '展示时注明交易所，或三家求和' },
  { key: 'bucket_coarse', title: '档位太粗', scope: 'all', symptom: '25 点档会把 800–825 全算在 800', handling: '近场（±10%）用 10 点档' },
  { key: 'basis_no_anchor', title: '休市期永续可以远离现货', scope: 'stock', symptom: '折价 -2.83% 出现过', handling: '计算 basis 并在 UI 标注"无套利锚定期"' },
  { key: 'funding_interval', title: '费率是 8h 一次', scope: 'all', symptom: '日成本 = rate × 3', handling: '年化 = rate × 3 × 365（按实际结算间隔：× 24/间隔 × 365）' },
]

const usd = (v) => {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  return a >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : a >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(0)}`
}
const pc = (v, d = 2) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`)
const md = (d) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '')
const etTime = (sec) =>
  sec ? new Date(sec * 1000).toLocaleString('zh-CN', { timeZone: 'America/New_York', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' ET' : '—'

// status: triggered = 此刻正在踩这个坑（已按处理规则绕开）；handled = 规则已生效、此刻没触发；na = 不适用
function buildPitfalls({ L, equity, ladder, derived, ctx }) {
  const eq = L.equity?.status === 'ok' ? L.equity.summary : null
  const pp = L.perp?.status === 'ok' ? L.perp.summary : null
  const lo = L.liq_order?.status === 'ok' ? L.liq_order.summary : null
  const lc = L.liq_chart?.status === 'ok' ? L.liq_chart : null
  const live = {}

  // 1 当日 K 线为空
  if (!equity || !eq) live.empty_today_candle = { status: 'na', text: equity ? '正股行情暂不可用' : '加密资产不涉及' }
  else {
    const tb = eq.today_bar
    live.empty_today_candle = tb === 'missing'
      ? { status: 'triggered', text: `已收盘但今日日线还没入库 → 今天的涨跌暂用 equity-meta（已标注"近似"），日线等入库后自动切回` }
      : tb === 'partial_excluded' || tb === 'missing_intraday'
        ? { status: 'triggered', text: `盘中：今日日线${tb === 'partial_excluded' ? '是未完成的 K，已剔除' : '尚未生成'} → 当天用 equity-meta；20 日高低点 / 量比只用已收盘日线` }
        : tb === 'ok'
          ? { status: 'handled', text: `今日日线已入库（${md(eq.official_date)} 收 ${eq.official_close?.toFixed(2)}）` }
          : { status: 'handled', text: `今天不是交易时段，最近完整日线 ${md(eq.official_date)}` }
  }

  // 2 官方收盘 ≠ 最后成交
  if (!equity || !eq) live.official_close = { status: 'na', text: equity ? '正股行情暂不可用' : '加密资产 24/7 交易，没有官方收盘' }
  else if (eq.ext) {
    live.official_close = {
      status: 'triggered',
      text: `${md(eq.official_date)} 官方收盘 ${eq.official_close?.toFixed(2)}，${eq.ext.label}最后成交 ${eq.ext.price.toFixed(2)}（相对 ${md(eq.ext.close_date)} 收盘 ${pc(eq.ext.vs_close_pct)}）→ 涨跌幅 ${pc(eq.change_pct)} 按官方收盘算，${eq.ext.label}价单独列出`,
    }
  } else live.official_close = { status: 'handled', text: `盘中：涨跌幅 = 成交价 vs 前一日官方收盘（${eq.change_basis}）` }

  // 3 盘前价混入
  if (!equity || !eq) live.premarket_mixed = { status: 'na', text: equity ? '正股行情暂不可用' : '加密资产不涉及' }
  else {
    live.premarket_mixed = eq.meta_mixed
      ? {
        status: 'triggered',
        text: `equity-meta 价格时间戳 ${etTime(eq.price_ts)} → 判定为「${eq.price_session_label}」；它自带的涨跌 ${pc(eq.meta_change_pct)} 含${eq.price_session_label}价，已弃用，改用 ${pc(eq.change_pct)}`,
      }
      : { status: 'handled', text: `价格时间戳 ${etTime(eq.price_ts)} → ${eq.price_session_label ?? '—'}，可直接用` }
  }

  // 4 逐笔保留期
  if (lo && lc) {
    const t1 = lo.latest?.t ?? null
    const t0 = t1 != null ? t1 - lo.span_h * 3600 : null
    const rows = t1 != null ? lc.series.filter((r) => r[0] + 3600 > t0 && r[0] <= t1) : []
    const agg = rows.reduce((a, r) => a + r[1] + r[2], 0)
    const ord = lo.long_usd + lo.short_usd
    const exs = (lc.summary.exchanges ?? []).join(' / ') || '—'
    live.liq_order_retention = {
      status: 'triggered',
      text: `逐笔一次最多 ${lo.count} 笔，只覆盖最近 ${lo.span_h < 1 ? Math.max(1, Math.round(lo.span_h * 60)) + ' 分钟' : lo.span_h.toFixed(1) + 'h'}（${lo.exchange} ≥$${lo.min_amount}，合计 ${usd(ord)}）；同一时段聚合清算 ${usd(agg)}（按整点小时，来源 ${exs}）。逐笔窗口随行情缩短、拿不到完整 24h → 24h / 4h 合计只用聚合（${usd(lc.summary.total_24h)}），逐笔只看最大单`,
    }
  } else live.liq_order_retention = { status: 'handled', text: lc ? `逐笔本轮无数据；聚合清算 24h 合计 ${usd(lc.summary.total_24h)}` : '本轮清算数据未取到' }

  // 5 exchange-perp 缺 data
  const st = perpStats
  const thisOne = pp?.fallback ? `本标的本轮：重试仍缺 data，mark 已用 ${pp.fallback.source} 兜底` : pp?.retried ? '本标的本轮：首次缺 data，重试成功' : '本标的本轮正常'
  live.perp_no_data = {
    status: pp?.fallback || pp?.retried ? 'triggered' : 'handled',
    text: `${thisOne}。自服务启动：调用 ${st.calls} 次，首次缺 data ${st.empty_first} 次（重试成功 ${st.retry_ok}，兜底 ${st.fallback}，彻底失败 ${st.fail}）`,
  }

  // 6 OI 单所口径
  if (pp?.oi_usd != null) {
    const vs = (pp.oi_venues ?? []).filter((x) => x.oi_usd != null)
    live.oi_single_venue = {
      status: 'triggered',
      text: vs.length > 1
        ? `${pp.exchange} ${usd(pp.oi_usd)} 只占三所合计 ${usd(pp.oi_sum3)} 的 ${((pp.oi_usd / pp.oi_sum3) * 100).toFixed(0)}%（${vs.map((x) => `${x.exchange} ${usd(x.oi_usd)}`).join(' / ')}）→ 页面都注明交易所`
        : `只拿到 ${pp.exchange} ${usd(pp.oi_usd)}，已注明单所口径`,
    }
  } else live.oi_single_venue = { status: 'na', text: '本轮没有 OI' }

  // 7 档位太粗
  if (ladder?.available) {
    const pr = ladder.params
    const ex = ladder.nearest_long?.coarse ? ladder.nearest_long : ladder.nearest_short?.coarse ? ladder.nearest_short : null
    live.bucket_coarse = {
      status: 'handled',
      text: `远场 ${pr.bucket} 点一档，近场 ±${pr.near_range_pct}% 改用 ${pr.near_bucket} 点一档${ex ? `；例：最近燃料粗档 ${ex.coarse.low}–${ex.coarse.high}（${usd(ex.coarse.usd)}）细化到 ${ex.low}–${ex.high}（${usd(ex.usd)}）` : ''}`,
    }
  } else live.bucket_coarse = { status: 'na', text: '清算阶梯暂不可用' }

  // 8 休市期 basis
  if (!equity || !eq) live.basis_no_anchor = { status: 'na', text: '加密资产现货 24/7 交易，始终有套利锚' }
  else {
    const b = derived?.metrics?.find((m) => m.key === 'basis')
    live.basis_no_anchor = eq.rth_open
      ? { status: 'handled', text: `正股盘中，有套利锚定；当前 basis ${b?.display ?? '—'}` }
      : { status: 'triggered', text: `现在${eq.rth_label}：⚠ 无套利锚定期，basis ${b?.display ?? '—'}（对比的是${eq.price_session_label ?? ''}价）只反映永续独自定价，不代表可套利价差` }
  }

  // 9 费率间隔
  if (pp?.funding_rate != null) {
    const iv = pp.interval_h
    const mult = iv ? 24 / iv : null
    const up = pp.funding_apr
    const mine = pp.funding_ann
    const diff = up != null && mine != null && Math.abs(up - mine) > Math.max(0.005, Math.abs(mine) * 0.02)
    live.funding_interval = {
      status: iv && iv !== 8 ? 'triggered' : 'handled',
      text: `${ctx?.exchange ?? ''} 每 ${iv ?? '?'}h 结算一次 → 日成本 = ${(pp.funding_rate * 100).toFixed(4)}% × ${mult ?? '?'} = ${pp.funding_daily != null ? (pp.funding_daily * 100).toFixed(3) + '%' : '—'}，年化 ${mine != null ? (mine * 100).toFixed(2) + '%' : '—'}${diff ? `（接口自带年化 ${(up * 100).toFixed(2)}% 与此不一致，以自算为准）` : ''}${iv && iv !== 8 ? '（不是 8h，不能直接 × 3）' : ''}`,
    }
  } else live.funding_interval = { status: 'na', text: '本轮没有资金费率' }

  return FAQ.map((f) => ({ ...f, ...(live[f.key] ?? { status: 'na', text: '—' }) }))
}

module.exports = { buildPitfalls, FAQ }
