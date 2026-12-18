const MAX_MESSAGE_LENGTH = 300;

/**
 * Every error the SDK throws on purpose is a SurfError.
 * `status` is always an HTTP-like number so a route handler can pass it on.
 */
export class SurfError extends Error {
  constructor(message, { status, code, retryAfterSeconds, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SurfError';
    this.status = status;
    this.code = code;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Error codes the SDK itself produces (API errors carry the API's own code). */
export const ERROR = Object.freeze({
  INVALID_ARGUMENT: { code: 'INVALID_ARGUMENT', status: 400 },
  CONFIG: { code: 'CONFIG_ERROR', status: 500 },
  CREDENTIAL: { code: 'CREDENTIAL_ERROR', status: 500 },
  NETWORK: { code: 'NETWORK_ERROR', status: 502 },
  INVALID_RESPONSE: { code: 'INVALID_RESPONSE', status: 502 },
  TIMEOUT: { code: 'TIMEOUT', status: 504 },
});

export function sdkError(kind, message, extra = {}) {
  return new SurfError(message, { status: kind.status, code: kind.code, ...extra });
}

// Upstream error codes are passed on only when they look like an API code.
const API_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const BEARER_TOKEN = /Bearer\s+\S+/gi;
// Anything shaped like an API key (sk-…, sk_…), whoever it belongs to.
const KEY_LIKE = /\bsk[-_][A-Za-z0-9_-]{6,}/g;

/**
 * Make text that came from the network or the OS safe to show and log:
 * one line, no key in use, no bearer token or key-shaped string, bounded length.
 */
export function redact(text, secret) {
  let out = String(text).replace(CONTROL_CHARACTERS, ' ');
  if (secret) out = out.split(secret).join('[redacted]');
  out = out.replace(BEARER_TOKEN, 'Bearer [redacted]').replace(KEY_LIKE, '[redacted]');
  if (out.length > MAX_MESSAGE_LENGTH) out = `${out.slice(0, MAX_MESSAGE_LENGTH)}…`;
  return out;
}

/** The upstream error code if it is a plain API code that does not contain the key, else the fallback. */
export function safeErrorCode(code, secret, fallback) {
  if (typeof code !== 'string' || !API_ERROR_CODE.test(code)) return fallback;
  if (secret && code.includes(secret)) return fallback;
  return code;
}
