/** Shared client/server types for the Surf Terminal (no server-only import). */

export const TERMINAL_SYMBOLS = [
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'AVAX', 'LINK', 'SUI', 'ADA', 'DOT', 'NEAR',
] as const;

export type TerminalSymbol = (typeof TERMINAL_SYMBOLS)[number];

export const TERMINAL_TIME_RANGES = ['1h', '4h', '12h', '24h'] as const;
export type TerminalTimeRange = (typeof TERMINAL_TIME_RANGES)[number];

export const ASSET_KINDS = ['perp', 'stock', 'xstock'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export type VenueTier = 'onchain' | 'cex' | 'aggregate' | 'unknown';

export interface ExchangeLiqRow {
  exchange: string;
  tier: VenueTier;
  tierLabel: string;
  liquidationUsd: number;
  longLiquidationUsd: number;
  shortLiquidationUsd: number;
  shareOfAll: number | null;
}

export interface LiqChartPoint {
  timestamp: number;
  longUsd: number;
  shortUsd: number;
  exchange: string;
  tier: VenueTier;
}

export interface LiqOrderRow {
  exchange: string;
  tier: VenueTier;
  symbol: string;
  side: string | null;
  amountUsd: number | null;
  price: number | null;
  timestamp: number | null;
}

export interface PerpVenueSnapshot {
  exchange: string;
  tier: VenueTier;
  tierLabel: string;
  pair: string;
  markPrice: number | null;
  indexPrice: number | null;
  fundingRate: number | null;
  fundingRate8h: number | null;
  openInterestUsd: number | null;
  openInterestAmount: number | null;
  ok: boolean;
  error: string | null;
}

export interface LiqBand {
  side: 'long' | 'short';
  leverage: number;
  price: number;
  distancePct: number;
  oiFuelUsd: number;
  label: string;
}

export interface LiqTierRow {
  rank: number;
  tag: string;
  side: 'long' | 'short';
  price: number;
  distancePct: number;
  amountUsd: number;
  isWall: boolean;
}

export interface LiqBandsModel {
  kind: 'derived';
  disclaimer: string;
  markPrice: number | null;
  totalOiUsd: number | null;
  longOiUsd: number | null;
  shortOiUsd: number | null;
  lsr: number | null;
  step: number | null;
  bands: LiqBand[];
  upper15: LiqTierRow[];
  lower15: LiqTierRow[];
  nearestLong: LiqBand | null;
  nearestShort: LiqBand | null;
}

export interface EntryGuidanceFactor {
  label: string;
  value: string;
  bias: 'long' | 'short' | 'neutral';
  detail: string;
}

export interface EntryGuidance {
  symbol: string;
  kind: AssetKind;
  direction: 'long' | 'short' | 'wait';
  directionLabel: string;
  signalStrength: 'strong' | 'moderate' | 'weak';
  signalLabel: string;
  score: number;
  confidence: number;
  markPrice: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  entryIdeal: number | null;
  stopLoss: number | null;
  stopLossPct: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  riskReward1: number | null;
  riskReward2: number | null;
  suggestedLeverage: number;
  suggestedMarginPct: number;
  maxRiskPct: number;
  summary: string;
  factors: EntryGuidanceFactor[];
  disclaimer: string;
  isEquityMode: boolean;
}

export interface ProfilePlan {
  key: string;
  name: string;
  icon: 'shield' | 'target' | 'flame';
  desc: string;
  threshold: number;
  leverage: string;
  score: number;
  direction: 'long' | 'short' | 'wait';
  action: 'open_long' | 'open_short' | 'wait';
  passes: boolean;
  confidence: number;
  entry: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  sizePct: number;
  reasons: string[];
}

export interface LayerRow {
  key: string;
  label: string;
  value: string;
  bias: 'long' | 'short' | 'neutral';
  detail: string;
  source: 'surf' | 'derived';
}

export interface TerminalSnapshot {
  symbol: string;
  kind: AssetKind;
  asOf: number;
  price: number | null;
  change24hPct: number | null;
  fundingRate: number | null;
  lsr: number | null;
  oiUsd: number | null;
  fearGreed: number | null;
  layers: LayerRow[];
  guidance: EntryGuidance;
  profiles: ProfilePlan[];
  playbook: {
    side: 'long' | 'short' | 'neutral';
    confidence: number;
    summary: string;
    reasons: string[];
  };
  venues: PerpVenueSnapshot[];
  liquidation: {
    timeRange: TerminalTimeRange;
    all: ExchangeLiqRow | null;
    onchain: ExchangeLiqRow[];
    cex: ExchangeLiqRow[];
    unknown: ExchangeLiqRow[];
    chart: LiqChartPoint[];
    recentOrders: LiqOrderRow[];
    bands: LiqBandsModel;
    coverageNote: string;
  };
  equity: null | {
    symbol: string;
    name: string | null;
    last: number | null;
    changePct: number | null;
    marketCap: number | null;
    note: string;
  };
  oiHistory: { timestamp: number; openInterestUsd: number }[];
  oiRing: { ts: number; oiUsd: number | null; price: number | null; lsr: number | null }[];
  contract: {
    symbol: string;
    kind: AssetKind;
    mark: number | null;
    direction: string;
    nearestLiqLong: number | null;
    nearestLiqShort: number | null;
    disclaimer: string;
  };
  sources: { label: string; detail: string }[];
  gaps: string[];
}
