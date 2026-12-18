const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const ALLOWED_FETCH_MODES = new Set(['cors', 'same-origin']);

export interface LoopbackRequestContext {
  requestUrl?: string | URL;
  /** Value of the x-surf-request header the app's own UI sends. Default "market-ui". */
  requestTag?: string;
  /** Route path used in rejection messages. Default "/api/market". */
  apiPath?: string;
  /** Short API name used in rejection messages. Default "market". */
  apiName?: string;
}

export type LoopbackGuardResult =
  | { ok: true }
  | { ok: false; status: 403; reason: string };

function resolveRequestProtocol(requestUrl?: string | URL): 'http:' | 'https:' {
  if (!requestUrl) {
    return 'http:';
  }
  try {
    const parsed = requestUrl instanceof URL ? requestUrl : new URL(requestUrl);
    return parsed.protocol === 'https:' ? 'https:' : 'http:';
  } catch {
    return 'http:';
  }
}

function parseExpectedLoopbackOrigin(
  rawHost: string | null,
  protocol: 'http:' | 'https:',
): string | null {
  if (rawHost === null) {
    return null;
  }

  const trimmed = rawHost.trim();
  if (!trimmed || /[\s/@\\]/.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(`${protocol}//${trimmed}`);
  } catch {
    return null;
  }

  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null;
  }

  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    return null;
  }

  return parsed.origin;
}

function matchesExactOrigin(
  headerValue: string,
  expectedOrigin: string,
  requireOriginOnly: boolean,
): boolean {
  const trimmed = headerValue.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.origin === 'null' || parsed.origin !== expectedOrigin) {
    return false;
  }

  if (
    requireOriginOnly &&
    (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' || trimmed.endsWith('/'))
  ) {
    return false;
  }

  return true;
}

function looksLikeBrowserRequest(headers: Headers): boolean {
  const userAgent = headers.get('user-agent')?.trim().toLowerCase() ?? '';
  if (userAgent.startsWith('mozilla/')) {
    return true;
  }
  const accept = headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('text/html') || accept.includes('image/');
}

/**
 * Strictly restricts a local API route (by default /api/market) to exact
 * same-origin loopback requests and legitimate direct local CLI clients (such
 * as curl), blocking cross-origin,
 * same-site other-port local pages, missing Host, non-same-origin Sec-Fetch-Site,
 * cross-site requests without Origin, and browser cache-bypass (refresh=1) abuse.
 */
export function validateLoopbackRequest(
  headers: Headers,
  context?: LoopbackRequestContext,
): LoopbackGuardResult {
  const protocol = resolveRequestProtocol(context?.requestUrl);
  const requestTag = context?.requestTag ?? 'market-ui';
  const apiPath = context?.apiPath ?? '/api/market';
  const apiName = context?.apiName ?? 'market';
  const expectedOrigin = parseExpectedLoopbackOrigin(headers.get('host'), protocol);
  if (!expectedOrigin) {
    return {
      ok: false,
      status: 403,
      reason: 'A valid loopback Host header (127.0.0.1, localhost, or [::1]) is required.',
    };
  }

  const rawOrigin = headers.get('origin');
  if (rawOrigin !== null) {
    if (!matchesExactOrigin(rawOrigin, expectedOrigin, true)) {
      return {
        ok: false,
        status: 403,
        reason: 'Origin must exactly match the local server origin (protocol, host, and port).',
      };
    }
  }

  const rawReferer = headers.get('referer');
  if (rawReferer !== null) {
    if (!matchesExactOrigin(rawReferer, expectedOrigin, false)) {
      return {
        ok: false,
        status: 403,
        reason: 'Referer must match the exact local server origin.',
      };
    }
  }

  const rawSecFetchSite = headers.get('sec-fetch-site');
  if (rawSecFetchSite !== null) {
    if (rawSecFetchSite.trim().toLowerCase() !== 'same-origin') {
      return {
        ok: false,
        status: 403,
        reason: `Only same-origin browser requests are allowed on the local ${apiName} API.`,
      };
    }
  }

  const rawSecFetchMode = headers.get('sec-fetch-mode');
  if (rawSecFetchMode !== null) {
    if (!ALLOWED_FETCH_MODES.has(rawSecFetchMode.trim().toLowerCase())) {
      return {
        ok: false,
        status: 403,
        reason: `Unsupported Fetch mode for the local ${apiName} API.`,
      };
    }
  }

  const rawSecFetchDest = headers.get('sec-fetch-dest');
  if (rawSecFetchDest !== null) {
    if (rawSecFetchDest.trim().toLowerCase() !== 'empty') {
      return {
        ok: false,
        status: 403,
        reason: `Unsupported Fetch destination for the local ${apiName} API.`,
      };
    }
  }

  // Defense-in-depth for legacy browsers without Fetch Metadata or Referer:
  // block browser-shaped requests that carry no same-origin proof (especially
  // preventing no-Origin cross-site <img>/no-cors hits and refresh=1 cache bypass).
  const hasSameOriginProof =
    rawSecFetchSite?.trim().toLowerCase() === 'same-origin' ||
    rawOrigin !== null ||
    rawReferer !== null ||
    headers.get('x-surf-request')?.trim() === requestTag;

  if (looksLikeBrowserRequest(headers) && !hasSameOriginProof) {
    return {
      ok: false,
      status: 403,
      reason: `Browser requests to ${apiPath} require same-origin verification.`,
    };
  }

  return { ok: true };
}
