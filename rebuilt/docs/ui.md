# Shared UI

Every template gets the same look from these files. Use them instead of writing
new colours, buttons or chart frames; add only what your page needs on top.

| Path | What it is |
| --- | --- |
| `src/styles/tokens.css` | Colours, radii, motion for dark and light. Rebrand by changing `--accent` (and `--on-accent`). |
| `src/styles/ui.css` | Classes for the components below (all prefixed `ui-`). |
| `src/fonts/` | Geist and JetBrains Mono, shipped with the app (SIL OFL 1.1, `OFL.txt`). |
| `src/components/shell/` | `AppShell`, `TopBar`, `MetaFooter`, `ThemeScript`, `ThemeToggle`. |
| `src/components/ui/` | `Panel`, `PanelHead`, `Cells`, `Cell`, `Stat`, `Segmented`, `SplitTabs`, `Delta`, `RangeBar`, `DataTable`, `ChartFrame`, `StatePanel`, `StaleBanner`, `Skeleton`; hooks `useElementWidth`, `useCompactChart`, `useMediaQuery`. |
| `src/lib/ui/format.ts` | Number and UTC time formatting. |
| `src/lib/ui/conclusion.ts` | Pieces for the one-line conclusion next to the main number. |
| `src/lib/ui/chart-scale.ts`, `table-sort.ts`, `tabs.ts` | Pure helpers behind `ChartFrame`, `DataTable` and `SplitTabs`. |

Rules: no chart library, no CSS framework, no remote fonts or images. Colours
come from tokens only. Times are UTC and say so. Never show placeholder numbers.

## Setup (root layout)

```tsx
import { ThemeScript } from '@/components/shell/theme-script';
import { fontVariables } from '@/fonts';
import '@/styles/tokens.css';
import '@/styles/ui.css';
import './globals.css'; // the template's own additions

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body>{children}</body>
    </html>
  );
}
```

`ThemeScript` sets `<html data-theme="dark|light">` before the first paint
(system setting, or the choice saved by the theme button), hence
`suppressHydrationWarning`.

## Tokens

`--bg`, `--panel`, `--raised` (hover, tooltip), `--line`, `--line-strong`,
`--fg`, `--fg-2`, `--fg-3`, `--accent`, `--on-accent`, `--series`, `--up`,
`--down`, `--warn`, `--skeleton`, `--shadow-pop`, `--radius-frame` (10px),
`--radius-control` (6px), `--radius-tag` (4px), `--ease`.

- `--accent` (Surf pink `#ff2882`) is for selection, the primary button, focus
  rings and the chart's current point only: a few places per screen.
- `--on-accent` is text on `--accent`; keep it at 4.5:1 or better
  (`tests/theme-tokens.test.ts` checks plain hex values).
- `--series` is the lead chart line, ink (`--fg`) by default. Set it to
  `var(--accent)` if you want the line in brand colour.
- `--up` / `--down` only for changes (deltas, candles), never for a price line.

Useful classes: `ui-up`, `ui-down`, `ui-label` (12 px, `--fg-3`), `ui-muted`,
`ui-mono` (addresses, codes, commands), `ui-hero-value` (the main number),
`ui-stat-value`, `ui-conclusion`, `ui-button` (+ `data-variant="primary"` or
`"icon"`), `ui-kbd`, `ui-spacer`, `ui-visually-hidden`.

## Shell

```tsx
<AppShell
  appName="Market"
  crumb="BTC · ETH spot"            // optional, hidden on phones
  freshness={freshness}             // see below
  onRefresh={refresh}               // optional; the R key does the same
  refreshing={refreshing}           // a refresh is running: button reads "Refreshing…"
  refreshDisabled={loading}         // first load: button disabled, label unchanged
  actions={<YourControl />}         // optional, before the theme button
>
  <Panel label="…">…<MetaFooter … /></Panel>
</AppShell>
```

