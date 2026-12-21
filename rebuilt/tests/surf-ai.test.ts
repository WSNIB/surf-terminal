import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildSurfAiPrompt,
  inferDirectionHint,
  mapSurfAiHttpError,
  parseSurfAiSections,
  runSurfAiJudgment,
  validateSurfAiBody,
} from '../src/lib/server/surf-ai-service.ts';
import { validateLoopbackRequest } from '../src/lib/server/request-guard.ts';
import { SURF_AI_API_PATH, SURF_AI_REQUEST_TAG } from '../src/lib/surf-ai-types.ts';

test('validateSurfAiBody accepts a normal request and normalizes symbol', () => {
  const result = validateSurfAiBody({
    symbol: 'btc',
    kind: 'perp',
    range: '24h',
    mode: 'instant',
    context: { markPrice: 45000, localDirection: '观望' },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.body.symbol, 'BTC');
  assert.equal(result.body.kind, 'perp');
  assert.equal(result.body.range, '24h');
  assert.equal(result.body.mode, 'instant');
  assert.equal(result.body.context.markPrice, 45000);
});

test('validateSurfAiBody rejects unknown fields, bad enums, and bad context types', () => {
  assert.equal(validateSurfAiBody(null).ok, false);
  assert.equal(validateSurfAiBody({ symbol: 'BTC', kind: 'perp', range: '24h', extra: 1 }).ok, false);
  assert.equal(validateSurfAiBody({ symbol: '!!!', kind: 'perp', range: '24h' }).ok, false);
  assert.equal(validateSurfAiBody({ symbol: 'BTC', kind: 'PERP', range: '24h' }).ok, false);
  assert.equal(validateSurfAiBody({ symbol: 'BTC', kind: 'perp', range: '2d' }).ok, false);
  assert.equal(validateSurfAiBody({ symbol: 'BTC', kind: 'perp', range: '24h', mode: 'deep' }).ok, false);
  assert.equal(
    validateSurfAiBody({
      symbol: 'BTC',
      kind: 'perp',
      range: '24h',
      context: { markPrice: 'high' },
    }).ok,
    false,
  );
  assert.equal(
    validateSurfAiBody({
      symbol: 'BTC',
      kind: 'perp',
      range: '24h',
      context: { hacked: true },
    }).ok,
    false,
  );
});

test('loopback guard rejects cross-origin browser calls to /api/surf-ai', () => {
  const blocked = validateLoopbackRequest(
    new Headers({
      host: '127.0.0.1:3000',
      origin: 'http://evil.example',
      'user-agent': 'Mozilla/5.0',
      'sec-fetch-site': 'cross-site',
      'x-surf-request': SURF_AI_REQUEST_TAG,
    }),
    {
      requestUrl: 'http://127.0.0.1:3000' + SURF_AI_API_PATH,
      requestTag: SURF_AI_REQUEST_TAG,
      apiPath: SURF_AI_API_PATH,
      apiName: 'surf-ai',
    },
  );
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.status, 403);

  const allowed = validateLoopbackRequest(
    new Headers({
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
      'user-agent': 'Mozilla/5.0',
      'sec-fetch-site': 'same-origin',
      'x-surf-request': SURF_AI_REQUEST_TAG,
    }),
    {
      requestUrl: 'http://127.0.0.1:3000' + SURF_AI_API_PATH,
      requestTag: SURF_AI_REQUEST_TAG,
      apiPath: SURF_AI_API_PATH,
      apiName: 'surf-ai',
    },
  );
  assert.equal(allowed.ok, true);
});

test('mapSurfAiHttpError covers 401/402/429/5xx without leaking upstream bodies', () => {
  const e401 = mapSurfAiHttpError(401);
  assert.equal(e401.code, 'UNAUTHORIZED');
  assert.equal(e401.status, 401);
  assert.ok(!JSON.stringify(e401).toLowerCase().includes('bearer'));

  assert.equal(mapSurfAiHttpError(402, 'PAID_BALANCE_ZERO').code, 'PAID_BALANCE_ZERO');
  assert.equal(mapSurfAiHttpError(402, 'FREE_QUOTA_EXHAUSTED').code, 'FREE_QUOTA_EXHAUSTED');
  assert.equal(mapSurfAiHttpError(429).code, 'RATE_LIMITED');
  assert.equal(mapSurfAiHttpError(503).code, 'UPSTREAM_UNAVAILABLE');
});

