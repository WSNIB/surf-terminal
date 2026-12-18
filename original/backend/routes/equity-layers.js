// 美股五层上下文：消息层 / 背景版 / 关联性 / 周期循环 / 循环化债收割期。
// 全部为可复核的计算：新闻取 search/news，背景取 equity/profile，关联性用
// 日线收益率算皮尔逊相关与 Beta，周期与债务阶段用均线/回撤与财报指标打分。
// 没有任何模型生成的数字。
const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('../lib/pair')
const { STOCKS } = require('../lib/stocks')
const { okxKlines, okxFuturesRow } = require('../lib/okxBackup')

const router = Router()
const TTL_MS = 10 * 60_000
const cache = new Map()

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null)
const metric = (cell) => (cell && cell.status === 'available' ? num(cell.value) : null)

// ---- sector → benchmark ETF, used for the correlation layer ----------------
const SECTOR_ETF = [
  [/半导体|芯片|Semiconductor|Semiconductors/i, 'SMH'],
  [/软件|云计算|数据云|网络安全|Software|Cloud/i, 'IGV'],
  [/互联网|社交|广告|流媒体|Internet|Media|Entertainment/i, 'XLC'],
  [/硬件|消费电子|AI服务器|Hardware|Computer/i, 'XLK'],
  [/科技|Technology/i, 'XLK'],
  [/汽车|EV|新能源|Auto|Vehicle/i, 'XLY'],
  [/银行|金融|保险|券商|Bank|Financial|Insurance/i, 'XLF'],
  [/能源|石油|天然气|Energy|Oil|Gas/i, 'XLE'],
  [/医疗|医药|生物|Health|Biotech|Pharma/i, 'XLV'],
  [/工业|航空|国防|Industrial|Aerospace|Defense/i, 'XLI'],
  [/材料|化工|黄金|Mining|Material|Chemicals/i, 'XLB'],
  [/公用|电力|Utilities/i, 'XLU'],
  [/地产|REIT|Real Estate/i, 'XLRE'],
  [/消费|零售|食品|Consumer|Retail|Food/i, 'XLP'],
  [/BTC|加密|Crypto/i, 'IBIT'],
]

function sectorEtf(sector, industry) {
  const text = `${sector ?? ''} ${industry ?? ''}`
  for (const [re, etf] of SECTOR_ETF) if (re.test(text)) return etf
  return 'SPY'
}

// same-industry peer groups — matched on both the Chinese curated sector labels
// and the English GICS sector/industry strings the profile endpoint returns
const PEER_GROUPS = [
  [/Semiconductor|半导体|芯片/i, ['AMD', 'MU', 'AVGO', 'QCOM', 'INTC', 'ARM', 'TXN']],
  [/Software|软件|云/i, ['MSFT', 'CRM', 'NOW', 'ADBE', 'SNOW', 'ORCL']],
  [/Internet|互联网|Media|Entertainment|流媒体/i, ['GOOGL', 'META', 'NFLX']],
  [/Computer|Hardware|硬件|AI服务器/i, ['AAPL', 'SMCI', 'DELL']],
  [/Auto|Vehicle|汽车|EV/i, ['TSLA', 'RIVN', 'GM', 'F']],
  [/Bank|Financial|Capital Markets|金融|银行/i, ['JPM', 'GS', 'MS', 'BAC']],
  [/Energy|Oil|Gas|能源|石油/i, ['XOM', 'CVX', 'COP']],
  [/Health|Biotech|Pharma|医疗|医药/i, ['LLY', 'UNH', 'PFE']],
  [/Retail|Consumer|消费|零售/i, ['AMZN', 'COST', 'WMT']],
  [/Crypto|BTC|加密/i, ['COIN', 'MSTR']],
]

function peerSymbols(symbol, sector, industry) {
  const text = `${sector ?? ''} ${industry ?? ''}`
  for (const [re, list] of PEER_GROUPS) {
    if (!re.test(text)) continue
    const peers = list.filter((s) => s !== symbol).slice(0, 2)
    if (peers.length) return peers
  }
  const key = (sector ?? '').split(/[·/\s]/)[0]
  if (!key) return []
  return STOCKS.filter((s) => s.symbol !== symbol && (s.sector ?? '').startsWith(key))
    .slice(0, 2)
    .map((s) => s.symbol)
}