`freshness`:

| Value | Top bar shows |
| --- | --- |
| `{ status: 'idle', label? }` | hollow dot · `Waiting for input` (or `label`, e.g. "Enter a wallet"): nothing requested yet |
| `{ status: 'loading' }` | Loading… |
| `{ status: 'live', fetchedAt, cacheTtlMs? }` | green dot · `10:36 UTC · 60 s cache` |
| `{ status: 'stale', fetchedAt }` | amber dot · `Stale · 10:36 UTC` (pair it with `StaleBanner`) |
| `{ status: 'unavailable' }` | red dot · No data |

`MetaFooter` goes last inside the last `Panel`:

```tsx
<MetaFooter source={res?.source} authModeHint={res?.authModeHint} fetchedAt={res?.fetchedAt} cached={res?.cached}>
  <span>720 samples · BTC/USD</span>   {/* optional facts, shown first */}
</MetaFooter>
```

It prints the source, who pays (anonymous free quota / your API key), the fetch
time in UTC and "All times UTC". For data with no anonymous quota, say so instead
of the generic line: `billing="Billed to your API key · no free quota"`.

## Panels and cells

```tsx
<Panel label="Bitcoin price">                      {/* framed sheet; aria-label */}
  <PanelHead title="Holdings">                      {/* title + controls */}
    <Segmented … />
  </PanelHead>
  <Cells columns="1fr 2fr" mobileColumns="1fr">     {/* grid split by hairlines */}
    <Cell>…</Cell>
    <Cell>…</Cell>
  </Cells>
  <Cells columns="repeat(4, minmax(0, 1fr))" mobileColumns="repeat(2, minmax(0, 1fr))">
    <Stat label="30D high" value="67,218.40" sub="Nov 14 12:00 UTC" />
    <Stat label="30D change" value="−30.33%" tone="down" sub="−20,388.62" />
  </Cells>
  <MetaFooter … />
</Panel>
```

Stack several `Panel`s in `AppShell`; they are 16 px apart. A `PanelHead` right
after `Cells`, a `Cell` or a table gets a top hairline, so a second section in
the same panel needs no extra rule.

Two sections side by side on wide screens and behind tabs on phones (≤ 640 px):

```tsx
<Panel label="Trending projects and KOLs">
  <SplitTabs
    label="Board"                                     // name of the tab list
    panes={[
      { id: 'trending', title: 'Trending projects', content: <>…</> },
      { id: 'kols', title: 'KOLs', content: <>…</>, className: 'my-board' },
    ]}
    // optional: value / onChange (controlled), columns (desktop grid, default equal)
  />
</Panel>
```

On phones the tabs are a `tablist` (←/→/Home/End) and each pane a `tabpanel`
linked with `aria-controls` / `aria-labelledby`; on wider screens each pane is a
section named by its title.

## Controls

```tsx
<Segmented
  label="Chart type"                                  // accessible group name
  value={kind}
  onChange={setKind}                                  // typed to the option values
  options={[{ value: 'line', label: 'Line' }, { value: 'candles', label: 'Candles' }]}
/>

<Delta value={-1.77} />                               // −1.77%, red
<Delta value={-844.13} format="usd" />                // −$844.13
<Delta value={-844.13} format={(v) => formatSignedNumber(v)} />  // −844.13
// Renders nothing for null / NaN.

<RangeBar value={46_829} low={41_334} high={67_218} format={(v) => formatNumber(v)} />
// Optional lowLabel (default "30D low"), highLabel (default "high"),
// label (screen-reader name, default "Position in the 30-day range"). Nothing for an empty range.

<RangeBar value={7} low={0} high={100} format={String} lowLabel="Extreme fear" highLabel="Extreme greed"
  band={{ low: 4, high: 20, label: '30-day range' }} />   // shaded span on the scale, read out too

<RangeBar variant="inline" value={price} low={low24h} high={high24h} format={formatPrice}
  label={`24h range for ${symbol}`} title={`24h low ${formatPrice(low24h)} · high ${formatPrice(high24h)}`} />
// 72 px track only, for a table cell
```

