/**
 * Technical Indicator Calculations
 * Pure functions for computing chart indicators from OHLCV candle data.
 *
 * Every indicator but the stochastic is computed with TA-Lib (`ta-lib/js`);
 * the wrappers keep the `{ time, value }` shape the chart reads and the
 * empty-result contract for unusable periods. Each TA-Lib call returns
 * `begIdx`, the candle its first value belongs to, which is how each point
 * gets its candle's time.
 */

import {
  atr as talibAtr,
  bbands as talibBbands,
  MAType,
  ema as talibEma,
  rsi as talibRsi,
  sma as talibSma,
  typprice as talibTypprice,
  vwap as talibVwap,
} from "ta-lib/js";

export interface CandleData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface IndicatorPoint {
  time: number;
  value: number;
}

/** TA-Lib's largest window for these functions. */
const MAX_PERIOD = 100_000;
// TA-Lib's BBANDS limits.
const MAX_MA_TYPE_PERIOD = 10_000;
const MAX_MULTIPLIER = 3e37;

/**
 * Coerce a period to a usable positive integer, or null when it is unusable.
 *
 * Without this a zero, negative, fractional or missing period indexed off the
 * front of the candle array (`candles[-1]!.close`) and threw inside render,
 * which the ErrorBoundary turns into a blank terminal. Registry entries are
 * fixed today, but adding an indicator is a documented extension point.
 */
function validPeriod(
  period: number | undefined | null,
  min = 1,
  max = MAX_PERIOD,
): number | null {
  if (period == null || !Number.isFinite(period)) return null;
  const floored = Math.floor(period);
  return floored >= min && floored <= max ? floored : null;
}

/** Values that start at candle `begIdx`, stamped with their candles' times. */
function toPoints(
  times: readonly number[],
  begIdx: number,
  values: ArrayLike<number>,
): IndicatorPoint[] {
  const out: IndicatorPoint[] = new Array(values.length);
  for (let k = 0; k < values.length; k++) {
    out[k] = { time: times[begIdx + k]!, value: values[k]! };
  }
  return out;
}

const timesOf = (candles: CandleData[]) => candles.map((c) => c.time);
const closesOf = (candles: CandleData[]) => candles.map((c) => c.close);

// ── Simple Moving Average ────────────────────────────────────
export function sma(candles: CandleData[], period: number): IndicatorPoint[] {
  const p = validPeriod(period);
  if (p === null || candles.length === 0) return [];
  const { begIdx, values } = talibSma(closesOf(candles), { timePeriod: p });
  return toPoints(timesOf(candles), begIdx, values);
}

// ── Exponential Moving Average ───────────────────────────────
/** Seeded with the SMA of the first `period` closes. */
export function ema(candles: CandleData[], period: number): IndicatorPoint[] {
  const p = validPeriod(period);
  if (p === null || candles.length === 0) return [];
  const { begIdx, values } = talibEma(closesOf(candles), { timePeriod: p });
  return toPoints(timesOf(candles), begIdx, values);
}

// ── Relative Strength Index ──────────────────────────────────
/**
 * Wilder's RSI. A flat stretch has no gains and no losses, which TA-Lib
 * reports as neutral (50), not overbought. A period of 1 has no average to
 * smooth and returns nothing.
 */
export function rsi(candles: CandleData[], period = 14): IndicatorPoint[] {
  const p = validPeriod(period, 2);
  if (p === null || candles.length === 0) return [];
  const { begIdx, values } = talibRsi(closesOf(candles), { timePeriod: p });
  return toPoints(timesOf(candles), begIdx, values);
}

// ── MACD ─────────────────────────────────────────────────────
export interface MACDResult {
  macd: IndicatorPoint[];
  signal: IndicatorPoint[];
  histogram: IndicatorPoint[];
}