function dailyReturns(candles) {
  const rows = (candles ?? []).filter((c) => c && c.close > 0)
  const out = []
  for (let i = 1; i < rows.length; i++) {
    out.push({ ts: rows[i].timestamp, r: rows[i].close / rows[i - 1].close - 1 })
  }
  return out
}

function alignReturns(a, b) {
  const mapB = new Map(b.map((x) => [x.ts, x.r]))
  const pairs = []
  for (const x of a) {
    const rb = mapB.get(x.ts)
    if (rb != null) pairs.push([x.r, rb])
  }
  return pairs
}

function pearson(pairs) {
  const n = pairs.length
  if (n < 10) return null
  let sx = 0
  let sy = 0
  for (const [x, y] of pairs) {
    sx += x
    sy += y
  }
  const mx = sx / n
  const my = sy / n
  let cov = 0
  let vx = 0
  let vy = 0
  for (const [x, y] of pairs) {
    cov += (x - mx) * (y - my)
    vx += (x - mx) ** 2
    vy += (y - my) ** 2
  }
  if (vx <= 0 || vy <= 0) return null
  return cov / Math.sqrt(vx * vy)
}

function beta(pairs) {
  const n = pairs.length
  if (n < 10) return null
  let sx = 0
  let sy = 0
  for (const [x, y] of pairs) {
    sx += x
    sy += y
  }
  const mx = sx / n
  const my = sy / n
  let cov = 0
  let vx = 0
  for (const [x, y] of pairs) {
    cov += (x - mx) * (y - my)
    vx += (x - mx) ** 2
  }
  return vx > 0 ? cov / vx : null
}

function sma(values, n) {
  if (values.length < n) return null
  const slice = values.slice(-n)
  return slice.reduce((s, v) => s + v, 0) / n
}

// ---- cycle layer: trend / position in range / drawdown ---------------------
function cycleLayer(candles) {
  const rows = (candles ?? []).filter((c) => c && c.close > 0)
  if (rows.length < 30) return null
  const closes = rows.map((c) => c.close)
  const last = closes[closes.length - 1]
  const year = closes.slice(-252)
  const high = Math.max(...year)
  const low = Math.min(...year)
  const pos = high > low ? ((last - low) / (high - low)) * 100 : null
  const ma50 = sma(closes, 50)
  const ma200 = sma(closes, 200)
  const ret = (n) => {
    if (closes.length <= n) return null
    const base = closes[closes.length - 1 - n]
    return base > 0 ? (last / base - 1) * 100 : null
  }
  const drawdown = high > 0 ? ((last - high) / high) * 100 : null

  let phase = '震荡整理期'
  let tone = 'neutral'
  if (ma200 && ma50) {
    const above200 = last > ma200
    const golden = ma50 > ma200
    if (above200 && golden && (pos ?? 0) > 65) {
      phase = '上升趋势 · 扩张期'
      tone = 'bull'
    } else if (above200 && golden) {
      phase = '上升趋势 · 中段整理'
      tone = 'bull'
    } else if (!above200 && !golden && (drawdown ?? 0) < -20) {
      phase = '下行趋势 · 收缩期'
      tone = 'bear'
    } else if (!above200 && (ret(21) ?? 0) > 0) {
      phase = '低位 · 筑底期'
      tone = 'neutral'
    } else if (above200 && !golden) {
      phase = '高位 · 动能减弱'
      tone = 'neutral'
    }
  }

  return {
    phase,
    tone,
    price: last,
    high_52w: high,
    low_52w: low,
    range_pos_pct: pos,
    drawdown_from_high_pct: drawdown,
    ma50,
    ma200,
    above_ma50: ma50 ? last > ma50 : null,
    above_ma200: ma200 ? last > ma200 : null,
    ret_1m_pct: ret(21),
    ret_3m_pct: ret(63),
    ret_6m_pct: ret(126),
    ret_1y_pct: ret(252),
  }
}

