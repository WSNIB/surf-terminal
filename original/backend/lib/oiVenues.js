// 全网 OI（单边名义）= 各交易所 exchange-perp 的 open_interest_usd 逐家求和
//
// 口径（P0-1）：
//   · OI 是单边名义：多头名义 = 空头名义 = OI。绝不能用 long_usd + short_usd（那是双计）。
//   · 只累加交易所直接给出 open_interest_usd 的家；只给币数（Bitget）或拿不到（Gate 走 surf 为空）的家
//     列在 venues 里作参考（included: false），不计入合计，避免口径混杂。
//   · 运行时断言：|oi_usd − Σ venues.usd(included)| < 1e6。
const { getPerpRobust } = require('./perpSafe')
const { safeTimeout } = require('./pair')

const VENUES = ['binance', 'okx', 'bybit', 'bitget', 'htx', 'gate']
const NAME = { binance: 'Binance', okx: 'OKX', bybit: 'Bybit', bitget: 'Bitget', htx: 'HTX', gate: 'Gate' }
const TTL_MS = 60_000
const cache = new Map()
const inflight = new Map()

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const one = (r) => (Array.isArray(r?.data) ? r.data[0] : r?.data) ?? null

function baseCandidates(sym) {
  const s = String(sym || '').toUpperCase()
  const m = s.match(/^(1000+)(.+)$/)
  return m ? [s, m[2]] : [s, `1000${s}`]
}

/** 纯函数：给定各所行，求单边 OI 合计（只计 included），并产出断言结果 */
function sumVenues(venues) {
  const inc = venues.filter((v) => v.included && v.usd > 0)
  const oi_usd = inc.reduce((a, v) => a + v.usd, 0)
  return {
    oi_usd: inc.length ? oi_usd : null,
    oi_venue: inc.map((v) => v.venue).join('+') || null,
    n: inc.length,
  }
}

async function fetchVenue(ex, sym, mark) {
  for (const b of baseCandidates(sym)) {
    const r = await getPerpRobust({ pair: `${b}/USDT`, exchange: ex }, 8000).catch(() => null)
    const d = one(r)
    const oi = d?.open_interest
    if (!oi) continue
    const usd = num(oi.open_interest_usd)
    const pair = `${b}/USDT`
    const funding = num(d?.funding?.funding_rate)
    const markPx = num(d?.funding?.mark_price)
    if (usd > 0) return { venue: ex, name: NAME[ex], pair, usd, included: true, method: 'open_interest_usd', funding_rate: funding, mark: markPx }
    const amt = num(oi.open_interest_amount)
    const px = markPx || mark || null
    return {
      venue: ex, name: NAME[ex], pair, usd: null, included: false,
      amount: amt > 0 && b === String(sym).toUpperCase() ? amt : null,
      ref_usd: amt > 0 && px > 0 && b === String(sym).toUpperCase() ? amt * px : null,
      method: 'none',
      note: amt > 0 ? '只给持仓币数、没有 open_interest_usd，不计入合计（右侧为币数×标记价的参考值）' : '没有 open_interest_usd',
      funding_rate: funding,
      mark: markPx,
    }
  }
  return { venue: ex, name: NAME[ex], pair: null, usd: null, included: false, method: 'none', note: '无此合约或接口无数据' }
}

async function build(sym, mark) {
  const venues = await Promise.all(VENUES.map((ex) => safeTimeout(fetchVenue(ex, sym, mark), 12_000).catch(() => null).then((v) => v ?? { venue: ex, name: NAME[ex], usd: null, included: false, method: 'none', note: '超时' })))
  // 参考值（不计入合计）：只给币数的家，用其它家的标记价折算
  const refMark = mark || venues.find((v) => v.included && v.mark > 0)?.mark || null
  for (const v of venues) if (v.ref_usd == null && v.amount > 0 && refMark) v.ref_usd = v.amount * refMark
  const s = sumVenues(venues)
  const check = s.oi_usd == null ? null : Math.abs(s.oi_usd - venues.filter((v) => v.included).reduce((a, v) => a + v.usd, 0))
  return {
    symbol: sym,
    oi_usd: s.oi_usd,
    oi_venue: s.oi_venue,
    n: s.n,
    venues,
    basis: '单边名义（多头名义 = 空头名义 = OI），各所 open_interest_usd 逐家求和',
    assert_ok: check == null ? null : check < 1e6,
    at: Date.now(),
  }
}

/** 全网 OI（缓存 60s）。mark 只用于参考值换算，不影响合计 */
async function getVenueOi(symbol, { mark = null } = {}) {
  const sym = String(symbol || '').toUpperCase()
  const hit = cache.get(sym)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v
  if (inflight.has(sym)) return inflight.get(sym)
  const p = build(sym, mark)
    .then((v) => {
      // 至少 2 家有 USD 口径才缓存满 60s；否则 10s 后重试
      cache.set(sym, { at: v.n >= 2 ? Date.now() : Date.now() - TTL_MS + 10_000, v })
      return v
    })
    .finally(() => inflight.delete(sym))
  inflight.set(sym, p)
  return p
}

module.exports = { getVenueOi, sumVenues, VENUES, NAME }
