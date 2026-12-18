# Server API layer

Every route under `src/app/api/` in this app is built from the same small
server layer in `src/lib/server/`. Read this before adding or changing a route.

## Request flow

```
browser fetch ──► src/app/api/<name>/route.ts ──► <name>Api.handle(request)
                                                   │ 1. request-guard.ts   loopback Host, same-origin, x-surf-request tag
                                                   │ 2. api-route.ts       only listed query params, each validated
                                                   │ 3. api-loader.ts      in-memory cache, refresh cooldown, coalescing
                                                   ▼
                                        <name>-service.ts  load(params)
                                                   │ fixed SDK paths and parameters
                                                   ▼
                                        surf-client.ts  createSurfClient()  ──► Surf data API
```

| File | Role |
| --- | --- |
| `src/lib/api-types.ts` | Response contract shared by the routes: `ApiResponse<T>`, `ApiSection<T>`, `SafeApiError`. Safe to import from client components. |
| `src/lib/server/request-guard.ts` | Refuses requests that do not come from this app on `127.0.0.1`, `localhost` or `[::1]`, or from a local CLI such as curl. |
| `src/lib/server/api-route.ts` | `createApiRoute(spec, load, options)`, parameter parsers (`enumParam`, `optionalEnumParam`, `patternParam`) and `toResponse()`. |
| `src/lib/server/api-loader.ts` | `createCachedLoader`, `loadSection`, `sectionOutcome`, `sectionsFailure`. |
| `src/lib/server/api-errors.ts` | Fixed-text errors and `mapSurfError()` for SDK errors. Never copies an upstream message. |
| `src/lib/server/surf-data.ts` | `SurfDataGetter` and readers that turn unknown JSON into numbers, text or `null`. |
| `src/lib/server/surf-client.ts` | The only module that imports `@surf-ai/sdk`. |
| `src/lib/server/surf-devkit.ts` | Written by `create-surf-app`: the Dev Kit label `surf-client.ts` passes to the SDK (see below). |

## Request label

`surf-client.ts` creates every SDK client with `{ devkit: SURF_DEVKIT }`. The Surf
data requests the app already makes then carry the Dev Kit version, the template
and the coding agent that created the app in their `User-Agent`, for example
`surf-sdk-js/2.0.0 surf-devkit/0.1.0 template/market agent/claude-code`. Surf uses
it to count Dev Kit usage. No request is added and nothing else is sent: no path,
key or ID.

To leave it out, run the app with `DO_NOT_TRACK=1` or `SURF_TELEMETRY_DISABLED=1`
(for example `DO_NOT_TRACK=1 npm run dev`). `surf telemetry disable` only turns off
the Surf CLI's own event reporting and does not change this label. Keep
`{ devkit: SURF_DEVKIT }` on new clients you add.

## Response contract

- Success, HTTP 200: `{ ok: true, source, authModeHint, fetchedAt, cached, cacheTtlMs, cacheExpiresAt, data, error: null }`.
- Failure, non-2xx: `{ ok: false, data: null, error }`, where `error` is a `SafeApiError`
  (`code`, `status`, `title`, `message`, `hint`, `retryable`, `autoRetry: false`).
- A route that makes several SDK calls returns each part as an `ApiSection<T>`
  (`{ status: 'ok', value }` or `{ status: 'error', error }`). One failed part
  does not fail the response; every part failing does, and so does any
  `UNAUTHORIZED`, quota (`QUOTA_EXCEEDED`, `FREE_QUOTA_EXHAUSTED`,
  `PAID_BALANCE_ZERO`) or config (`CONFIG_ERROR`, `CONFIG_CONFLICT`) error.
- All times are UTC Unix milliseconds. The Surf data API sends Unix seconds; the
  services convert them.
- An empty list is a valid result. The UI shows an empty state for it, not an error.

## Rules that keep the app safe

- **The key stays on the server.** Only `surf-client.ts` imports the SDK and it
  starts with `import 'server-only'`. Never read `SURF_API_KEY` in code and never
  add a `NEXT_PUBLIC_` variable for it.
- **No generic proxy.** Every route calls fixed SDK paths with parameters written
  in its service. A query parameter only selects among values the server allows
  (an enum or a strict pattern). Do not pass a caller-supplied path, field list,
  limit or URL through to the SDK.
- **No made-up data.** A missing upstream value becomes `null`, never `0`, `''`
  or a sample value. If nothing usable comes back, return `NO_DATA` or an empty
  list. Test fixtures live only in `tests/`.
- **No external resources.** Do not render upstream logo, avatar or image URLs,
  and do not load remote fonts or scripts. Source URLs may be shown as text.
- **No automatic retries.** Errors carry `retryable`; the user retries by hand.
  Repeated `refresh=1` calls within 5 seconds are answered from cache.
- **Browser calls send the route's tag**: `fetch('/api/<name>?…', { headers: { 'x-surf-request': '<name>-ui' } })`.
  The tag is the `*_REQUEST_TAG` constant in `src/lib/<name>-types.ts`.

## Adding a route

1. Describe the response in `src/lib/<name>-types.ts` (path, request tag, data type).
2. Write `src/lib/server/<name>-service.ts`:

   ```ts
   import 'server-only';
   import { loadSection, sectionOutcome, type ApiOptions, type ParseResult } from './api-loader.ts';
   import { createApiRoute, enumParam } from './api-route.ts';
   import { invalidDataError } from './api-errors.ts';
   import { readDataArray, type SurfDataGetter } from './surf-data.ts';

   export function parseThing(body: unknown): ParseResult<Thing[]> {
     const items = readDataArray(body);
     if (items === null) return { ok: false, error: invalidDataError('Thing list') };
     return { ok: true, value: items.flatMap((raw) => readThing(raw) ?? []) };
   }

   export function createThingApi(client: () => SurfDataGetter, options: ApiOptions = {}) {
     return createApiRoute(
       { path: '/api/thing', name: 'thing', requestTag: 'thing-ui', params: { range: enumParam('range', ['24h', '7d'] as const) } },
       async ({ range }) =>
         sectionOutcome(await loadSection(() => client().get('/v1/…', { time_range: range }), parseThing, 'Thing list')),
       { source: 'Surf … API', ...options },
     );
   }
   ```

3. Wire it in `surf-client.ts`: `export const thingApi = createThingApi(() => createSurfClient());`
4. Add `src/app/api/thing/route.ts`:

   ```ts
   import 'server-only';
   import { toResponse } from '@/lib/server/api-route.ts';
   import { thingApi } from '@/lib/server/surf-client.ts';

   export const runtime = 'nodejs';
   export const dynamic = 'force-dynamic';

   export async function GET(request: Request) {
     return toResponse(await thingApi.handle(request));
   }
   ```

5. Add `tests/thing-service.test.ts` with `fakeSurf`, `cliRequest`, `uiRequest`,
   `blockedRequests` and `testOptions` from `tests/api-test-helpers.ts`. Check the
   exact upstream call, a normal body, an empty body, a malformed body, an
   upstream error, rejected parameters and rejected cross-site requests.

Before mapping a field, check what the Surf data API really sends: units
(USD vs USDT, percent vs fraction), whether `0` means "missing", and whether
times are seconds. The SDK's `SURF_DATA_PATHS` lists the endpoints you can call.

## Checks

```bash
npm test            # node --test, offline: every test uses fake SDK responses
npm run typecheck
```