// ---- debt / harvest layer: deterministic scoring of reported metrics -------
function debtLayer(m) {
  if (!m) return null
  const de = metric(m.debt_to_equity)
  const ic = metric(m.interest_coverage)
  const netDebt = metric(m.net_debt)
  const fcfMargin = metric(m.free_cash_flow_margin)
  const revGrowth = metric(m.revenue_growth)
  const ebitdaGrowth = metric(m.ebitda_growth)
  const payout = metric(m.payout_ratio)
  const current = metric(m.current_ratio)
  const fcfYield = metric(m.free_cash_flow_yield)

  if (de == null && ic == null && fcfMargin == null) return null

  // pressure 0-100: higher = more balance-sheet stress
  let pressure = 0
  if (de != null) pressure += Math.min(45, de * 25)
  if (ic != null) pressure += ic < 2 ? 35 : ic < 4 ? 22 : ic < 8 ? 10 : 0
  if (netDebt != null) pressure += netDebt > 0 ? 12 : 0
  pressure = Math.max(0, Math.min(100, pressure))

  const harvesting = (fcfMargin ?? 0) > 0.12 || ((payout ?? 0) > 0.2 && (fcfYield ?? 0) > 0.02)
  const expanding = (revGrowth ?? 0) > 0.12 || (ebitdaGrowth ?? 0) > 0.15

  let phase
  let tone
  let note
  if (ic != null && ic < 1.5) {
    phase = '风险出清期'
    tone = 'bear'
    note = '利息覆盖不足 1.5 倍，经营利润难以覆盖利息，处于被动去杠杆/出清阶段'
  } else if (pressure >= 45) {
    phase = '去杠杆化债期'
    tone = 'bear'
    note = '负债率与利息压力偏高，公司需要靠降本、卖资产或再融资来消化债务'
  } else if (harvesting && pressure < 30) {
    phase = '现金流收割期'
    tone = 'bull'
    note = '自由现金流利润率健康、债务压力低，进入用现金流回购/分红/并购的收割阶段'
  } else if (expanding && pressure < 45) {
    phase = '加杠杆扩张期'
    tone = 'bull'
    note = '收入或 EBITDA 仍在扩张，公司选择继续投入抢占份额，债务压力尚可控'
  } else {
    phase = '稳健运营期'
    tone = 'neutral'
    note = '收入与现金流平稳，杠杆水平中性，既无明显扩张也无化债压力'
  }

  return {
    phase,
    tone,
    note,
    pressure_score: Math.round(pressure),
    debt_to_equity: de,
    interest_coverage: ic,
    net_debt: netDebt,
    free_cash_flow_margin: fcfMargin,
    free_cash_flow_yield: fcfYield,
    revenue_growth: revGrowth,
    ebitda_growth: ebitdaGrowth,
    payout_ratio: payout,
    current_ratio: current,
  }
}

function financialSnapshot(m) {
  if (!m) return null
  const pick = (k) => metric(m[k])
  return {
    market_cap: pick('market_cap'),
    enterprise_value: pick('enterprise_value'),
    pe: pick('price_to_earnings_ratio'),
    ps: pick('price_to_sales_ratio'),
    pb: pick('price_to_book_ratio'),
    ev_ebitda: pick('enterprise_value_to_ebitda_ratio'),
    revenue_growth: pick('revenue_growth'),
    earnings_growth: pick('earnings_growth'),
    gross_margin: pick('gross_margin'),
    operating_margin: pick('operating_margin'),
    net_margin: pick('net_margin'),
    ebitda_margin: pick('ebitda_margin'),
    fcf_margin: pick('free_cash_flow_margin'),
    roe: pick('return_on_equity'),
    roa: pick('return_on_assets'),
  }
}


// ==================== 加密资产五层（与美股共用同一套模板） ====================
// 消息层：search/news；背景版：分类/供应/市值/交易所/ETF；关联性：与 BTC、ETH 及同类的
// 日收益相关；周期循环：日线均线与 52 周位置；循环化债收割期：资金费率、全网持仓、
// ETF 资金流与趋势位置合成的「杠杆热度」阶段。全部为可复核计算，无模型生成数字。

