# Live market data from OKX

The same contract as the [Binance example](../binance-adapter/), implemented
on top of the [`okx-api`](https://github.com/sieblyio/okx-api) client
library rather than raw `fetch` and `WebSocket` calls. Real prices, real
candles, no API key, and no changes to the terminal itself.

## Run it

```bash
VITE_ADAPTER=okx npm run dev
```

The terminal boots against live OKX spot prices. Trading stays on the bundled
paper engine, as in the Binance example.

## What it implements

| Contract | How |
| --- | --- |
| `getSymbols()` | A fixed map of six USD pairs → OKX's USDT pairs |
| `getCandles()` | `RestClient.getCandles()` for the latest bars, `getHistoricCandles()` when the chart pages back with `toMs` |
| `getQuote()` | `RestClient.getTicker()` |
| `subscribe()` | `WebsocketClient` on the public `tickers` channel (best bid and ask) |
| `connect()` / `disconnect()` | Open and close the client; it keeps the socket alive with heartbeats and reconnects and resubscribes after a drop |
| `onConnectionChange()` | Mirrors the client's `open`, `reconnect` and `reconnected` events |

## Details worth knowing

**Paging maps cleanly.** OKX's `after` returns bars strictly older than a
timestamp, so the exclusive `toMs` passes straight through. The inclusive
`fromMs` becomes `before: fromMs - 1`. OKX returns newest first, so the
adapter reverses the rows.

**Daily and weekly bars are UTC.** OKX's plain `1D` and `1W` bars open at
00:00 Hong Kong time. The adapter asks for `1Dutc` and `1Wutc`, which open at
00:00 UTC like the other feeds.

**Browser build.** `okx-api` also runs in Node.js, so it imports `https` for an
optional keep-alive agent and Node's `EventEmitter`. `vite.config.ts` swaps
that one import for a stub and aliases `events` to its browser package. Both
only apply to `okx-api`; the demo bundle never loads it.

## Verify it

The conformance suite runs against it unchanged:

```ts
import { runAdapterConformance } from "@/adapter/conformance";
import { createOkxPaperAdapter } from "../../examples/okx-adapter/okx-adapter";

runAdapterConformance("okx (live)", () => createOkxPaperAdapter({ symbols: ["BTCUSD"] }), {
  symbol: "BTCUSD",
  timeframe: "1m",
  tickTimeoutMs: 15_000,
  allowTrading: false,
});
```

## Before you ship this

- OKX restricts access from some jurisdictions and rate-limits by IP.
- Symbols and tick sizes are hardcoded here. A production adapter should read
  `getInstruments({ instType: "SPOT" })` and use each pair's `tickSz`.
- A production build applies the strict Content Security Policy, so allow
  `https://www.okx.com` and `wss://ws.okx.com` in `connect-src` before you deploy.