Form controls and menus (styles only; open/close stays in the page). A panel
with an open `ui-popover` inside stops clipping, so the menu can reach past a short table:

```tsx
<input className="ui-input" type="search" aria-label="Filter" placeholder="Filter…" />
<select className="ui-select" data-size="sm" aria-label="Sort by">…</select>  // sm: 28 px, toolbar height
<label className="ui-field">                         {/* labelled input in one frame, accent border on focus */}
  <span className="ui-label">Wallet</span>
  <input placeholder="0x…" />
</label>
<div className="ui-popover-anchor">
  <button className="ui-button" aria-expanded={open} aria-controls="cols">Columns</button>
  {open ? (
    <div id="cols" className="ui-popover" role="group" aria-label="Visible columns">
      <label className="ui-popover-item"><input type="checkbox" /> Price</label>
    </div>
  ) : null}
</div>
```

`aria-invalid="true"` on a `ui-input`, or on the input inside a `ui-field`,
draws a red border.

## DataTable

```tsx
<DataTable
  caption="Holdings"                                  // accessible name
  rows={holdings}
  rowKey={(h) => h.id}
  defaultSort={{ key: 'value', direction: 'desc' }}   // or controlled: sort + onSortChange
  empty="No holdings match the filter."
  columns={[
    { key: 'token', header: 'Token', align: 'left', sortValue: (h) => h.symbol, firstSort: 'asc',
      cell: (h) => <><b>{h.symbol}</b> <span className="ui-label">{h.name}</span></> },
    { key: 'balance', header: 'Balance', hideOnMobile: true, cell: (h) => formatCompact(h.balance) },
    { key: 'price', header: 'Price', sortValue: (h) => h.price, cell: (h) => formatPrice(h.price) },
    { key: 'value', header: 'Value', sortValue: (h) => h.valueUsd, cell: (h) => formatUsd(h.valueUsd) },
  ]}
/>
```

- A column is sortable when it has `sortValue`. Rows whose value is null,
  undefined or NaN always sort last, in both directions.
- The sorted header gets `aria-sort` and an arrow.
- Columns default to right-aligned (numbers); `hideOnMobile` hides a column at
  640 px and below (keep about three on a phone).
- Put a summary row such as "+2,364 small positions" in a `Cell` or
  `StatePanel kind="partial"` right after the table; it gets a top hairline.

Long tables and row selection:

```tsx
<DataTable
  …
  stickyHeader                                        // header sticks to the top of the page while scrolling
  maxHeight={420}                                     // optional: scroll inside a 420 px box instead
  onRowClick={(h) => setSelected(h.id)}               // rows become focusable; Enter/Space click, ↑/↓ move
  selectedRowKey={selected}                           // aria-selected + accent edge on that row
  rowClassName={(h) => (h.flagged ? 'row-flagged' : undefined)}  // define the class in globals.css
/>
```

`Panel` uses `overflow: clip`, so a page-sticky header works inside it.

## ChartFrame

Wraps a hand-written SVG chart: grid, axis labels, high/low marks, crosshair
and tooltip, pointer and ←/→/Home/End/Esc. It measures its own width; on a
container under 560 px (`CHART_COMPACT_WIDTH`) it uses `compactHeight`, three
time labels and four value labels. The high/low labels and the `baseline`
label go where they cross the line least (and do not cover the marked dot),
starting from the usual spot; a reference-line label may move along its line.

To size the data for phones before rendering (e.g. fewer candles), ask the same
question of the element that holds the chart:

```tsx
const [stageRef, compact] = useCompactChart<HTMLDivElement>();  // same threshold as ChartFrame; false until measured
const shown = compact ? candles.slice(-60) : candles;
<div ref={stageRef}><ChartFrame points={shown} … /></div>
```

