import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { executeMarketGet } from '@/lib/server/market-handler.ts';
import { getMarketSnapshot } from '@/lib/server/surf-client.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const response = await executeMarketGet(
    { headers: request.headers, url: request.url },
    getMarketSnapshot,
  );

  return NextResponse.json(response.body, {
    status: response.status,
    headers: response.headers,
  });
}