const CRYPTO_CATEGORY = {
  BTC: '支付 / 价值存储', ETH: '智能合约平台', SOL: '高性能 L1 公链', XRP: '跨境支付',
  DOGE: 'Meme 社区币', BNB: '交易所平台币', ADA: 'L1 公链', AVAX: 'L1 公链',
  LINK: '预言机', TON: '公链 / 社交', SUI: 'L1 公链', APT: 'L1 公链',
  ARB: 'L2 扩容', OP: 'L2 扩容', MATIC: 'L2 扩容', POL: 'L2 扩容',
  UNI: 'DeFi', AAVE: 'DeFi 借贷', MKR: 'DeFi 借贷', CRV: 'DeFi 稳定币',
  LDO: '流动性质押', PEPE: 'Meme 社区币', WIF: 'Meme 社区币', SHIB: 'Meme 社区币',
  TRX: '公链 / 稳定币结算', LTC: '支付', BCH: '支付', ETC: '支付',
  NEAR: 'L1 公链', ATOM: '跨链', DOT: '跨链', FIL: '存储', RNDR: 'AI / DePIN',
  TAO: 'AI', INJ: 'DeFi 公链', SEI: 'L1 公链', TIA: '模块化公链',
}
const CRYPTO_NAME = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP', DOGE: 'Dogecoin', BNB: 'BNB',
  ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink', SUI: 'Sui', TON: 'Toncoin',
  TRX: 'TRON', DOT: 'Polkadot', ATOM: 'Cosmos', LTC: 'Litecoin', BCH: 'Bitcoin Cash',
  ARB: 'Arbitrum', OP: 'Optimism', UNI: 'Uniswap', AAVE: 'Aave', PEPE: 'Pepe',
  SHIB: 'Shiba Inu', NEAR: 'NEAR Protocol', APT: 'Aptos', SEI: 'Sei', TIA: 'Celestia',
}
const CRYPTO_PEERS = {
  BTC: ['ETH'],
  ETH: ['BTC', 'SOL'],
  SOL: ['ETH', 'AVAX', 'SUI'],
  XRP: ['XLM', 'ADA'],
  DOGE: ['SHIB', 'WIF'],
  BNB: ['ETH', 'SOL'],
  LINK: ['ETH', 'SOL'],
  ARB: ['OP', 'ETH'],
  OP: ['ARB', 'ETH'],
  UNI: ['AAVE', 'ETH'],
  AVAX: ['SOL', 'ETH'],
}

async function cryptoSpotPrice(symbol) {
  const r = await safeTimeout(dataApi.market.price({ symbol }), 8000).catch(() => null)
  const rows = r?.data ?? []
  const last = rows[rows.length - 1]
  return num(last?.value ?? last?.price)
}

// 杠杆热度 / 收割阶段：资金费率 + 全网持仓 + ETF 资金流 + 趋势位置
function cryptoHarvestLayer({ fut, etfFlow30, cycle, price }) {
  const funding = num(fut?.funding_rate)
  const fundingAnnualPct = funding == null ? null : funding * 3 * 365 * 100
  const oi = num(fut?.open_interest)
  const above200 = cycle?.above_ma200
  const above50 = cycle?.above_ma50
  const drawdown = num(cycle?.drawdown_from_high_pct)

  if (funding == null && oi == null && etfFlow30 == null) return null

  let heat = 0
  if (fundingAnnualPct != null) heat += Math.min(40, Math.abs(fundingAnnualPct) * 1.1)
  if (etfFlow30 != null && etfFlow30 < 0) heat += Math.min(30, (Math.abs(etfFlow30) / 1e9) * 6)
  if (above200 === false) heat += 18
  if (drawdown != null && drawdown < -30) heat += 12
  heat = Math.max(0, Math.min(100, Math.round(heat)))

  let phase
  let tone
  let note
  if (fundingAnnualPct != null && fundingAnnualPct > 25 && above200 !== false) {
    phase = '杠杆过热 · 收割期'
    tone = 'bear'
    note = `资金费率年化约 ${fundingAnnualPct.toFixed(0)}%，多头持仓成本偏高，容易被反向插针清洗杠杆`
  } else if (fundingAnnualPct != null && fundingAnnualPct < -5) {
    phase = '空头拥挤 · 轧空期'
    tone = 'bull'
    note = `资金费率年化为 ${fundingAnnualPct.toFixed(0)}%，空头付钱持仓，向上的轧空风险在累积`
  } else if (etfFlow30 != null && etfFlow30 > 0 && above50 !== false) {
    phase = '资金流入 · 扩张期'
    tone = 'bull'
    note = '现货 ETF 近 30 日净流入为正，价格在中期均线上方，增量资金推动阶段'
  } else if (etfFlow30 != null && etfFlow30 < 0 && above200 === false) {
    phase = '资金流出 · 去杠杆期'
    tone = 'bear'
    note = '现货 ETF 资金净流出且价格跌破长期均线，处于被动去杠杆与筹码换手阶段'
  } else {
    phase = '存量博弈期'
    tone = 'neutral'
    note = '资金费率与 ETF 流向都偏中性，价格缺乏增量资金，多空在区间内互相消耗'
  }

  return {
    phase,
    tone,
    note,
    pressure_score: heat,
    is_crypto: true,
    funding_rate: funding,
    funding_annual_pct: fundingAnnualPct,
    open_interest_usd: oi,
    etf_flow_30d_usd: etfFlow30,
    above_ma50: above50 ?? null,
    above_ma200: above200 ?? null,
    drawdown_from_high_pct: drawdown,
  }
}

