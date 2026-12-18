# @surf-ai/sdk

Server-side client for the public [Surf](https://asksurf.ai) data API: crypto prices, rankings, on-chain, prediction markets, news and more.

- Plain Node.js ESM, no build step, no dependencies. Ships its own TypeScript types.
- Node.js 22 or newer.
- Server-only: it reads credentials from the environment and the Surf CLI. Never import it into browser code.
- Talks to `https://api.asksurf.ai` and nothing else, and sends no events of its own. Every request names the SDK in its `User-Agent` (`surf-sdk-js/2.0.0`); apps made by the Surf Dev Kit add a label to it, see [Dev Kit label](#dev-kit-label).

## Quick start

```js
import { createSurfClient } from '@surf-ai/sdk';

const client = createSurfClient();
const { symbol, points } = await client.marketPrice({ symbol: 'BTC', days: 30 });
// symbol: 'BTC'
// points: [{ time: 1794625200000, price: 67621.87 }, ...]  time = UTC Unix milliseconds, ascending
```

In a Next.js App Router project, call it from a Route Handler that runs on the Node.js runtime:

```ts
// app/api/market/route.ts
import 'server-only';
import { NextResponse } from 'next/server';
import { createSurfClient, SurfError } from '@surf-ai/sdk';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const client = createSurfClient();
    return NextResponse.json(await client.marketPrice({ symbol: 'BTC', days: 30 }));
  } catch (err) {
    if (err instanceof SurfError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
```

## Credentials

Without a key the API still answers, against a small daily anonymous allowance per IP address. With a key, requests are billed to your API credits.

The client picks a credential on its first request, in this order:

1. Anonymous mode, set by `SURF_AUTH_MODE=anonymous` or `authMode: 'anonymous'`: send no key and read no credential from the machine. If either says anonymous, the client is anonymous; `authMode: 'auto'` cannot switch off `SURF_AUTH_MODE=anonymous`.
2. `apiKey` option passed to `createSurfClient`.
3. `SURF_API_KEY` environment variable. Outside anonymous mode an empty value counts as unset.
4. The key saved by the Surf CLI with `surf auth --api-key <key>` (see the table below).
5. No key: anonymous.

Rules:

- Anonymous mode together with an `apiKey` option or a `SURF_API_KEY` variable is a configuration error (`CONFIG_ERROR`); the SDK does not guess which one you meant. The check only looks at whether `SURF_API_KEY` is defined, so it fails even for `SURF_API_KEY=` (empty), and the key value is never read in anonymous mode. To run anonymous, remove the variable.
- A missing credential moves on to the next source. A credential store that exists but cannot be read (locked keychain, unreadable or corrupt config file) is an error (`CREDENTIAL_ERROR`), never a quiet switch to anonymous.
- A rejected key (`401`) or exhausted credits (`402`) is returned as an error. The SDK does not retry and does not fall back to anonymous.
- `client.authSource()` tells you which source is in use (`'option' | 'env' | 'cli-keychain' | 'cli-config' | 'anonymous'`). The key itself is never exposed by the client or included in errors.

### Where the Surf CLI key is read from

| OS | Read by the SDK | Not read |
| --- | --- | --- |
| macOS | Login keychain item `surf-cli` / `surf:default` (via `/usr/bin/security`, no shell), then `~/.surf/config.json` | — |
| Linux | `~/.surf/config.json` | Secret Service keyring (GNOME Keyring, KWallet) |
| Windows | `%USERPROFILE%\.surf\config.json` | Windows Credential Manager |

The CLI saves to the OS keyring when one is available and to `~/.surf/config.json` otherwise. On Linux and Windows, if the CLI saved your key to the OS keyring, set `SURF_API_KEY` for the SDK. Only the CLI's `default` profile is read. The CLI's `SURF_API_BASE_URL` override is ignored.

## API

### `createSurfClient(options?)`

| Option | Type | Default | |
| --- | --- | --- | --- |
| `apiKey` | `string` | — | Key to send. Wins over `SURF_API_KEY` and the CLI key. |
| `authMode` | `'auto' \| 'anonymous'` | `'auto'` | Anonymous if this or `SURF_AUTH_MODE` is `'anonymous'`. Any other value in either is a `CONFIG_ERROR`. |
| `timeoutMs` | `number` | `15000` | Per request, 1–120000. |
| `baseUrl` | `string` | `https://api.asksurf.ai/gateway` | Only `https://api.asksurf.ai/...` or a loopback address (`127.0.0.1`, `localhost`, `[::1]`) for local testing. Anything else throws. |
| `fetch` | `typeof fetch` | `globalThis.fetch` | For tests. |
| `devkit` | `{ version, template, agent }` | — | Set by apps the Surf Dev Kit generates. See [Dev Kit label](#dev-kit-label). |

With a loopback `baseUrl` or your own `fetch`, the SDK does not read (not even the value of `SURF_API_KEY`) or send `SURF_API_KEY` or the CLI key: it sends only an `apiKey` you pass explicitly, and otherwise runs anonymous. Keys found on the machine go only to the public API over the built-in `fetch`.

Creating a client does no I/O: no network, no keychain, no file reads. Invalid options throw a `SurfError` (`CONFIG_ERROR`) right away.

### `client.marketPrice({ symbol, days? }, { signal? }?)`

Price history in USD for one token.

- `symbol`: ticker such as `'BTC'` (case-insensitive).
- `days`: `1 | 7 | 14 | 30 | 90 | 180 | 365`, default `30`. The API picks the spacing: 5-minute points for 1 day, hourly up to 90 days (30 days ≈ 720 points), daily beyond.
- Returns `{ symbol: string, points: Array<{ time: number, price: number }> }`. `time` is UTC Unix milliseconds, strictly ascending. `price` is finite and positive; zero or negative upstream values are left out.
- The response must name the requested symbol (case-insensitive), and so must every point that names one. Otherwise the call fails with `INVALID_RESPONSE`, so one coin's prices are never shown under another's name.
- Costs 1 API credit per call.

### `client.get(path, params?, { signal? }?)`

Read-only access to the other public data endpoints. Returns the parsed JSON body, usually `{ data, meta }` (`meta.credits_used` tells you what the call cost).

```js
const ranking = await client.get('/v1/market/ranking', { sort_by: 'market_cap', limit: 10 });
const labels = await client.get('/v1/wallet/labels/batch', { addresses: ['0x…', '0x…'] }); // arrays are sent comma-separated
const candles = await client.get('/v1/prediction-market/polymarket/price-ohlcv/{condition_id}', {
  condition_id: '0x…', // fills the placeholder; the rest becomes the query string
  interval: '1h',
});
```

- `path` must be one of `SURF_DATA_PATHS` (exported, and typed as a string union). Parameters for each endpoint are documented in the API reference at `https://api.asksurf.ai/gateway/openapi.json`.
- `/v1/web/fetch` is not available through the SDK, because it fetches a caller-supplied URL.
- Query values may be strings, finite numbers, booleans or arrays of those. Path placeholders accept letters, digits and `._:-` only.

### `client.authSource()`

Resolves the credential source (see above) without making a request.

### `SurfError`

Every error the SDK throws on purpose is a `SurfError` with a numeric `status` and a string `code`:

| Case | `status` | `code` |
| --- | --- | --- |
| API error | HTTP status from the API | API code, e.g. `INVALID_REQUEST`, or `HTTP_<status>` when the body is not JSON or the code is not a plain identifier |
| Invalid argument (checked before any request) | 400 | `INVALID_ARGUMENT` |
| Configuration conflict or bad option | 500 | `CONFIG_ERROR` |
| Credential store present but unreadable | 500 | `CREDENTIAL_ERROR` |
| Network failure, refused redirect | 502 | `NETWORK_ERROR` |
| Body not JSON, wrong shape, wrong symbol, or unexpected origin | 502 | `INVALID_RESPONSE` |
| No answer within `timeoutMs` | 504 | `TIMEOUT` |

A `429` also carries `retryAfterSeconds` when the API sends `Retry-After`. Error messages from the API are made single-line (control characters removed), capped at 300 characters, and have the key in use, any bearer token and any `sk-…` / `sk_…` key-shaped string removed. An API error code is passed on only if it is an upper-case identifier (`^[A-Z][A-Z0-9_]{0,63}$`) that does not contain the key; otherwise `code` is `HTTP_<status>`. If you pass a `signal` and abort it, the abort reason is rethrown unchanged.

## Dev Kit label

Apps generated by the Surf Dev Kit pass `devkit` (written by the kit's scaffolder into `src/lib/server/surf-devkit.ts`). Their requests then carry, for example:

```
User-Agent: surf-sdk-js/2.0.0 surf-devkit/0.1.0 template/market agent/claude-code
```

- It goes only in the `User-Agent` of the data requests the app makes anyway. No request is added and nothing else is sent.
- Only fixed values can appear: a version of three numeric parts (1–3 digits each), a template (`starter`, `market`, `portfolio`, `research`, `screener`, `social`) and an agent (`claude-code`, `codex`, `cursor`, `antigravity`, `unknown`). An agent outside the list is sent as `unknown`; a version or template outside it drops the whole label. A bad value never fails a request.
- It is used for counting Dev Kit usage only, not for trust, billing, authentication or rate limits.
- To leave it out, set `DO_NOT_TRACK=1`, `SURF_TELEMETRY_DISABLED=1` or `DISABLE_TELEMETRY=1` (any value except empty, `0`, `false`, `no`, `off`) where the app runs. The variables are checked on every request, whatever the credential source. `surf telemetry disable` only turns off the Surf CLI's own event reporting; it does not change this label.
- Without `devkit` the `User-Agent` is `surf-sdk-js/2.0.0`, as before.

## Behaviour worth knowing

- No retries. Every call is one request; handle `429` and `5xx` in your own code if you need to.
- Redirects are refused, so the `Authorization` header can only ever go to the configured origin.
- The key is resolved once per client and kept in a closure. Create the client on the server, per request or per module.

## Development

```sh
node --test                                    # unit tests; no network, fake keys, injected keychain and files
npm pack --dry-run                             # check what gets published
npx --yes --package typescript@5.9 tsc -p typecheck/tsconfig.json   # type-check index.d.ts against typical usage
```

`test/fixtures/market-price-btc-30d.json` is synthetic data in the shape of a `GET /gateway/v1/market/price?symbol=BTC&time_range=30d` response (hourly points, no real identifiers).

## License

MIT
