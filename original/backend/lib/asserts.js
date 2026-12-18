// 返回前的运行时断言（验收标准）
//   sum(long) <= oi_usd; sum(short) <= oi_usd; |total − Σrows| < 1; oi_delta_venue == oi_venue;
//   每档 remaining_usd = usd × (1 − swept_frac)；|oi_usd − Σvenues| < 1e6
// 断言失败不抛异常（不让页面整块挂掉），而是把失败写进响应的 asserts 字段并打 warn 日志，便于发现与排查。

const TOL_TOTAL = 1 // 美元
const TOL_OI = 1e6
const TOL_SIDE = 1.000001 // 浮点余量

const sum = (rows, k = 'usd') => (rows ?? []).reduce((a, r) => a + (Number(r?.[k]) || 0), 0)

function createAsserts(scope) {
  const failures = []
  const passed = []
  const rec = (name, ok, detail) => {
    if (ok === null) return // 数据缺失 → 不判定
    ;(ok ? passed : failures).push(ok ? name : `${name}：${detail}`)
  }
  return {
    /** 燃料是持仓子集：某侧合计不得超过 OI */
    sideLeOi(side, sideSum, oi) {
      if (!(oi > 0) || sideSum == null) return rec(`${side}<=oi`, null)
      rec(`${side}<=oi`, sideSum <= oi * TOL_SIDE, `${side} 合计 ${Math.round(sideSum)} > OI ${Math.round(oi)}`)
    },
    /** 合计必须等于各行之和 */
    totalEqRows(name, total, rows, k = 'usd') {
      if (total == null) return rec(`${name}.total`, null)
      const s = sum(rows, k)
      rec(`${name}.total`, Math.abs(total - s) < TOL_TOTAL, `total ${total} ≠ Σrows.${k} ${s}`)
    },
    /** 每档 remaining = usd × (1 − swept_frac) */
    remaining(name, rows) {
      for (const [i, r] of (rows ?? []).entries()) {
        const exp = r.usd * (1 - (r.swept_frac ?? 0))
        if (Math.abs(r.remaining_usd - exp) >= TOL_TOTAL) return rec(`${name}.remaining`, false, `第 ${i} 档 remaining ${r.remaining_usd} ≠ usd×(1−frac) ${exp}`)
      }
      rec(`${name}.remaining`, true)
    },
    /** OI 与 OI 变化必须同一交易所 */
    sameVenue(name, oiVenue, deltaVenue) {
      if (!oiVenue || !deltaVenue) return rec(`${name}.venue`, null)
      rec(`${name}.venue`, String(oiVenue).toLowerCase() === String(deltaVenue).toLowerCase(), `oi_venue ${oiVenue} ≠ oi_delta_venue ${deltaVenue}`)
    },
    /** 全网 OI = 各所之和 */
    oiEqVenues(oi, venues) {
      if (oi == null) return rec('oi=Σvenues', null)
      const s = (venues ?? []).filter((v) => v.included).reduce((a, v) => a + v.usd, 0)
      rec('oi=Σvenues', Math.abs(oi - s) < TOL_OI, `oi ${oi} ≠ Σvenues ${s}`)
    },
    /** 任意布尔断言 */
    check(name, ok, detail) {
      rec(name, ok, detail)
    },
    result() {
      const out = { ok: failures.length === 0, passed: passed.length, failures }
      if (failures.length) console.warn(`[assert] ${scope} 失败 ${failures.length} 项：`, failures.join(' | '))
      return out
    },
  }
}

module.exports = { createAsserts, sum, TOL_TOTAL, TOL_OI }
