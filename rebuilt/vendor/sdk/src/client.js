import { AUTH_SOURCE, resolveAuth } from './credentials.js';
import { ERROR, SurfError, redact, safeErrorCode, sdkError } from './errors.js';
import { DATA_PATHS } from './paths.js';

export const SDK_VERSION = '2.0.0';
const SDK_USER_AGENT = `surf-sdk-js/${SDK_VERSION}`;
const DEFAULT_BASE_URL = 'https://api.asksurf.ai/gateway';
const PUBLIC_API_HOST = 'api.asksurf.ai';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 120_000;

// market-price accepts these lookback windows; days maps onto them one to one.
const DAYS_TO_TIME_RANGE = new Map([
  [1, '1d'],
  [7, '7d'],
  [14, '14d'],
  [30, '30d'],
  [90, '90d'],
  [180, '180d'],
  [365, '365d'],
]);

const ALLOWED_PATHS = new Set(DATA_PATHS);
const PATH_PLACEHOLDER = /\{([a-z_]+)\}/g;
// One path segment: no slashes, and not "." or ".." (URL parsing would collapse those).
const PATH_SEGMENT_VALUE = /^(?!\.+$)[A-Za-z0-9._:-]{1,200}$/;
const QUERY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SYMBOL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;

// The Dev Kit label: apps made by the Surf Dev Kit pass { version, template, agent }
// and their requests then say so in the User-Agent, for usage counts only. Only
// these fixed values can reach the header; anything else is dropped, never sent.
const DEVKIT_VERSION = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
const DEVKIT_TEMPLATES = new Set(['starter', 'market', 'portfolio', 'research', 'screener', 'social']);
const DEVKIT_AGENTS = new Set(['claude-code', 'codex', 'cursor', 'antigravity', 'unknown']);
// Any of these set to something other than empty, 0, false, no or off turns the label off.
// Only the environment decides: the Surf CLI's own `surf telemetry disable` setting is not
// read for this (it covers the CLI's own event reporting).
const OPT_OUT_ENV = ['DO_NOT_TRACK', 'SURF_TELEMETRY_DISABLED', 'DISABLE_TELEMETRY'];
const OPT_OUT_UNSET = new Set(['', '0', 'false', 'no', 'off']);

/**
 * Build a client. `deps` carries the credential lookups (and, for tests only, the
 * default transport as `deps.fetch`) so tests can inject fakes; the public entry
 * point (index.js) passes the real ones.
 * Construction never touches the network, the keychain or the file system.
 *
 * Credentials found on the machine (SURF_API_KEY, the CLI key) are only sent to
 * the public API over the built-in fetch. With a loopback baseUrl or a caller
 * supplied fetch, only an explicit apiKey option is sent; otherwise the client
 * runs anonymous.
 */
export function createClient(options = {}, deps) {
  if (options === null || typeof options !== 'object') {
    throw sdkError(ERROR.CONFIG, 'createSurfClient options must be an object.');
  }
  const base = parseBaseUrl(options.baseUrl);
  const timeoutMs = parseTimeout(options.timeoutMs);
  if (options.fetch !== undefined && typeof options.fetch !== 'function') {
    throw sdkError(ERROR.CONFIG, 'fetch option must be a function.');
  }
  if (options.authMode !== undefined && typeof options.authMode !== 'string') {
    throw sdkError(ERROR.CONFIG, 'authMode option must be a string.');
  }

  const label = devkitLabel(options.devkit);
  const fetchImpl = options.fetch ?? deps.fetch ?? globalThis.fetch;
  const useMachineCredentials = base.isPublicApi && options.fetch === undefined;

  let authPromise;
  function auth() {
    authPromise ??= resolveAuth(options, deps, { useMachineCredentials }).catch((err) => {
      authPromise = undefined;
      throw err;
    });
    return authPromise;
  }

  async function get(path, params, callOptions) {
    const url = buildUrl(base, path, params);
    const { apiKey, source } = await auth();
    // Checked per request, so setting an opt-out variable takes effect without a new client.
    const userAgent = label && !optedOut(deps.env) ? `${SDK_USER_AGENT}${label}` : SDK_USER_AGENT;
    return send(url, { apiKey, source, userAgent, base, timeoutMs, fetchImpl, callOptions });
  }

  async function marketPrice(input, callOptions) {
    if (input === null || typeof input !== 'object') {
      throw sdkError(ERROR.INVALID_ARGUMENT, 'marketPrice expects { symbol, days? }.');
    }
    const symbol = typeof input.symbol === 'string' ? input.symbol.trim() : '';
    if (!SYMBOL.test(symbol)) {
      throw sdkError(ERROR.INVALID_ARGUMENT, 'symbol must be a ticker such as "BTC".');
    }
    const days = input.days ?? 30;
    const timeRange = DAYS_TO_TIME_RANGE.get(days);
    if (!timeRange) {
      throw sdkError(ERROR.INVALID_ARGUMENT, `days must be one of ${[...DAYS_TO_TIME_RANGE.keys()].join(', ')}.`);
    }
    const body = await get('/v1/market/price', { symbol: symbol.toUpperCase(), time_range: timeRange }, callOptions);
    return toPriceSeries(body, symbol.toUpperCase());
  }

  async function authSource() {
    return (await auth()).source;
  }

  return Object.freeze({ get, marketPrice, authSource });
}

