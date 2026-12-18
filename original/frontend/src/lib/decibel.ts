// ============================================================================
//  Decibel 合约工具 (on-chain helpers for Decibel perp DEX on Aptos)
// ----------------------------------------------------------------------------
//  纯客户端：仅构造交易载荷与地址，不发起任何网络请求、不接触私钥。
//  所有签名由 Petra 钱包在扩展内部完成。
// ============================================================================

import { AccountAddress, createObjectAddress, MoveString } from '@aptos-labs/ts-sdk'

export const DECIBEL_PACKAGE =
  '0x50ead22afd6ffd9769e3b3d6e0e64a2a350d68e8b102c4e72e33d0b8cfdfdb06' // mainnet

export const APTOS_MAINNET_CHAIN_ID = 1

// 价格统一 6 位小数 (USDC)
export const PX_DECIMALS = 6

// 各市场参数（来自 Decibel 文档；如治理变更应以 /v1/markets 为准）
export interface MarketParam {
  market: string      // 合约市场名，如 "BTC/USD"
  sz_decimals: number
  min_size: number    // chain units
  lot_size: number    // chain units
  tick_size: number   // chain units (px, 6dp)
}

export const MARKETS: Record<string, MarketParam> = {
  BTC:  { market: 'BTC/USD',  sz_decimals: 8, min_size: 2000,   lot_size: 1000,   tick_size: 100000 },
  ETH:  { market: 'ETH/USD',  sz_decimals: 8, min_size: 50000,  lot_size: 10000,  tick_size: 100000 },
  SOL:  { market: 'SOL/USD',  sz_decimals: 7, min_size: 200000, lot_size: 10000,  tick_size: 10000 },
  APT:  { market: 'APT/USD',  sz_decimals: 5, min_size: 100000, lot_size: 10000,  tick_size: 100 },
  BNB:  { market: 'BNB/USD',  sz_decimals: 7, min_size: 20000,  lot_size: 10000,  tick_size: 10000 },
  DOGE: { market: 'DOGE/USD', sz_decimals: 4, min_size: 200000, lot_size: 10000,  tick_size: 10 },
  SUI:  { market: 'SUI/USD',  sz_decimals: 5, min_size: 100000, lot_size: 10000,  tick_size: 100 },
  XRP:  { market: 'XRP/USD',  sz_decimals: 5, min_size: 100000, lot_size: 10000,  tick_size: 100 },
  HYPE: { market: 'HYPE/USD', sz_decimals: 6, min_size: 50000,  lot_size: 10000,  tick_size: 1000 },
  ZEC:  { market: 'ZEC/USD',  sz_decimals: 7, min_size: 50000,  lot_size: 10000,  tick_size: 10000 },
}

// ---- 运行时动态清单 --------------------------------------------------------
//  Decibel 实际上线了 60 个永续（加密 + 传统金融/商品，如 SKHYNIX / GOLD / SPY /
//  NVDA / MSTR…）。上面的静态表只是最小兜底；真正的完整清单通过
//  loadDecibelMarkets() 从后端 /api/decibel-markets 拉取（后端再从链上枚举），
//  合并进下面的运行时缓存。marketForSymbol 优先读取运行时缓存。
const RUNTIME_MARKETS: Record<string, MarketParam> = {}
export const MARKET_LEVERAGE: Record<string, number> = {}
let marketsLoaded = false
let loadPromise: Promise<void> | null = null

/** 已知的全部可交易标的（运行时优先，回退到静态兜底）。 */
export function allMarketSymbols(): string[] {
  return Array.from(new Set([...Object.keys(RUNTIME_MARKETS), ...Object.keys(MARKETS)])).sort()
}

export function decibelMarketsReady(): boolean {
  return marketsLoaded
}

/**
 * 从后端拉取 Decibel 完整永续清单并写入运行时缓存。
 * 幂等：多次调用共用同一个进行中的 Promise；失败静默（保留静态兜底）。
 */
export function loadDecibelMarkets(apiUrl: string): Promise<void> {
  if (marketsLoaded) return Promise.resolve()
  if (loadPromise) return loadPromise
  loadPromise = fetch(apiUrl)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const list: any[] = data?.markets ?? []
      for (const m of list) {
        const sym = String(m?.symbol ?? '').toUpperCase()
        if (!sym || !m?.market) continue
        if (![m.sz_decimals, m.min_size, m.lot_size, m.tick_size].every(Number.isFinite)) continue
        RUNTIME_MARKETS[sym] = {
          market: m.market,
          sz_decimals: Number(m.sz_decimals),
          min_size: Number(m.min_size),
          lot_size: Number(m.lot_size),
          tick_size: Number(m.tick_size),
        }
        if (m.max_leverage != null) MARKET_LEVERAGE[sym] = Number(m.max_leverage)
      }
      if (list.length) marketsLoaded = true
    })
    .catch(() => {
      /* 保留静态兜底 */
    })
    .finally(() => {
      loadPromise = null
    })
  return loadPromise
}

/** Decibel 是否支持该现货标的的永续合约。 */
export function marketForSymbol(symbol: string): MarketParam | null {
  const key = symbol?.toUpperCase()
  if (!key) return null
  return RUNTIME_MARKETS[key] ?? MARKETS[key] ?? null
}

/** 该标的的最大杠杆（若已从链上加载）。 */
export function maxLeverageForSymbol(symbol: string): number | null {
  const key = symbol?.toUpperCase()
  return key ? MARKET_LEVERAGE[key] ?? null : null
}

