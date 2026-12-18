import 'server-only';
import type { AuthBillingHint, SafeApiError } from '../api-types.ts';

// Safe errors for the template routes. Nothing here copies an upstream message,
// body or stack: every title, message and hint is fixed text.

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

export function badRequestError(title: string, message: string, hint: string): SafeApiError {
  return safeError('BAD_REQUEST', 400, title, message, hint, false);
}

export function forbiddenError(reason: string, hint: string): SafeApiError {
  return safeError('FORBIDDEN', 403, 'Request blocked', reason, hint, false);
}

export function notFoundError(subject: string): SafeApiError {
  return safeError(
    'NOT_FOUND',
    404,
    `${subject} not found`,
    `The Surf data API has no ${subject.toLowerCase()} for this input.`,
    'Check the spelling or try another name or ticker.',
    false,
  );
}

export function noDataError(subject: string): SafeApiError {
  return safeError(
    'NO_DATA',
    502,
    `${subject} unavailable`,
    `The Surf data API returned no usable ${subject.toLowerCase()}.`,
    'Placeholder data is never shown. Try again manually in a moment.',
    true,
  );
}

export function invalidDataError(subject: string): SafeApiError {
  return safeError(
    'INVALID_DATA',
    502,
    `${subject} response invalid`,
    `The Surf data API response for ${subject.toLowerCase()} did not have the expected shape.`,
    'Try again manually. If it persists, check that vendor/sdk matches this template.',
    true,
  );
}

export function busyError(): SafeApiError {
  return safeError(
    'RATE_LIMITED',
    429,
    'Too many lookups at once',
    'This local server is already running the maximum number of different lookups.',
    'Wait for the current lookups to finish, then retry.',
    true,
  );
}

function readStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : null;
}

function readCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
}

