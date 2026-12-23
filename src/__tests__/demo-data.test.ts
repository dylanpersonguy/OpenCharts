import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEMO_SYMBOLS } from "../services/demo/instruments";

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "services", "demo", "data");
const manifest = JSON.parse(readFileSync(join(DATA_DIR, "manifest.json"), "utf8")) as {
  symbols: string[];
  timeframes: string[];
};

type Bar = { time: number; open: number; high: number; low: number; close: number };

describe("bundled demo data", () => {
  it("lists exactly the demo instruments in the manifest", () => {
    expect([...manifest.symbols].sort()).toEqual(DEMO_SYMBOLS.map((s) => s.name).sort());
  });

  it("includes Nano (XNOUSD) at Binance's tick size", () => {
    const xno = DEMO_SYMBOLS.find((s) => s.name === "XNOUSD");
    expect(xno?.displayName).toBe("Nano");
    expect(xno?.tickSize).toBe(0.001);
  });

  for (const symbol of manifest.symbols) {
    it(`ships usable, ascending bars for ${symbol} on every timeframe`, () => {
      for (const tf of manifest.timeframes) {
        const bars = JSON.parse(readFileSync(join(DATA_DIR, `${symbol}_${tf}.json`), "utf8")) as Bar[];
        expect(bars.length, `${symbol}_${tf}`).toBeGreaterThan(0);
        let prevTime = -Infinity;
        for (const b of bars) {
          expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close));
          expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
          expect(b.time).toBeGreaterThan(prevTime);
          prevTime = b.time;
        }
      }
    });
  }
});
