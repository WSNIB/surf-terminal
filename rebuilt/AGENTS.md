# AGENTS.md — Surf market terminal

BTC and ETH market overview (latest price, 24h change, 30-day chart) plus
exchange candlesticks (K-line) for the same two assets.

## Layout

| Path | What it is |
| --- | --- |
| `src/app/page.tsx`, `src/app/layout.tsx`, `src/app/globals.css`, `src/components/` | The page. Client code built on the shared UI (`docs/ui.md`); a page load calls only `/api/market`; `/api/klines` is called only after the user switches the chart to Candles (`plannedKlineQuery` in `src/lib/kline-ui.ts`). |
| `src/components/shell/`, `src/components/ui/`, `src/styles/`, `src/fonts/`, `src/lib/ui/` | Shared UI: tokens, components, formatting, see `docs/ui.md`. |
| `src/app/api/market/route.ts` | `GET /api/market` (original route, own handler and service). |
| `src/lib/server/market-handler.ts`, `market-service.ts`, `error-map.ts` | `/api/market` handler, cache and errors. Response type `MarketApiResponse` in `src/lib/market-types.ts`. |
| `src/app/api/klines/route.ts`, `src/lib/server/klines-service.ts` | `GET /api/klines`, built on the shared layer (`docs/server-api.md`). Types in `src/lib/klines-types.ts`. |
| `src/lib/market-math.ts`, `src/lib/market-summary.ts`, `src/lib/kline-ui.ts`, `src/lib/format.ts` | Pure helpers: line series math, conclusion sentence, candle slicing/summary/domain/credit-saving query gate (`kline-ui.ts`), and formatting. Chart axis ticks (3 on phones) are handled by shared `ChartFrame`. |
| `src/lib/server/surf-client.ts` | The only file that imports `@surf-ai/sdk`. |
| `tests/` | Offline tests with fake SDK responses. |

## `GET /api/market`

- Query: only `refresh=0|1`. Browser calls send `x-surf-request: market-ui`.
- Upstream: `marketPrice` for BTC and ETH, 30 days (USD), two calls per uncached request.
- Body: `MarketApiResponse` (`assets.BTC`, `assets.ETH`, each `status: 'ok' | 'error'`).
  This route predates the shared `ApiResponse` envelope; keep its shape when you change it.

## `GET /api/klines?symbol=BTC|ETH&interval=1h|4h|1d`

- Both parameters required, exact case. Browser calls send `x-surf-request: klines-ui`.
- Upstream: `/v1/exchange/klines` with `pair=<SYMBOL>/USDT`, `exchange=binance`,
  `type=spot`, and `limit` 168 (1h, 7 days), 180 (4h, 30 days) or 180 (1d).
- `data.candles`: `openTime` (ms), `open`/`high`/`low`/`close` **in USDT** (not USD:
  do not mix them with `/api/market` prices on one axis without saying so),
  `volumeBase` in BTC or ETH. Ascending, never empty.
- The newest candle may still be open: its close is then the latest trade, not a final close.
- Candles with a missing time, a non-positive price, `high` below the body or
  `low` above it, a negative volume, or an out-of-order time are dropped and
  counted in `droppedInvalidCandles`.
- `periodHigh`, `periodLow`, `periodVolumeBase` are computed from the returned candles.

## Extending

- More assets: add the symbol to `SUPPORTED_SYMBOLS` in `market-types.ts` (both
  routes use it) and its name and colour to `ASSET_METADATA`.
- Another interval: add it to `KLINE_INTERVALS` and `KLINE_CANDLE_LIMITS`. The
  upstream accepts 1m to 1M; keep the candle count at or below 1000.
- Another venue or a perpetual market: change the fixed `exchange` / `type` in
  `klines-service.ts`. Do not accept them from the query string.
- Indicators (moving averages, RSI): compute them from the returned candles on
  the client; do not invent candles to fill gaps.
- Keep the rules in `docs/server-api.md`.

## Checks

```bash
npm test
npm run typecheck
npm run build
```