function readRetryAfterSeconds(error: unknown): number | null {
  const seconds = (error as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds <= 3600
    ? Math.ceil(seconds)
    : null;
}

/**
 * Maps an error thrown by @surf-ai/sdk (a SurfError: `status`, `code`,
 * `retryAfterSeconds`) to a SafeApiError. `subject` names the data, e.g. "Wallet data".
 */
export function mapSurfError(error: unknown, subject: string): SafeApiError {
  const status = readStatus(error);
  const code = readCode(error);

  if (code === 'CONFIG_ERROR') {
    return safeError(
      'CONFIG_ERROR',
      400,
      'Invalid Surf SDK configuration',
      'The Surf client configuration was rejected before sending a request.',
      'Check SURF_AUTH_MODE (lowercase "auto" or "anonymous") and do not set SURF_API_KEY together with SURF_AUTH_MODE=anonymous.',
      false,
    );
  }
  if (code === 'CREDENTIAL_ERROR') {
    return safeError(
      'UNAUTHORIZED',
      401,
      'Local Surf credentials could not be read',
      'The local Surf CLI credential store could not be accessed.',
      'Set SURF_API_KEY in .env.local, unlock your Surf CLI credentials, or set SURF_AUTH_MODE=anonymous, then retry.',
      false,
    );
  }
  if (status === 401) {
    return safeError(
      'UNAUTHORIZED',
      401,
      'Authentication required (HTTP 401)',
      'The Surf data API rejected the credentials for this request. Some endpoints, such as wallet data, never accept anonymous requests.',
      'Set SURF_API_KEY in .env.local or log in with the Surf CLI, then retry.',
      false,
    );
  }
  if (status === 402) {
    if (code === 'FREE_QUOTA_EXHAUSTED') {
      return safeError(
        'FREE_QUOTA_EXHAUSTED',
        402,
        'Daily free quota exhausted (HTTP 402)',
        'The anonymous daily free quota of the Surf data API is used up.',
        'Wait for the daily reset, or set SURF_API_KEY (and remove SURF_AUTH_MODE=anonymous), then retry.',
        false,
      );
    }
    if (code === 'PAID_BALANCE_ZERO') {
      return safeError(
        'PAID_BALANCE_ZERO',
        402,
        'Paid API credit balance exhausted (HTTP 402)',
        'The paid credit balance of your Surf API key is used up.',
        'Top up your Surf API credits, then retry.',
        false,
      );
    }
    return safeError(
      'QUOTA_EXCEEDED',
      402,
      'API quota or credit limit reached (HTTP 402)',
      'The Surf data API rejected this request because the free quota or paid credits are used up.',
      'Wait for the daily reset or check your Surf API credit balance, then retry.',
      false,
    );
  }
  if (status === 404) {
    return notFoundError(subject);
  }
  if (status === 400 || status === 422 || code === 'INVALID_ARGUMENT') {
    return badRequestError(
      `${subject} request rejected`,
      'The Surf data API rejected the request parameters.',
      'Check the input and try again.',
    );
  }
  if (status === 429) {
    const retryAfter = readRetryAfterSeconds(error);
    return safeError(
      'RATE_LIMITED',
      429,
      'Rate limit reached (HTTP 429)',
      'Too many requests were sent to the Surf data API.',
      retryAfter
        ? `Wait about ${retryAfter} seconds, then retry. Responses are cached locally for 60 seconds.`
        : 'Wait briefly, then retry. Responses are cached locally for 60 seconds.',
      true,
    );
  }
  if (status === 504 || code === 'TIMEOUT') {
    return safeError(
      'UPSTREAM_UNAVAILABLE',
      504,
      `${subject} request timed out`,
      'The Surf data API did not respond in time.',
      'Check your network connection and retry.',
      true,
    );
  }
  return safeError(
    'UPSTREAM_UNAVAILABLE',
    status !== null && status >= 500 ? 502 : 503,
    `${subject} temporarily unavailable`,
    `Unable to load ${subject.toLowerCase()} from the Surf data API.`,
    'Check your network connection and retry.',
    true,
  );
}

const FATAL_CODES = new Set<SafeApiError['code']>([
  'UNAUTHORIZED',
  'QUOTA_EXCEEDED',
  'FREE_QUOTA_EXHAUSTED',
  'PAID_BALANCE_ZERO',
  'CONFIG_CONFLICT',
  'CONFIG_ERROR',
]);

/** Auth, quota and config errors stop the whole response and are never cached. */
export function isFatalError(error: SafeApiError | null): boolean {
  return error !== null && FATAL_CODES.has(error.code);
}

const VALID_AUTH_MODES = new Set(['auto', 'anonymous']);

export interface AuthEnvInspection {
  authModeHint: AuthBillingHint;
  error: SafeApiError | null;
}

/**
 * Mirrors the SDK's credential rules without reading the SURF_API_KEY value:
 * SURF_AUTH_MODE must be lowercase "auto" or "anonymous" when set, and in
 * anonymous mode SURF_API_KEY must not be defined at all (even empty).
 */
export function inspectAuthEnv(env: Readonly<Record<string, string | undefined>>): AuthEnvInspection {
  const hasApiKeyVar = Object.hasOwn(env, 'SURF_API_KEY');
  const rawMode = Object.hasOwn(env, 'SURF_AUTH_MODE') ? env.SURF_AUTH_MODE : undefined;

  if (rawMode !== undefined && rawMode !== '' && !VALID_AUTH_MODES.has(rawMode)) {
    return {
      authModeHint: hasApiKeyVar ? 'api-key' : 'auto',
      error: safeError(
        'CONFIG_ERROR',
        400,
        'Invalid SURF_AUTH_MODE configuration',
        'SURF_AUTH_MODE must be lowercase "auto" or "anonymous".',
        'Fix or unset SURF_AUTH_MODE in .env.local, then retry.',
        false,
      ),
    };
  }
  if (rawMode === 'anonymous') {
    return {
      authModeHint: 'anonymous',
      error: hasApiKeyVar
        ? safeError(
            'CONFIG_CONFLICT',
            400,
            'Conflicting authentication settings',
            'SURF_API_KEY (even when empty) cannot be set while SURF_AUTH_MODE=anonymous is set.',
            'Unset SURF_API_KEY or remove SURF_AUTH_MODE=anonymous in .env.local, then retry.',
            false,
          )
        : null,
    };
  }
  return { authModeHint: hasApiKeyVar ? 'api-key' : 'auto', error: null };
}
