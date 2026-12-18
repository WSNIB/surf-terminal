// 一级市场数据：融资事件、热度项目、代币解锁、TGE 状态。
// 全部来自 Surf data API（search/fundraising、heatscore/projects、
// token/tokenomics、market/tge），无任何模拟数据。
const { Router } = require('express')
const { dataApi } = require('@surf-ai/sdk/server')
const { safeTimeout } = require('../lib/pair')

const router = Router()
const TTL_MS = 120_000
const cache = new Map()

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null)

async function fundraising(limit = 20) {
  const r = await safeTimeout(dataApi.get('search/fundraising', { limit }), 9000)
  return (r?.data ?? []).map((x) => ({
    id: x.id,
    title: x.title ?? '',
    summary: x.summary ?? '',
    importance: num(x.importance),
    event_at: x.event_at ?? x.published_at ?? null,
    source_type: x.source?.type ?? null,
    source_url: x.source?.url ?? null,
    source_name: x.source?.name ?? null,
    source_count: x.source_count ?? 1,
  }))
}

async function hotProjects(limit = 20) {
  const r = await safeTimeout(dataApi.get('heatscore/projects', { limit }), 9000)
  return (r?.data ?? []).map((x) => ({
    rank: x.rank ?? null,
    symbol: x.symbol ?? null,
    name: x.name ?? null,
    logo: x.logo ?? null,
    heat_score: num(x.heat_score),
    heat_change: num(x.heat_score_change_vs_previous_percent_by_range?.['24h']),
    price: num(x.price),
    change_1h: num(x.price_change_percent?.['1h']),
    change_24h: num(x.price_change_percent?.['24h']),
    change_7d: num(x.price_change_percent?.['7d']),
    volume_24h: num(x.volume_24h),
    open_interest: num(x.open_interest),
    liq_long_24h: num(x.liquidation_long_24h),
    liq_short_24h: num(x.liquidation_short_24h),
    state: x.core_state?.state ?? null,
    state_reason: x.core_state?.reason ?? null,
    driver: x.driver ?? null,
    ai_summary: x.ai_summary?.zh ?? x.ai_summary?.en ?? null,
  }))
}

async function unlocks(symbol) {
  if (!symbol) return []
  const r = await safeTimeout(dataApi.get('token/tokenomics', { symbol }), 8000)
  const now = Math.floor(Date.now() / 1000)
  const rows = (r?.data ?? [])
    .filter((x) => x && x.timestamp)
    .sort((a, b) => a.timestamp - b.timestamp)
  const future = rows.filter((x) => x.timestamp > now).slice(0, 6)
  const past = rows.filter((x) => x.timestamp <= now).slice(-1)
  return [...past, ...future].map((x) => ({
    timestamp: x.timestamp,
    unlock_amount: num(x.unlock_amount),
    cumulative_unlocked_amount: num(x.cumulative_unlocked_amount),
    total_supply: num(x.total_supply),
    unlocked_percent: num(x.unlocked_percent),
    allocations: (x.allocations ?? []).map((a) => ({ name: a.name, amount: num(a.amount) })),
    is_future: x.timestamp > now,
  }))
}

async function tge(symbol) {
  if (!symbol) return null
  const r = await safeTimeout(dataApi.get('market/tge', { q: symbol }), 8000)
  const d = r?.data
  if (!d) return null
  return {
    status: d.current_status ?? null,
    exchanges: d.exchanges ?? [],
    last_event_time: d.last_event_time ?? null,
    project_name: d.project_name ?? null,
  }
}

router.get('/', async (req, res) => {
  try {
    const symbol = (req.query.symbol || '').toString().toUpperCase() || null
    const key = symbol ?? 'all'
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < TTL_MS) return res.json({ ...hit.value, cached: true })

    const [fund, hot, unlockRows, tgeInfo] = await Promise.all([
      fundraising(24).catch(() => []),
      hotProjects(24).catch(() => []),
      unlocks(symbol).catch(() => []),
      tge(symbol).catch(() => null),
    ])

    const payload = {
      level: 'primary',
      symbol,
      timestamp: Date.now(),
      fundraising: fund,
      hot_projects: hot,
      unlocks: unlockRows,
      tge: tgeInfo,
      available: fund.length > 0 || hot.length > 0,
    }
    if (cache.size > 100) cache.clear()
    cache.set(key, { at: Date.now(), value: payload })
    res.json(payload)
  } catch (e) {
    console.error('primary-market error', e)
    res.status(500).json({ error: e.message || 'primary market failed' })
  }
})

module.exports = router
