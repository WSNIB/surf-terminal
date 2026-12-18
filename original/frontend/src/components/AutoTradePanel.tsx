import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Wallet, ShieldCheck, Lock, Power, PowerOff, Zap, X, CheckCircle2, AlertTriangle, Link2, PlusCircle, Target, Brain, Activity, Skull, Database, RefreshCw, ShieldAlert, RotateCcw,
} from 'lucide-react'
import { usePetra } from '../lib/petra'
import { SECURITY_RULES } from '../lib/txGuard'
import {
  marketForSymbol, getMarketAddr, toChainPrice, sizeFromNotional, chainSizeToHuman,
  protectedEntryPrice, buildPlaceOrderPayload, buildClosePayload, buildCreateSubaccountPayload,
  APTOS_MAINNET_CHAIN_ID,
} from '../lib/decibel'
import { assessTrade, protectiveStopPrice, type RiskAssessment } from '../lib/riskBrain'
import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { evaluateGate, type BrainContract, type BrainDerived, type GateResult, type GateStatus } from '../lib/brainGate'
import { fetchChainPosition, resolvePrimarySubaccount, type ChainPosition } from '../lib/decibelRead'
import { analyzeMarket, type IntelCtx } from '../lib/marketIntel'
import {
  loadKillSwitch, saveKillSwitch, loadKillConfig, saveKillConfig, recordOutcome, resetHalt, estimateRealizedPnl,
  type KillSwitchState, type KillSwitchConfig,
} from '../lib/killSwitch'
import type { Profile } from '../lib/types'

interface LogItem { t: number; msg: string; kind: 'info' | 'ok' | 'err' | 'warn' }

// 主力套路一致性闸门：把后端 detectPlaybook 的主力方向接进下单决策。
// 高置信度主力套路与拟开方向相反 → 自动模式否决（避免逆主力被收割）；
// 方向一致 → 视为加成确认。这让自动交易与「主力套路识别」引擎同步。
function computePlaybookGuard(
  intel: IntelCtx | null | undefined,
  action: 'open_long' | 'open_short' | 'wait' | undefined,
): { veto: boolean; aligned: boolean; note: string | null } {
  if (!intel || !action || action === 'wait') return { veto: false, aligned: false, note: null }
  const side = intel.playbookSide
  const conf = intel.playbookConfidence ?? 0
  if (!side || side === 'neutral' || conf < 40) return { veto: false, aligned: false, note: null }
  const wantLong = action === 'open_long'
  const playLong = side === 'long'
  if (wantLong !== playLong && conf >= 55) {
    return {
      veto: true,
      aligned: false,
      note: `主力套路「${intel.playbookName ?? '—'}」偏${playLong ? '多' : '空'}（置信 ${Math.round(conf)}）与拟${wantLong ? '开多' : '开空'}方向相反`,
    }
  }
  return {
    veto: false,
    aligned: wantLong === playLong,
    note: wantLong === playLong ? `主力套路「${intel.playbookName ?? '—'}」同向确认（置信 ${Math.round(conf)}）` : null,
  }
}

// 高杠杆设定（小额 + 稳健策略 + 高杠杆）。BTC 20x / ETH 30x；其余回退到策略杠杆。
const LEVERAGE_BY_SYMBOL: Record<string, number> = { BTC: 20, ETH: 30 }

interface ActiveTrade {
  dir: 'open_long' | 'open_short'
  entry: number
  notionalUsd: number
  tp: number | null
  sl: number | null
  sizeChain: number
  openedAt: number
}

