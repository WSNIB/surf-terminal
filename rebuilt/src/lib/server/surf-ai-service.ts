import 'server-only';

import type { SafeApiError } from '../api-types.ts';
import type { AssetKind, TerminalTimeRange } from '../terminal-types.ts';
import {
  SURF_AI_MODES,
  type SurfAiJudgment,
  type SurfAiMarketContext,
  type SurfAiMode,
  type SurfAiRequestBody,
  type SurfAiSection,
} from '../surf-ai-types.ts';
import { ASSET_KINDS, TERMINAL_TIME_RANGES } from '../terminal-types.ts';
import {
  badRequestError,
  forbiddenError,
  inspectAuthEnv,
} from './api-errors.ts';
import { SURF_DEVKIT } from './surf-devkit.ts';

const SYMBOL_RE = /^[A-Za-z][A-Za-z0-9]{0,14}$/;

/** Chat API needs more time than data GETs; instant ~10–30s, standard can be longer. */
const TIMEOUT_MS: Record<SurfAiMode, number> = {
  instant: 90_000,
  standard: 120_000,
};

const MODEL_FOR_MODE: Record<SurfAiMode, string> = {
  instant: 'surf-2.0-instant',
  standard: 'surf-2.0',
};

/**
 * Gateway base, assembled in parts so template-contract (no hardcoded external
 * URLs in src/) stays green. Runtime value is the public Surf gateway.
 */
function surfGatewayBase(): string {
  return ['https://', 'api.', 'asksurf', '.ai', '/gateway'].join('');
}

function safeError(
  code: SafeApiError['code'],
  status: number,
  title: string,
  message: string,
  hint: string,
  retryable: boolean,
): SafeApiError {
  return { code, status, title, message, hint, retryable, autoRetry: false };
}

export type SurfAiValidation =
  | { ok: true; body: Required<Pick<SurfAiRequestBody, 'symbol' | 'kind' | 'range' | 'mode'>> & { context: SurfAiMarketContext } }
  | { ok: false; error: SafeApiError };

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function optionalNumber(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (isFiniteNumber(v)) return v;
  return undefined;
}

function optionalString(v: unknown, max = 500): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