export function macd(
  candles: CandleData[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MACDResult {
  const fast = validPeriod(fastPeriod);
  const slow = validPeriod(slowPeriod);
  const signalLen = validPeriod(signalPeriod);
  if (fast === null || slow === null || signalLen === null) {
    return { macd: [], signal: [], histogram: [] };
  }
  if (candles.length === 0) return { macd: [], signal: [], histogram: [] };

  // Three EMAs rather than TA-Lib's MACD function: each EMA seeds on its own
  // first full window, so the MACD line starts at the later EMA's first value.
  // TA-Lib's MACD starts both EMAs on the same bar instead, which moves the
  // early values.
  const closes = closesOf(candles);
  const fastEma = talibEma(closes, { timePeriod: fast });
  const slowEma = talibEma(closes, { timePeriod: slow });
  // An empty result reports begIdx 0, so it must not take part in the alignment.
  const ready = fastEma.values.length > 0 && slowEma.values.length > 0;
  const lineBeg = Math.max(fastEma.begIdx, slowEma.begIdx);
  const lineValues = new Float64Array(ready ? candles.length - lineBeg : 0);
  for (let k = 0; k < lineValues.length; k++) {
    const bar = lineBeg + k;
    lineValues[k] = fastEma.values[bar - fastEma.begIdx]! - slowEma.values[bar - slowEma.begIdx]!;
  }

  const times = timesOf(candles);
  const macdLine = toPoints(times, lineBeg, lineValues);
  if (lineValues.length === 0) return { macd: macdLine, signal: [], histogram: [] };

  const signalEma = talibEma(lineValues, { timePeriod: signalLen });
  const signalBeg = lineBeg + signalEma.begIdx;
  const signalLine = toPoints(times, signalBeg, signalEma.values);
  const histValues = signalEma.values.map((s, k) => lineValues[signalEma.begIdx + k]! - s);
  return { macd: macdLine, signal: signalLine, histogram: toPoints(times, signalBeg, histValues) };
}

// ── Bollinger Bands ──────────────────────────────────────────
export interface BollingerResult {
  upper: IndicatorPoint[];
  middle: IndicatorPoint[];
  lower: IndicatorPoint[];
}

export function bollingerBands(
  candles: CandleData[],
  period = 20,
  stdDevMultiplier = 2,
): BollingerResult {
  // A period of 1 has no spread to measure and returns nothing.
  const p = validPeriod(period, 2, MAX_MA_TYPE_PERIOD);
  if (
    p === null ||
    !(Math.abs(stdDevMultiplier) <= MAX_MULTIPLIER) ||
    candles.length === 0
  ) {
    return { upper: [], middle: [], lower: [] };
  }

  const { begIdx, outUpperBand, outMiddleBand, outLowerBand } = talibBbands(closesOf(candles), {
    timePeriod: p,
    nbDevUp: stdDevMultiplier,
    nbDevDn: stdDevMultiplier,
    maType: MAType.SMA,
  });
  const times = timesOf(candles);
  return {
    upper: toPoints(times, begIdx, outUpperBand),
    middle: toPoints(times, begIdx, outMiddleBand),
    lower: toPoints(times, begIdx, outLowerBand),
  };
}

// ── Average True Range ───────────────────────────────────────
/** Wilder's ATR, seeded with the mean true range of candles 1..period. */
export function atr(candles: CandleData[], period = 14): IndicatorPoint[] {
  const p = validPeriod(period);
  if (p === null || candles.length === 0) return [];
  const { begIdx, values } = talibAtr(
    { high: candles.map((c) => c.high), low: candles.map((c) => c.low), close: closesOf(candles) },
    { timePeriod: p },
  );
  return toPoints(timesOf(candles), begIdx, values);
}

// ── Stochastic Oscillator ────────────────────────────────────
export interface StochasticResult {
  k: IndicatorPoint[];
  d: IndicatorPoint[];
}

/**
 * Fast stochastic: raw %K and its SMA as %D. Kept here rather than TA-Lib's
 * STOCHF because a window with no range reads 50 (neutral) here; STOCHF
 * reports 0 there and agrees everywhere else.
 */
export function stochastic(candles: CandleData[], kPeriod = 14, dPeriod = 3): StochasticResult {
  const kLine: IndicatorPoint[] = [];
  const kLen = validPeriod(kPeriod, 1, Infinity);
  const dLen = validPeriod(dPeriod, 1, Infinity);
  if (kLen === null || dLen === null || candles.length < kLen) return { k: [], d: [] };
  kPeriod = kLen;
  dPeriod = dLen;

  for (let i = kPeriod - 1; i < candles.length; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j]!.high > highest) highest = candles[j]!.high;
      if (candles[j]!.low < lowest) lowest = candles[j]!.low;
    }
    const range = highest - lowest;
    const kVal = range === 0 ? 50 : ((candles[i]!.close - lowest) / range) * 100;
    kLine.push({ time: candles[i]!.time, value: kVal });
  }

  // %D = SMA of %K
  const dLine: IndicatorPoint[] = [];
  if (kLine.length >= dPeriod) {
    let sum = 0;
    for (let i = 0; i < dPeriod; i++) sum += kLine[i]!.value;
    dLine.push({ time: kLine[dPeriod - 1]!.time, value: sum / dPeriod });
    for (let i = dPeriod; i < kLine.length; i++) {
      sum += kLine[i]!.value - kLine[i - dPeriod]!.value;
      dLine.push({ time: kLine[i]!.time, value: sum / dPeriod });
    }
  }

  return { k: kLine, d: dLine };
}

