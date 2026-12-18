// 美股时段 & 官方收盘口径（对应 FAQ 的三个坑）
//  1. 当日 K 线为空：equity-candles 当天可能没有日线 → 当天用 equity-meta，日线等收盘后再取
//  2. 官方收盘 ≠ 最后成交：涨跌幅统一用官方收盘（日线 close）；盘后 / 盘前价单独存
//  3. 盘前价混入：equity-meta 的 price 在盘前 / 盘后仍会更新 → 用 price_timestamp 判断时段
// 注：未内置交易所假日表，假日会被当作普通工作日（日线缺失时会显示"未入库"）

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
})
function etParts(sec) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]))
  const hh = Number(p.hour) % 24
  return { date: `${p.year}-${p.month}-${p.day}`, wk: p.weekday, mins: hh * 60 + Number(p.minute) }
}
const SESSION_LABEL = { pre: '盘前', regular: '盘中', post: '盘后', closed: '休市' }
function sessionOf(sec) {
  if (!sec) return null
  const { wk, mins } = etParts(sec)
  if (wk === 'Sat' || wk === 'Sun') return 'closed'
  if (mins >= 240 && mins < 570) return 'pre'
  if (mins >= 570 && mins < 960) return 'regular'
  if (mins >= 960 && mins < 1200) return 'post'
  return 'closed'
}
// 日线时间戳一般是当日 00:00 ET（或 UTC 午夜），+6h 后再取 ET 日期最稳
const barDate = (t) => etParts(t + 6 * 3600).date
const md = (d) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '')

/**
 * @param meta  equity-meta 单条（price / price_timestamp / day_change_percent）
 * @param bars  equity-candles 日线 [{t,o,h,l,c,v}] 升序
 * @param cdMeta equity-candles 外层字段（latest_price_available / latest_price）
 */
function equitySnapshot(meta, bars, cdMeta, nowSec = Math.floor(Date.now() / 1000)) {
  const now = etParts(nowSec)
  const nowSession = sessionOf(nowSec)
  const weekday = !['Sat', 'Sun'].includes(now.wk)
  const today = now.date
  const afterClose = weekday && now.mins >= 960
  const duringDay = weekday && now.mins >= 570 && now.mins < 960

  // 盘中出现的"今日日线"是未完成的 K，不能当官方收盘
  let partial = null
  let official = bars
  if (bars.length && barDate(bars[bars.length - 1].t) === today && !afterClose) {
    partial = bars[bars.length - 1]
    official = bars.slice(0, -1)
  }
  const last = official[official.length - 1] ?? null
  const prev = official[official.length - 2] ?? null
  const lastDate = last ? barDate(last.t) : null
  const todayBar = weekday && (afterClose || duringDay)
    ? (afterClose ? (lastDate === today ? 'ok' : 'missing') : partial ? 'partial_excluded' : 'missing_intraday')
    : 'n/a'

  const price = meta?.price != null ? Number(meta.price) : null
  const pts = meta?.price_timestamp != null ? Number(meta.price_timestamp) : null
  const priceSession = sessionOf(pts)
  // 前一个"官方收盘"：今日之前最后一根完整日线
  const closeBeforeToday = [...official].reverse().find((b) => barDate(b.t) < today) ?? null

  let change_pct = null
  let change_basis = ''
  let quality = 'official'
  if (priceSession === 'regular' && price != null && closeBeforeToday) {
    change_pct = (price / closeBeforeToday.c - 1) * 100
    change_basis = `盘中成交价 vs ${md(barDate(closeBeforeToday.t))} 官方收盘`
    quality = 'live'
  } else if (todayBar === 'missing' && price != null && closeBeforeToday) {
    // 收盘后但当日日线未入库：只能暂用 equity-meta（含盘后成交），显式标注
    change_pct = (price / closeBeforeToday.c - 1) * 100
    change_basis = `今日官方收盘未入库，暂用 equity-meta（${SESSION_LABEL[priceSession] ?? ''}价）vs ${md(barDate(closeBeforeToday.t))} 收盘`
    quality = 'approx'
  } else if (last && prev) {
    change_pct = (last.c / prev.c - 1) * 100
    change_basis = `${md(lastDate)} 官方收盘 vs ${md(barDate(prev.t))} 官方收盘`
  }

  // 盘前 / 盘后 / 夜盘价：单独存，与最近官方收盘比
  const ext = price != null && priceSession && priceSession !== 'regular' && last
    ? { price, session: priceSession, label: SESSION_LABEL[priceSession], ts: pts, vs_close_pct: (price / last.c - 1) * 100, close_ref: last.c, close_date: lastDate }
    : null

  const metaPct = meta?.day_change_percent != null ? Number(meta.day_change_percent) : null
  return {
    now_session: nowSession,
    now_label: SESSION_LABEL[nowSession],
    price,
    price_ts: pts,
    price_session: priceSession,
    price_session_label: SESSION_LABEL[priceSession] ?? null,
    official_close: last?.c ?? null,
    official_date: lastDate,
    prev_official_close: prev?.c ?? null,
    prev_official_date: prev ? barDate(prev.t) : null,
    change_pct,
    change_basis,
    change_quality: quality,
    ext,
    meta_change_pct: metaPct,
    meta_mixed: metaPct != null && priceSession !== 'regular',
    today_bar: todayBar,
    candles_latest_available: cdMeta?.latest_price_available ?? null,
    official_bars: official,
  }
}

module.exports = { equitySnapshot, sessionOf, etParts, SESSION_LABEL, barDate }
