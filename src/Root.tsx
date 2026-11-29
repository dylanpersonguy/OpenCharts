import { lazy, Suspense, useEffect, useState } from "react";
import { createDemoAdapter } from "./adapter/demo.ts";
import { OpenChartsProvider } from "./adapter/provider.tsx";
import type { OpenChartsAdapter } from "./adapter/types.ts";
import { chooseAdapter } from "./adapterChoice.ts";
import { Terminal } from "./terminal/Terminal.tsx";

/**
 * The hosted app's root.
 *
 * Deliberately what an integrator would write: install an adapter, render the
 * terminal. Everything else — query cache, market-data stream, notifications,
 * error boundary — comes from `<OpenChartsProvider>`.
 *
 * Which backend runs is chosen at build time:
 *  - `VITE_ADAPTER=hyperliquid`, or no `VITE_ADAPTER` with `VITE_HL_BUILDER_ADDRESS`
 *    set: the Hyperliquid broker (live markets, real wallet, real orders).
 *  - `VITE_ADAPTER=binance`: the live-market-data example from examples/binance-adapter.
 *  - `VITE_ADAPTER=okx`: the live-market-data example from examples/okx-adapter.
 *  - `VITE_ADAPTER=demo`, or nothing configured: the bundled demo data.
 *
 * The Hyperliquid, Binance and OKX code is loaded lazily, so none of it reaches
 * the default (demo) bundle.
 */

const choice = chooseAdapter(import.meta.env);

const HyperliquidApp = lazy(() => import("./hyperliquid/ui/HyperliquidApp.tsx"));

function Loading() {
  return (
    <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
      Loading…
    </div>
  );
}

/** The live examples, each loaded only when chosen. */
const LIVE_EXAMPLES: Partial<Record<typeof choice, () => Promise<OpenChartsAdapter>>> = {
  binance: () =>
    import("../examples/binance-adapter/binance-adapter.ts").then((m) => m.createBinancePaperAdapter()),
  okx: () => import("../examples/okx-adapter/okx-adapter.ts").then((m) => m.createOkxPaperAdapter()),
};

function LiveExampleOrDemo() {
  const loadExample = LIVE_EXAMPLES[choice];
  const [adapter, setAdapter] = useState<OpenChartsAdapter | null>(() =>
    loadExample ? null : createDemoAdapter(),
  );

  useEffect(() => {
    if (!loadExample) return;
    loadExample()
      .then(setAdapter)
      .catch((err: unknown) => {
        console.error(`[opencharts] failed to load the ${choice} adapter; using the demo`, err);
        setAdapter(createDemoAdapter());
      });
  }, [loadExample]);

  if (!adapter) return null;
  return (
    <OpenChartsProvider adapter={adapter}>
      <Terminal />
    </OpenChartsProvider>
  );
}

export function Root() {
  if (choice === "hyperliquid") {
    return (
      <Suspense fallback={<Loading />}>
        <HyperliquidApp />
      </Suspense>
    );
  }
  return <LiveExampleOrDemo />;
}