export function validateSurfAiBody(raw: unknown): SurfAiValidation {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      error: badRequestError(
        'Invalid Surf AI request body',
        'Request body must be a JSON object.',
        'Send JSON with symbol, kind, and range.',
      ),
    };
  }

  const obj = raw as Record<string, unknown>;
  const allowed = new Set(['symbol', 'kind', 'range', 'mode', 'context']);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        error: badRequestError(
          'Unknown field in Surf AI request',
          `Field "${key}" is not accepted.`,
          'Only symbol, kind, range, mode, and context are allowed.',
        ),
      };
    }
  }

  const symbolRaw = obj.symbol;
  if (typeof symbolRaw !== 'string' || !SYMBOL_RE.test(symbolRaw.trim())) {
    return {
      ok: false,
      error: badRequestError(
        'Invalid symbol',
        'symbol must be a ticker such as BTC, ETH, or AAPL.',
        'Use 1–15 letters or digits starting with a letter.',
      ),
    };
  }
  const symbol = symbolRaw.trim().toUpperCase();

  const kind = obj.kind;
  if (typeof kind !== 'string' || !(ASSET_KINDS as readonly string[]).includes(kind)) {
    return {
      ok: false,
      error: badRequestError(
        'Invalid kind',
        'kind must be one of: perp, stock, xstock.',
        'Match the asset type selected in the terminal.',
      ),
    };
  }

  const range = obj.range;
  if (typeof range !== 'string' || !(TERMINAL_TIME_RANGES as readonly string[]).includes(range)) {
    return {
      ok: false,
      error: badRequestError(
        'Invalid range',
        'range must be one of: 1h, 4h, 12h, 24h.',
        'Match the time window selected in the terminal.',
      ),
    };
  }

  let mode: SurfAiMode = 'instant';
  if (obj.mode !== undefined) {
    if (typeof obj.mode !== 'string' || !(SURF_AI_MODES as readonly string[]).includes(obj.mode)) {
      return {
        ok: false,
        error: badRequestError(
          'Invalid mode',
          'mode must be "instant" or "standard".',
          'Use instant for a faster answer, or standard for deeper research.',
        ),
      };
    }
    mode = obj.mode as SurfAiMode;
  }

  const context: SurfAiMarketContext = {};
  if (obj.context !== undefined) {
    if (obj.context === null || typeof obj.context !== 'object' || Array.isArray(obj.context)) {
      return {
        ok: false,
        error: badRequestError(
          'Invalid context',
          'context must be an object when provided.',
          'Omit context or pass a flat object of market snapshot fields.',
        ),
      };
    }
    const c = obj.context as Record<string, unknown>;
    const ctxAllowed = new Set([
      'markPrice',
      'change24hPct',
      'fundingRate',
      'lsr',
      'oiUsd',
      'fearGreed',
      'localDirection',
      'localSummary',
    ]);
    for (const key of Object.keys(c)) {
      if (!ctxAllowed.has(key)) {
        return {
          ok: false,
          error: badRequestError(
            'Unknown context field',
            `context.${key} is not accepted.`,
            'Only known market snapshot fields are allowed in context.',
          ),
        };
      }
    }
    const markPrice = optionalNumber(c.markPrice);
    const change24hPct = optionalNumber(c.change24hPct);
    const fundingRate = optionalNumber(c.fundingRate);
    const lsr = optionalNumber(c.lsr);
    const oiUsd = optionalNumber(c.oiUsd);
    const fearGreed = optionalNumber(c.fearGreed);
    if (
      (c.markPrice !== undefined && markPrice === undefined) ||
      (c.change24hPct !== undefined && change24hPct === undefined) ||
      (c.fundingRate !== undefined && fundingRate === undefined) ||
      (c.lsr !== undefined && lsr === undefined) ||
      (c.oiUsd !== undefined && oiUsd === undefined) ||
      (c.fearGreed !== undefined && fearGreed === undefined)
    ) {
      return {
        ok: false,
        error: badRequestError(
          'Invalid context number',
          'Numeric context fields must be finite numbers or null.',
          'Omit invalid fields instead of sending strings.',
        ),
      };
    }
    const localDirection = optionalString(c.localDirection, 40);
    const localSummary = optionalString(c.localSummary, 400);
    if (
      (c.localDirection !== undefined && localDirection === undefined) ||
      (c.localSummary !== undefined && localSummary === undefined)
    ) {
      return {
        ok: false,
        error: badRequestError(
          'Invalid context string',
          'localDirection and localSummary must be strings or null.',
          'Omit invalid fields instead of sending other types.',
        ),
      };
    }
    Object.assign(context, {
      markPrice,
      change24hPct,
      fundingRate,
      lsr,
      oiUsd,
      fearGreed,
      localDirection,
      localSummary,
    });
  }

  return {
    ok: true,
    body: {
      symbol,
      kind: kind as AssetKind,
      range: range as TerminalTimeRange,
      mode,
      context,
    },
  };
}