```tsx
const [active, setActive] = useState<number | null>(null);

<ChartFrame
  points={points}                                    // ascending by time
  time={(p) => p.time}                               // keep these stable (module-level functions)
  value={(p) => p.price}
  label="BTC price in USD, last 30 days"
  formatY={(v) => formatNumber(v, 0)}
  formatX={formatUtcDay}
  activeIndex={active}
  onActiveIndexChange={setActive}
  tooltip={(p) => (                                  // say what the point means, not only the number
    <>
      <b>${formatNumber(p.price)}</b>
      <div>{formatUtcDateTime(p.time)}</div>
      <div>−21.36% since the 30-day open</div>
    </>
  )}
/>
```

Keep `formatY`, `formatX`, `time` and `value` stable (module-level functions
or `useCallback`): the scales are recomputed when they change.

Optional props:

| Prop | Default | |
| --- | --- | --- |
| `domain` | values padded 8% | y range, e.g. from candle highs/lows |
| `timeDomain` | first → last sample | an end later than the last sample draws a dotted extension (short history) |
| `height` / `compactHeight` | 280 / 220 | |
| `xTicks` / `yTicks` | 6 / 6 | narrow containers always get 3 time labels and 4 value labels |
| `yAxisWidth` | from the longest label | width of the value labels right of the plot |
| `bottomReserve` | 0 | pixels kept free under the values for `children` (a volume band); grid and value labels stop above it |
| `xInset` | 0 | free space at both ends of the time axis: pixels, or `'half-sample'` so the first and last candle body fit |
| `markExtremes` | true | high/low labels of `value`, kept inside the plot; turn off for candles (it marks closes, not wicks) |
| `showEndDot` | true | dot on the latest sample |
| `showFocusDot` | true | dot on the selected sample (turn off when candles mark it themselves) |
| `baseline` | none | `{ value, label }`, a dotted reference line such as "24h ago" |

The tooltip is measured and kept inside the chart, on phones too; on narrow
charts it wraps. Its region stays mounted, so screen readers hear each change.

Custom series (candles, bars): pass `children`, which receives `ChartScales`
and replaces the default line + area:

| Field | |
| --- | --- |
| `x(time)`, `y(value)` | pixel scales; `y` maps into `valuePlot` |
| `plot` | the whole drawing area `{ left, right, top, bottom }`, reserve included |
| `valuePlot` | where values go: `plot` minus `bottomReserve` and a 10 px gap |
| `reserve` | `{ top, bottom }` of the free band, or null |
| `slot` | pixels per sample: size candle bodies and bars from it |
| `width`, `height`, `compact` | the measured frame |

Use the class names from `ui.css` (`series-line`, `series-area`, …) or your own
in `globals.css` (the `.candle` / `.vol` classes below are examples to define
there), coloured with tokens. Candles with a volume band:

```tsx
<ChartFrame … domain={[low, high]} bottomReserve={56} xInset="half-sample" markExtremes={false} showFocusDot={false}>
  {({ x, y, slot, reserve }) => {
    const body = Math.max(1, slot * 0.62);
    const maxVolume = Math.max(...candles.map((c) => c.volume));
    return candles.map((c) => {
      const tone = c.close >= c.open ? 'up' : 'down';
      const barHeight = reserve ? ((reserve.bottom - reserve.top) * c.volume) / maxVolume : 0;
      return (
        <g key={c.time} className={`candle ${tone}`}>
          <line x1={x(c.time)} x2={x(c.time)} y1={y(c.high)} y2={y(c.low)} />
          <rect x={x(c.time) - body / 2} width={body}
            y={y(Math.max(c.open, c.close))} height={Math.max(1, Math.abs(y(c.open) - y(c.close)))} />
          {reserve && <rect className={`vol ${tone}`} x={x(c.time) - body / 2} width={body}
            y={reserve.bottom - barHeight} height={barHeight} />}
        </g>
      );
    });
  }}
</ChartFrame>
```