export function AutoTradePanel({
  symbol, balanced, markPrice, fundingRate, fundingIntervalHours, atrPct, intel,
}: {
  symbol: string
  balanced: Profile | undefined
  markPrice: number | null | undefined
  fundingRate?: number | null
  fundingIntervalHours?: number | string | null
  atrPct?: number | null
  intel?: IntelCtx | null
}) {
  const w = usePetra()
  const sym = symbol.toUpperCase()
  const [subaccount, setSubaccount] = useState<string>(() => {
    try { return localStorage.getItem('vs:decibel:subaccount') ?? '' } catch { return '' }
  })
  const [marginUsd, setMarginUsd] = useState<number>(() => {
    try { return Number(localStorage.getItem('vs:decibel:margin')) || 100 } catch { return 100 }
  })
  const [tpBufferPct, setTpBufferPct] = useState<number>(() => {
    try { const v = Number(localStorage.getItem('vs:decibel:tpbuf')); return v > 0 ? v : 0.25 } catch { return 0.25 }
  })
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<LogItem[]>([])
  const [activeTrade, setActiveTrade] = useState<ActiveTrade | null>(() => {
    // 持仓状态按「交易账户+市场」隔离持久化，刷新页面不丢失，便于随时核对在场的单
    try {
      const raw = localStorage.getItem(`vs:decibel:position:${sym}`)
      return raw ? (JSON.parse(raw) as ActiveTrade) : null
    } catch { return null }
  })
  const lastFireRef = useRef<{ dir: string; ts: number }>({ dir: '', ts: 0 })
  const tradeTimesRef = useRef<number[]>([]) // 过度交易熔断：滚动 1h 内的开仓时间戳

  // ----- 链上真实持仓（只读 Aptos 全节点）-----
  const [chainPos, setChainPos] = useState<ChainPosition | null>(null)
  const [chainState, setChainState] = useState<'idle' | 'loading' | 'ok' | 'err'>('idle')
  const [chainAt, setChainAt] = useState<number | null>(null)

  // ----- 熔断（Kill Switch）：日内最大亏损 + 连亏停机 -----
  const [killSwitch, setKillSwitch] = useState<KillSwitchState>(() => loadKillSwitch())
  const [killCfg, setKillCfg] = useState<KillSwitchConfig>(() => loadKillConfig())
  useEffect(() => { saveKillConfig(killCfg) }, [killCfg])

  const MAX_TRADES_PER_HOUR = 6

  useEffect(() => { try { localStorage.setItem('vs:decibel:subaccount', subaccount) } catch { /* noop */ } }, [subaccount])
  useEffect(() => { try { localStorage.setItem('vs:decibel:margin', String(marginUsd)) } catch { /* noop */ } }, [marginUsd])
  useEffect(() => { try { localStorage.setItem('vs:decibel:tpbuf', String(tpBufferPct)) } catch { /* noop */ } }, [tpBufferPct])

  const mp = marketForSymbol(symbol)
  const isMainnet =
    w.chainId == null
      ? (w.network == null || /main/i.test(String(w.network)))
      : w.chainId === APTOS_MAINNET_CHAIN_ID
  const leverage = LEVERAGE_BY_SYMBOL[sym] ?? parseLeverage(balanced?.leverage)

  // ----- AI 风控大脑：用真实合约数学对当前拟开仓做评级 -----
  const fundingHrs = parseHours(fundingIntervalHours)
  const assessment: RiskAssessment | null = (() => {
    if (!balanced || balanced.action === 'wait') return null
    const entry = markPrice ?? balanced.entry
    if (!entry) return null
    return assessTrade(
      { symbol: sym, markPrice: entry, fundingRate: fundingRate ?? null, fundingIntervalHours: fundingHrs, atrPct: atrPct ?? null },
      {
        isLong: balanced.action === 'open_long',
        entry,
        sl: balanced.stop_loss ?? null,
        tp: balanced.take_profit_1 ?? null,
        leverage,
        marginUsd,
        confidence: balanced.confidence ?? null,
        winRate: balanced.win_rate ?? null,
        rr: balanced.price_plan?.rr_ratio ?? null,
      },
    )
  })()

  // ----- 全局数据闸门：把输出契约（清算阶梯/三所校验/持仓结构/现货对齐/可信度）+ 派生指标接进大脑 -----
  const baseSym = sym.replace(/[-/].*$/, '')
  const contractQ = useQuery<{ contract?: BrainContract }>({
    queryKey: ['contract', baseSym, 3],
    queryFn: async () => {
      const r = await fetch(api(`contract?symbol=${encodeURIComponent(baseSym)}&levels=3`))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  const derivedQ = useQuery<BrainDerived>({
    queryKey: ['derived', baseSym],
    queryFn: async () => {
      const r = await fetch(api(`derived?symbol=${encodeURIComponent(baseSym)}`))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  const gate: GateResult | null = (() => {
    if (!assessment || !balanced || balanced.action === 'wait') return null
    const entry = markPrice ?? balanced.entry
    if (!entry) return null
    const isLong = balanced.action === 'open_long'
    return evaluateGate(
      {
        isLong, entry,
        sl: assessment.protectiveStop ?? balanced.stop_loss ?? null,
        tp: balanced.take_profit_1 ?? null,
        stopLimit: protectiveStopPrice(entry, leverage, isLong, null),
      },
      contractQ.data?.contract ?? null,
      derivedQ.data ?? null,
      { contractLoading: contractQ.isLoading, contractError: contractQ.isError },
    )
  })()

  const addLog = useCallback((msg: string, kind: LogItem['kind'] = 'info') => {
    setLog((l) => [{ t: Date.now(), msg, kind }, ...l].slice(0, 40))
  }, [])

  // ----- 市场情报：逻辑思维(顺势) + 非逻辑思维(反身性逆向) 双层数据分析 -----
  const marketIntel = intel ? analyzeMarket(intel) : null
  // ----- 主力套路一致性闸门（与后端 detectPlaybook 同步）-----
  const playbookGuard = computePlaybookGuard(intel, balanced?.action)

  // 持仓持久化：写入/清除 localStorage（按币种隔离），保证刷新后仍能核对在场的单
  const persistPosition = useCallback((s: string, t: ActiveTrade | null) => {
    try {
      const key = `vs:decibel:position:${s}`
      if (t) localStorage.setItem(key, JSON.stringify(t))
      else localStorage.removeItem(key)
    } catch { /* noop */ }
  }, [])

  // 切换币种时载入该币种已记录的持仓
  useEffect(() => {
    try {
      const raw = localStorage.getItem(`vs:decibel:position:${sym}`)
      setActiveTrade(raw ? (JSON.parse(raw) as ActiveTrade) : null)
    } catch { setActiveTrade(null) }
  }, [sym])

  // ----- 链上真实持仓读取：解析交易账户在当前标的上的实际仓位（只读）-----
  const refreshChain = useCallback(async () => {
    if (!subaccount || !mp) { setChainPos(null); setChainState('idle'); return }
    setChainState('loading')
    try {
      // 优先按填入地址当作交易子账户直接读；若读不到再尝试「主账户 → 子账户」解析一次
      let pos = await fetchChainPosition(subaccount, sym)
      if (!pos) {
        const resolved = await resolvePrimarySubaccount(subaccount).catch(() => null)
        if (resolved && resolved.toLowerCase() !== subaccount.toLowerCase()) {
          pos = await fetchChainPosition(resolved, sym)
        }
      }
      setChainPos(pos)
      setChainState('ok')
      setChainAt(Date.now())
    } catch {
      setChainState('err')
    }
  }, [subaccount, mp, sym])

  // 有交易账户时自动轮询链上持仓（30s 一次，节制公共节点用量）；切换币种/账户立即刷新
  useEffect(() => {
    if (!subaccount || !mp) { setChainPos(null); setChainState('idle'); return }
    refreshChain()
    const id = setInterval(refreshChain, 30_000)
    return () => clearInterval(id)
  }, [subaccount, mp, sym, refreshChain])

  // ----- 开仓（自动识别方向 + 小额高杠杆 + 风控大脑评级 + 保护性止损）-----
  const placeBalancedOrder = useCallback(async (opts?: { auto?: boolean }) => {
    if (!w.address) { addLog('请先连接钱包', 'warn'); return }
    if (!subaccount) { addLog('请先填写 Decibel 交易账户地址', 'warn'); return }
    if (!mp) { addLog(`Decibel 暂不支持 ${symbol} 永续合约`, 'warn'); return }
    if (!balanced || balanced.action === 'wait') { addLog('稳健型策略当前为观望，无可执行方向', 'warn'); return }
    const mark = markPrice ?? balanced.entry
    if (!mark) { addLog('缺少有效价格，已跳过', 'warn'); return }

    // 过度交易熔断：滚动 1 小时内最多开 MAX_TRADES_PER_HOUR 笔
    const nowMs = Date.now()
    tradeTimesRef.current = tradeTimesRef.current.filter((t) => nowMs - t < 3600_000)
    if (tradeTimesRef.current.length >= MAX_TRADES_PER_HOUR) {
      addLog(`⛔ 过度交易护栏：近 1h 已开 ${tradeTimesRef.current.length} 笔，暂停开新仓`, 'warn')
      return
    }

    // 熔断（Kill Switch）：当日亏损或连亏触发停机后，一律不再开新仓（含手动）
    if (killSwitch.halted) {
      addLog(`🛑 熔断已触发：${killSwitch.haltReason ?? '当日风险阈值已达'} —— 已停机，请复盘后手动解除`, 'err')
      return
    }

    // 风控大脑评级：自动模式只放行「通过(go)」，拦截/谨慎一律跳过；手动下单允许谨慎但拦截仍阻止
    if (assessment) {
      if (assessment.verdict === 'block') {
        addLog(`🧠 风控拦截(${assessment.grade})：${assessment.notes[0]}`, 'err')
        return
      }
      if (opts?.auto && assessment.verdict === 'caution') {
        addLog(`🧠 风控谨慎(${assessment.grade})：自动模式跳过，可手动斟酌 —— ${assessment.notes[0]}`, 'warn')
        return
      }
    }

    // 全局数据闸门：清算阶梯 / 三所校验 / 燃料分布 / 现货对齐 / 数据可信度 任一否决 → 自动模式不下单
    if (gate?.autoVeto) {
      if (opts?.auto) {
        addLog(`🧭 数据闸门否决：${gate.vetoReason} —— 自动模式跳过`, 'warn')
        return
      }
      addLog(`🧭 数据闸门提示：${gate.vetoReason}（手动下单仍放行，自行承担）`, 'warn')
    }

    // 主力套路闸门：高置信度主力方向与拟开方向相反时，自动模式否决（逆主力易被收割）
    const guard = computePlaybookGuard(intel, balanced.action)
    if (guard.veto) {
      if (opts?.auto) {
        addLog(`🎯 主力套路否决：${guard.note} —— 自动模式跳过，避免逆主力被收割`, 'warn')
        return
      }
      addLog(`🎯 逆主力提示：${guard.note}（手动下单仍放行，注意控制仓位）`, 'warn')
    } else if (guard.aligned && guard.note) {
      addLog(`🎯 ${guard.note}`, 'info')
    }

    const isLong = balanced.action === 'open_long'
    const marketAddr = getMarketAddr(mp.market)
    const notional = marginUsd * leverage
    const sizeChain = sizeFromNotional(notional, mark, mp)
    const priceChain = toChainPrice(protectedEntryPrice(mark, isLong, 30), mp)
    // 保护性止损：风控大脑已保证落在爆仓价之内（高杠杆下不会先被强平）
    // 若止损落在三所确认的清算带里，挪到带外（闸门已保证不越过爆仓保护线）
    const effectiveSl = gate?.suggestedSl ?? assessment?.protectiveStop ?? balanced.stop_loss ?? null
    if (gate?.suggestedSl != null) addLog(`🧭 止损避开清算带：${fmt(assessment?.protectiveStop ?? null)} → ${fmt(gate.suggestedSl)}`, 'info')
    const tpTrigger = balanced.take_profit_1 ? toChainPrice(balanced.take_profit_1, mp) : null
    const slTrigger = effectiveSl ? toChainPrice(effectiveSl, mp) : null

    setBusy(true)
    try {
      const payload = buildPlaceOrderPayload({
        subaccount, marketAddr, isBuy: isLong, priceChain, sizeChain,
        tpTriggerChain: tpTrigger, slTriggerChain: slTrigger,
        clientOrderId: `surf-${balanced.key}-${Date.now()}`,
      })
      addLog(`自动${isLong ? '开多' : '开空'} ${mp.market} · 保证金$${marginUsd}·${leverage}x(名义$${(notional).toLocaleString()}) · 评级 ${assessment?.grade ?? '—'} · TP ${fmt(balanced.take_profit_1)} / 保护SL ${fmt(effectiveSl)}`)
      const res = await w.signAndSubmit(payload)
      addLog(`✓ 开仓已提交：${res.hash?.slice(0, 14)}…`, 'ok')
      tradeTimesRef.current.push(Date.now())
      const trade: ActiveTrade = {
        dir: balanced.action,
        entry: mark,
        notionalUsd: notional,
        tp: balanced.take_profit_1 ?? null,
        sl: effectiveSl,
        sizeChain,
        openedAt: Date.now(),
      }
      setActiveTrade(trade)
      persistPosition(sym, trade)
    } catch (e: any) {
      addLog(`✗ ${e?.name === 'TxGuardError' ? e.message : (e?.message ?? '交易失败/被拒绝')}`, 'err')
    } finally {
      setBusy(false)
    }
  }, [w, subaccount, mp, balanced, markPrice, marginUsd, leverage, symbol, sym, addLog, assessment, gate, intel, persistPosition, killSwitch.halted, killSwitch.haltReason])

  // ----- 平仓（手动 / 提前止盈 / 引擎触发，均反向 reduce-only）-----
  const closePosition = useCallback(async (reason: string) => {
    if (!w.address || !subaccount || !mp) { addLog('未连接或缺少账户，无法平仓', 'warn'); return }
    const dir: 'open_long' | 'open_short' =
      activeTrade?.dir ?? (balanced?.action === 'open_long' ? 'open_long' : 'open_short')
    const positionIsLong = dir === 'open_long'
    const mark = markPrice ?? balanced?.entry
    if (!mark) { addLog('缺少有效价格，无法平仓', 'warn'); return }
    const sizeChain = activeTrade?.sizeChain ?? sizeFromNotional(marginUsd * leverage, mark, mp)
    const buy = !positionIsLong
    const priceChain = toChainPrice(protectedEntryPrice(mark, buy, 50), mp) // 平仓给更宽滑点保护

    setBusy(true)
    try {
      const payload = buildClosePayload({
        subaccount, marketAddr: getMarketAddr(mp.market), positionIsLong, priceChain, sizeChain,
      })
      addLog(`${reason} · 平${positionIsLong ? '多' : '空'} ${mp.market} 数量≈${chainSizeToHuman(sizeChain, mp)}`)
      const res = await w.signAndSubmit(payload)
      addLog(`✓ 平仓已提交：${res.hash?.slice(0, 14)}…`, 'ok')

      // 熔断记账：估算本笔已实现盈亏，累计当日盈亏 / 连亏，必要时触发停机
      if (activeTrade) {
        const heldHrs = (Date.now() - activeTrade.openedAt) / 3_600_000
        // 资金费成本按持仓时长比例折算（best-effort；顺风为负=收益）
        const fundingCostUsd = assessment?.funding.cost8hUsd != null && activeTrade.dir === balanced?.action
          ? assessment.funding.cost8hUsd * (heldHrs / (fundingHrs || 8))
          : 0
        const pnlUsd = estimateRealizedPnl({
          isLong: positionIsLong,
          entry: activeTrade.entry,
          exit: mark,
          notionalUsd: activeTrade.notionalUsd,
          fundingCostUsd,
        })
        const next = recordOutcome(killSwitch, pnlUsd, killCfg)
        setKillSwitch(next)
        saveKillSwitch(next)
        addLog(`📒 本笔已实现 ${pnlUsd >= 0 ? '+' : ''}$${pnlUsd.toFixed(2)} · 当日累计 ${next.realizedUsd >= 0 ? '+' : ''}$${next.realizedUsd.toFixed(2)}（连亏 ${next.consecLosses}）`, pnlUsd >= 0 ? 'ok' : 'warn')
        if (next.halted) {
          setArmed(false)
          addLog(`🛑 熔断触发停机：${next.haltReason} —— 自动交易已关闭，请复盘后手动解除`, 'err')
        }
      }

      setActiveTrade(null)
      persistPosition(sym, null)
    } catch (e: any) {
      addLog(`✗ ${e?.name === 'TxGuardError' ? e.message : (e?.message ?? '平仓失败/被拒绝')}`, 'err')
    } finally {
      setBusy(false)
    }
  }, [w, subaccount, mp, activeTrade, balanced, markPrice, marginUsd, leverage, sym, addLog, persistPosition, assessment, fundingHrs, killSwitch, killCfg])

  const createAccount = useCallback(async () => {
    if (!w.address) { addLog('请先连接钱包', 'warn'); return }
    setBusy(true)
    try {
      addLog('创建 Decibel 交易账户…')
      const res = await w.signAndSubmit(buildCreateSubaccountPayload())
      addLog(`✓ 交易账户创建已提交：${res.hash?.slice(0, 14)}… 请在 Decibel 复制账户地址填入下方`, 'ok')
    } catch (e: any) {
      addLog(`✗ ${e?.message ?? '失败'}`, 'err')
    } finally { setBusy(false) }
  }, [w, addLog])

  // ----- 引擎①：监听稳健型信号，自动识别风向并全自动开仓（无持仓时）-----
  useEffect(() => {
    if (!armed || busy || activeTrade) return
    if (killSwitch.halted) return
    if (!w.address || !subaccount || !mp || !balanced) return
    if (balanced.action === 'wait' || !balanced.passes) return
    const dir = balanced.action
    const now = Date.now()
    // 同方向 10 分钟内不重复触发；方向翻转立即响应
    if (lastFireRef.current.dir === dir && now - lastFireRef.current.ts < 10 * 60 * 1000) return
    lastFireRef.current = { dir, ts: now }
    addLog(`⚡ 引擎触发：稳健型自动${dir === 'open_long' ? '开多' : '开空'}（置信度 ${balanced.confidence ?? '—'}）`, 'info')
    placeBalancedOrder({ auto: true })
  }, [armed, busy, activeTrade, balanced, w.address, subaccount, mp, placeBalancedOrder, addLog, killSwitch.halted])

  // ----- 引擎②：价格快到止盈点 → 提前平仓锁定利润 -----
  useEffect(() => {
    if (!armed || busy || !activeTrade || !activeTrade.tp) return
    const mark = markPrice
    if (!mark) return
    const buf = activeTrade.tp * (tpBufferPct / 100)
    const hit = activeTrade.dir === 'open_long'
      ? mark >= activeTrade.tp - buf
      : mark <= activeTrade.tp + buf
    if (hit) {
      addLog(`🎯 价格逼近止盈点 ${fmt(activeTrade.tp)}（缓冲 ${tpBufferPct}%）→ 提前止盈平仓`, 'info')
      closePosition('提前止盈')
    }
  }, [armed, busy, activeTrade, markPrice, tpBufferPct, closePosition, addLog])

  // 前置条件清单（让用户清楚卡在哪一步）
  const prereqs = [
    { ok: !!w.address, label: '已连接钱包', hint: '点击上方「人工连接钱包」' },
    { ok: !!mp, label: `Decibel 支持 ${sym}`, hint: `${sym} 暂无 Decibel 永续，换 BTC/ETH/SOL 等` },
    { ok: !!subaccount, label: '已填交易账户地址', hint: '在下方填入 Decibel 交易账户地址（或点「创建」）' },
    { ok: !!balanced && balanced.action !== 'wait', label: '策略有方向', hint: '稳健型当前为「观望」，等出现开多/开空再下单' },
  ]
  const startBlock = !w.address ? '请先连接钱包' : !mp ? `Decibel 不支持 ${sym}` : !subaccount ? '请先填写交易账户地址' : killSwitch.halted ? '已熔断停机 · 请先解除' : armed ? '已在运行中' : ''
  const tradeBlock = !w.address ? '请先连接钱包' : !mp ? `Decibel 不支持 ${sym}` : !subaccount ? '请先填写交易账户地址' : killSwitch.halted ? '已熔断停机' : (!balanced || balanced.action === 'wait') ? '策略当前为观望' : busy ? '处理中…' : ''
  const closeBlock = !w.address ? '请先连接钱包' : !mp ? `Decibel 不支持 ${sym}` : !subaccount ? '请先填写交易账户地址' : busy ? '处理中…' : ''

  return (
    <div className="text-xs space-y-3">
      {/* 安全锁死面板 —— 永远置顶 */}
      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] p-3">
        <div className="flex items-center gap-2 mb-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <span className="font-semibold text-emerald-300">🔒 资金安全已锁死（不可关闭）</span>
        </div>
        <ul className="space-y-1">
          {SECURITY_RULES.map((r, i) => (
            <li key={i} className="flex items-start gap-1.5 text-emerald-200/80">
              <Lock className="w-3 h-3 mt-0.5 flex-shrink-0 text-emerald-400/70" />
              <span>{r.text}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* 钱包连接（必须人工点击，应用不会自动连接）*/}
      <div className="flex items-center gap-2 flex-wrap">
        {!w.address ? (
          <button
            onClick={w.connect}
            disabled={w.connecting}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-pink-500/20 hover:bg-pink-500/30 text-pink-200 font-semibold disabled:opacity-50"
          >
            <Wallet className="w-3.5 h-3.5" />
            {w.connecting ? '连接中…' : '人工连接钱包'}
          </button>
        ) : (
          <>
            <span className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-zinc-800 text-zinc-200 font-mono">
              <Link2 className="w-3.5 h-3.5 text-emerald-400" />
              {w.walletName ? `${w.walletName} · ` : ''}{short(w.address)}
            </span>
            <button onClick={w.disconnect} className="px-2 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400">断开</button>
          </>
        )}
        {!w.available && (
          <span className="text-amber-300/90 flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" /> 未检测到 Aptos 钱包扩展
          </span>
        )}
        {w.address && !isMainnet && (
          <span className="text-amber-300 flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" /> 当前网络非 Aptos 主网（{String(w.network)}）
          </span>
        )}
      </div>
      {w.error && <div className="text-rose-400">{w.error}</div>}

      {/* 交易账户 + 参数 */}
      {w.address && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="space-y-1 md:col-span-1">
            <label className="text-zinc-500">Decibel 交易账户地址</label>
            <div className="flex gap-1.5">
              <input
                value={subaccount}
                onChange={(e) => setSubaccount(e.target.value.trim())}
                placeholder="0x… (Subaccount)"
                className="flex-1 bg-zinc-900 border border-white/10 rounded px-2 py-1.5 font-mono text-[11px] focus:border-pink-500/50 outline-none"
              />
              <button
                onClick={createAccount}
                disabled={busy}
                title="创建新的 Decibel 交易账户"
                className="flex items-center gap-1 px-2 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 whitespace-nowrap disabled:opacity-50"
              >
                <PlusCircle className="w-3.5 h-3.5" /> 创建
              </button>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-zinc-500">单笔保证金 (USDC) · {sym} {leverage}x → 名义 ${(marginUsd * leverage).toLocaleString()}</label>
            <input
              type="number" min={1} value={marginUsd}
              onChange={(e) => setMarginUsd(Math.max(1, Number(e.target.value)))}
              className="w-full bg-zinc-900 border border-white/10 rounded px-2 py-1.5 font-mono focus:border-pink-500/50 outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="text-zinc-500">提前止盈缓冲 (%) · 价格距 TP 此幅度即平仓</label>
            <input
              type="number" min={0} step={0.05} value={tpBufferPct}
              onChange={(e) => setTpBufferPct(Math.max(0, Number(e.target.value)))}
              className="w-full bg-zinc-900 border border-white/10 rounded px-2 py-1.5 font-mono focus:border-pink-500/50 outline-none"
            />
          </div>
        </div>
      )}

      {/* 策略快照 */}
      {w.address && (
        <div className="rounded-lg border border-white/5 bg-zinc-900/60 p-3 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-zinc-400">稳健型策略 · {mp ? mp.market : `${symbol}（Decibel 不支持）`} · {leverage}x</span>
            {balanced && balanced.action !== 'wait' ? (
              <span className={balanced.action === 'open_long' ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                {balanced.action === 'open_long' ? '▲ 自动开多' : '▼ 自动开空'} · 置信度 {balanced.confidence ?? '—'}
              </span>
            ) : (
              <span className="text-zinc-500">观望中（不开仓）</span>
            )}
          </div>
          {balanced && balanced.action !== 'wait' && (
            <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
              <Field label="入场≈" v={fmt(markPrice ?? balanced.entry)} />
              <Field label="止盈 TP1" v={fmt(balanced.take_profit_1)} cls="text-emerald-400" />
              <Field label="止损 SL" v={fmt(balanced.stop_loss)} cls="text-rose-400" />
            </div>
          )}
        </div>
      )}

      {/* 市场情报 · 数据分析 —— 逻辑思维(顺势) + 非逻辑思维(反身性逆向)，观望时也分析 */}
      {marketIntel && (
        <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/[0.04] p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold text-zinc-200">
              <Brain className="w-4 h-4 text-indigo-400" /> 市场情报 · 数据分析
            </span>
            <AlignBadge alignment={marketIntel.alignment} />
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 font-mono text-[11px]">
            <RiskCell icon={<Activity className="w-3 h-3" />} label="综合偏向"
              v={marketIntel.bias.label}
              sub={`净分 ${marketIntel.bias.score > 0 ? '+' : ''}${marketIntel.bias.score}`}
              cls={marketIntel.bias.score > 12 ? 'text-emerald-300' : marketIntel.bias.score < -12 ? 'text-rose-300' : 'text-zinc-300'} />
            <RiskCell icon={<Target className="w-3 h-3" />} label="信心"
              v={`${marketIntel.conviction}`}
              sub={`多 ${marketIntel.confluence.bull} / 空 ${marketIntel.confluence.bear}`}
              cls={marketIntel.conviction >= 60 ? 'text-emerald-300' : marketIntel.conviction >= 35 ? 'text-amber-300' : 'text-zinc-300'} />
            <RiskCell icon={<Activity className="w-3 h-3" />} label="趋势"
              v={marketIntel.regime.trend ?? '—'}
              sub={marketIntel.regime.strength != null ? `强度 ${(marketIntel.regime.strength * 100).toFixed(0)}` : undefined}
              cls={(marketIntel.regime.strength ?? 0) > 0.25 ? 'text-emerald-300' : (marketIntel.regime.strength ?? 0) < -0.25 ? 'text-rose-300' : 'text-zinc-300'} />
            <RiskCell icon={<Skull className="w-3 h-3" />} label="波动状态"
              v={marketIntel.regime.vol === 'high' ? '高波动' : marketIntel.regime.vol === 'low' ? '低波动' : marketIntel.regime.vol === 'normal' ? '正常' : '—'}
              sub={intel?.atrPct != null ? `ATR ${(intel.atrPct * 100).toFixed(2)}%` : undefined}
              cls={marketIntel.regime.vol === 'high' ? 'text-rose-300' : 'text-zinc-300'} />
          </div>
          {marketIntel.alignment === 'conflict' && (
            <div className="text-[11px] text-rose-300/90 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              数据综合偏向与策略方向<strong className="mx-0.5">冲突</strong>—— 策略要{balanced?.action === 'open_long' ? '开多' : '开空'}，但情报整体偏{marketIntel.bias.score > 0 ? '多' : '空'}。建议降杠杆、减仓位或等更一致的窗口。
            </div>
          )}
          {/* 主力套路闸门：与后端 detectPlaybook 同步的方向一致性 */}
          {playbookGuard.note && (
            <div className={`text-[11px] flex items-start gap-1.5 rounded px-2 py-1.5 border ${
              playbookGuard.veto
                ? 'text-rose-300/90 bg-rose-500/[0.06] border-rose-500/25'
                : 'text-emerald-300/90 bg-emerald-500/[0.05] border-emerald-500/25'
            }`}>
              <Target className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              <span>
                {playbookGuard.veto ? <><strong>主力套路否决：</strong>{playbookGuard.note} —— 自动模式将跳过此单，避免逆主力被收割。</> : <><strong>主力套路确认：</strong>{playbookGuard.note}，与拟开方向一致，为信号加成。</>}
              </span>
            </div>
          )}
          {/* 策略画像：当前市况最适配的策略原型（知识库 A3）*/}
          <div className="rounded bg-black/20 border border-indigo-500/15 px-2.5 py-2">
            <div className="flex items-center gap-1.5 text-[10px] text-indigo-300/80 font-semibold mb-0.5">
              <Target className="w-3 h-3" /> 策略画像 · 当前市况适配
            </div>
            <div className="text-[12px] text-zinc-100 font-semibold">{marketIntel.playbook.archetype}</div>
            <div className="text-[11px] text-zinc-400 mt-0.5">{marketIntel.playbook.fit}</div>
            <div className="text-[10px] text-amber-300/80 mt-0.5">⚠ {marketIntel.playbook.caution}</div>
          </div>
          {marketIntel.logic.length > 0 && (
            <div>
              <div className="text-[10px] text-indigo-300/80 font-semibold mb-0.5">逻辑思维 · 顺势证据</div>
              <ul className="space-y-0.5 text-[11px] text-zinc-400">
                {marketIntel.logic.map((n, i) => <li key={i}>• {n}</li>)}
              </ul>
            </div>
          )}
          {marketIntel.intuition.length > 0 && (
            <div>
              <div className="text-[10px] text-fuchsia-300/80 font-semibold mb-0.5">非逻辑思维 · 反身性/逆向直觉</div>
              <ul className="space-y-0.5 text-[11px] text-zinc-400">
                {marketIntel.intuition.map((n, i) => <li key={i}>• {n}</li>)}
              </ul>
            </div>
          )}
          {marketIntel.logic.length === 0 && marketIntel.intuition.length === 0 && (
            <div className="text-[11px] text-zinc-500">当前各项指标无极端信号，市场处于中性区，等待结构性机会。</div>
          )}
        </div>
      )}

      {/* AI 风控大脑 —— 始终显示；连钱包前/观望时也在，只是内容不同 */}
      {assessment ? (
        <div className={`rounded-lg border p-3 space-y-2 ${
          assessment.verdict === 'go' ? 'border-emerald-500/30 bg-emerald-500/[0.05]'
            : assessment.verdict === 'caution' ? 'border-amber-500/30 bg-amber-500/[0.05]'
            : 'border-rose-500/30 bg-rose-500/[0.05]'
        }`}>
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold text-zinc-200">
              <Brain className="w-4 h-4 text-violet-400" /> AI 风控大脑
            </span>
            <span className="flex items-center gap-2">
              <GradeBadge grade={assessment.grade} verdict={assessment.verdict} />
              <span className="text-zinc-500">质量分 <span className="text-zinc-200 font-mono">{assessment.score}</span></span>
            </span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2 font-mono text-[11px]">
            <RiskCell icon={<Skull className="w-3 h-3" />} label={`爆仓价 (${leverage}x)`}
              v={fmt(assessment.liq.price)} sub={`距入场 ${(assessment.liq.distancePct * 100).toFixed(1)}%`}
              cls="text-rose-300" />
            <RiskCell icon={<ShieldCheck className="w-3 h-3" />} label="保护性止损"
              v={fmt(assessment.protectiveStop)}
              sub={assessment.liq.stopInsideLiq ? '在爆仓价内 ✓' : '已自动收紧 ⚠'}
              cls={assessment.liq.stopInsideLiq ? 'text-emerald-300' : 'text-amber-300'} />
            <RiskCell icon={<Activity className="w-3 h-3" />} label="资金费率"
              v={assessment.funding.rate != null ? `${(assessment.funding.rate * 100).toFixed(4)}%` : '—'}
              sub={assessment.funding.headwind == null ? `/${fundingHrs}h`
                : assessment.funding.headwind ? '逆风·持仓付费' : '顺风·持仓收费'}
              cls={assessment.funding.headwind === false ? 'text-emerald-300' : assessment.funding.headwind ? 'text-amber-300' : 'text-zinc-300'} />
            <RiskCell icon={<Brain className="w-3 h-3" />} label="凯利建议杠杆"
              v={assessment.kelly.suggestedMaxLeverage != null ? `${assessment.kelly.suggestedMaxLeverage}x` : '—'}
              sub={assessment.kelly.leverageOk == null ? '—' : assessment.kelly.leverageOk ? '当前合理 ✓' : '当前偏激进'}
              cls={assessment.kelly.leverageOk === false ? 'text-amber-300' : 'text-zinc-300'} />
            <RiskCell icon={<Activity className="w-3 h-3" />} label="期望值 EV"
              v={assessment.ev.r != null ? `${assessment.ev.r >= 0 ? '+' : ''}${assessment.ev.r.toFixed(2)}R` : '—'}
              sub={assessment.ev.r == null ? '—' : assessment.ev.r > 0 ? '数学正期望 ✓' : '负期望·必亏'}
              cls={assessment.ev.r == null ? 'text-zinc-300' : assessment.ev.r > 0 ? 'text-emerald-300' : 'text-rose-300'} />
            <RiskCell icon={<Skull className="w-3 h-3" />} label="波动率生存"
              v={assessment.vol.liqInAtr != null ? `${assessment.vol.liqInAtr.toFixed(1)}× ATR` : '—'}
              sub={assessment.vol.survivable == null ? '—' : assessment.vol.liqInAtr! < 1 ? '一根K线即爆仓 ☠' : assessment.vol.survivable ? '波动可承受 ✓' : '缓冲偏薄 ⚠'}
              cls={assessment.vol.survivable == null ? 'text-zinc-300' : assessment.vol.survivable ? 'text-emerald-300' : 'text-rose-300'} />
          </div>
          <ul className="space-y-0.5 text-[11px] text-zinc-400">
            {assessment.notes.map((n, i) => (
              <li key={i} className={
                n.startsWith('✓') ? 'text-emerald-300/90' :
                n.startsWith('⚠') || n.startsWith('△') ? 'text-amber-300/90' :
                n.startsWith('✕') ? 'text-rose-300/90' : ''
              }>{n}</li>
            ))}
          </ul>
          <BrainGatePanel gate={gate} loading={contractQ.isLoading} />
        </div>
      ) : (
        <div className="rounded-lg border border-violet-500/20 bg-violet-500/[0.04] p-3 flex items-start gap-2">
          <Brain className="w-4 h-4 text-violet-400 flex-shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-zinc-200">AI 风控大脑 · 待命中</div>
            <div className="text-[11px] text-zinc-400 mt-0.5">
              {!mp
                ? `${sym} 不在 Decibel 永续清单内，换 BTC / ETH / SOL 等可交易标的即可激活评估。`
                : `稳健型策略当前为「观望」，暂无可评估的开仓方向。一旦出现开多/开空信号，这里会立刻给出爆仓价、保护性止损、资金费率、凯利杠杆与交易评级。`}
            </div>
          </div>
        </div>
      )}

      {/* 熔断 Kill Switch —— 日内最大亏损 / 连亏停机（合约机器人硬约束）*/}
      {w.address && (
        <div className={`rounded-lg border p-3 space-y-2 ${
          killSwitch.halted ? 'border-rose-500/50 bg-rose-500/[0.08]' : 'border-white/10 bg-zinc-900/50'
        }`}>
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold text-zinc-200">
              <ShieldAlert className={`w-4 h-4 ${killSwitch.halted ? 'text-rose-400' : 'text-amber-400'}`} /> 熔断 Kill Switch
            </span>
            {killSwitch.halted ? (
              <button
                onClick={() => { const n = resetHalt(killSwitch); setKillSwitch(n); saveKillSwitch(n); addLog('已手动解除熔断，可重新启动自动交易', 'ok') }}
                className="flex items-center gap-1 px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-semibold text-[11px]"
              >
                <RotateCcw className="w-3 h-3" /> 解除熔断
              </button>
            ) : (
              <span className="text-[10px] text-emerald-300/80 flex items-center gap-1"><CheckCircle2 className="w-3 h-3" /> 运行正常</span>
            )}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 font-mono text-[11px]">
            <RiskCell icon={<Activity className="w-3 h-3" />} label="当日已实现盈亏"
              v={`${killSwitch.realizedUsd >= 0 ? '+' : ''}$${killSwitch.realizedUsd.toFixed(2)}`}
              sub={`熔断线 -$${killCfg.maxDailyLossUsd}`}
              cls={killSwitch.realizedUsd > 0 ? 'text-emerald-300' : killSwitch.realizedUsd < 0 ? 'text-rose-300' : 'text-zinc-300'} />
            <RiskCell icon={<Skull className="w-3 h-3" />} label="连续亏损"
              v={`${killSwitch.consecLosses} 笔`}
              sub={`熔断线 ${killCfg.maxConsecLosses} 笔`}
              cls={killSwitch.consecLosses >= killCfg.maxConsecLosses ? 'text-rose-300' : killSwitch.consecLosses > 0 ? 'text-amber-300' : 'text-zinc-300'} />
            <RiskCell icon={<Target className="w-3 h-3" />} label="今日胜/负"
              v={`${killSwitch.wins} / ${killSwitch.losses}`}
              sub={`共 ${killSwitch.trades} 笔`} />
            <RiskCell icon={killSwitch.halted ? <ShieldAlert className="w-3 h-3" /> : <ShieldCheck className="w-3 h-3" />} label="状态"
              v={killSwitch.halted ? '已停机' : '正常'}
              sub={killSwitch.halted ? '拦截所有开仓' : '允许交易'}
              cls={killSwitch.halted ? 'text-rose-300' : 'text-emerald-300'} />
          </div>

          {killSwitch.halted && killSwitch.haltReason && (
            <div className="text-[11px] text-rose-300/90 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              <span><strong>已熔断停机：</strong>{killSwitch.haltReason}。自动交易与手动下单均已拦截，请复盘后再点「解除熔断」。跨自然日会自动重置。</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-zinc-500 text-[10px]">日内最大亏损 (USD) 触发停机</label>
              <input
                type="number" min={1} value={killCfg.maxDailyLossUsd}
                onChange={(e) => setKillCfg((c) => ({ ...c, maxDailyLossUsd: Math.max(1, Number(e.target.value)) }))}
                className="w-full bg-zinc-900 border border-white/10 rounded px-2 py-1.5 font-mono text-[11px] focus:border-amber-500/50 outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-zinc-500 text-[10px]">连亏笔数触发停机</label>
              <input
                type="number" min={1} step={1} value={killCfg.maxConsecLosses}
                onChange={(e) => setKillCfg((c) => ({ ...c, maxConsecLosses: Math.max(1, Math.round(Number(e.target.value))) }))}
                className="w-full bg-zinc-900 border border-white/10 rounded px-2 py-1.5 font-mono text-[11px] focus:border-amber-500/50 outline-none"
              />
            </div>
          </div>
          <div className="text-[10px] text-zinc-500">
            平仓后按「(平仓价−入场价)×名义×方向 − 资金费」估算已实现盈亏并累计。达到任一熔断线即强制停机，避免连环加仓打穿账户。
          </div>
        </div>
      )}

      {/* 持仓监控（本地记录，引擎据此提前止盈）*/}
      {activeTrade && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-2.5 flex items-center gap-2 text-amber-200">
          <Target className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="font-mono">
            本地监控：{activeTrade.dir === 'open_long' ? '多' : '空'}单 · 数量 {mp ? chainSizeToHuman(activeTrade.sizeChain, mp) : '—'} ·
            提前止盈 ≈ {fmt(activeTrade.tp)}（缓冲 {tpBufferPct}%）· 止损 {fmt(activeTrade.sl)}
          </span>
        </div>
      )}

      {/* 链上真实持仓（只读 Aptos 全节点；下单成交后这里即为权威状态）*/}
      {w.address && subaccount && (
        <div className="rounded-lg border border-sky-500/25 bg-sky-500/[0.04] p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold text-zinc-200">
              <Database className="w-4 h-4 text-sky-400" /> 链上真实持仓 · {mp ? mp.market : sym}
            </span>
            <span className="flex items-center gap-2 text-[10px] text-zinc-500">
              {chainState === 'loading' ? <span className="text-sky-300">读取链上中…</span>
                : chainState === 'err' ? <span className="text-amber-300">读取失败 · 公共节点限流?</span>
                : chainAt ? <span className="font-mono">{Math.max(0, Math.round((Date.now() - chainAt) / 1000))}s 前 · 主网</span>
                : null}
              <button
                onClick={refreshChain}
                disabled={chainState === 'loading'}
                title="立即刷新链上持仓"
                className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white disabled:opacity-40"
              >
                <RefreshCw className={`w-3 h-3 ${chainState === 'loading' ? 'animate-spin' : ''}`} />
              </button>
            </span>
          </div>

          {chainPos ? (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 font-mono text-[11px]">
                <RiskCell icon={chainPos.isLong ? <Activity className="w-3 h-3" /> : <Activity className="w-3 h-3" />}
                  label="方向 / 数量"
                  v={`${chainPos.isLong ? '多' : '空'} ${chainPos.size}`}
                  sub={`名义 ≈ $${chainPos.notionalUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
                  cls={chainPos.isLong ? 'text-emerald-300' : 'text-rose-300'} />
                <RiskCell icon={<Target className="w-3 h-3" />} label="持仓均价"
                  v={fmt(chainPos.avgPrice)}
                  sub={markPrice ? `现价 ${fmt(markPrice)}` : undefined} />
                <RiskCell icon={<ShieldCheck className="w-3 h-3" />} label="保证金"
                  v={chainPos.collateralUsd != null ? `$${chainPos.collateralUsd.toFixed(2)}` : '—'}
                  sub={chainPos.unrealizedFundingUsd != null ? `资金费 ${chainPos.unrealizedFundingUsd >= 0 ? '-' : '+'}$${Math.abs(chainPos.unrealizedFundingUsd).toFixed(2)}` : undefined} />
                <RiskCell icon={<Skull className="w-3 h-3" />} label="强平风险"
                  v={chainPos.liquidatable ? '逼近强平!' : '安全'}
                  sub={chainPos.liquidatable ? '已可被强平' : '未触发'}
                  cls={chainPos.liquidatable ? 'text-rose-300' : 'text-emerald-300'} />
              </div>
              <div className="text-[11px] text-emerald-300/90 flex items-start gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                链上已确认成交：该仓位真实存在于 Decibel 合约，以上为权威状态（非本地估算）。
              </div>
            </>
          ) : chainState === 'ok' ? (
            <div className="text-[11px] text-zinc-400 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-zinc-500 flex-shrink-0 mt-0.5" />
              {activeTrade
                ? `链上当前在 ${mp?.market ?? sym} 无持仓 —— 本地有一笔下单记录，可能：① 订单未成交（IOC 未撮合）② 已平仓 ③ 交易账户地址填错。请核对地址或在 Decibel 查看。`
                : `链上当前无持仓。下单成交后这里会自动显示真实仓位（方向/数量/均价/保证金/强平风险）。`}
            </div>
          ) : chainState === 'err' ? (
            <div className="text-[11px] text-amber-300/90">
              链上读取暂时失败（公共节点可能限流）。30s 后自动重试，或点右上角手动刷新。
            </div>
          ) : null}
        </div>
      )}

      {/* 前置条件清单 —— 让用户清楚按钮为什么不能点 */}
      <div className="rounded-lg border border-white/5 bg-zinc-900/40 p-2.5 space-y-1">
        <div className="text-zinc-400 font-semibold mb-1">操作前置条件</div>
        {prereqs.map((p, i) => (
          <div key={i} className="flex items-center gap-1.5">
            {p.ok
              ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
              : <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />}
            <span className={p.ok ? 'text-emerald-300/80' : 'text-zinc-400'}>{p.label}</span>
            {!p.ok && <span className="text-amber-300/70">— {p.hint}</span>}
          </div>
        ))}
      </div>

      {/* 启停 + 手动操作（始终可见；条件不满足时置灰并悬停提示原因）*/}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          onClick={() => { setArmed(true); addLog('已启动自动交易引擎 · 自动识别风向 + 小额高杠杆 + 提前止盈', 'ok') }}
          disabled={!!startBlock}
          title={startBlock || '启动自动交易'}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold disabled:opacity-40 disabled:cursor-not-allowed ${
            armed
              ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-500/50 cursor-default'
              : 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200'
          }`}
        >
          <Power className="w-3.5 h-3.5" /> {armed ? '自动交易运行中' : '启动自动交易'}
        </button>
        <button
          onClick={() => { setArmed(false); addLog('已停止自动交易引擎', 'warn') }}
          disabled={!armed}
          title={armed ? '停止自动交易' : '当前未在运行'}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <PowerOff className="w-3.5 h-3.5" /> 停止自动交易
        </button>
        <span className="w-px h-5 bg-white/10 mx-0.5" />
        <button
          onClick={() => placeBalancedOrder()}
          disabled={!!tradeBlock}
          title={tradeBlock || '立即按策略下单'}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-pink-500/20 hover:bg-pink-500/30 text-pink-200 font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Zap className="w-3.5 h-3.5" /> 立即按策略下单
        </button>
        <button
          onClick={() => closePosition('手动平仓')}
          disabled={!!closeBlock}
          title={closeBlock || '平仓'}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <X className="w-3.5 h-3.5" /> 平仓
        </button>
      </div>
      {/* 当前主要卡点提示 */}
      {!armed && startBlock && (
        <div className="text-[11px] text-amber-300/90 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
          无法启动自动交易：{startBlock}
        </div>
      )}

      {armed && (
        <div className="text-[11px] text-emerald-300/80 flex items-start gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
          全自动运行：自动识别风向并按「小额${marginUsd} · {leverage}x · 稳健策略」自动开仓 / 止盈止损 / 提前平仓，应用层无需任何人工确认。
          唯一保留的是钱包自身的签名弹窗（由你的钱包控制，应用无法绕过，密钥始终留在钱包内）—— 如需完全无人值守，请在钱包内开启自动确认。
        </div>
      )}

      {/* 日志 */}
      {log.length > 0 && (
        <div className="rounded-lg border border-white/5 bg-black/30 p-2 max-h-40 overflow-y-auto space-y-0.5 font-mono text-[10.5px]">
          {log.map((l, i) => (
            <div key={i} className={
              l.kind === 'ok' ? 'text-emerald-400' :
              l.kind === 'err' ? 'text-rose-400' :
              l.kind === 'warn' ? 'text-amber-300' : 'text-zinc-400'
            }>
              <span className="text-zinc-600">{new Date(l.t).toLocaleTimeString()} </span>{l.msg}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Field({ label, v, cls }: { label: string; v: string; cls?: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-zinc-500 text-[10px]">{label}</span>
      <span className={cls ?? 'text-zinc-200'}>{v}</span>
    </div>
  )
}

function AlignBadge({ alignment }: { alignment: 'aligned' | 'mixed' | 'conflict' | 'n/a' }) {
  if (alignment === 'n/a') return <span className="text-[10px] text-zinc-500">观望中 · 仅分析</span>
  const map = {
    aligned: { cls: 'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40', label: '与策略印证 ✓' },
    mixed: { cls: 'bg-zinc-500/20 text-zinc-300 ring-zinc-500/40', label: '信号中性' },
    conflict: { cls: 'bg-rose-500/20 text-rose-300 ring-rose-500/40', label: '与策略冲突 ⚠' },
  } as const
  const m = map[alignment]
  return <span className={`px-2 py-0.5 rounded ring-1 font-semibold text-[10px] ${m.cls}`}>{m.label}</span>
}

const GATE_CLS: Record<GateStatus, string> = {
  pass: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30',
  warn: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  block: 'bg-rose-500/15 text-rose-300 ring-rose-500/30',
  na: 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30',
}
const GATE_TXT: Record<GateStatus, string> = { pass: '通过', warn: '注意', block: '否决', na: '无数据' }

/** 全局数据闸门：大脑在下单前读取的整套应用数据，以及每一项的判断 */
function BrainGatePanel({ gate, loading }: { gate: GateResult | null; loading: boolean }) {
  return (
    <div className="mt-2 border-t border-zinc-800 pt-2 space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold text-zinc-200">
          <Database className="w-3.5 h-3.5 text-sky-400" /> 全局数据闸门
          <span className="text-[10px] font-normal text-zinc-500">清算阶梯 · 三所校验 · 持仓结构 · 现货对齐 · 市场状态</span>
        </span>
        {gate && (
          <span className={`text-[10px] px-1.5 py-0.5 rounded ring-1 ${gate.autoVeto ? GATE_CLS.block : GATE_CLS.pass}`}>
            {gate.autoVeto ? '自动模式否决' : '自动模式放行'}
          </span>
        )}
      </div>
      {!gate ? (
        <div className="text-[11px] text-zinc-500">{loading ? '正在汇总三家交易所数据…' : '暂无可评估的开仓方向'}</div>
      ) : (
        <ul className="space-y-1">
          {gate.checks.map((c) => (
            <li key={c.key} className="flex items-start gap-2 text-[11px]">
              <span className={`flex-shrink-0 w-10 text-center px-1 py-0.5 rounded ring-1 text-[10px] ${GATE_CLS[c.status]}`}>{GATE_TXT[c.status]}</span>
              <div className="min-w-0">
                <span className="text-zinc-200">{c.label}</span>
                <span className="text-zinc-400"> · {c.text}</span>
                <div className="text-[10px] text-zinc-600">来源：{c.source}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="text-[10px] text-zinc-500">
        清算点位均为模型估算（不是交易所公布的真实挂单），只用来避开扫损区和判断燃料方向；任一项「否决」时自动模式不下单，手动下单仍可执行。
      </div>
    </div>
  )
}

function GradeBadge({ grade, verdict }: { grade: string; verdict: 'go' | 'caution' | 'block' }) {
  const cls = verdict === 'go' ? 'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40'
    : verdict === 'caution' ? 'bg-amber-500/20 text-amber-300 ring-amber-500/40'
    : 'bg-rose-500/20 text-rose-300 ring-rose-500/40'
  const label = verdict === 'go' ? '放行' : verdict === 'caution' ? '谨慎' : '拦截'
  return <span className={`px-2 py-0.5 rounded ring-1 font-semibold ${cls}`}>评级 {grade} · {label}</span>
}

function RiskCell({ icon, label, v, sub, cls }: { icon: ReactNode; label: string; v: string; sub?: string; cls?: string }) {
  return (
    <div className="flex flex-col rounded bg-black/20 px-2 py-1.5">
      <span className="flex items-center gap-1 text-zinc-500 text-[10px]">{icon}{label}</span>
      <span className={`${cls ?? 'text-zinc-200'} text-[12px]`}>{v}</span>
      {sub && <span className="text-zinc-500 text-[10px]">{sub}</span>}
    </div>
  )
}

function parseLeverage(s: string | undefined): number {
  if (!s) return 5
  const n = parseFloat(String(s).replace(/x/i, ''))
  return Number.isFinite(n) && n > 0 ? n : 5
}

function parseHours(v: number | string | null | undefined): number {
  if (v == null) return 8
  if (typeof v === 'number') return v > 0 ? v : 8
  const n = parseFloat(String(v))
  return Number.isFinite(n) && n > 0 ? n : 8
}

function short(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

function fmt(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return v >= 1000 ? v.toFixed(1) : v.toFixed(4)
}