test('buildSurfAiPrompt asks for four Chinese sections and includes snapshot context', () => {
  const prompt = buildSurfAiPrompt({
    symbol: 'ETH',
    kind: 'perp',
    range: '4h',
    context: {
      markPrice: 2200,
      change24hPct: -2.5,
      fundingRate: 0.0001,
      lsr: 1.1,
      oiUsd: 1_000_000_000,
      fearGreed: 25,
      localDirection: '观望',
      localSummary: '本地规则观望',
    },
  });
  assert.match(prompt.instructions, /Surf/);
  assert.match(prompt.input, /ETH/);
  assert.match(prompt.input, /## 1\) 方向判断与核心逻辑/);
  assert.match(prompt.input, /## 2\) 关键参考点位/);
  assert.match(prompt.input, /## 3\) 主要依据（Surf 视角）/);
  assert.match(prompt.input, /## 4\) 核心风险与失效条件/);
  assert.match(prompt.input, /2,?200/);
  assert.match(prompt.input, /本地规则观望/);
});

test('parseSurfAiSections and inferDirectionHint parse markdown judgments', () => {
  const text = [
    '## 1) 方向判断与核心逻辑',
    '**偏观望（不建议追多）**。动能更像超跌修复。',
    '## 2) 关键参考点位',
    '- 入场：待确认',
    '- 止损：跌破近期低点',
    '## 3) 主要依据（Surf 视角）',
    '恐慌贪婪偏低，多空比拥挤。',
    '## 4) 核心风险与失效条件',
    '若放量突破并站稳则观望失效。',
  ].join('\n');

  const sections = parseSurfAiSections(text);
  assert.ok(sections.length >= 4);
  assert.match(sections[0]?.heading ?? '', /方向判断/);
  assert.ok((sections[1]?.bullets.length ?? 0) >= 1);
  assert.equal(inferDirectionHint(text), 'wait');
  assert.equal(inferDirectionHint('明确建议做多，趋势延续'), 'long');
  assert.equal(inferDirectionHint('建议做空，反弹做空'), 'short');
});

test('runSurfAiJudgment posts to /v1/responses and never returns the API key', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    const body = {
      id: 'resp_test',
      model: 'surf-2.0-instant',
      status: 'completed',
      output_text:
        '## 1) 方向判断与核心逻辑\n做多，结构转强。\n## 2) 关键参考点位\n入场附近。\n## 3) 主要依据（Surf 视角）\n资金费率转正。\n## 4) 核心风险与失效条件\n跌破则失效。',
      usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const result = await runSurfAiJudgment(
    {
      symbol: 'BTC',
      kind: 'perp',
      range: '24h',
      mode: 'instant',
      context: { markPrice: 50000 },
    },
    {
      fetchImpl: fakeFetch,
      env: { SURF_API_KEY: 'test-secret-key-do-not-leak' },
      now: () => 1_700_000_000_000,
    },
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.url, /\/v1\/responses$/);
  assert.equal(calls[0]!.init.method, 'POST');
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer test-secret-key-do-not-leak');
  assert.equal(result.data.symbol, 'BTC');
  assert.equal(result.data.model, 'surf-2.0-instant');
  assert.equal(result.data.directionHint, 'long');
  assert.ok(result.data.sections.length >= 1);
  assert.equal(result.data.usage.totalTokens, 30);
  assert.ok(!JSON.stringify(result).includes('test-secret-key-do-not-leak'));
});

test('runSurfAiJudgment maps missing key, HTTP 429, and timeout', async () => {
  const missing = await runSurfAiJudgment(
    { symbol: 'BTC', kind: 'perp', range: '1h', mode: 'instant', context: {} },
    { env: {}, fetchImpl: async () => new Response('{}') },
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error.code, 'UNAUTHORIZED');

  const limited = await runSurfAiJudgment(
    { symbol: 'BTC', kind: 'perp', range: '1h', mode: 'instant', context: {} },
    {
      env: { SURF_API_KEY: 'k' },
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), { status: 429 }),
    },
  );
  assert.equal(limited.ok, false);
  if (!limited.ok) assert.equal(limited.error.code, 'RATE_LIMITED');

  const timedOut = await runSurfAiJudgment(
    { symbol: 'BTC', kind: 'perp', range: '1h', mode: 'instant', context: {} },
    {
      env: { SURF_API_KEY: 'k' },
      fetchImpl: async () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
    },
  );
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) {
    assert.equal(timedOut.error.code, 'UPSTREAM_UNAVAILABLE');
    assert.equal(timedOut.error.status, 504);
  }
});
