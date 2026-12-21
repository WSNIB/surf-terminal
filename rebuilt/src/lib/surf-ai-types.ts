/** Shared client/server types for Surf AI judgment (no server-only import). */

import type { AssetKind, TerminalTimeRange } from './terminal-types.ts';

export const SURF_AI_MODES = ['instant', 'standard'] as const;
export type SurfAiMode = (typeof SURF_AI_MODES)[number];

export const SURF_AI_REQUEST_TAG = 'surf-ai-ui';
export const SURF_AI_API_PATH = '/api/surf-ai';

export interface SurfAiMarketContext {
  markPrice?: number | null;
  change24hPct?: number | null;
  fundingRate?: number | null;
  lsr?: number | null;
  oiUsd?: number | null;
  fearGreed?: number | null;
  localDirection?: string | null;
  localSummary?: string | null;
}

export interface SurfAiRequestBody {
  symbol: string;
  kind: AssetKind;
  range: TerminalTimeRange;
  mode?: SurfAiMode;
  context?: SurfAiMarketContext;
}

export interface SurfAiSection {
  heading: string;
  paragraphs: string[];
  bullets: string[];
}

export interface SurfAiJudgment {
  symbol: string;
  kind: AssetKind;
  range: TerminalTimeRange;
  mode: SurfAiMode;
  model: string;
  responseId: string | null;
  generatedAt: number;
  /** Plain text from Surf (also used for copy). */
  rawText: string;
  /** Parsed readable sections for the UI. */
  sections: SurfAiSection[];
  directionHint: 'long' | 'short' | 'wait' | 'unknown';
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  };
}

export const SURF_AI_MODE_LABELS: Record<SurfAiMode, string> = {
  instant: '快捷（surf-2.0-instant · 约 20 额度）',
  standard: '深度（surf-2.0 · reasoning.low · 约 50 额度）',
};
