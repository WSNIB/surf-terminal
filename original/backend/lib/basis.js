// 基差拆分（P0-4）：
//   basis_vs_close_pct = mark / spot.close − 1（最近官方收盘）
//   basis_vs_ext_pct   = mark / ext_hours.last − 1（盘前 / 盘后 / 夜盘最新成交）
//   basis_anchor       = basis_pct 实际用的锚价：'last'（盘中现价 / 加密现货）| 'ext'（盘前盘后价）| 'close'（官方收盘，拿不到盘后价时）
//   basis_session      = 'regular' | 'pre' | 'post'（休市夜盘归到 post，session_detail 保留原值）
//   展示用：盘中 → vs 现价（spot.last）；盘前 / 盘后 → vs 盘后价（ext.last）
const pct = (a, b) => (a > 0 && b > 0 ? (a / b - 1) * 100 : null)
const r3 = (v) => (v == null ? null : +v.toFixed(3))

/**
 * @param mark     永续标记价
 * @param last     spot.last（盘中 = 最新成交）
 * @param close    spot.close（最近官方收盘；加密为 null）
 * @param ext      { session, last } 盘前 / 盘后 / 夜盘价
 * @param session  正股当前价格所属时段：regular / pre / post / closed；加密传 null
 */
function basisSplit({ mark, last = null, close = null, ext = null, session = null }) {
  const crypto = session == null
  const sess = crypto || session === 'regular' ? 'regular' : session === 'pre' ? 'pre' : 'post'
  const vsClose = pct(mark, close)
  const vsExt = ext?.last ? pct(mark, ext.last) : null
  const vsLive = pct(mark, last)
  // 展示口径：盘中 vs 现价；非盘中 vs 盘后价（拿不到盘后价时退回 vs 收盘）
  const anchor = sess === 'regular' ? (vsLive != null ? 'last' : vsClose != null ? 'close' : null) : vsExt != null ? 'ext' : vsClose != null ? 'close' : null
  const shown = anchor === 'last' ? vsLive : anchor === 'ext' ? vsExt : anchor === 'close' ? vsClose : null
  const label = anchor === 'last' ? 'vs 现价' : anchor === 'ext' ? (sess === 'pre' ? 'vs 盘前价' : 'vs 盘后价') : anchor === 'close' ? 'vs 收盘价' : '—'
  return {
    basis_vs_close_pct: r3(vsClose),
    basis_vs_ext_pct: r3(vsExt),
    basis_vs_live_pct: r3(vsLive),
    basis_pct: r3(shown),
    basis_anchor: anchor,
    basis_anchor_px: anchor === 'last' ? last : anchor === 'ext' ? ext.last : anchor === 'close' ? close : null,
    basis_session: sess,
    basis_label: label,
    session_detail: session ?? '24/7',
  }
}

module.exports = { basisSplit }