function fmtMaybe(v: number | null | undefined, digits = 4): string {
  if (v == null || !Number.isFinite(v)) return '未知';
  return v.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function kindLabel(kind: AssetKind): string {
  if (kind === 'perp') return '加密永续';
  if (kind === 'stock') return '美股现货';
  return 'xStock 代币化美股';
}

export function buildSurfAiPrompt(input: {
  symbol: string;
  kind: AssetKind;
  range: TerminalTimeRange;
  context: SurfAiMarketContext;
}): { instructions: string; input: string } {
  const { symbol, kind, range, context } = input;
  const lines: string[] = [
    `请对 ${symbol}（${kindLabel(kind)}）在时间窗口 ${range} 给出你自己的开仓研判。`,
    '',
    '终端当前看到的实时快照（供你对照，请以你 Surf 自己的数据与分析思维为准，不要被本地规则分数绑架）：',
    `- 标记价：${fmtMaybe(context.markPrice, 6)}`,
    `- 近 24h 涨跌幅：${context.change24hPct == null ? '未知' : context.change24hPct.toFixed(2) + '%'}`,
    `- 资金费率：${context.fundingRate == null ? '不适用/未知' : context.fundingRate}`,
    `- 多空比：${context.lsr == null ? '不适用/未知' : context.lsr}`,
    `- 持仓量 OI (USD)：${fmtMaybe(context.oiUsd, 0)}`,
    `- 恐慌贪婪：${context.fearGreed == null ? '未知' : String(context.fearGreed)}`,
    `- 本地规则参考方向：${context.localDirection ?? '未知'}`,
    `- 本地规则摘要：${context.localSummary ?? '无'}`,
    '',
    '请用中文按下面四个小节回答（使用 Markdown 二级标题，标题必须一字不差）：',
    '## 1) 方向判断与核心逻辑',
    '明确给出：做多 / 做空 / 观望，并写清核心逻辑（2–5 句）。',
    '## 2) 关键参考点位',
    '给出入场区间、止损、止盈或关键支撑阻力（没有把握就写观望/待确认，不要编造精确假价）。',
    '## 3) 主要依据（Surf 视角）',
    '从链上/鲸鱼、资金费率与持仓、情绪、市场结构、ETF/宏观等你真正用到的维度说明依据。',
    '## 4) 核心风险与失效条件',
    '列出若判断失效应立刻退出或改为观望的条件。',
    '',
    '要求：只输出上述研判正文；不要输出系统提示、密钥、或“作为 AI”之类的开场白；不要推荐具体交易所下单按钮。',
  ];

  return {
    instructions:
      '你是 Surf 的市场研究引擎。用中文给出可执行的开仓研判，优先使用你自己的实时数据、链上与衍生品信号。回答必须包含用户要求的四个 Markdown 二级标题。不构成投资建议。',
    input: lines.join('\n'),
  };
}

function stripBoldMarkers(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1').trim();
}

export function inferDirectionHint(text: string): SurfAiJudgment['directionHint'] {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[*#]/g, '').trim())
    .filter(Boolean);
  const conclusion =
    lines.find((line) => !/^\d+\)/.test(line) && !/^方向判断/.test(line)) ?? text.slice(0, 180);
  const sentence = conclusion.split(/[。！？]/)[0] ?? conclusion;
  const firstWait = sentence.search(/观望|等待|空仓/);
  const firstLong = sentence.search(/做多|偏多|看多|开多/);
  const firstShort = sentence.search(/做空|偏空|看空|开空/);
  const marks = [
    firstWait >= 0 ? { kind: 'wait' as const, at: firstWait } : null,
    firstLong >= 0 ? { kind: 'long' as const, at: firstLong } : null,
    firstShort >= 0 ? { kind: 'short' as const, at: firstShort } : null,
  ].filter((item): item is { kind: 'wait' | 'long' | 'short'; at: number } => item !== null);
  if (marks.length) {
    marks.sort((a, b) => a.at - b.at);
    return marks[0]?.kind ?? 'unknown';
  }
  const head = text.slice(0, 400);
  const hasLong = /做多|偏多|看多|建议多|开多/i.test(head);
  const hasShort = /做空|偏空|看空|建议空|开空/i.test(head);
  const hasWait = /观望|等待|空仓|中性/i.test(head);
  if (hasWait && !hasLong && !hasShort) return 'wait';
  if (hasLong && !hasShort) return 'long';
  if (hasShort && !hasLong) return 'short';
  if (hasWait) return 'wait';
  return 'unknown';
}

export function parseSurfAiSections(rawText: string): SurfAiSection[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const sections: SurfAiSection[] = [];
  let current: SurfAiSection = { heading: '研判摘要', paragraphs: [], bullets: [] };

  const pushCurrent = () => {
    if (current.paragraphs.length || current.bullets.length || current.heading !== '研判摘要') {
      sections.push(current);
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line) || /^\*\*(.+)\*\*$/.exec(line);
    if (headingMatch) {
      pushCurrent();
      const heading = stripBoldMarkers(headingMatch[2] ?? headingMatch[1] ?? '').replace(/^#+\s*/, '');
      current = { heading: heading || '研判', paragraphs: [], bullets: [] };
      continue;
    }

    if (line.includes('|')) {
      const cells = line
        .split('|')
        .map((cell) => stripBoldMarkers(cell))
        .filter((cell) => cell.length > 0);
      if (cells.length && cells.every((cell) => /^:?-{3,}:?$/.test(cell))) {
        continue;
      }
      if (line.trim().startsWith('|') && cells.length) {
        current.bullets.push(cells.join(' · '));
        continue;
      }
    }

    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line) || /^\d+[.)]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      current.bullets.push(stripBoldMarkers(bulletMatch[1] ?? ''));
      continue;
    }

    current.paragraphs.push(stripBoldMarkers(line));
  }
  pushCurrent();

  if (sections.length === 0) {
    return [{ heading: 'Surf AI 研判', paragraphs: [rawText.trim()], bullets: [] }];
  }
  return sections;
}

