# Surf Market Terminal

A local-first Next.js 16 (App Router) market terminal template powered by `@surf-ai/sdk`.

## Features

- Live BTC and ETH prices, 24h change, and 30-day time-series SVG chart
- Interactive crosshair tooltip (mouse, touch, and keyboard navigation) with `24H`, `7D`, and `30D` views
- Binance spot candlesticks (`BTC/USDT`, `ETH/USDT`) at `1h`, `4h` and `1d` through `GET /api/klines`, loaded only when you open the candlestick panel, so a page load calls `/api/market` alone
- Server-only SDK boundary (`GET /api/market`) with short-lived in-memory caching and in-flight request coalescing
- Loopback-only binding (`127.0.0.1`) with `Host`, `Origin`, and `Sec-Fetch-Site` guards to protect local credentials from cross-origin abuse
- Zero external runtime fonts or image requests, zero fabricated fallback prices, and no automatic retries on `401` / `402`

## Prerequisites

- Node.js 22.18+ (or 24)
- `@surf-ai/sdk` vendored at `./vendor/sdk` (populated automatically by the Surf Dev Kit scaffold)

## Configuration

Create a local `.env.local` file (gitignored) if you want to configure authentication explicitly:

```bash
# Optional: Surf public data API key
SURF_API_KEY=your_api_key

# Or explicitly skip local CLI/keychain credentials:
# SURF_AUTH_MODE=anonymous
```

- `SURF_API_KEY`: Optional API key for the Surf public data API (billed against your paid Surf API credits; HTTP `402` with `PAID_BALANCE_ZERO` indicates paid credits are exhausted).
- `SURF_AUTH_MODE`: Strictly lowercase `auto` (default) or `anonymous`. Any other value (including uppercase) fails closed with a configuration error.
  - `SURF_AUTH_MODE=anonymous` skips reading local CLI/keychain credentials and uses anonymous access (subject to the daily free request quota; HTTP `402` with `FREE_QUOTA_EXHAUSTED` indicates the daily free quota is exhausted).
  - Do not define `SURF_API_KEY` (even as an empty string) while `SURF_AUTH_MODE=anonymous` is set; defining both raises a configuration conflict without reading the key value.
- When neither is set, `@surf-ai/sdk` resolves credentials in order: environment -> CLI credentials -> anonymous. The terminal footer indicates whether the local server is configured for anonymous daily free quota, API key billing, or auto mode.
- Responses are cached in memory for 60 seconds with a 5-second short-term cooldown on repeated `refresh=1` requests to protect quota.

## Scripts

```bash
npm ci --ignore-scripts
npm run dev       # http://127.0.0.1:3000
npm run build     # Does not fetch market data during build
npm run start     # http://127.0.0.1:3000
npm run typecheck
npm test
```

## Security Notes

- Only `GET /api/market` and `GET /api/klines` call `@surf-ai/sdk`, and only for the fixed symbols `BTC` and `ETH`.
- `/api/klines` accepts exactly `symbol=BTC|ETH` and `interval=1h|4h|1d`; the pair, exchange, market type and candle count are fixed on the server.
- No user-controlled URLs or paths are forwarded to the SDK.
- Never commit `.env*`, `.next/`, or `node_modules/`.
- Do commit `vendor/sdk` and `package-lock.json`: a fresh clone installs with `npm ci --ignore-scripts` from them.

## Candlestick prices

`/api/klines` returns exchange candles quoted in USDT, while `/api/market` returns USD prices.
The two are close but not the same series. See `AGENTS.md` for the full contract and
`docs/server-api.md` for the shared server layer behind `/api/klines`.
