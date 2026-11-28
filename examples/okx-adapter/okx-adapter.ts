import { RestClient, WebsocketClient } from "okx-api";
import type {
  CandleRequest,
  ConnectionState,
  MarketDataSource,
  MarketEvent,
  OpenChartsAdapter,
  Quote,
  Unsubscribe,
} from "../../src/adapter/types.ts";
import type { Candle, Symbol } from "../../src/services/schemas.ts";

/**
 * A live market-data adapter for OKX's public API, built on the `okx-api`
 * npm package instead of raw fetch and WebSocket calls.
 *
 * Same shape as the Binance example: no API key, live candles and best
 * bid/ask, paired with the bundled paper engine for trading. The difference
 * is that the client library owns the transport, so this file only maps
 * OKX's data onto the OpenCharts contract:
 *   - REST requests and their response types come from `RestClient`.
 *   - `WebsocketClient` opens the right OKX endpoint, keeps it alive with
 *     heartbeats, reconnects with the same subscriptions after a drop, and
 *     reports each step as an event, which drives the connection indicator.
 *
 * Caveats worth knowing before you ship this:
 *   - OKX restricts access from some jurisdictions and rate-limits by IP.
 *   - Ticks are best bid/ask from the `tickers` channel, not trades.
 *   - Symbols are hardcoded below; a production adapter would read
 *     `getInstruments({ instType: "SPOT" })` and use each pair's `tickSz`.
 */

/** Display name → OKX spot pair. USD here means USDT on OKX. */
const SYMBOL_MAP: Record<string, { instId: string; label: string; tickSize: number }> = {
  BTCUSD: { instId: "BTC-USDT", label: "Bitcoin", tickSize: 0.1 },
  ETHUSD: { instId: "ETH-USDT", label: "Ethereum", tickSize: 0.01 },
  SOLUSD: { instId: "SOL-USDT", label: "Solana", tickSize: 0.01 },
  BNBUSD: { instId: "BNB-USDT", label: "BNB", tickSize: 0.01 },
  XRPUSD: { instId: "XRP-USDT", label: "XRP", tickSize: 0.0001 },
  ADAUSD: { instId: "ADA-USDT", label: "Cardano", tickSize: 0.0001 },
};

const INST_TO_SYMBOL = new Map(
  Object.entries(SYMBOL_MAP).map(([symbol, { instId }]) => [instId, symbol]),
);

/**
 * OpenCharts timeframe → OKX `bar`. OKX's plain `1D`/`1W` bars open at
 * 00:00 Hong Kong time; the `utc` variants open at 00:00 UTC, which matches
 * the other feeds.
 */
const BARS: Record<string, string> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1H",
  "4h": "4H",
  "1d": "1Dutc",
  "1w": "1Wutc",
};

/** Both candle endpoints return at most 300 bars per call. */
const MAX_BARS = 300;

// ── Pure helpers ──────────────────────────────────────────

export function toOkxInstId(symbol: string): string | null {
  return SYMBOL_MAP[symbol]?.instId ?? null;
}

export function fromOkxInstId(instId: string): string | null {
  return INST_TO_SYMBOL.get(instId.toUpperCase()) ?? null;
}

/** OKX rows are `[ts, open, high, low, close, vol, ...]`, all strings, ts in ms. */
export function rowToCandle(row: readonly string[]): Candle {
  return {
    time: Math.floor(Number(row[0]) / 1000),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
  };
}

/**
 * Turns an OpenCharts request into OKX candle parameters, or null if the
 * symbol or timeframe is unknown.
 *
 * OKX pages with `after` (bars strictly older than a timestamp) and `before`
 * (bars strictly newer), so the exclusive `toMs` maps straight onto `after`,
 * and the inclusive `fromMs` becomes `before: fromMs - 1`.
 */
export function buildCandleParams(request: CandleRequest) {
  const instId = toOkxInstId(request.symbol);
  const bar = BARS[request.timeframe];
  if (!instId || !bar) return null;

  const limit = Math.min(MAX_BARS, Math.max(1, Math.floor(request.limit ?? MAX_BARS)));
  const params: { instId: string; bar: string; limit: string; after?: string; before?: string } = {
    instId,
    bar,
    limit: String(limit),
  };
  if (request.toMs != null) params.after = String(Math.floor(request.toMs));
  if (request.fromMs != null) params.before = String(Math.floor(request.fromMs) - 1);
  return params;
}

function symbolSpec(name: string, tickSize: number, label: string): Symbol {
  return {
    id: name,
    name,
    displayName: label,
    category: "CRYPTO",
    contractSize: 1,
    tickSize,
    tickValue: tickSize,
    marginPercent: 1,
    maxLeverage: 100,
    commission: 0,
    swapLong: 0,
    swapShort: 0,
    tradingHoursStart: null,
    tradingHoursEnd: null,
    isActive: true,
  } as Symbol;
}

/** Keeps the client's routine connection logs out of the browser console. */
const quietLogger = {
  trace: () => {},
  info: () => {},
  error: (...params: unknown[]) => console.error("[okx]", ...params),
};

