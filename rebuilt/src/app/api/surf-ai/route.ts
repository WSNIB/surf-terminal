import 'server-only';

import type { ApiResponse } from '@/lib/api-types.ts';
import type { SurfAiJudgment } from '@/lib/surf-ai-types.ts';
import { SURF_AI_API_PATH, SURF_AI_REQUEST_TAG } from '@/lib/surf-ai-types.ts';
import { forbiddenError } from '@/lib/server/api-errors.ts';
import { validateLoopbackRequest } from '@/lib/server/request-guard.ts';
import {
  methodNotAllowedError,
  runSurfAiJudgment,
  validateSurfAiBody,
} from '@/lib/server/surf-ai-service.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function json(status: number, body: ApiResponse<SurfAiJudgment>): Response {
  return Response.json(body, { status, headers: SECURITY_HEADERS });
}

function guardFailure(reason: string): Response {
  return json(403, {
    ok: false,
    data: null,
    error: forbiddenError(reason, `Only same-origin loopback calls with ${SURF_AI_REQUEST_TAG} may use ${SURF_AI_API_PATH}.`),
  });
}

export async function GET() {
  return json(405, { ok: false, data: null, error: methodNotAllowedError() });
}

export async function POST(request: Request) {
  const guard = validateLoopbackRequest(request.headers, {
    requestUrl: request.url,
    requestTag: SURF_AI_REQUEST_TAG,
    apiPath: SURF_AI_API_PATH,
    apiName: 'surf-ai',
  });
  if (!guard.ok) {
    return guardFailure(guard.reason);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json(400, {
      ok: false,
      data: null,
      error: {
        code: 'BAD_REQUEST',
        status: 400,
        title: 'Invalid JSON body',
        message: 'Request body must be valid JSON.',
        hint: 'Send a JSON object with symbol, kind, and range.',
        retryable: false,
        autoRetry: false,
      },
    });
  }

  const validated = validateSurfAiBody(raw);
  if (!validated.ok) {
    return json(validated.error.status, { ok: false, data: null, error: validated.error });
  }

  const result = await runSurfAiJudgment(validated.body);
  if (!result.ok) {
    return json(result.error.status, { ok: false, data: null, error: result.error });
  }

  return json(200, {
    ok: true,
    source: 'Surf AI Chat · Research 2.0 (/v1/responses)',
    authModeHint: result.authModeHint,
    fetchedAt: result.data.generatedAt,
    cached: false,
    cacheTtlMs: 0,
    cacheExpiresAt: result.data.generatedAt,
    data: result.data,
    error: null,
  });
}