## States

One recipe for all templates:

```tsx
<StatePanel kind="loading" />                                       // grey blocks, no fake numbers
<StatePanel kind="empty" title="No tokens in this wallet"
  message="0x0000…0000 has no balances on any supported EVM chain."
  actions={<button className="ui-button" onClick={useExample}>Try an example wallet</button>} />
<StatePanel kind="error" title="Holdings didn’t load" error={safeApiError}
  onRetry={retry} retrying={busy} />                                // Try again only if error.retryable; code · status last
<StatePanel kind="needs-key" title="Wallet data needs an API key" error={unauthorized} />
// Shows `surf auth --api-key`, then the 401's hint from the server (where the key goes).
// Do not write the key variable's name in client code: the app contract rejects
// browser bundles that mention it.
<StatePanel kind="partial" message="Allocation didn’t load" onRetry={retry} />   // one line in place of the failed part
<StatePanel kind="short-history" title="6 h of history"
  message="The 24h change appears once a sample from this time yesterday exists.">
  {/* optional: the chart drawn so far */}
</StatePanel>

<StaleBanner shownAt={res.fetchedAt} error={refreshError} onRetry={refresh} retrying={busy} />
// Above the panels when a refresh failed but older data is still shown.
```

The apps never retry on their own; every retry is a button.

## Formatting (`src/lib/ui/format.ts`)

| Function | Example |
| --- | --- |
| `formatNumber(v, digits = 2)` | `46,829.78` |
| `formatUsd(v, digits = 2)` | `$46,829.78`, `−$5.00` |
| `formatPrice(v)` | `$2.12`, `$0.0827`, `$0.003473`, `$0.0₅1547` (4+ leading zeros as a subscript) |
| `formatCompact(v)` | from 1M: two decimals and a unit, `170.05M`, `30.00B`, `999,999,999` → `1.00B`; from 1e15 scientific, `2.87e34`; below 1M grouped, up to 4 decimals (`700,008.53`, `12.3457`); below 1 four significant digits (`0.001`, `0.00000001235`), so dust never prints as 0 |
| `formatAxisUsd(v)` | `$65,000`, `$2.50M` |
| `formatSignedPercent(v, digits = 2)` | `+4.20%`, `−1.77%` |
| `formatSignedNumber(v)` / `formatSignedUsd(v)` | `−844.13` / `−$844.13` |
| `toneOf(v)` | `'up' \| 'down' \| 'flat' \| null` |
| `formatUtcDay(t)`, `formatUtcClock(t)`, `formatUtcDateTime(t)` | `Dec 14`, `10:36`, `Dec 14 10:36 UTC` |
| `formatBilling(authModeHint)` | `Anonymous · free daily quota` |

Missing or non-finite values print `—`. Minus signs are U+2212 everywhere. A
value that rounds to zero at the shown precision gets no sign: `formatUsd(-0.001)`
is `$0.00`, `formatSignedPercent(0.001)` is `0.00%`.

## Conclusion sentence (`src/lib/ui/conclusion.ts`)

Each template shows one sentence computed from the data next to its main
number. Write it as a pure function in the template's `src/lib/`, built from
these pieces, with a test that fails if the arithmetic is wrong (see
`src/lib/starter-summary.ts` and `tests/starter-summary.test.ts` in the
starter).

```ts
conclusion([
  describeChange(changePct, '30 days'),                                    // "down 30.3% over 30 days"
  describeRangePosition(rangePosition(latest, low, high), '30-day'),       // "in the bottom fifth of its 30-day range"
]);
// → "Down 30.3% over 30 days, in the bottom fifth of its 30-day range."
```

- Use only numbers the API returned.
- If any part cannot be computed, `conclusion` returns null: show nothing, not
  half a sentence or "N/A".