function parseBaseUrl(raw) {
  if (raw === undefined) raw = DEFAULT_BASE_URL;
  if (typeof raw !== 'string') throw sdkError(ERROR.CONFIG, 'baseUrl must be a string.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw sdkError(ERROR.CONFIG, 'baseUrl is not a valid URL.');
  }
  const isPublicApi = url.protocol === 'https:' && url.hostname === PUBLIC_API_HOST && url.port === '';
  const isLoopback = (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname);
  if (!isPublicApi && !isLoopback) {
    throw sdkError(ERROR.CONFIG, `baseUrl must be https://${PUBLIC_API_HOST}/... or a loopback address for local testing.`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw sdkError(ERROR.CONFIG, 'baseUrl must not contain credentials, a query or a fragment.');
  }
  return { origin: url.origin, pathPrefix: url.pathname.replace(/\/+$/, ''), isPublicApi };
}

// " surf-devkit/<version> template/<template> agent/<agent>", or '' when the option is
// absent or its version or template is not one of the fixed values. An agent outside
// the list is sent as "unknown". A bad label never fails a request: it is only a count.
function devkitLabel(raw) {
  if (raw === null || typeof raw !== 'object') return '';
  const { version, template, agent } = raw;
  if (typeof version !== 'string' || !DEVKIT_VERSION.test(version)) return '';
  if (typeof template !== 'string' || !DEVKIT_TEMPLATES.has(template)) return '';
  const knownAgent = typeof agent === 'string' && DEVKIT_AGENTS.has(agent) ? agent : 'unknown';
  return ` surf-devkit/${version} template/${template} agent/${knownAgent}`;
}

function optedOut(env) {
  return OPT_OUT_ENV.some((name) => {
    const value = env?.[name];
    return typeof value === 'string' && !OPT_OUT_UNSET.has(value.trim().toLowerCase());
  });
}

function parseTimeout(raw) {
  if (raw === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(raw) || raw <= 0 || raw > MAX_TIMEOUT_MS) {
    throw sdkError(ERROR.CONFIG, `timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}.`);
  }
  return raw;
}

function buildUrl(base, path, params = {}) {
  if (typeof path !== 'string' || !ALLOWED_PATHS.has(path)) {
    throw sdkError(ERROR.INVALID_ARGUMENT, 'Unknown data path. Use one of SURF_DATA_PATHS, e.g. "/v1/market/price".');
  }
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw sdkError(ERROR.INVALID_ARGUMENT, 'params must be an object.');
  }

  const query = { ...params };
  const filledPath = path.replace(PATH_PLACEHOLDER, (_, name) => {
    const value = query[name];
    delete query[name];
    if ((typeof value !== 'string' && typeof value !== 'number') || !PATH_SEGMENT_VALUE.test(String(value))) {
      throw sdkError(ERROR.INVALID_ARGUMENT, `Path parameter "${name}" is missing or has unsupported characters.`);
    }
    return encodeURIComponent(String(value));
  });

  const url = new URL(`${base.origin}${base.pathPrefix}${filledPath}`);
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (!QUERY_NAME.test(name)) throw sdkError(ERROR.INVALID_ARGUMENT, `Query parameter name "${name}" is not allowed.`);
    url.searchParams.set(name, queryValue(name, value));
  }
  if (url.origin !== base.origin) throw sdkError(ERROR.INVALID_ARGUMENT, 'Request URL left the API origin.');
  return url;
}

