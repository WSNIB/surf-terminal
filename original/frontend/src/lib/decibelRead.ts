// ============================================================================
//  Decibel 链上读取 (on-chain read-only views)
// ----------------------------------------------------------------------------
//  通过 Aptos 全节点的 /view 接口，直接读取 Decibel 永续合约的「真实持仓」。
//  与下单不同，这里完全只读：不签名、不花 gas、不接触私钥。
//
//  用到的合约 view 函数（已在主网核实）：
//    perp_engine::has_position(sub, market)              -> bool   （安全闸门，未初始化账户也返回 false）
//    perp_engine::get_position_size(sub, market)         -> u64    （链上数量，按 sz_decimals）
//    perp_engine::get_position_is_long(sub, market)      -> bool
//    perp_engine::get_position_avg_price(sub, market)    -> u64    （均价，6 位小数）
//    perp_engine::is_position_liquidatable(sub, market)  -> bool
//    perp_engine::get_isolated_position_total_collateral_value(sub, market) -> i64
//    perp_engine::get_position_unrealized_funding_cost(sub, market)         -> i64
//    dex_accounts::primary_subaccount(user)              -> address（钱包主账户 → 交易子账户）
// ============================================================================

import { getMarketAddr, marketForSymbol, PX_DECIMALS, DECIBEL_PACKAGE } from './decibel'

// 默认主网全节点；如命中公共节点限流，可在 localStorage 写入 vs:aptos:fullnode 覆盖（例如带 API Key 的 Geomi 端点）
function fullnodeBase(): string {
  try {
    const custom = localStorage.getItem('vs:aptos:fullnode')
    if (custom && /^https?:\/\//.test(custom)) return custom.replace(/\/+$/, '')
  } catch { /* noop */ }
  return 'https://fullnode.mainnet.aptoslabs.com/v1'
}

async function view<T = unknown>(fn: string, args: unknown[], typeArgs: string[] = []): Promise<T | null> {
  try {
    const res = await fetch(`${fullnodeBase()}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ function: `${DECIBEL_PACKAGE}::${fn}`, type_arguments: typeArgs, arguments: args }),
    })
    if (!res.ok) return null // 未初始化账户会返回 4008，视作「无此数据」
    return (await res.json()) as T
  } catch {
    return null
  }
}

// Aptos 自定义有符号整数（i64/i128）在 /view 里可能序列化为字符串或 {value,negative} 对象，做防御式归一化。
function parseSigned(x: unknown): number | null {
  if (x == null) return null
  if (typeof x === 'number') return x
  if (typeof x === 'string') return Number(x)
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>
    const negFlag = o.negative ?? o.neg ?? o.is_negative
    const raw = o.value ?? o.magnitude ?? o.bits ?? o.v
    if (raw != null) {
      let n = Number(raw)
      if (!Number.isFinite(n)) return null
      // 无显式符号但数值接近 2^64 → 按二进制补码还原负数
      if (negFlag == null && n > 9.223372036854776e18) n -= 1.8446744073709552e19
      return negFlag === true ? -Math.abs(n) : n
    }
  }
  return null
}

function num1(r: unknown): number | null {
  if (Array.isArray(r) && r.length) return Number(r[0])
  return null
}
function bool1(r: unknown): boolean | null {
  if (Array.isArray(r) && r.length) return r[0] === true || r[0] === 'true'
  return null
}

export interface ChainPosition {
  symbol: string
  market: string
  isLong: boolean
  size: number // 人类数量
  avgPrice: number // 均价（USD）
  notionalUsd: number // size * avgPrice
  liquidatable: boolean | null
  collateralUsd: number | null
  unrealizedFundingUsd: number | null // 正=已支出的资金费
}

/** 钱包主账户 → Decibel 交易子账户地址。 */
export async function resolvePrimarySubaccount(userAddr: string): Promise<string | null> {
  const r = await view<[string]>('dex_accounts::primary_subaccount', [userAddr])
  return Array.isArray(r) && r[0] ? String(r[0]) : null
}

/** 读取某交易子账户在给定标的上的真实持仓（无持仓返回 null）。 */
export async function fetchChainPosition(subaccount: string, symbol: string): Promise<ChainPosition | null> {
  const mp = marketForSymbol(symbol)
  if (!mp || !subaccount) return null
  const marketAddr = getMarketAddr(mp.market)

  const hp = await view<[boolean]>('perp_engine::has_position', [subaccount, marketAddr])
  if (bool1(hp) !== true) return null

  const [sizeR, longR, avgR, liqR, collR, fundR] = await Promise.all([
    view('perp_engine::get_position_size', [subaccount, marketAddr]),
    view('perp_engine::get_position_is_long', [subaccount, marketAddr]),
    view('perp_engine::get_position_avg_price', [subaccount, marketAddr]),
    view('perp_engine::is_position_liquidatable', [subaccount, marketAddr]),
    view('perp_engine::get_isolated_position_total_collateral_value', [subaccount, marketAddr]),
    view('perp_engine::get_position_unrealized_funding_cost', [subaccount, marketAddr]),
  ])

  const sizeChain = num1(sizeR) ?? 0
  const size = sizeChain / 10 ** mp.sz_decimals
  const avgPrice = (num1(avgR) ?? 0) / 10 ** PX_DECIMALS
  const coll = Array.isArray(collR) && collR.length ? parseSigned(collR[0]) : null
  const fund = Array.isArray(fundR) && fundR.length ? parseSigned(fundR[0]) : null

  return {
    symbol: symbol.toUpperCase(),
    market: mp.market,
    isLong: bool1(longR) ?? true,
    size,
    avgPrice,
    notionalUsd: size * avgPrice,
    liquidatable: bool1(liqR),
    collateralUsd: coll != null ? coll / 1e6 : null,
    unrealizedFundingUsd: fund != null ? fund / 1e6 : null,
  }
}

/** 批量读取多个标的的真实持仓。 */
export async function fetchChainPositions(subaccount: string, symbols: string[]): Promise<ChainPosition[]> {
  const out: ChainPosition[] = []
  for (const s of symbols) {
    const p = await fetchChainPosition(subaccount, s).catch(() => null)
    if (p) out.push(p)
  }
  return out
}
