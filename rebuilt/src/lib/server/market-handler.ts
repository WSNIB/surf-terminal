import 'server-only';
import { validateLoopbackRequest } from './request-guard.ts';
import type { MarketServiceResult } from './market-service.ts';

export const MARKET_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  Vary: 'Origin',
} as const;

export interface MarketGetRequestLike {
  headers: Headers;
  url: string;
}

export interface MarketGetResponseData {
  status: number;
  body: unknown;
  headers: Readonly<Record<string, string>>;
}

export async function executeMarketGet(
  request: MarketGetRequestLike,
  getSnapshot: (params?: { forceRefresh?: boolean }) => Promise<MarketServiceResult>,
): Promise<MarketGetResponseData> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return {
      status: 400,
      body: {
        error: {
          code: 'BAD_REQUEST',
          status: 400,
          title: 'Invalid request URL',
          message: 'The request URL could not be parsed.',
          hint: 'Use /api/market or /api/market?refresh=1.',
          retryable: false,
          autoRetry: false,
        },
      },
      headers: MARKET_SECURITY_HEADERS,
    };
  }

  const refreshParam = parsedUrl.searchParams.get('refresh');
  const guard = validateLoopbackRequest(request.headers, {
    requestUrl: parsedUrl,
  });

  if (!guard.ok) {
    return {
      status: guard.status,
      body: {
        error: {
          code: 'FORBIDDEN',
          status: 403,
          title: 'Request blocked',
          message: guard.reason,
          hint: 'Open the dashboard directly on http://127.0.0.1:3000.',
          retryable: false,
          autoRetry: false,
        },
      },
      headers: MARKET_SECURITY_HEADERS,
    };
  }

  // Only allow the optional "refresh=1" parameter; reject arbitrary inputs so
  // this endpoint cannot be used as a generic proxy.
  for (const key of parsedUrl.searchParams.keys()) {
    if (key !== 'refresh') {
      return {
        status: 400,
        body: {
          error: {
            code: 'BAD_REQUEST',
            status: 400,
            title: 'Unsupported query parameter',
            message: 'Only the optional refresh=1 parameter is supported on /api/market.',
            hint: 'BTC and ETH 30-day market series are fixed by the server.',
            retryable: false,
            autoRetry: false,
          },
        },
        headers: MARKET_SECURITY_HEADERS,
      };
    }
  }

  if (refreshParam !== null && refreshParam !== '0' && refreshParam !== '1') {
    return {
      status: 400,
      body: {
        error: {
          code: 'BAD_REQUEST',
          status: 400,
          title: 'Invalid refresh parameter',
          message: 'The refresh query parameter must be 0 or 1.',
          hint: 'Use /api/market or /api/market?refresh=1.',
          retryable: false,
          autoRetry: false,
        },
      },
      headers: MARKET_SECURITY_HEADERS,
    };
  }

  const result = await getSnapshot({ forceRefresh: refreshParam === '1' });

  return {
    status: result.httpStatus,
    body: result.body,
    headers: MARKET_SECURITY_HEADERS,
  };
}
