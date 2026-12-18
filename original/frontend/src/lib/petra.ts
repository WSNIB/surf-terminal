// ============================================================================
//  Aptos 钱包连接器 —— 基于官方 Aptos Wallet Standard
// ----------------------------------------------------------------------------
//  迁移说明：旧版直接读取 window.petra / window.aptos 已被 Petra 弃用。
//  本模块改用官方 Wallet Standard 的 getAptosWallets() 进行钱包发现与调用。
//
//  安全约束（不变）：
//   - 只读取公开地址与网络，绝不请求私钥/助记词（标准也不提供此能力）。
//   - 所有签名通过钱包标准的 aptos:signAndSubmitTransaction 在扩展内部完成。
//   - 每一笔交易在提交前都必须经过 assertSafePayload 护栏。
// ============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  getAptosWallets,
  UserResponseStatus,
  type AptosWallet,
  type NetworkInfo,
} from '@aptos-labs/wallet-standard'
import { assertSafePayload, TxGuardError } from './txGuard'

const PREFERRED = 'Petra'

function pickWallet(wallets: AptosWallet[]): AptosWallet | null {
  if (!wallets.length) return null
  return wallets.find((w) => w.name === PREFERRED) ?? wallets[0]
}

export interface WalletState {
  available: boolean
  walletName: string | null
  address: string | null
  network: string | null
  chainId: number | null
  connecting: boolean
  error: string | null
}

const INITIAL: WalletState = {
  available: false,
  walletName: null,
  address: null,
  network: null,
  chainId: null,
  connecting: false,
  error: null,
}

export function usePetra() {
  const [state, setState] = useState<WalletState>(INITIAL)
  const walletRef = useRef<AptosWallet | null>(null)

  // 发现已注册的 Aptos 钱包（标准会随扩展注册事件更新）
  useEffect(() => {
    let cleanup: (() => void) | undefined
    try {
      const { aptosWallets, on } = getAptosWallets()
      const sync = () => {
        const list = getAptosWallets().aptosWallets
        const w = pickWallet(list)
        walletRef.current = w
        setState((s) => ({ ...s, available: !!w, walletName: w?.name ?? null }))
      }
      const w = pickWallet(aptosWallets)
      walletRef.current = w
      setState((s) => ({ ...s, available: !!w, walletName: w?.name ?? null }))
      // 监听后续注册（用户安装/启用扩展后）
      cleanup = on('register', sync)
    } catch (e: any) {
      setState((s) => ({ ...s, error: e?.message ?? '钱包发现失败' }))
    }
    return () => { try { cleanup?.() } catch { /* noop */ } }
  }, [])

  const applyNetwork = useCallback((net: NetworkInfo | null | undefined) => {
    setState((s) => ({
      ...s,
      network: net?.name ?? null,
      chainId: typeof net?.chainId === 'number' ? net.chainId : null,
    }))
  }, [])

  const connect = useCallback(async () => {
    const w = walletRef.current
    if (!w) {
      setState((s) => ({ ...s, error: '未检测到兼容 Aptos Wallet Standard 的钱包，请安装并启用 Petra 扩展。' }))
      return
    }
    setState((s) => ({ ...s, connecting: true, error: null }))
    try {
      const res = await w.features['aptos:connect'].connect()
      if (res.status !== UserResponseStatus.APPROVED) {
        setState((s) => ({ ...s, connecting: false, error: '连接被拒绝' }))
        return
      }
      const address = res.args.address?.toString() ?? null
      setState((s) => ({ ...s, address, connecting: false }))
      // 读取网络
      try {
        const net = await w.features['aptos:network'].network()
        applyNetwork(net)
      } catch { /* 部分钱包无独立 network 接口 */ }
      // 订阅账户/网络变更
      try {
        w.features['aptos:onAccountChange']?.onAccountChange(async (acc: any) => {
          setState((s) => ({ ...s, address: acc?.address?.toString?.() ?? null }))
        })
      } catch { /* noop */ }
      try {
        w.features['aptos:onNetworkChange']?.onNetworkChange(async (net: any) => {
          applyNetwork(net)
        })
      } catch { /* noop */ }
    } catch (e: any) {
      setState((s) => ({ ...s, connecting: false, error: e?.message ?? '连接失败' }))
    }
  }, [applyNetwork])

  const disconnect = useCallback(async () => {
    const w = walletRef.current
    try { await w?.features['aptos:disconnect']?.disconnect() } catch { /* noop */ }
    setState((s) => ({ ...INITIAL, available: s.available, walletName: s.walletName }))
  }, [])

  /**
   * 提交一笔交易。所有载荷在交给钱包之前都会经过安全护栏审查。
   * 返回交易哈希；护栏拒绝或用户拒签时抛出错误。
   */
  const signAndSubmit = useCallback(async (payload: any): Promise<{ hash: string }> => {
    const w = walletRef.current
    if (!w) throw new Error('钱包未连接')
    // —— 安全闸门：任何交易都必须先过护栏 ——
    assertSafePayload(payload)
    const feature = w.features['aptos:signAndSubmitTransaction']
    if (!feature) throw new Error('当前钱包不支持 signAndSubmitTransaction')
    const res = await feature.signAndSubmitTransaction({
      // payload 即 InputGenerateTransactionPayloadData: { function, typeArguments, functionArguments }
      payload,
    })
    if (res.status !== UserResponseStatus.APPROVED) {
      throw new Error('用户拒绝签名')
    }
    return { hash: res.args.hash }
  }, [])

  return { ...state, connect, disconnect, signAndSubmit }
}

export { TxGuardError }
