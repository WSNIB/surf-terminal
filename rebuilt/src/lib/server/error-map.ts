import type { SafeMarketError } from '../market-types.ts';

function readNumericStatus(error: unknown): number | null {
  if (error === null || typeof error !== 'object') {
    return null;
  }
  const status = (error as { status?: unknown }).status;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    return status;
  }
  return null;
}

function readErrorCode(error: unknown): string | null {
  if (error === null || typeof error !== 'object') {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function readRetryAfterSeconds(error: unknown): number | null {
  if (error === null || typeof error !== 'object') {
    return null;
  }
  const seconds = (error as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds <= 3600) {
    return Math.ceil(seconds);
  }
  return null;
}

export function createConfigConflictError(): SafeMarketError {
  return {
    code: 'CONFIG_CONFLICT',
    status: 400,
    title: 'Conflicting authentication settings',
    message:
      'SURF_API_KEY (even when empty) cannot be set while SURF_AUTH_MODE=anonymous is enabled.',
    hint: 'Unset SURF_API_KEY or remove SURF_AUTH_MODE=anonymous in your local environment (.env.local) and retry manually.',
    retryable: false,
    autoRetry: false,
  };
}

export function createInvalidAuthModeError(): SafeMarketError {
  return {
    code: 'CONFIG_ERROR',
    status: 400,
    title: 'Invalid SURF_AUTH_MODE configuration',
    message:
      'SURF_AUTH_MODE must be strictly lowercase "auto" or "anonymous". Automatic retries are disabled.',
    hint: 'Set SURF_AUTH_MODE to lowercase "auto" or "anonymous" (or unset it) in .env.local, then retry manually.',
    retryable: false,
    autoRetry: false,
  };
}

export function createSdkConfigError(): SafeMarketError {
  return {
    code: 'CONFIG_ERROR',
    status: 400,
    title: 'Invalid Surf SDK configuration',
    message:
      'The Surf client configuration was rejected before sending a request. Automatic retries are disabled.',
    hint: 'Verify SURF_AUTH_MODE (must be lowercase "auto" or "anonymous") and ensure SURF_API_KEY is not defined alongside SURF_AUTH_MODE=anonymous.',
    retryable: false,
    autoRetry: false,
  };
}

export function createNoDataError(symbol: string): SafeMarketError {
  return {
    code: 'NO_DATA',
    status: 502,
    title: `${symbol} market series unavailable`,
    message: `No valid historical price samples were returned for ${symbol}.`,
    hint: 'Placeholder data is never synthesized. Try refreshing manually in a moment.',
    retryable: true,
    autoRetry: false,
  };
}

export function createInvalidDataError(symbol: string): SafeMarketError {
  return {
    code: 'INVALID_DATA',
    status: 502,
    title: `${symbol} feed payload invalid`,
    message: `The upstream market response for ${symbol} did not match the expected time-series format.`,
    hint: 'Try refreshing manually. If the issue persists, verify your @surf-ai/sdk version.',
    retryable: true,
    autoRetry: false,
  };
}

/**
 * Sanitizes upstream SDK errors into safe, user-actionable responses without
 * forwarding stack traces, tokens, internal paths, or raw upstream bodies.
 */
export function mapUpstreamError(error: unknown): SafeMarketError {
  const status = readNumericStatus(error);
  const code = readErrorCode(error);

  if (code === 'CONFIG_ERROR') {
    return createSdkConfigError();
  }

  if (code === 'CREDENTIAL_ERROR') {
    return {
      code: 'UNAUTHORIZED',
      status: 401,
      title: 'Local Surf credentials could not be read',
      message:
        'The local Surf CLI credential store could not be accessed. Automatic retries are disabled.',
      hint: 'Set SURF_API_KEY in .env.local, unlock your local CLI credentials, or set SURF_AUTH_MODE=anonymous before retrying manually.',
      retryable: false,
      autoRetry: false,
    };
  }

  if (status === 401) {
    return {
      code: 'UNAUTHORIZED',
      status: 401,
      title: 'Authentication required (HTTP 401)',
      message:
        'The Surf public data API rejected credentials for this request. Automatic retries are disabled.',
      hint: 'Set SURF_API_KEY in .env.local, authenticate with the Surf CLI, or set SURF_AUTH_MODE=anonymous before retrying manually.',
      retryable: false,
      autoRetry: false,
    };
  }

  if (status === 402) {
    if (code === 'FREE_QUOTA_EXHAUSTED') {
      return {
        code: 'FREE_QUOTA_EXHAUSTED',
        status: 402,
        title: 'Daily free quota exhausted (HTTP 402)',
        message:
          'Anonymous daily free request quota for the Surf public data API has been exhausted. Automatic retries are disabled.',
        hint: 'Wait for the daily free quota reset, or configure SURF_API_KEY (and remove SURF_AUTH_MODE=anonymous) to switch to API key billing, then retry manually.',
        retryable: false,
        autoRetry: false,
      };
    }

    if (code === 'PAID_BALANCE_ZERO') {
      return {
        code: 'PAID_BALANCE_ZERO',
        status: 402,
        title: 'Paid API credit balance exhausted (HTTP 402)',
        message:
          'Your Surf API key paid credit balance is exhausted for this request. Automatic retries are disabled.',
        hint: 'Top up your paid Surf API credits or review your billing plan, then retry manually.',
        retryable: false,
        autoRetry: false,
      };
    }

    return {
      code: 'QUOTA_EXCEEDED',
      status: 402,
      title: 'API quota or credit limit reached (HTTP 402)',
      message:
        'The Surf public data API rejected this request due to exhausted free daily quota or paid API credits. Automatic retries are disabled.',
      hint: 'If running anonymously, wait for the daily free quota reset or configure SURF_API_KEY. If using an API key, check your paid credit balance before retrying manually.',
      retryable: false,
      autoRetry: false,
    };
  }

  if (status === 429) {
    const retryAfter = readRetryAfterSeconds(error);
    return {
      code: 'RATE_LIMITED',
      status: 429,
      title: 'Rate limit reached (HTTP 429)',
      message: 'Too many requests were sent to the Surf public data API.',
      hint: retryAfter
        ? `Wait about ${retryAfter} seconds before clicking Refresh. Responses are cached locally for 60 seconds to conserve quota.`
        : 'Wait briefly before clicking Refresh. Responses are cached locally for 60 seconds to conserve quota.',
      retryable: true,
      autoRetry: false,
    };
  }

  if (status === 504 || code === 'TIMEOUT') {
    return {
      code: 'UPSTREAM_UNAVAILABLE',
      status: 504,
      title: 'Market data request timed out',
      message: 'The Surf public data API did not respond in time.',
      hint: 'Check your network connection and click Retry to try again.',
      retryable: true,
      autoRetry: false,
    };
  }

  return {
    code: 'UPSTREAM_UNAVAILABLE',
    status: status && status >= 500 ? 502 : 503,
    title: 'Market data temporarily unavailable',
    message: 'Unable to retrieve fresh market prices from the Surf public data API.',
    hint: 'Check your network connection and click Retry to try again.',
    retryable: true,
    autoRetry: false,
  };
}

export function isNonCacheableAuthOrQuotaError(error: SafeMarketError | null): boolean {
  if (!error) {
    return false;
  }
  return (
    error.code === 'UNAUTHORIZED' ||
    error.code === 'QUOTA_EXCEEDED' ||
    error.code === 'FREE_QUOTA_EXHAUSTED' ||
    error.code === 'PAID_BALANCE_ZERO' ||
    error.code === 'CONFIG_CONFLICT' ||
    error.code === 'CONFIG_ERROR'
  );
}