export interface OkxOptions {
  /** Restrict to a subset of the symbols above. */
  symbols?: string[];
  /** Injected in tests; defaults to a public `RestClient`. */
  restClient?: Pick<RestClient, "getCandles" | "getHistoricCandles" | "getTicker">;
  /** Injected in tests; defaults to a public `WebsocketClient`. */
  wsClient?: WebsocketClient;
}

export function createOkxMarketData(options: OkxOptions = {}): MarketDataSource {
  const names = options.symbols?.filter((s) => s in SYMBOL_MAP) ?? Object.keys(SYMBOL_MAP);
  const rest = options.restClient ?? new RestClient();

  const handlers = new Set<(event: MarketEvent) => void>();
  const stateListeners = new Set<(state: ConnectionState) => void>();
  let ws: WebsocketClient | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  let state: ConnectionState = "disconnected";

  const setState = (next: ConnectionState) => {
    if (state === next) return;
    state = next;
    for (const listener of [...stateListeners]) {
      try {
        listener(next);
      } catch (err) {
        console.error("[okx] connection listener threw", err);
      }
    }
  };

  const emit = (event: MarketEvent) => {
    for (const handler of [...handlers]) {
      try {
        handler(event);
      } catch (err) {
        console.error("[okx] subscriber threw", err);
      }
    }
  };

  const start = () => {
    startTimer = null;
    ws = options.wsClient ?? new WebsocketClient({}, quietLogger);

    // The client reconnects and resubscribes on its own; these events only
    // mirror what it is doing.
    ws.on("open", () => setState("connected"));
    ws.on("reconnect", () => setState("reconnecting"));
    ws.on("reconnected", () => setState("connected"));
    ws.on("exception", (event) => console.error("[okx] stream error", event));

    ws.on("update", (event) => {
      if (event?.arg?.channel !== "tickers" || !Array.isArray(event.data)) return;
      for (const row of event.data as { instId?: string; bidPx?: string; askPx?: string; ts?: string }[]) {
        const symbol = row.instId ? fromOkxInstId(row.instId) : null;
        if (!symbol || !row.bidPx || !row.askPx) continue;
        emit({
          type: "tick",
          symbol,
          bid: Number(row.bidPx),
          ask: Number(row.askPx),
          timestamp: Number(row.ts) || Date.now(),
        });
      }
    });

    ws.subscribe(
      names.map((name) => ({ channel: "tickers" as const, instId: SYMBOL_MAP[name]!.instId })),
    );
  };

  const open = () => {
    if (ws || startTimer || names.length === 0) return;
    setState("connecting");
    // Start on the next tick, so a connect, disconnect and connect in the same
    // tick (React StrictMode does this in development) opens one socket.
    startTimer = setTimeout(start, 0);
  };

  return {
    getSymbols: () =>
      Promise.resolve(
        names.map((name) => {
          const spec = SYMBOL_MAP[name]!;
          return symbolSpec(name, spec.tickSize, spec.label);
        }),
      ),

    getCandles: async (request: CandleRequest): Promise<Candle[]> => {
      const params = buildCandleParams(request);
      if (!params) return [];
      // `getCandles` covers the most recent bars; scroll-back pages (with an
      // upper bound) go to the history endpoint, which reaches further back.
      const rows =
        request.toMs != null ? await rest.getHistoricCandles(params) : await rest.getCandles(params);
      if (!Array.isArray(rows)) return [];
      // OKX returns newest first; OpenCharts wants oldest first.
      return rows
        .map((row) => rowToCandle(row as readonly string[]))
        .filter((c) => Number.isFinite(c.close))
        .reverse();
    },

    getQuote: async (symbol: string): Promise<Quote | null> => {
      const instId = toOkxInstId(symbol);
      if (!instId) return null;
      const [ticker] = await rest.getTicker({ instId });
      if (!ticker?.bidPx || !ticker.askPx) return null;
      return {
        symbol,
        bid: Number(ticker.bidPx),
        ask: Number(ticker.askPx),
        timestamp: Number(ticker.ts) || Date.now(),
      };
    },

    subscribe: (handler: (event: MarketEvent) => void): Unsubscribe => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },

    connect: () => open(),

    disconnect: () => {
      if (startTimer) clearTimeout(startTimer);
      startTimer = null;
      ws?.removeAllListeners();
      ws?.closeAll();
      ws = null;
      setState("disconnected");
    },

    getConnectionState: () => state,

    onConnectionChange: (listener) => {
      stateListeners.add(listener);
      listener(state);
      return () => {
        stateListeners.delete(listener);
      };
    },
  };
}

/**
 * Live OKX prices with the bundled paper-trading engine behind them, composed
 * the same way as `createBinancePaperAdapter()`.
 */
export async function createOkxPaperAdapter(options: OkxOptions = {}): Promise<OpenChartsAdapter> {
  const [{ createDemoAdapter }, engine] = await Promise.all([
    import("../../src/adapter/demo.ts"),
    import("../../src/services/demo/engine.ts"),
  ]);

  const marketData = createOkxMarketData(options);
  const paper = createDemoAdapter();

  marketData.subscribe((event) => {
    if (event.type !== "tick") return;
    engine.mark(event.symbol, (event.bid + event.ask) / 2);
  });

  return {
    name: "okx-paper",
    marketData,
    trading: paper.trading,
    storage: paper.storage,
  };
}
