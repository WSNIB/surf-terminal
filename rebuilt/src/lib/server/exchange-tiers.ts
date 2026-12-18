import 'server-only';

/**
 * Surf liquidation coverage (from market-liquidation-chart --help / live exchange-list):
 *   Binance, OKX, Bybit, Bitget, Hyperliquid, Gate, HTX, Bitfinex, CoinEx, Aster, Lighter
 *
 * Tier-1 = on-chain perp DEXs Surf exposes in liquidation feeds.
 * Tier-2 = CEXs in the same feeds.
 * exchange-perp snapshots only accept: binance, okx, bybit, bitget, htx, bitfinex, hyperliquid
 */

export type VenueTier = 'onchain' | 'cex' | 'aggregate' | 'unknown';

export const ONCHAIN_TIER1 = ['Hyperliquid', 'Aster', 'Lighter'] as const;
export const CEX_TIER2 = [
  'Binance',
  'OKX',
  'Bybit',
  'Bitget',
  'Gate',
  'HTX',
  'Bitfinex',
  'CoinEx',
] as const;

/** Venues we can pull live perp OI/funding snapshots for (lowercase query ids). */
export const PERP_SNAPSHOT_VENUES = [
  { id: 'hyperliquid', label: 'Hyperliquid', tier: 'onchain' as const, pairQuote: 'USDC' },
  { id: 'binance', label: 'Binance', tier: 'cex' as const, pairQuote: 'USDT' },
  { id: 'okx', label: 'OKX', tier: 'cex' as const, pairQuote: 'USDT' },
  { id: 'bybit', label: 'Bybit', tier: 'cex' as const, pairQuote: 'USDT' },
  { id: 'bitget', label: 'Bitget', tier: 'cex' as const, pairQuote: 'USDT' },
] as const;

export const LIQ_CHART_VENUES = [
  'Hyperliquid',
  'Aster',
  'Lighter',
  'Binance',
  'OKX',
  'Bybit',
  'Bitget',
  'Gate',
  'HTX',
  'Bitfinex',
] as const;

export function classifyExchange(name: string): VenueTier {
  const n = name.trim();
  if (!n) return 'unknown';
  if (n === 'All' || n.toLowerCase() === 'all') return 'aggregate';
  if ((ONCHAIN_TIER1 as readonly string[]).some((x) => x.toLowerCase() === n.toLowerCase())) {
    return 'onchain';
  }
  if ((CEX_TIER2 as readonly string[]).some((x) => x.toLowerCase() === n.toLowerCase())) {
    return 'cex';
  }
  // Heuristic: names containing "dex" / known on-chain brands
  const lower = n.toLowerCase();
  if (lower.includes('hyperliquid') || lower.includes('aster') || lower.includes('lighter')) {
    return 'onchain';
  }
  return 'unknown';
}

export function tierLabel(tier: VenueTier): string {
  switch (tier) {
    case 'onchain':
      return '一级·链上永续';
    case 'cex':
      return '二级·中心化交易所';
    case 'aggregate':
      return '全网汇总';
    default:
      return '未分类';
  }
}