function queryValue(name, value) {
  const scalar = (v) => {
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return String(v);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    throw sdkError(ERROR.INVALID_ARGUMENT, `Query parameter "${name}" must be a string, finite number, boolean or an array of them.`);
  };
  // The API takes list parameters comma-separated (OpenAPI explode: false).
  return Array.isArray(value) ? value.map(scalar).join(',') : scalar(value);
}

async function send(url, { apiKey, source, userAgent, base, timeoutMs, fetchImpl, callOptions }) {
  const callerSignal = callOptions?.signal;
  // Credential lookup is async, so the caller may already have aborted by now.
  callerSignal?.throwIfAborted();
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;

  const headers = { accept: 'application/json', 'user-agent': userAgent };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  let response;
  let text;
  try {
    // redirect: 'error' — a redirect could carry the Authorization header somewhere else.
    response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal });
    text = await response.text();
  } catch (err) {
    if (callerSignal?.aborted) throw callerSignal.reason;
    if (timeoutSignal.aborted) throw sdkError(ERROR.TIMEOUT, `Surf API did not answer within ${timeoutMs} ms.`);
    const detail = err?.cause?.message ?? err?.message ?? 'unknown error';
    throw sdkError(ERROR.NETWORK, `Request to Surf API failed: ${redact(detail, apiKey)}`);
  }

  if (response.redirected || response.type === 'opaqueredirect' || (response.url && new URL(response.url).origin !== base.origin)) {
    throw sdkError(ERROR.INVALID_RESPONSE, 'Surf API response came from an unexpected origin.');
  }

  const body = parseJson(text);
  if (!response.ok) throw apiError(response, body, apiKey, source);
  if (body === undefined) {
    throw sdkError(ERROR.INVALID_RESPONSE, 'Surf API returned a response that is not JSON.');
  }
  return body;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function apiError(response, body, apiKey, source) {
  const status = response.status;
  const detail = body && typeof body.error === 'object' && body.error !== null ? body.error : {};
  const code = safeErrorCode(detail.code, apiKey, `HTTP_${status}`);
  let message = typeof detail.message === 'string' && detail.message ? detail.message : `Surf API returned HTTP ${status}.`;
  if (status === 401 || status === 402) {
    message += source === AUTH_SOURCE.ANONYMOUS ? ' (sent without an API key)' : ` (API key from ${source})`;
  }
  const retryAfter = Number(response.headers.get('retry-after'));
  return new SurfError(redact(message, apiKey), {
    status,
    code,
    retryAfterSeconds: status === 429 && Number.isInteger(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
  });
}

// Never show one coin's prices under another's name: the response has to name the
// requested symbol, and every point that names a symbol has to match it.
function sameSymbol(value, requestedSymbol) {
  return typeof value === 'string' && value.toUpperCase() === requestedSymbol;
}

function toPriceSeries(body, requestedSymbol) {
  if (body === null || typeof body !== 'object' || !(Array.isArray(body.data) || body.data === null)) {
    throw sdkError(ERROR.INVALID_RESPONSE, 'market price response has no data array.');
  }
  if (!sameSymbol(body.symbol, requestedSymbol)) {
    throw sdkError(ERROR.INVALID_RESPONSE, 'market price response is not for the requested symbol.');
  }
  const points = [];
  for (const item of body.data ?? []) {
    const ok =
      item !== null &&
      typeof item === 'object' &&
      Number.isSafeInteger(item.timestamp) &&
      item.timestamp > 0 &&
      typeof item.value === 'number';
    if (!ok) throw sdkError(ERROR.INVALID_RESPONSE, 'market price point has an unexpected shape.');
    if (item.symbol !== undefined && !sameSymbol(item.symbol, requestedSymbol)) {
      throw sdkError(ERROR.INVALID_RESPONSE, 'market price point belongs to a different symbol.');
    }
    // A zero or negative price is a gap in the upstream series, not a price; leave it out.
    if (Number.isFinite(item.value) && item.value > 0) {
      points.push({ time: item.timestamp * 1000, price: item.value });
    }
  }
  points.sort((a, b) => a.time - b.time);
  const ascending = points.filter((point, i) => i === 0 || point.time !== points[i - 1].time);
  return { symbol: requestedSymbol, points: ascending };
}