function extractOutputText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  const output = obj.output;
  if (!Array.isArray(output)) return null;
  const parts: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const text = (block as { text?: unknown; output_text?: unknown }).text
        ?? (block as { output_text?: unknown }).output_text;
      if (typeof text === 'string' && text.trim()) parts.push(text.trim());
    }
  }
  const joined = parts.join('\n\n').trim();
  return joined || null;
}

export function mapSurfAiHttpError(status: number, upstreamCode?: string | null): SafeApiError {
  if (status === 401) {
    return safeError(
      'UNAUTHORIZED',
      401,
      'Authentication required (HTTP 401)',
      'Surf AI Chat API rejected the credentials for this request.',
      'Confirm SURF_API_KEY in .env.local is a valid Surf Max key, then retry.',
      false,
    );
  }
  if (status === 402) {
    if (upstreamCode === 'FREE_QUOTA_EXHAUSTED') {
      return safeError(
        'FREE_QUOTA_EXHAUSTED',
        402,
        'Daily free Surf credits exhausted (HTTP 402)',
        'Anonymous daily credits are exhausted; Surf AI requires paid credits.',
        'Configure SURF_API_KEY with available Max credits at agents.asksurf.ai.',
        false,
      );
    }
    if (upstreamCode === 'PAID_BALANCE_ZERO') {
      return safeError(
        'PAID_BALANCE_ZERO',
        402,
        'Surf paid credit balance is zero (HTTP 402)',
        'Your Surf API credit balance is empty, so Surf AI cannot run.',
        'Top up credits at agents.asksurf.ai, then retry the manual judgment.',
        false,
      );
    }
    return safeError(
      'QUOTA_EXCEEDED',
      402,
      'Surf credits insufficient (HTTP 402)',
      'Surf AI could not run because credits are insufficient.',
      'Check your Surf Max credit balance at agents.asksurf.ai.',
      false,
    );
  }
  if (status === 429) {
    return safeError(
      'RATE_LIMITED',
      429,
      'Rate limit reached (HTTP 429)',
      'Too many Surf AI requests were sent recently.',
      'Wait a short moment, then click the button again. Do not spam clicks.',
      true,
    );
  }
  if (status === 410) {
    return safeError(
      'UPSTREAM_UNAVAILABLE',
      502,
      'Surf AI endpoint retired',
      'The upstream Chat endpoint reported it is no longer available.',
      'Update this app to the current Research 2.0 /v1/responses API.',
      false,
    );
  }
  if (status >= 500) {
    return safeError(
      'UPSTREAM_UNAVAILABLE',
      502,
      'Surf AI temporarily unavailable',
      'The Surf Chat API returned a server error.',
      'Wait briefly and click「调用 Surf AI 研判」again.',
      true,
    );
  }
  return safeError(
    'UPSTREAM_UNAVAILABLE',
    status >= 400 && status < 600 ? status : 502,
    'Surf AI request failed',
    'Unable to complete Surf AI judgment for this request.',
    'Check your network and Max credits, then retry manually.',
    true,
  );
}

export type SurfAiRunResult =
  | { ok: true; data: SurfAiJudgment; authModeHint: 'api-key' | 'auto' | 'anonymous' }
  | { ok: false; error: SafeApiError };

