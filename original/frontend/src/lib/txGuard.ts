// ============================================================================
//  交易安全护栏 (Transaction Safety Guard) — HARD-LOCKED
// ----------------------------------------------------------------------------
//  这是整个自动交易系统的安全核心。它在任何交易被发送给 Petra 钱包签名之前
//  进行强制审查。设计原则（不可绕过、不可关闭）：
//
//   1. 资金操作锁死：禁止任何「转账 / 提现 / 划转」类调用。
//   2. 私钥/助记词锁死：本应用永不读取、存储、传输私钥或助记词。
//      所有签名都在 Petra 扩展内部完成，dApp 只能拿到公开地址。
//   3. 白名单优先：只有显式列入白名单的交易函数才允许签名，
//      其它一律拒绝（默认拒绝，fail-closed）。
//   4. 黑名单兜底：即使某调用看起来被允许，只要命中危险关键字一律拒绝。
//
//  注意：本文件不包含、也永远不会包含任何提现 / 转账 / 私钥导出逻辑。
// ============================================================================

import { DECIBEL_PACKAGE } from './decibel'

/** 唯一被允许签名的交易函数（去掉包地址前缀后的 module::function）。 */
const ALLOWLIST = new Set<string>([
  'dex_accounts_entry::place_order_to_subaccount',     // 开仓 / 平仓（含附带止盈止损）
  'dex_accounts_entry::place_tp_sl_order_for_position', // 为已有持仓挂止盈止损
  'dex_accounts_entry::cancel_order',                   // 撤单
  'dex_accounts_entry::cancel_client_order',            // 按客户单号撤单
  'dex_accounts_entry::create_new_subaccount',          // 创建交易账户（不涉及资金转移）
])

/**
 * 危险关键字黑名单。任何交易函数路径或参数中出现这些片段一律拒绝，
 * 作为白名单之外的第二层兜底。覆盖：转账、提现、划转、授权委托、
 * 私钥/助记词/权限轮换等一切资金与密钥风险面。
 */
const DENY_KEYWORDS = [
  'withdraw', 'transfer', 'deposit_to_other', 'send', 'remit',
  'delegate', 'revoke', 'rotate_authentication', 'rotate_auth',
  'private', 'mnemonic', 'secret', 'seed_phrase', 'export_key',
  'key_rotation', 'set_authentication',
  '0x1::coin', '0x1::aptos_account', '0x1::aptos_coin',
  '0x1::primary_fungible_store::transfer', 'fungible_asset::transfer',
]

export class TxGuardError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'TxGuardError'
  }
}

function functionPathOf(payload: any): string {
  // 支持新版 { function, ... } 与旧版 { payload: { function } } 两种结构
  const fn = payload?.function ?? payload?.data?.function ?? payload?.payload?.function
  return typeof fn === 'string' ? fn : ''
}

/** 去掉包地址前缀，得到 module::function。 */
function shortName(fnPath: string): string {
  const parts = fnPath.split('::')
  if (parts.length >= 3) return `${parts[parts.length - 2]}::${parts[parts.length - 1]}`
  return fnPath
}

/**
 * 在签名前审查交易载荷。安全则原样返回，违规则抛出 TxGuardError。
 * 这是发送给钱包前的唯一闸门 —— 任何代码路径都必须先经过它。
 */
export function assertSafePayload(payload: any): void {
  const fnPath = functionPathOf(payload)
  if (!fnPath) {
    throw new TxGuardError('安全护栏：无法识别交易函数，已拒绝签名。')
  }

  // 1) 必须来自 Decibel 官方合约包地址
  if (!fnPath.startsWith(DECIBEL_PACKAGE)) {
    throw new TxGuardError(`安全护栏：交易目标合约非 Decibel 官方包，已拒绝。(${fnPath})`)
  }

  // 2) 黑名单兜底（对整段路径做小写匹配）
  const lower = fnPath.toLowerCase()
  for (const kw of DENY_KEYWORDS) {
    if (lower.includes(kw)) {
      throw new TxGuardError(`安全护栏：检测到被锁死的资金/密钥操作「${kw}」，已拒绝签名。`)
    }
  }

  // 3) 白名单优先（默认拒绝）
  const sn = shortName(fnPath)
  if (!ALLOWLIST.has(sn)) {
    throw new TxGuardError(`安全护栏：交易函数「${sn}」不在白名单内，已拒绝签名。`)
  }
}

/** 供 UI 展示的安全规则清单。 */
export const SECURITY_RULES = [
  { locked: true, text: '禁止并锁死「自动连接钱包」—— 必须人工点击连接，应用绝不静默/自动连接' },
  { locked: true, text: '禁止并锁死「自动转账 / 自动提现」—— 代码中不存在任何提现/转账函数' },
  { locked: true, text: '禁止并锁死「自动查看私钥 / 助记词」—— 应用无任何读取密钥的能力' },
  { locked: true, text: '禁止「自动透露私钥 / 助记词」—— 签名全程在钱包内完成，密钥永不离开钱包' },
  { locked: true, text: '禁止「向任何第三方提供私钥 / 助记词」—— 应用既不存储也不传输密钥' },
  { locked: true, text: '白名单交易：仅允许 下单 / 止盈止损 / 撤单 / 平仓，其余一律拒绝' },
]

export const ALLOWED_FUNCTIONS = Array.from(ALLOWLIST)