// ---- 地址推导 --------------------------------------------------------------

export function getPerpEngineGlobalAddress(): AccountAddress {
  return createObjectAddress(
    AccountAddress.fromString(DECIBEL_PACKAGE),
    new TextEncoder().encode('GlobalPerpEngine'),
  )
}

export function getMarketAddr(marketName: string): string {
  const perpEngineGlobal = getPerpEngineGlobalAddress()
  const nameBytes = new MoveString(marketName).bcsToBytes()
  return createObjectAddress(perpEngineGlobal, nameBytes).toString()
}

// ---- 价格 / 数量取整 -------------------------------------------------------

/** 人类价格 → 链上整数，并对齐 tick。 */
export function toChainPrice(humanPrice: number, mp: MarketParam): number {
  const raw = Math.round(humanPrice * 10 ** PX_DECIMALS)
  const aligned = Math.round(raw / mp.tick_size) * mp.tick_size
  return aligned
}

/** 人类数量 → 链上整数，向下对齐 lot，并保证 ≥ min_size。 */
export function toChainSize(humanSize: number, mp: MarketParam): number {
  const raw = Math.floor(humanSize * 10 ** mp.sz_decimals)
  let aligned = Math.floor(raw / mp.lot_size) * mp.lot_size
  if (aligned < mp.min_size) aligned = mp.min_size
  return aligned
}

/** 根据名义价值(USD)与价格计算可用的链上数量。 */
export function sizeFromNotional(notionalUsd: number, price: number, mp: MarketParam): number {
  if (!price || price <= 0) return mp.min_size
  return toChainSize(notionalUsd / price, mp)
}

/** 链上数量 → 人类可读。 */
export function chainSizeToHuman(chainSize: number, mp: MarketParam): number {
  return chainSize / 10 ** mp.sz_decimals
}

// ---- 交易载荷构造 (仅白名单内的函数) ---------------------------------------

const TIF_GTC = 0
const TIF_IOC = 2

export interface EntryOrderArgs {
  subaccount: string
  marketAddr: string
  isBuy: boolean
  priceChain: number     // 限价（IOC 时作为可成交保护价）
  sizeChain: number
  tpTriggerChain?: number | null
  slTriggerChain?: number | null
  clientOrderId?: string | null
  reduceOnly?: boolean
}

/**
 * 构造开仓 / 平仓下单载荷（place_order_to_subaccount）。
 * 入场使用 IOC 即时成交；可附带止盈/止损触发价（限价用触发价兜底）。
 */
export function buildPlaceOrderPayload(a: EntryOrderArgs) {
  return {
    function: `${DECIBEL_PACKAGE}::dex_accounts_entry::place_order_to_subaccount`,
    typeArguments: [],
    functionArguments: [
      a.subaccount,
      a.marketAddr,
      a.priceChain,
      a.sizeChain,
      a.isBuy,
      TIF_IOC,
      !!a.reduceOnly,
      a.clientOrderId ?? null,
      null,                                   // stop_price
      a.tpTriggerChain ?? null,               // tp_trigger
      a.tpTriggerChain ?? null,               // tp_limit (用触发价兜底)
      a.slTriggerChain ?? null,               // sl_trigger
      a.slTriggerChain ?? null,               // sl_limit
      null,                                   // builder_address
      null,                                   // builder_fees
    ],
  }
}

/** 平仓：反向 reduce-only IOC 单。 */
export function buildClosePayload(args: {
  subaccount: string
  marketAddr: string
  positionIsLong: boolean
  priceChain: number
  sizeChain: number
}) {
  return buildPlaceOrderPayload({
    subaccount: args.subaccount,
    marketAddr: args.marketAddr,
    isBuy: !args.positionIsLong, // 多头平仓 = 卖出
    priceChain: args.priceChain,
    sizeChain: args.sizeChain,
    reduceOnly: true,
    clientOrderId: `close-${Date.now()}`,
  })
}

/** 为已有持仓单独挂止盈止损。 */
export function buildTpSlPayload(args: {
  subaccount: string
  marketAddr: string
  tpTriggerChain?: number | null
  slTriggerChain?: number | null
  sizeChain?: number | null
}) {
  return {
    function: `${DECIBEL_PACKAGE}::dex_accounts_entry::place_tp_sl_order_for_position`,
    typeArguments: [],
    functionArguments: [
      args.subaccount,
      args.marketAddr,
      args.tpTriggerChain ?? null,  // tp_trigger
      args.tpTriggerChain ?? null,  // tp_limit
      args.sizeChain ?? null,       // tp_size
      args.slTriggerChain ?? null,  // sl_trigger
      args.slTriggerChain ?? null,  // sl_limit
      args.sizeChain ?? null,       // sl_size
      null,                         // builder_address
      null,                         // builder_fees
    ],
  }
}

/** 创建 Decibel 交易账户（不涉及任何资金转移）。 */
export function buildCreateSubaccountPayload() {
  return {
    function: `${DECIBEL_PACKAGE}::dex_accounts_entry::create_new_subaccount`,
    typeArguments: [],
    functionArguments: [],
  }
}

// 给入场加一点滑点保护（IOC 限价相对市价偏移）。
export function protectedEntryPrice(mark: number, isBuy: boolean, slipBps = 30): number {
  const f = isBuy ? 1 + slipBps / 10000 : 1 - slipBps / 10000
  return mark * f
}

export { TIF_GTC, TIF_IOC }