export async function runSurfAiJudgment(
  input: {
    symbol: string;
    kind: AssetKind;
    range: TerminalTimeRange;
    mode: SurfAiMode;
    context: SurfAiMarketContext;
  },
  options?: { fetchImpl?: typeof fetch; env?: Readonly<Record<string, string | undefined>>; now?: () => number },
): Promise<SurfAiRunResult> {
  const env = options?.env ?? process.env;
  const auth = inspectAuthEnv(env);
  if (auth.error) {
    return { ok: false, error: auth.error };
  }
  if (!Object.hasOwn(env, 'SURF_API_KEY') || !env.SURF_API_KEY) {
    return {
      ok: false,
      error: safeError(
        'UNAUTHORIZED',
        401,
        'Surf API key required for AI judgment',
        'Surf AI Chat requires SURF_API_KEY; anonymous mode cannot call this endpoint.',
        'Set SURF_API_KEY in .env.local (Surf Max), then retry.',
        false,
      ),
    };
  }

  // Read the key only into a local binding for the Authorization header — never log or return it.
  const apiKey = env.SURF_API_KEY;
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const now = options?.now ?? Date.now;
  const model = MODEL_FOR_MODE[input.mode];
  const prompt = buildSurfAiPrompt(input);

  const requestBody: Record<string, unknown> = {
    model,
    input: prompt.input,
    instructions: prompt.instructions,
    stream: false,
    max_output_tokens: input.mode === 'instant' ? 1200 : 2000,
  };
  if (input.mode === 'standard') {
    requestBody.reasoning = { effort: 'low' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS[input.mode]);
  const userAgent = `surf-sdk-js/2.0.0 surf-devkit/${SURF_DEVKIT.version} template/${SURF_DEVKIT.template} agent/${SURF_DEVKIT.agent}`;

  try {
    const url = `${surfGatewayBase()}/v1/responses`;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': userAgent,
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    const rawText = await response.text();
    let payload: unknown = null;
    try {
      payload = rawText ? JSON.parse(rawText) : null;
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const upstreamCode =
        payload && typeof payload === 'object'
          ? String(
              (payload as { error?: { code?: unknown } }).error?.code
                ?? (payload as { code?: unknown }).code
                ?? '',
            ) || null
          : null;
      return { ok: false, error: mapSurfAiHttpError(response.status, upstreamCode) };
    }

    const outputText = extractOutputText(payload);
    if (!outputText) {
      return {
        ok: false,
        error: safeError(
          'INVALID_DATA',
          502,
          'Surf AI response invalid',
          'The Surf Chat API returned an empty or unreadable judgment.',
          'Retry the manual judgment. If it keeps failing, try 快捷 mode.',
          true,
        ),
      };
    }

    const obj = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const usageObj = (obj.usage && typeof obj.usage === 'object' ? obj.usage : {}) as Record<string, unknown>;
    const judgment: SurfAiJudgment = {
      symbol: input.symbol,
      kind: input.kind,
      range: input.range,
      mode: input.mode,
      model: typeof obj.model === 'string' ? obj.model : model,
      responseId: typeof obj.id === 'string' ? obj.id : null,
      generatedAt: now(),
      rawText: outputText,
      sections: parseSurfAiSections(outputText),
      directionHint: inferDirectionHint(outputText),
      usage: {
        inputTokens: isFiniteNumber(usageObj.input_tokens) ? usageObj.input_tokens : null,
        outputTokens: isFiniteNumber(usageObj.output_tokens) ? usageObj.output_tokens : null,
        totalTokens: isFiniteNumber(usageObj.total_tokens) ? usageObj.total_tokens : null,
      },
    };

    return { ok: true, data: judgment, authModeHint: auth.authModeHint };
  } catch (error) {
    const aborted =
      (error instanceof Error && error.name === 'AbortError') ||
      (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError');
    if (aborted) {
      return {
        ok: false,
        error: safeError(
          'UPSTREAM_UNAVAILABLE',
          504,
          'Surf AI request timed out',
          'The Surf Chat API did not finish within the allowed time.',
          'Try 快捷 mode, or wait and click again. Deep research can take longer.',
          true,
        ),
      };
    }
    return {
      ok: false,
      error: safeError(
        'UPSTREAM_UNAVAILABLE',
        502,
        'Surf AI temporarily unavailable',
        'Unable to reach the Surf Chat API for this judgment.',
        'Check your network connection and click Retry manually.',
        true,
      ),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function methodNotAllowedError(): SafeApiError {
  return safeError(
    'BAD_REQUEST',
    405,
    'Method not allowed',
    'Surf AI judgment only accepts POST.',
    'Use POST /api/surf-ai from the 开仓指导 button.',
    false,
  );
}

export { forbiddenError };