async function cryptoLayersPayload(symbol) {
  const [newsR, etfR, tokR, tgeR, price, fut, candles] = await Promise.all([
    safeTimeout(dataApi.get('search/news', { q: symbol, limit: 10 }), 9000).catch(() => null),
    safeTimeout(dataApi.get('market/etf', { symbol }), 12_000).catch(() => null),
    safeTimeout(dataApi.get('token/tokenomics', { symbol }), 10_000).catch(() => null),
    safeTimeout(dataApi.get('market/tge', { q: symbol }), 9000).catch(() => null),
    cryptoSpotPrice(symbol).catch(() => null),
    okxFuturesRow(symbol).catch(() => null),
    okxKlines(symbol, '1d', 300).catch(() => []),
  ])

  const px = price ?? (candles.length ? num(candles[candles.length - 1].close) : null)
  const cycle = cycleLayer(candles)
  const news = (newsR?.data ?? []).slice(0, 8).map((n) => ({
    id: n.id,
    title: n.title,
    summary: n.summary ?? null,
    source: n.source ?? null,
    url: n.url ?? null,
    published_at: n.published_at ?? null,
    project_name: n.project_name ?? null,
  }))

  // ---- 现货 ETF 资金流（近 30 个已结算交易日）----
  const etfRows = (etfR?.data ?? []).filter((x) => x && x.settled !== false).sort((a, b) => a.timestamp - b.timestamp)
  const last30 = etfRows.slice(-30)
  const etfFlow30 = last30.length ? last30.reduce((s, x) => s + (num(x.flow_usd) ?? 0), 0) : null
  const etfTickers = Array.isArray(last30[last30.length - 1]?.etfs) ? last30[last30.length - 1].etfs.map((e) => e.ticker) : []

  // ---- 代币供应与解锁 ----
  const tokRows = (tokR?.data ?? []).filter((x) => x && x.timestamp)
  const tokLast = tokRows.length ? tokRows[tokRows.length - 1] : null
  const nextUnlock = tokRows.find((x) => x.timestamp * 1000 > Date.now()) ?? null
  const totalSupply = num(tokLast?.total_supply)
  const circulating = num(tokLast?.cumulative_unlocked_amount)

  // ---- 关联性：与 BTC / ETH / 同类 ----
  const peerList = [...new Set(['BTC', 'ETH', ...(CRYPTO_PEERS[symbol] ?? [])])].filter((s) => s !== symbol).slice(0, 4)
  const ownReturns = dailyReturns(candles)
  const peerSeries = await Promise.all(
    peerList.map((s) =>
      okxKlines(s, '1d', 300)
        .then((c) => ({ symbol: s, returns: dailyReturns(c) }))
        .catch(() => ({ symbol: s, returns: [] })),
    ),
  )
  const correlations = peerSeries
    .map((p) => {
      const pairs = alignReturns(ownReturns, p.returns)
      return { symbol: p.symbol, corr: pearson(pairs), beta: beta(pairs), points: pairs.length }
    })
    .filter((x) => x.corr != null)
    .sort((a, b) => Math.abs(b.corr) - Math.abs(a.corr))

  const cat = CRYPTO_CATEGORY[symbol] ?? '加密资产'
  const supplyTxt = totalSupply != null ? `${fmtLarge(totalSupply)} 枚` : null
  const circTxt = circulating != null ? `${fmtLarge(circulating)} 枚` : null
  const mcap = circulating != null && px != null ? circulating * px : null
  const desc = [
    `${symbol} 属于${cat}。`,
    px != null ? `现价约 $${px.toFixed(2)}。` : '',
    mcap != null ? `按已流通量估算市值约 $${fmtLarge(mcap)}。` : '',
    fut?.open_interest != null ? `全网合约持仓约 $${fmtLarge(fut.open_interest)}。` : '',
    etfFlow30 != null ? `现货 ETF 近 30 日${etfFlow30 >= 0 ? '净流入' : '净流出'} $${fmtLarge(Math.abs(etfFlow30))}${etfTickers.length ? `（${etfTickers.slice(0, 4).join(' / ')} 等）` : ''}。` : '该标的暂无现货 ETF。',
  ].filter(Boolean).join('')

  return {
    symbol,
    kind: 'crypto',
    timestamp: Date.now(),
    available: !!(news.length || px || candles.length),
    layers: {
      news: { items: news, count: news.length },
      background: {
        name: CRYPTO_NAME[symbol] ?? (/peg/i.test(tgeR?.data?.project_name ?? '') ? symbol : (tgeR?.data?.project_name ?? symbol)),
        symbol,
        exchange: tgeR?.data?.exchanges?.length ? `${tgeR.data.exchanges.length} 家主流交易所` : 'CEX / DEX',
        sector: cat,
        industry: '数字资产',
        location: null,
        website: null,
        description: desc,
        logo: null,
        price: px,
        day_change_pct: cycle && cycle.price && candles.length >= 2
          ? (candles[candles.length - 1].close / candles[candles.length - 2].close - 1) * 100
          : null,
        is_crypto: true,
        token: {
          total_supply: totalSupply,
          circulating,
          market_cap: mcap,
          listed_exchanges: tgeR?.data?.exchanges ?? [],
          etf_tickers: etfTickers,
          etf_flow_30d_usd: etfFlow30,
          open_interest_usd: num(fut?.open_interest),
          funding_rate: num(fut?.funding_rate),
          next_unlock_at: nextUnlock?.timestamp ?? null,
          next_unlock_amount: num(nextUnlock?.unlock_amount),
        },
      },
      correlation: { benchmark: 'BTC', items: correlations, is_crypto: true },
      cycle,
      debt_cycle: cryptoHarvestLayer({ fut, etfFlow30, cycle, price: px }),
    },
    financials: null,
  }
}

