import 'server-only';
import { toResponse } from '@/lib/server/api-route.ts';
import { liquidationApi } from '@/lib/server/surf-client.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return toResponse(await liquidationApi.handle(request));
}