// ── Volume Weighted Average Price ────────────────────────────
/** Anchored at the first candle passed in: the sums are never reset. */
export function vwap(candles: CandleData[]): IndicatorPoint[] {
  if (candles.length === 0) return [];
  const prices = {
    high: candles.map((c) => c.high),
    low: candles.map((c) => c.low),
    close: closesOf(candles),
    volume: candles.map((c) => (Number.isFinite(c.volume) && (c.volume ?? 0) > 0 ? c.volume! : 0)),
  };
  const times = timesOf(candles);

  // Before any volume has traded there is nothing to weight, so those candles
  // show their typical price rather than TA-Lib's placeholder of 0.
  const firstTraded = prices.volume.findIndex(
    (v, i) =>
      v > 0 &&
      Number.isFinite(prices.high[i]) &&
      Number.isFinite(prices.low[i]) &&
      Number.isFinite(prices.close[i]),
  );
  const untradedEnd = firstTraded === -1 ? candles.length : firstTraded;
  const head =
    untradedEnd > 0
      ? toPoints(times, 0, talibTypprice(prices, { endIdx: untradedEnd - 1 }).values)
      : [];
  if (untradedEnd === candles.length) return head;

  const { begIdx, values } = talibVwap(prices, { startIdx: untradedEnd });
  return head.concat(toPoints(times, begIdx, values));
}

// ── Indicator Registry (for UI) ──────────────────────────────
export type IndicatorType = "SMA" | "EMA" | "RSI" | "MACD" | "BOLL" | "ATR" | "STOCH" | "VWAP";

export type IndicatorPane = "overlay" | "below";

export interface IndicatorConfig {
  type: IndicatorType;
  label: string;
  pane: IndicatorPane;
  defaultParams: Record<string, number>;
  color: string;
}

export const INDICATOR_REGISTRY: IndicatorConfig[] = [
  {
    type: "SMA",
    label: "Simple Moving Average",
    pane: "overlay",
    defaultParams: { period: 20 },
    color: "#f0b90b",
  },
  {
    type: "EMA",
    label: "Exponential Moving Average",
    pane: "overlay",
    defaultParams: { period: 20 },
    color: "#e377c2",
  },
  {
    type: "RSI",
    label: "Relative Strength Index",
    pane: "below",
    defaultParams: { period: 14 },
    color: "#8884d8",
  },
  {
    type: "MACD",
    label: "MACD",
    pane: "below",
    defaultParams: { fast: 12, slow: 26, signal: 9 },
    color: "#2196f3",
  },
  {
    type: "BOLL",
    label: "Bollinger Bands",
    pane: "overlay",
    defaultParams: { period: 20, stdDev: 2 },
    color: "#26a69a",
  },
  {
    type: "ATR",
    label: "Average True Range",
    pane: "below",
    defaultParams: { period: 14 },
    color: "#ff7043",
  },
  {
    type: "STOCH",
    label: "Stochastic Oscillator",
    pane: "below",
    defaultParams: { kPeriod: 14, dPeriod: 3 },
    color: "#ab47bc",
  },
  {
    type: "VWAP",
    label: "Volume Weighted Avg Price",
    pane: "overlay",
    defaultParams: {},
    color: "#42a5f5",
  },
];