function fmtLarge(v) {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`
  return v.toFixed(2)
}

// 坑：equity-meta 的 day_change_percent 在盘前/盘后会混入延长时段价 → 统一用官方收盘口径
function officialChange(meta, candles) {
  try {
    const { equitySnapshot } = require('../lib/equitySession')
    const bars = (candles ?? []).map((b) => ({ t: Number(b.timestamp), o: num(b.open), h: num(b.high), l: num(b.low), c: num(b.close), v: num(b.volume) }))
      .filter((b) => b.t && b.c != null).sort((a, b) => a.t - b.t)
    const s = equitySnapshot(meta, bars, null)
    return s.change_pct ?? num(meta?.day_change_percent)
  } catch {
    return num(meta?.day_change_percent)
  }
}

async function fetchCandles(symbol, startDate) {
  const r = await safeTimeout(dataApi.get('equity/candles', { symbol, interval: 'day', start_date: startDate }), 12_000)
  return r?.data?.candles ?? []
}

function startDateNDaysAgo(days) {
  const d = new Date(Date.now() - days * 86400_000)
  return d.toISOString().slice(0, 10)
}

router.get('/', async (req, res) => {
  try {
    const symbol = (req.query.symbol || '').toString().toUpperCase()
    if (!symbol) return res.status(400).json({ error: 'symbol required' })
    const kind = (req.query.kind || '').toString().toLowerCase()
    const cacheKey = `${kind}:${symbol}`

    const hit = cache.get(cacheKey)
    if (hit && Date.now() - hit.at < TTL_MS) return res.json({ ...hit.value, cached: true })

    // 加密资产走同一套五层模板（消息/背景/关联/周期/资金收割）
    if (kind === 'perp' || kind === 'crypto') {
      const payload = await cryptoLayersPayload(symbol)
      if (cache.size > 200) cache.clear()
      cache.set(cacheKey, { at: Date.now(), value: payload })
      return res.json(payload)
    }

    const start = startDateNDaysAgo(420)
    const [metaR, profileR, metricsR, newsR, candles] = await Promise.all([
      safeTimeout(dataApi.get('equity/meta', { symbol }), 9000).catch(() => null),
      safeTimeout(dataApi.get('equity/profile', { symbol }), 9000).catch(() => null),
      safeTimeout(dataApi.get('equity/metrics', { symbol, limit: 1 }), 12_000).catch(() => null),
      safeTimeout(dataApi.get('search/news', { q: symbol, limit: 10 }), 9000).catch(() => null),
      fetchCandles(symbol, start).catch(() => []),
    ])

    const meta = metaR?.data?.[0] ?? null
    const profile = profileR?.data ?? null
    const metrics = metricsR?.data?.[0] ?? null
    const sector = profile?.sector ?? profile?.sic_sector ?? null
    const industry = profile?.industry ?? profile?.sic_industry ?? null

    // ---- correlation layer: vs market + sector ETF + same-sector peers ----
    const bench = sectorEtf(sector, industry)
    const peerList = [...new Set(['SPY', 'QQQ', bench, ...peerSymbols(symbol, sector, industry)])].filter(
      (s) => s !== symbol,
    )
    const ownReturns = dailyReturns(candles)
    const peerSeries = await Promise.all(
      peerList.slice(0, 5).map((s) =>
        fetchCandles(s, start)
          .then((c) => ({ symbol: s, returns: dailyReturns(c) }))
          .catch(() => ({ symbol: s, returns: [] })),
      ),
    )
    const correlations = peerSeries
      .map((p) => {
        const pairs = alignReturns(ownReturns, p.returns)
        return {
          symbol: p.symbol,
          corr: pearson(pairs),
          beta: beta(pairs),
          points: pairs.length,
        }
      })
      .filter((x) => x.corr != null)
      .sort((a, b) => Math.abs(b.corr) - Math.abs(a.corr))

    const news = (newsR?.data ?? []).slice(0, 8).map((n) => ({
      id: n.id,
      title: n.title,
      summary: n.summary,
      source: n.source ?? null,
      url: n.url ?? null,
      published_at: n.published_at ?? null,
      project_name: n.project_name ?? null,
    }))

    const payload = {
      symbol,
      timestamp: Date.now(),
      available: !!(meta || profile || metrics),
      layers: {
        news: { items: news, count: news.length },
        background: profile
          ? {
              name: profile.company_name ?? meta?.name ?? symbol,
              exchange: profile.exchange ?? null,
              sector,
              industry,
              sic_sector: profile.sic_sector ?? null,
              employees: profile.employee_count ?? null,
              listing_date: profile.listing_date ?? null,
              location: profile.location ?? null,
              website: profile.website_url ?? null,
              description: profile.description ?? null,
              logo: meta?.logo_url ?? null,
              price: num(meta?.price),
              day_change_pct: officialChange(meta, candles),
              is_etf: !profile.industry && !!meta?.name,
            }
          : meta
            ? { name: meta.name, logo: meta.logo_url, price: num(meta.price), day_change_pct: officialChange(meta, candles) }
            : null,
        correlation: { benchmark: bench, items: correlations },
        cycle: cycleLayer(candles),
        debt_cycle: debtLayer(metrics),
      },
      financials: metrics ? financialSnapshot(metrics) : null,
    }

    if (cache.size > 200) cache.clear()
    cache.set(cacheKey, { at: Date.now(), value: payload })
    res.json(payload)
  } catch (e) {
    console.error('equity-layers error', e)
    res.status(500).json({ error: e.message || 'equity layers failed' })
  }
})

module.exports = router
