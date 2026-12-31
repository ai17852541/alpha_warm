import type { Candle, RealTrade } from '../types/terminal';

export interface ClusterCell {
  price: number;
  bid: number;
  ask: number;
  total: number;
  delta: number;
  isPoc: boolean;
  buyImbalance: boolean;
  sellImbalance: boolean;
}

export type BarClassification =
  | 'PUSH_UP'
  | 'PUSH_DOWN'
  | 'BREAK_UP'
  | 'BREAK_DOWN'
  | 'STOP'
  | 'NEUTRAL';

export interface FootprintBar {
  index: number;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  bodyVolume: number; // DeltaRiver Shadow vs Body separation
  wickVolume: number;
  delta: number;
  pocPrice: number;
  pocVol: number;
  barType: BarClassification;
  cells: ClusterCell[];
  hasBigTrade: boolean;
  bigTradeSide: 'BUY' | 'SELL' | null;
  bigTradeVol: number;
  hasRealPrints: boolean;
}

export interface ProfileBin {
  price: number;
  total: number;
  buy: number;
  sell: number;
  delta: number;
  inValueArea: boolean;
  isPoc: boolean;
}

export interface VolumeProfile {
  bins: ProfileBin[];
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  maxBinTotal: number;
  totalVolume: number;
}

export interface ZonerLevel {
  label: string;
  price: number;
  kind: 'resistance' | 'pivot' | 'support';
}

export interface FvgZone {
  id: string;
  startIndex: number;
  endIndex: number;
  topPrice: number;
  bottomPrice: number;
  side: 'BULL' | 'BEAR';
  mitigated: boolean;
  sizePct: number;
  time: string;
}

export type GoshaPattern = 'DONTWANTER' | 'ABSORPTION' | 'HAMMER' | 'SHOOTING_STAR';

export interface GoshaSignal {
  id: string;
  candleIndex: number;
  time: string;
  pattern: GoshaPattern;
  side: 'BUY' | 'SELL';
  levelPrice: number; // auto-plotted horizontal Gosha signal level
  entryPrice: number;
  volumeMult: number;
  initiativeRatio: number; // initiative vs opposite volume ratio
  confluenceScore: number; // 0-100 including divergence confirmation
  divergences: string[]; // confirmed oscillators (CVD, RSI, MACD, CCI, Stoch)
  detail: string;
}

export interface DivergenceReading {
  oscillator: 'CVD' | 'RSI' | 'MACD' | 'CCI' | 'STOCH';
  state: 'BULL' | 'BEAR' | 'NONE';
  value: string;
  detail: string;
}

export interface IndicatorSeriesPoint {
  time: string;
  price: number;
  delta: number;
  cvd: number;
  rsi: number;
  macd: number;
  macdSignal: number;
  macdHist: number;
  cci: number;
  stochK: number;
  stochD: number;
}

export interface OrderFlowSignal {
  id: string;
  time: string;
  kind: 'GOSHA' | 'FVG' | 'CVD_DIV' | 'RSI_DIV' | 'MACD_DIV' | 'CCI_DIV' | 'STOCH_DIV' | 'PUSH' | 'BREAK' | 'STOP';
  side: 'BULL' | 'BEAR' | 'NEUTRAL';
  title: string;
  detail: string;
  price: number;
}

export function buildFootprintBars(
  candles: Candle[],
  realTrades: RealTrade[] = [],
  rowCount = 6
): FootprintBar[] {
  if (candles.length === 0) return [];

  const avgVol = candles.reduce((s, c) => s + c.volume, 0) / Math.max(candles.length, 1);
  const stepMs =
    candles.length >= 2
      ? Math.max(60_000, candles[candles.length - 1].timestamp - candles[candles.length - 2].timestamp)
      : 60_000;

  return candles.map((c, idx) => {
    const range = Math.max(c.high - c.low, c.close * 0.0005 || 1e-8);
    const step = range / rowCount;
    const bodySpan = Math.abs(c.close - c.open);
    const bodyRatio = Math.max(0.08, Math.min(0.95, bodySpan / range));
    const bodyVolume = c.volume * bodyRatio;
    const wickVolume = c.volume - bodyVolume;

    const windowTrades = realTrades.filter(
      (t) => t.timestamp >= c.timestamp && t.timestamp < c.timestamp + stepMs && t.price > 0
    );

    const cells: ClusterCell[] = Array.from({ length: rowCount }, (_, r) => ({
      price: c.low + (r + 0.5) * step,
      bid: 0,
      ask: 0,
      total: 0,
      delta: 0,
      isPoc: false,
      buyImbalance: false,
      sellImbalance: false,
    }));

    const hasRealPrints = windowTrades.length > 0;

    if (hasRealPrints) {
      for (const tr of windowTrades) {
        const binIdx = Math.max(0, Math.min(rowCount - 1, Math.floor((tr.price - c.low) / step)));
        if (tr.side === 'BUY') cells[binIdx].ask += tr.sizeUsd;
        else cells[binIdx].bid += tr.sizeUsd;
      }
      for (const cell of cells) {
        cell.total = cell.ask + cell.bid;
        cell.delta = cell.ask - cell.bid;
      }
    } else {
      const closeNorm = Math.max(0, Math.min(1, (c.close - c.low) / range));
      const openNorm = Math.max(0, Math.min(1, (c.open - c.low) / range));
      const buyShare = Math.max(0.08, Math.min(0.92, 0.5 + ((c.close - c.open) / range) * 0.42));
      const bodyLo = Math.min(openNorm, closeNorm);
      const bodyHi = Math.max(openNorm, closeNorm);

      const weights = Array.from({ length: rowCount }, (_, r) => {
        const pos = (r + 0.5) / rowCount;
        return pos >= bodyLo && pos <= bodyHi ? 1.8 : 0.7;
      });
      const wSum = weights.reduce((a, b) => a + b, 0) || 1;

      cells.forEach((cell, r) => {
        const total = (weights[r] / wSum) * c.volume;
        cell.ask = total * buyShare;
        cell.bid = total * (1 - buyShare);
        cell.total = total;
        cell.delta = cell.ask - cell.bid;
      });
    }

    let pocIdx = 0;
    for (let r = 1; r < cells.length; r++) {
      if (cells[r].total > cells[pocIdx].total) pocIdx = r;
    }
    cells[pocIdx].isPoc = true;

    for (let r = 0; r < cells.length; r++) {
      const cell = cells[r];
      const diagBelow = cells[r - 1];
      const diagAbove = cells[r + 1];
      if (diagBelow && diagBelow.bid > 0 && cell.ask >= diagBelow.bid * 2.5 && cell.ask > avgVol * 0.05) {
        cell.buyImbalance = true;
      }
      if (diagAbove && diagAbove.ask > 0 && cell.bid >= diagAbove.ask * 2.5 && cell.bid > avgVol * 0.05) {
        cell.sellImbalance = true;
      }
    }

    const totalDelta = cells.reduce((s, cell) => s + cell.delta, 0);
    const isBull = c.close >= c.open;
    const pocRelPos = (cells[pocIdx].price - c.low) / range;

    const prevHigh =
      idx > 0 ? Math.max(...candles.slice(Math.max(0, idx - 5), idx).map((p) => p.high)) : c.high;
    const prevLow =
      idx > 0 ? Math.min(...candles.slice(Math.max(0, idx - 5), idx).map((p) => p.low)) : c.low;

    let barType: BarClassification = 'NEUTRAL';
    if (c.volume > avgVol * 1.25 && bodyRatio < 0.34) {
      barType = 'STOP';
    } else if (isBull && c.close > prevHigh && totalDelta > 0) {
      barType = 'BREAK_UP';
    } else if (!isBull && c.close < prevLow && totalDelta < 0) {
      barType = 'BREAK_DOWN';
    } else if (isBull && pocRelPos <= 0.55 && totalDelta > 0 && bodyRatio >= 0.42) {
      barType = 'PUSH_UP';
    } else if (!isBull && pocRelPos >= 0.45 && totalDelta < 0 && bodyRatio >= 0.42) {
      barType = 'PUSH_DOWN';
    }

    const hasBigTrade = c.volume > avgVol * 1.45;

    return {
      index: idx,
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      bodyVolume,
      wickVolume,
      delta: totalDelta,
      pocPrice: cells[pocIdx].price,
      pocVol: cells[pocIdx].total,
      barType,
      cells,
      hasBigTrade,
      bigTradeSide: hasBigTrade ? (totalDelta >= 0 ? 'BUY' : 'SELL') : null,
      bigTradeVol: hasBigTrade ? c.volume : 0,
      hasRealPrints,
    };
  });
}

export function computeVolumeProfile(bars: FootprintBar[], binCount = 16): VolumeProfile {
  if (bars.length === 0) {
    return { bins: [], pocPrice: 0, vahPrice: 0, valPrice: 0, maxBinTotal: 1, totalVolume: 0 };
  }

  const minLow = Math.min(...bars.map((b) => b.low));
  const maxHigh = Math.max(...bars.map((b) => b.high));
  const range = Math.max(maxHigh - minLow, maxHigh * 0.005 || 1e-8);
  const step = range / binCount;

  const bins: ProfileBin[] = Array.from({ length: binCount }, (_, i) => ({
    price: minLow + (i + 0.5) * step,
    total: 0,
    buy: 0,
    sell: 0,
    delta: 0,
    inValueArea: false,
    isPoc: false,
  }));

  for (const bar of bars) {
    for (const cell of bar.cells) {
      const idx = Math.max(0, Math.min(binCount - 1, Math.floor((cell.price - minLow) / step)));
      bins[idx].total += cell.total;
      bins[idx].buy += cell.ask;
      bins[idx].sell += cell.bid;
      bins[idx].delta += cell.delta;
    }
  }

  let pocIdx = 0;
  let totalVolume = 0;
  for (let i = 0; i < bins.length; i++) {
    totalVolume += bins[i].total;
    if (bins[i].total > bins[pocIdx].total) pocIdx = i;
  }
  bins[pocIdx].isPoc = true;

  let vaVol = bins[pocIdx].total;
  let lo = pocIdx;
  let hi = pocIdx;
  bins[pocIdx].inValueArea = true;

  while (vaVol < totalVolume * 0.7 && (lo > 0 || hi < bins.length - 1)) {
    const nextLoVol = lo > 0 ? bins[lo - 1].total : -1;
    const nextHiVol = hi < bins.length - 1 ? bins[hi + 1].total : -1;
    if (nextHiVol >= nextLoVol && hi < bins.length - 1) {
      hi++;
      vaVol += bins[hi].total;
      bins[hi].inValueArea = true;
    } else if (lo > 0) {
      lo--;
      vaVol += bins[lo].total;
      bins[lo].inValueArea = true;
    } else {
      break;
    }
  }

  return {
    bins,
    pocPrice: bins[pocIdx].price,
    vahPrice: bins[hi].price,
    valPrice: bins[lo].price,
    maxBinTotal: Math.max(...bins.map((b) => b.total), 1),
    totalVolume,
  };
}

export function computeZonerLevels(candles: Candle[]): ZonerLevel[] {
  if (candles.length === 0) return [];
  const lo = Math.min(...candles.map((c) => c.low));
  const hi = Math.max(...candles.map((c) => c.high));
  const span = Math.max(hi - lo, hi * 0.005 || 1e-8);

  return [
    { label: '8/8 R2', price: lo + span * 0.92, kind: 'resistance' },
    { label: '6/8 R1', price: lo + span * 0.75, kind: 'resistance' },
    { label: '4/8 PIVOT', price: lo + span * 0.5, kind: 'pivot' },
    { label: '2/8 S1', price: lo + span * 0.25, kind: 'support' },
    { label: '0/8 S2', price: lo + span * 0.08, kind: 'support' },
  ];
}

/**
 * DeltaRiver Impulse Level / Fair Value Gap (FVG) detector.
 * Identifies 3-candle institutional imbalance gaps and tracks whether price mitigated them.
 */
export function detectFvgZones(candles: Candle[]): FvgZone[] {
  if (candles.length < 4) return [];
  const zones: FvgZone[] = [];

  for (let i = 2; i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c2 = candles[i];

    // Bullish FVG: c2.low > c0.high
    if (c2.low > c0.high) {
      const gapPct = ((c2.low - c0.high) / c0.high) * 100;
      if (gapPct >= 0.04) {
        const later = candles.slice(i + 1);
        const mitigated = later.some((l) => l.low <= c0.high);
        zones.push({
          id: `fvg-b-${i}-${c2.timestamp}`,
          startIndex: i - 1,
          endIndex: candles.length - 1,
          topPrice: c2.low,
          bottomPrice: c0.high,
          side: 'BULL',
          mitigated,
          sizePct: Number(gapPct.toFixed(2)),
          time: c2.time,
        });
      }
    }

    // Bearish FVG: c2.high < c0.low
    if (c2.high < c0.low) {
      const gapPct = ((c0.low - c2.high) / c0.low) * 100;
      if (gapPct >= 0.04) {
        const later = candles.slice(i + 1);
        const mitigated = later.some((l) => l.high >= c0.low);
        zones.push({
          id: `fvg-s-${i}-${c2.timestamp}`,
          startIndex: i - 1,
          endIndex: candles.length - 1,
          topPrice: c0.low,
          bottomPrice: c2.high,
          side: 'BEAR',
          mitigated,
          sizePct: Number(gapPct.toFixed(2)),
          time: c2.time,
        });
      }
    }
  }

  return zones.slice(-8);
}

function calcEmaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  values.forEach((v, i) => {
    out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k));
  });
  return out;
}

export function computeIndicators(
  candles: Candle[],
  footprintBars: FootprintBar[],
  cvdMode: 'session' | 'rolling12' = 'session'
): IndicatorSeriesPoint[] {
  if (candles.length === 0) return [];
  const closes = candles.map((c) => c.close);
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = closes.map((_, i) => ema12[i] - ema26[i]);
  const signalLine = calcEmaSeries(macdLine, 9);

  let runningCvd = 0;
  let avgGain = 0;
  let avgLoss = 0;
  const rawK: number[] = [];

  return candles.map((c, i) => {
    const delta = footprintBars[i]?.delta ?? 0;
    if (cvdMode === 'rolling12') {
      const start = Math.max(0, i - 11);
      runningCvd = footprintBars.slice(start, i + 1).reduce((s, b) => s + b.delta, 0);
    } else {
      runningCvd += delta;
    }

    if (i > 0) {
      const diff = c.close - candles[i - 1].close;
      const gain = Math.max(0, diff);
      const loss = Math.max(0, -diff);
      if (i <= 14) {
        avgGain = (avgGain * (i - 1) + gain) / i;
        avgLoss = (avgLoss * (i - 1) + loss) / i;
      } else {
        avgGain = (avgGain * 13 + gain) / 14;
        avgLoss = (avgLoss * 13 + loss) / 14;
      }
    }
    const rs = avgLoss === 0 ? 10 : avgGain / avgLoss;
    const rsi = i === 0 ? 50 : Math.max(1, Math.min(99, 100 - 100 / (1 + rs)));

    const tpSlice = candles.slice(Math.max(0, i - 19), i + 1);
    const tps = tpSlice.map((p) => (p.high + p.low + p.close) / 3);
    const tpMean = tps.reduce((s, v) => s + v, 0) / Math.max(tps.length, 1);
    const meanDev =
      tps.reduce((s, v) => s + Math.abs(v - tpMean), 0) / Math.max(tps.length, 1) ||
      c.close * 0.002 ||
      1e-8;
    const curTp = (c.high + c.low + c.close) / 3;
    const cci = Math.max(-220, Math.min(220, (curTp - tpMean) / (0.015 * meanDev)));

    const stSlice = candles.slice(Math.max(0, i - 13), i + 1);
    const lowestLow = Math.min(...stSlice.map((p) => p.low));
    const highestHigh = Math.max(...stSlice.map((p) => p.high));
    const kVal = highestHigh === lowestLow ? 50 : ((c.close - lowestLow) / (highestHigh - lowestLow)) * 100;
    rawK.push(kVal);
    const dSlice = rawK.slice(Math.max(0, i - 2), i + 1);
    const stochD = dSlice.reduce((s, v) => s + v, 0) / dSlice.length;

    const macd = macdLine[i];
    const macdSignal = signalLine[i];
    const denom = c.close || 1;

    return {
      time: c.time,
      price: c.close,
      delta: Number(delta.toFixed(0)),
      cvd: Number(runningCvd.toFixed(0)),
      rsi: Number(rsi.toFixed(1)),
      macd: Number(((macd / denom) * 1000).toFixed(2)),
      macdSignal: Number(((macdSignal / denom) * 1000).toFixed(2)),
      macdHist: Number((((macd - macdSignal) / denom) * 1000).toFixed(2)),
      cci: Number(cci.toFixed(1)),
      stochK: Number(kVal.toFixed(1)),
      stochD: Number(stochD.toFixed(1)),
    };
  });
}

/**
 * DeltaRiver v0.9.3.9 All-Oscillator Divergence Matrix:
 * Checks CVD, RSI, MACD, CCI, and Stochastic for price-vs-oscillator divergence.
 */
export function computeDivergenceMatrix(
  indicators: IndicatorSeriesPoint[],
  lookback = 14
): DivergenceReading[] {
  const last = indicators[indicators.length - 1];
  if (!last || indicators.length < lookback) {
    return [
      { oscillator: 'CVD', state: 'NONE', value: last ? `${last.cvd}` : '—', detail: 'Need more bars' },
      { oscillator: 'RSI', state: 'NONE', value: last ? `${last.rsi.toFixed(1)}` : '—', detail: 'Need more bars' },
      { oscillator: 'MACD', state: 'NONE', value: last ? `${last.macd.toFixed(2)}` : '—', detail: 'Need more bars' },
      { oscillator: 'CCI', state: 'NONE', value: last ? `${last.cci.toFixed(0)}` : '—', detail: 'Need more bars' },
      { oscillator: 'STOCH', state: 'NONE', value: last ? `${last.stochK.toFixed(0)}` : '—', detail: 'Need more bars' },
    ];
  }

  const window = indicators.slice(-lookback);
  const split = Math.max(3, Math.floor(window.length / 2));
  const early = window.slice(0, split);
  const late = window.slice(split);

  // Compare swing lows (for BULL div) and swing highs (for BEAR div) between early and late halves
  const earlyLow = early.reduce((a, b) => (b.price < a.price ? b : a), early[0]);
  const lateLow = late.reduce((a, b) => (b.price < a.price ? b : a), late[0]);
  const earlyHigh = early.reduce((a, b) => (b.price > a.price ? b : a), early[0]);
  const lateHigh = late.reduce((a, b) => (b.price > a.price ? b : a), late[0]);

  const bullPriceDropPct = earlyLow.price > 0 ? ((lateLow.price - earlyLow.price) / earlyLow.price) * 100 : 0;
  const bearPriceRisePct = earlyHigh.price > 0 ? ((lateHigh.price - earlyHigh.price) / earlyHigh.price) * 100 : 0;
  const priceDown = bullPriceDropPct <= -0.18;
  const priceUp = bearPriceRisePct >= 0.18;

  const cvdMinDiff = Math.max(
    1,
    (window.reduce((s, p) => s + Math.abs(p.delta), 0) / Math.max(window.length, 1)) * 0.3
  );

  const evalDiv = (
    oscillator: DivergenceReading['oscillator'],
    getVal: (p: IndicatorSeriesPoint) => number,
    minDiff: number,
    formatted: string
  ): DivergenceReading => {
    if (priceUp && getVal(lateHigh) < getVal(earlyHigh) - minDiff) {
      return { oscillator, state: 'BEAR', value: formatted, detail: 'Higher price high, lower oscillator' };
    }
    if (priceDown && getVal(lateLow) > getVal(earlyLow) + minDiff) {
      return { oscillator, state: 'BULL', value: formatted, detail: 'Lower price low, higher oscillator' };
    }
    return { oscillator, state: 'NONE', value: formatted, detail: 'Aligned with price' };
  };

  return [
    evalDiv('CVD', (p) => p.cvd, cvdMinDiff, `${last.cvd >= 0 ? '+' : ''}${Math.round(last.cvd)}`),
    evalDiv('RSI', (p) => p.rsi, 3.5, last.rsi.toFixed(1)),
    evalDiv('MACD', (p) => p.macd, 0.15, last.macd.toFixed(2)),
    evalDiv('CCI', (p) => p.cci, 18, last.cci.toFixed(0)),
    evalDiv('STOCH', (p) => p.stochK, 7, last.stochK.toFixed(0)),
  ];
}

/**
 * DeltaRiver "Gosha" Analyzer Engine (Dontwanter, Absorption, Hammer, Shooting Star).
 * Uses:
 * - Rolling trend lookback (`depth` bars, configurable 3-12)
 * - Volume expansion filter (`minVolMult`)
 * - Initiative vs Opposite volume confirmation
 * - Divergence confirmation across CVD, RSI, MACD, CCI, Stochastic
 */
export function runGoshaAnalyzer(
  bars: FootprintBar[],
  indicators: IndicatorSeriesPoint[],
  depth = 5,
  minVolMult = 1.05
): GoshaSignal[] {
  if (bars.length < depth + 3) return [];
  const signals: GoshaSignal[] = [];
  const avgVol = bars.reduce((s, b) => s + b.volume, 0) / Math.max(bars.length, 1);
  const closes = bars.map((b) => b.close);
  const ema20 = calcEmaSeries(closes, 20);
  const ema50 = calcEmaSeries(closes, 50);

  const divMatrix = computeDivergenceMatrix(indicators, Math.max(8, depth * 2));

  for (let i = depth; i < bars.length; i++) {
    const cur = bars[i];
    const prev = bars[i - 1];
    const ind = indicators[i];
    const window = bars.slice(i - depth, i);

    const priorCloseStart = window[0].open;
    const priorCloseEnd = prev.close;
    const priorMovePct = priorCloseStart > 0 ? ((priorCloseEnd - priorCloseStart) / priorCloseStart) * 100 : 0;
    const trendUp = priorMovePct > 0.12;
    const trendDown = priorMovePct < -0.12;

    const avgWinVol = window.reduce((s, b) => s + b.volume, 0) / window.length || 1;
    const volMult = cur.volume / avgWinVol;
    if (volMult < minVolMult || cur.volume < avgVol * Math.max(0.95, minVolMult * 0.85)) continue;

    // Initiative vs Opposite volume ratio
    const bullVol = window.filter((b) => b.close >= b.open).reduce((s, b) => s + b.volume, 0) || 1;
    const bearVol = window.filter((b) => b.close < b.open).reduce((s, b) => s + b.volume, 0) || 1;
    const range = Math.max(cur.high - cur.low, cur.close * 0.0004 || 1e-8);
    const body = Math.abs(cur.close - cur.open);
    const upperWick = cur.high - Math.max(cur.open, cur.close);
    const lowerWick = Math.min(cur.open, cur.close) - cur.low;
    const curBull = cur.close >= cur.open;

    const prevBodyLo = Math.min(prev.open, prev.close);
    const prevBodyHi = Math.max(prev.open, prev.close);
    const curBodyLo = Math.min(cur.open, cur.close);
    const curBodyHi = Math.max(cur.open, cur.close);

    let pattern: GoshaPattern | null = null;
    let side: 'BUY' | 'SELL' | null = null;
    let levelPrice = cur.pocPrice;
    let detail = '';

    // 1. Dontwanter Pattern: forceful counter-trend pushing bar opposite to rolling trend with clear delta dominance
    if (trendUp && !curBull && body / range >= 0.54 && cur.delta < 0 && volMult >= Math.max(1.2, minVolMult)) {
      pattern = 'DONTWANTER';
      side = 'SELL';
      levelPrice = cur.high;
      detail = `Counter-trend bearish push (${volMult.toFixed(2)}x vol) opposing ${depth}-bar uptrend`;
    } else if (trendDown && curBull && body / range >= 0.54 && cur.delta > 0 && volMult >= Math.max(1.2, minVolMult)) {
      pattern = 'DONTWANTER';
      side = 'BUY';
      levelPrice = cur.low;
      detail = `Counter-trend bullish push (${volMult.toFixed(2)}x vol) opposing ${depth}-bar downtrend`;
    }
    // 2. Absorption Pattern: full engulfing with higher volume than the absorbed bar + matching delta
    else if (
      curBull &&
      prev.close < prev.open &&
      curBodyHi >= prevBodyHi &&
      curBodyLo <= prevBodyLo * 1.001 &&
      cur.volume >= prev.volume * 1.08 &&
      cur.delta > 0
    ) {
      pattern = 'ABSORPTION';
      side = 'BUY';
      levelPrice = cur.pocPrice;
      detail = `Bullish engulfing absorption at POC (${volMult.toFixed(2)}x avg vol)`;
    } else if (
      !curBull &&
      prev.close > prev.open &&
      curBodyLo <= prevBodyLo &&
      curBodyHi >= prevBodyHi * 0.999 &&
      cur.volume >= prev.volume * 1.08 &&
      cur.delta < 0
    ) {
      pattern = 'ABSORPTION';
      side = 'SELL';
      levelPrice = cur.pocPrice;
      detail = `Bearish engulfing absorption at POC (${volMult.toFixed(2)}x avg vol)`;
    }
    // 3. Hammer / Shooting Star price-action absorption with wick + volume confirmation
    else if (trendDown && curBull && lowerWick >= body * 2.0 && upperWick <= body * 0.7 && volMult >= Math.max(1.15, minVolMult)) {
      pattern = 'HAMMER';
      side = 'BUY';
      levelPrice = cur.low;
      detail = `Rejection hammer (${volMult.toFixed(2)}x vol) absorbing sell pressure`;
    } else if (trendUp && !curBull && upperWick >= body * 2.0 && lowerWick <= body * 0.7 && volMult >= Math.max(1.15, minVolMult)) {
      pattern = 'SHOOTING_STAR';
      side = 'SELL';
      levelPrice = cur.high;
      detail = `Shooting star (${volMult.toFixed(2)}x vol) absorbing buy pressure`;
    }

    if (!pattern || !side) continue;

    const initiativeRatio = side === 'BUY' ? cur.volume / (bearVol / depth) : cur.volume / (bullVol / depth);
    const matchingDivs = divMatrix
      .filter((d) => (side === 'BUY' ? d.state === 'BULL' : d.state === 'BEAR'))
      .map((d) => d.oscillator);

    // Trend, RSI exhaustion, and MACD histogram confirmation adjustments
    const e20 = ema20[i] ?? cur.close;
    const e50 = ema50[i] ?? cur.close;
    const trendAligned = side === 'BUY' ? cur.close >= e20 && e20 >= e50 * 0.999 : cur.close <= e20 && e20 <= e50 * 1.001;
    const rsiVal = ind?.rsi ?? 50;
    const rsiExtremeAgainst = side === 'BUY' ? rsiVal > 70 : rsiVal < 30;
    const macdAligned = ind ? (side === 'BUY' ? ind.macdHist >= -0.05 : ind.macdHist <= 0.05) : true;
    const recencyPenalty = i >= bars.length - 3 ? 0 : -14;

    const rawScore =
      50 +
      Math.min(18, (volMult - 1) * 14) +
      matchingDivs.length * 8 +
      (cur.hasRealPrints ? 6 : 0) +
      (trendAligned ? 8 : -10) +
      (macdAligned ? 4 : -8) +
      (rsiExtremeAgainst ? -16 : 0) +
      (initiativeRatio >= 1.4 ? 4 : 0) +
      recencyPenalty;

    const confluenceScore = Math.max(25, Math.min(96, Math.round(rawScore)));

    signals.push({
      id: `gosha-${pattern}-${side}-${i}-${cur.time}`,
      candleIndex: i,
      time: cur.time,
      pattern,
      side,
      levelPrice,
      entryPrice: cur.close,
      volumeMult: Number(volMult.toFixed(2)),
      initiativeRatio: Number(initiativeRatio.toFixed(2)),
      confluenceScore,
      divergences: matchingDivs,
      detail,
    });
  }

  return signals.slice(-8).reverse();
}

export function extractOrderFlowSignals(
  bars: FootprintBar[],
  indicators: IndicatorSeriesPoint[],
  goshaSignals: GoshaSignal[] = [],
  fvgZones: FvgZone[] = []
): OrderFlowSignal[] {
  const signals: OrderFlowSignal[] = [];

  for (const g of goshaSignals.slice(0, 3)) {
    signals.push({
      id: g.id,
      time: g.time,
      kind: 'GOSHA',
      side: g.side === 'BUY' ? 'BULL' : 'BEAR',
      title: `GOSHA ${g.pattern.replace('_', ' ')}`,
      detail: `${g.detail}${g.divergences.length ? ` · +${g.divergences.join('/')} div` : ''}`,
      price: g.levelPrice,
    });
  }

  const divMatrix = computeDivergenceMatrix(indicators);
  const lastTime = indicators[indicators.length - 1]?.time ?? '';
  const lastPrice = indicators[indicators.length - 1]?.price ?? 0;
  for (const d of divMatrix) {
    if (d.state === 'NONE') continue;
    const kindMap = {
      CVD: 'CVD_DIV',
      RSI: 'RSI_DIV',
      MACD: 'MACD_DIV',
      CCI: 'CCI_DIV',
      STOCH: 'STOCH_DIV',
    } as const;
    signals.push({
      id: `div-${d.oscillator}-${d.state}`,
      time: lastTime,
      kind: kindMap[d.oscillator],
      side: d.state,
      title: `${d.state === 'BULL' ? 'Bullish' : 'Bearish'} ${d.oscillator} Divergence`,
      detail: `${d.detail} (${d.value})`,
      price: lastPrice,
    });
  }

  for (const z of fvgZones.filter((f) => !f.mitigated).slice(-2).reverse()) {
    signals.push({
      id: z.id,
      time: z.time,
      kind: 'FVG',
      side: z.side,
      title: `${z.side === 'BULL' ? 'Bullish' : 'Bearish'} FVG Impulse Level`,
      detail: `Open ${z.sizePct}% imbalance zone`,
      price: (z.topPrice + z.bottomPrice) / 2,
    });
  }

  for (let i = bars.length - 1; i >= Math.max(0, bars.length - 12); i--) {
    if (signals.length >= 12) break;
    const b = bars[i];
    if (b.barType === 'BREAK_UP' || b.barType === 'BREAK_DOWN') {
      signals.push({
        id: `sig-brk-${i}`,
        time: b.time,
        kind: 'BREAK',
        side: b.barType === 'BREAK_UP' ? 'BULL' : 'BEAR',
        title: b.barType === 'BREAK_UP' ? 'Bullish Break Bar' : 'Bearish Break Bar',
        detail: `Real breakout · Δ ${b.delta >= 0 ? '+' : ''}${Math.round(b.delta)}`,
        price: b.pocPrice,
      });
    } else if (b.barType === 'STOP') {
      signals.push({
        id: `sig-stp-${i}`,
        time: b.time,
        kind: 'STOP',
        side: 'NEUTRAL',
        title: 'Stop Bar Absorption',
        detail: `High volume narrow range · reversal watch`,
        price: b.pocPrice,
      });
    }
  }

  return signals.slice(0, 12);
}

export const DEFAULT_SIGNAL_SL_PCT = 6;
export const DEFAULT_SIGNAL_TP_PCT = 12;

export interface AutoLeverageResult {
  leverage: number;
  label: string;
  riskPctAtSl: number;
}

/**
 * Selects optimal isolated leverage based on signal confluence, realized candle volatility,
 * exchange type (CEX/Perp vs DEX), and strict safety against a given Stop Loss %.
 * Ensures SL hit stays safely inside liquidation buffer (<= 75% margin drawdown at SL).
 */
export function computeAutoLeverage(params: {
  confluenceScore: number;
  slPct?: number;
  volatilityPct?: number;
  isDex?: boolean;
  volumeMult?: number;
  maxLeverage?: number;
}): AutoLeverageResult {
  const slPct = Math.max(0.5, params.slPct ?? DEFAULT_SIGNAL_SL_PCT);
  const score = Math.max(0, Math.min(100, params.confluenceScore));
  const vol = Math.max(0, params.volatilityPct ?? 0.6);
  const volMult = Math.max(0.5, params.volumeMult ?? 1);

  // Max safe leverage so a stop loss never exceeds ~75% isolated margin, bounded by configured MAX_LEVERAGE
  const bufferCap = Math.max(2, Math.floor(75 / slPct));
  const configuredCap =
    params.maxLeverage && Number.isFinite(params.maxLeverage) && params.maxLeverage >= 1
      ? Math.floor(params.maxLeverage)
      : bufferCap;
  const safetyCap = Math.max(1, Math.min(bufferCap, configuredCap));

  let baseLev = 3;
  if (score >= 88) baseLev = 12;
  else if (score >= 80) baseLev = 10;
  else if (score >= 73) baseLev = 8;
  else if (score >= 66) baseLev = 6;
  else if (score >= 58) baseLev = 5;
  else baseLev = 3;

  // Slightly reward strong institutional volume expansion
  if (volMult >= 2.2 && score >= 70) baseLev += 1;

  // Dampen leverage when realized bar volatility is elevated or on thinner DEX pools
  if (vol >= 2.5) baseLev -= 3;
  else if (vol >= 1.5) baseLev -= 2;
  else if (vol >= 0.9) baseLev -= 1;

  if (params.isDex) {
    baseLev = Math.min(baseLev, 4);
  }

  const leverage = Math.max(1, Math.min(safetyCap, Math.round(baseLev)));
  const riskPctAtSl = Math.round(leverage * slPct);
  const mode = params.isDex ? 'Spot/Low-Lev' : 'Isolated';
  return {
    leverage,
    label: `${leverage}x ${mode} (Auto)`,
    riskPctAtSl,
  };
}

export function formatSignalHeadline(params: {
  pairLabel: string;
  side: 'LONG' | 'SHORT';
  leverageLabel: string;
  entryPriceText: string;
  slPct: number;
  tpPct: number;
}): string {
  return `${params.pairLabel} ${params.side} · ${params.leverageLabel} · Entry ${params.entryPriceText} · SL ${params.slPct}% · TP ${params.tpPct}%`;
}

export function estimateVolatilityPct(candles: Candle[], lookback = 14): number {
  if (candles.length === 0) return 0.6;
  const slice = candles.slice(-lookback);
  const ranges = slice.map((c) => (c.close > 0 ? ((c.high - c.low) / c.close) * 100 : 0));
  return ranges.reduce((a, b) => a + b, 0) / Math.max(ranges.length, 1);
}

export function buildDeltaRiverComment(params: {
  category: 'GOSHA' | 'FVG' | 'DIVERGENCE';
  pattern: string;
  side: 'BUY' | 'SELL';
  volumeMult: number;
  initiativeRatio: number;
  divergences: string[];
  fvgSizePct?: number;
  depth?: number;
}): string {
  const dirWord = params.side === 'BUY' ? 'LONG' : 'SHORT';
  const normPat = params.pattern.replace(/_/g, ' ').toUpperCase();
  const divClause =
    params.divergences.length > 0
      ? ` Confirmed by ${params.divergences.join(', ')} ${params.side === 'BUY' ? 'bullish' : 'bearish'} divergence.`
      : '';

  if (params.category === 'GOSHA') {
    if (normPat.includes('DONTWANTER')) {
      return params.side === 'BUY'
        ? `Gosha Dontwanter counter-trend buy bar pushed up on ${params.volumeMult.toFixed(2)}x avg volume (${params.initiativeRatio.toFixed(2)}x initiative) against the prior ${params.depth ?? 5}-bar downtrend — sellers lost control, favoring LONG.${divClause}`
        : `Gosha Dontwanter counter-trend sell bar pushed down on ${params.volumeMult.toFixed(2)}x avg volume (${params.initiativeRatio.toFixed(2)}x initiative) against the prior ${params.depth ?? 5}-bar uptrend — buyers lost control, favoring SHORT.${divClause}`;
    }
    if (normPat.includes('ABSORPTION')) {
      return params.side === 'BUY'
        ? `Bullish engulfing absorption at POC on ${params.volumeMult.toFixed(2)}x avg volume (${params.initiativeRatio.toFixed(2)}x buy initiative) — buyers absorbed active sell flow, signaling a LONG reversal.${divClause}`
        : `Bearish engulfing absorption at POC on ${params.volumeMult.toFixed(2)}x avg volume (${params.initiativeRatio.toFixed(2)}x sell initiative) — sellers absorbed active buy flow, signaling a SHORT reversal.${divClause}`;
    }
    if (normPat.includes('HAMMER')) {
      return `Hammer rejection on ${params.volumeMult.toFixed(2)}x avg volume (${params.initiativeRatio.toFixed(2)}x buy initiative) — aggressive selling was absorbed at the lows with a strong close, favoring LONG.${divClause}`;
    }
    if (normPat.includes('SHOOTING')) {
      return `Shooting Star rejection on ${params.volumeMult.toFixed(2)}x avg volume (${params.initiativeRatio.toFixed(2)}x sell initiative) — aggressive buying was absorbed at the highs with a weak close, favoring SHORT.${divClause}`;
    }
  }

  if (params.category === 'FVG') {
    const gap = params.fvgSizePct ? `${params.fvgSizePct}% ` : '';
    return params.side === 'BUY'
      ? `Open bullish ${gap}Fair Value Gap (impulse imbalance) left unfilled below price — DeltaRiver flags this zone as institutional demand supporting a LONG setup.${divClause}`
      : `Open bearish ${gap}Fair Value Gap (impulse imbalance) left unfilled above price — DeltaRiver flags this zone as institutional supply supporting a SHORT setup.${divClause}`;
  }

  if (params.category === 'DIVERGENCE') {
    return params.side === 'BUY'
      ? `${params.divergences.length} DeltaRiver oscillators (${params.divergences.join(', ')}) formed bullish divergence while price dipped — selling momentum is exhausted, favoring a LONG bounce.`
      : `${params.divergences.length} DeltaRiver oscillators (${params.divergences.join(', ')}) formed bearish divergence while price rose — buying momentum is exhausted, favoring a SHORT pullback.`;
  }

  return `DeltaRiver order-flow confluence (${normPat}) favors ${dirWord} with ${params.volumeMult.toFixed(2)}x volume.${divClause}`;
}

export const TELEGRAM_DIVIDER = '━━━━━━━━━━━━━━━━━━━━';
export const TELEGRAM_COMMENT_MAX_CHARS = 450;

export function escapeTelegramHtml(input: string): string {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function truncateTelegramComment(raw: string, maxChars = TELEGRAM_COMMENT_MAX_CHARS): string {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;
  const slice = cleaned.slice(0, Math.max(20, maxChars - 1));
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > maxChars * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:\s-]+$/, '')}…`;
}

export function formatSignalPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '$0.00';
  if (price >= 1000) {
    return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (price >= 1) return `$${price.toFixed(4)}`;
  if (price >= 0.001) return `$${price.toFixed(6)}`;
  return `$${price.toFixed(8)}`;
}

export function formatPctClean(pct: number): string {
  if (!Number.isFinite(pct)) return '0';
  const rounded = Math.round(pct * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function sanitizeHashtag(raw: string): string {
  return String(raw ?? '').replace(/[^a-zA-Z0-9]/g, '');
}

export interface TelegramSignalHtmlInput {
  pairLabel: string;
  side: 'LONG' | 'SHORT';
  leverageMode: string;
  exchange: string;
  timeframe: string;
  entryPrice: number;
  slPrice?: number;
  tpPrice?: number;
  slPct?: number;
  tpPct?: number;
  deltariverComments: string;
}

export interface TelegramSignalFields {
  emoji: '🟢' | '🔴';
  side: 'LONG' | 'SHORT';
  pairLabel: string;
  leverageMode: string;
  exchange: string;
  timeframe: string;
  entryPrice: number;
  slPrice: number;
  tpPrice: number;
  slPct: number;
  tpPct: number;
  entryText: string;
  slText: string;
  tpText: string;
  rrText: string;
  commentClean: string;
  hashtags: string[];
  html: string;
}

export function buildTelegramSignalFormatted(input: TelegramSignalHtmlInput): TelegramSignalFields {
  const side: 'LONG' | 'SHORT' = input.side === 'SHORT' ? 'SHORT' : 'LONG';
  const isLong = side === 'LONG';
  const emoji: '🟢' | '🔴' = isLong ? '🟢' : '🔴';

  const slPct = Number.isFinite(input.slPct) && (input.slPct ?? 0) > 0 ? Number(input.slPct) : DEFAULT_SIGNAL_SL_PCT;
  const tpPct = Number.isFinite(input.tpPct) && (input.tpPct ?? 0) > 0 ? Number(input.tpPct) : DEFAULT_SIGNAL_TP_PCT;
  const entryPrice = Number.isFinite(input.entryPrice) && input.entryPrice > 0 ? input.entryPrice : 0;

  const computedSl = isLong ? entryPrice * (1 - slPct / 100) : entryPrice * (1 + slPct / 100);
  const computedTp = isLong ? entryPrice * (1 + tpPct / 100) : entryPrice * (1 - tpPct / 100);
  const slPrice = Number.isFinite(input.slPrice) && (input.slPrice ?? 0) > 0 ? Number(input.slPrice) : computedSl;
  const tpPrice = Number.isFinite(input.tpPrice) && (input.tpPrice ?? 0) > 0 ? Number(input.tpPrice) : computedTp;

  const entryText = formatSignalPrice(entryPrice);
  const slText = formatSignalPrice(slPrice);
  const tpText = formatSignalPrice(tpPrice);
  const rrRatio = slPct > 0 ? tpPct / slPct : 2;
  const rrText = `1 : ${rrRatio.toFixed(1)}`;

  const pairLabel = String(input.pairLabel || 'BTC/USDT').trim();
  const leverageMode = String(input.leverageMode || '8x Isolated (Auto)').trim();
  const exchange = String(input.exchange || 'Binance').trim();
  const timeframe = String(input.timeframe || '5m').trim();
  const commentClean = truncateTelegramComment(
    input.deltariverComments || `DeltaRiver order-flow confluence favors ${side}.`,
    TELEGRAM_COMMENT_MAX_CHARS
  );

  const pairTag = sanitizeHashtag(pairLabel) || 'CRYPTO';
  const exchangeTag = sanitizeHashtag(exchange) || 'Exchange';
  const tfTag = sanitizeHashtag(timeframe) || '5m';
  const hashtags = [`#${pairTag}`, `#${side}`, `#${exchangeTag}`, `#${tfTag}`, '#AlphaSwarm'];

  const html = [
    `${emoji} <b>${escapeTelegramHtml(pairLabel)} · ${side}</b>  <code>${escapeTelegramHtml(leverageMode)}</code>`,
    `🏦 <b>Exchange:</b> ${escapeTelegramHtml(exchange)}  |  ⏱ <b>TF:</b> ${escapeTelegramHtml(timeframe)}`,
    TELEGRAM_DIVIDER,
    `🎯 <b>Entry (EP):</b> <code>${escapeTelegramHtml(entryText)}</code>`,
    `🛑 <b>Stop Loss (${formatPctClean(slPct)}%):</b> <code>${escapeTelegramHtml(slText)}</code>`,
    `✅ <b>Take Profit (${formatPctClean(tpPct)}%):</b> <code>${escapeTelegramHtml(tpText)}</code>`,
    `⚖️ <b>R:R:</b> <code>${escapeTelegramHtml(rrText)}</code>`,
    TELEGRAM_DIVIDER,
    `💬 <b>Deltariver Comments:</b>`,
    `<i>${escapeTelegramHtml(commentClean)}</i>`,
    '',
    hashtags.join(' '),
  ].join('\n');

  return {
    emoji,
    side,
    pairLabel,
    leverageMode,
    exchange,
    timeframe,
    entryPrice,
    slPrice,
    tpPrice,
    slPct,
    tpPct,
    entryText,
    slText,
    tpText,
    rrText,
    commentClean,
    hashtags,
    html,
  };
}

export function formatTelegramSignalHtml(input: TelegramSignalHtmlInput): string {
  return buildTelegramSignalFormatted(input).html;
}

export function formatTelegramReplyHtml(params: {
  event: 'EP' | 'TP' | 'SL' | 'MANUAL_CLOSE';
  pairLabel: string;
  priceText: string;
  slPct: number;
  tpPct: number;
  mentionHandle?: string;
}): string {
  const safePair = escapeTelegramHtml(params.pairLabel);
  const safePrice = escapeTelegramHtml(params.priceText);
  const cleanMention = (params.mentionHandle ?? '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9_]/g, '');
  const mentionPart = cleanMention ? ` @${cleanMention}` : '';

  if (params.event === 'EP') {
    return `⚡ <b>EP HIT</b>${mentionPart} — <b>${safePair}</b> @ <code>${safePrice}</code> (Active)`;
  }
  if (params.event === 'TP') {
    return `🎯 <b>TP HIT (+${formatPctClean(params.tpPct)}%)</b>${mentionPart} — <b>${safePair}</b> @ <code>${safePrice}</code>`;
  }
  if (params.event === 'SL') {
    return `🛑 <b>SL HIT (-${formatPctClean(params.slPct)}%)</b>${mentionPart} — <b>${safePair}</b> @ <code>${safePrice}</code>`;
  }
  return `✅ <b>CLOSED</b>${mentionPart} — <b>${safePair}</b> @ <code>${safePrice}</code>`;
}

const NON_CRYPTO_TICKERS = new Set([
  // Forex / fiat currencies & indices
  'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'CNY', 'CNH', 'HKD', 'SGD',
  'KRW', 'TRY', 'MXN', 'ZAR', 'RUB', 'INR', 'BRL', 'SEK', 'NOK', 'DKK', 'PLN',
  'DXY', 'USDX', 'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'USDCAD',
  // Commodities & metals (including gold/silver tokenized tickers)
  'XAU', 'XAG', 'XPT', 'XPD', 'GOLD', 'SILVER', 'OIL', 'WTI', 'BRENT', 'USO',
  'NATGAS', 'COPPER', 'CORN', 'WHEAT', 'PAXG', 'XAUT', 'KAG', 'KAU',
  // Equities, ETFs & tokenized stock symbols
  'AAPL', 'TSLA', 'NVDA', 'MSFT', 'AMZN', 'GOOG', 'GOOGL', 'META', 'NFLX',
  'AMD', 'INTC', 'BABA', 'COIN', 'MSTR', 'HOOD', 'PLTR', 'CRCL', 'GME', 'AMC',
  'SPY', 'QQQ', 'DIA', 'IWM', 'SPX', 'NDX', 'DJI', 'VIX', 'TLT', 'GLD', 'SLV',
  'AAPLX', 'TSLAX', 'NVDAX', 'MSFTX', 'AMZNX', 'GOOGLX', 'METAX', 'SPYX',
  'QQQX', 'MSTRX', 'COINX', 'CRCLX', 'HOODX', 'DFDVX', 'MCDX', 'NKE', 'DIS',
  'JPM', 'BAC', 'WMT', 'KO', 'PEP', 'XOM', 'CVX', 'LLY', 'UNH', 'V', 'MA',
]);

/**
 * Ensures signal scanning and tracking strictly allow crypto assets only
 * (excluding forex, commodities/metals, stocks/ETFs, and non-ASCII spam pools).
 */
export function isCryptoOnlyTicker(ticker: string, quoteTicker = 'USDT', name?: string): boolean {
  const cleanBase = String(ticker ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cleanQuote = String(quoteTicker ?? '').trim().toUpperCase();
  if (!cleanBase || cleanBase.length < 2) return false;
  // Exclude pure numeric pool names (e.g. "2027") and non-ASCII tickers
  if (!/^[A-Z0-9._$-]+$/i.test(String(ticker ?? '').trim())) return false;
  if (/^\d+$/.test(cleanBase)) return false;
  if (NON_CRYPTO_TICKERS.has(cleanBase)) return false;
  // Reject tokenized equity/commodity naming patterns in quote/name
  const combinedQuote = cleanQuote.replace(/\s+\d+(\.\d+)?%?$/, '').trim();
  if (NON_CRYPTO_TICKERS.has(`${cleanBase}${combinedQuote}`)) return false;
  if (name && /\b(tokenized\s+stock|xstock|etf|forex|gold\s+bar|silver\s+oz)\b/i.test(name)) {
    return false;
  }
  return true;
}

export interface StrategyGateInput {
  candles: Candle[];
  bars: FootprintBar[];
  indicators: IndicatorSeriesPoint[];
  divMatrix: DivergenceReading[];
  side: 'BUY' | 'SELL';
  category: 'GOSHA' | 'FVG' | 'DIVERGENCE';
  entryPrice: number;
  change24h?: number;
  isDex?: boolean;
  liquidityUsd?: number | null;
  volume24hUsd?: number;
  buys1h?: number;
  sells1h?: number;
  candleIndex?: number;
  fvgZone?: FvgZone;
  volumeMult?: number;
  divergences?: string[];
}

export interface StrategyGateDecision {
  approved: boolean;
  score: number;
  rejectReason?: string;
  ema20: number;
  ema50: number;
  rsi: number;
  volMult: number;
  trendAligned: boolean;
}

/**
 * Multi-factor institutional trade veto & scoring gate.
 * Prevents low-liquidity DEX gap chasing, falling-knife counter-trend fades,
 * stale historical entries, parabolic exhaustion entries, and erratic chop wicks.
 */
export function evaluateSignalQualityGate(input: StrategyGateInput): StrategyGateDecision {
  const { candles, bars, indicators, side, category, entryPrice } = input;
  const lastIdx = candles.length - 1;
  const lastCandle = candles[lastIdx];
  const lastBar = bars[lastIdx];
  const lastInd = indicators[lastIdx];

  if (!lastCandle || !lastBar || !lastInd || candles.length < 24 || entryPrice <= 0) {
    return {
      approved: false,
      score: 0,
      rejectReason: 'Insufficient candle history (<24 bars)',
      ema20: entryPrice,
      ema50: entryPrice,
      rsi: 50,
      volMult: 1,
      trendAligned: false,
    };
  }

  const closes = candles.map((c) => c.close);
  const ema20Arr = calcEmaSeries(closes, 20);
  const ema50Arr = calcEmaSeries(closes, 50);

  // Use the last COMPLETED candle when the final candle is still forming with partial volume
  const avgCompletedVol =
    candles.slice(-16, -2).reduce((s, c) => s + c.volume, 0) / Math.max(1, candles.slice(-16, -2).length) || 1;
  const lastClosedIdx =
    lastCandle.volume < avgCompletedVol * 0.72 && candles.length >= 26 ? lastIdx - 1 : lastIdx;
  const refIdx =
    category === 'GOSHA' && typeof input.candleIndex === 'number' && input.candleIndex <= lastIdx
      ? input.candleIndex
      : lastClosedIdx;

  const refCandle = candles[refIdx] ?? lastCandle;
  const refBar = bars[refIdx] ?? lastBar;
  const refInd = indicators[refIdx] ?? lastInd;
  const closedCandle = candles[lastClosedIdx] ?? lastCandle;
  const closedBar = bars[lastClosedIdx] ?? lastBar;

  const ema20 = ema20Arr[lastClosedIdx] ?? closedCandle.close;
  const ema50 = ema50Arr[lastClosedIdx] ?? closedCandle.close;
  const prevEma20 = ema20Arr[Math.max(0, lastClosedIdx - 3)] ?? ema20;
  const ema20SlopeUp = ema20 >= prevEma20;
  const rsi = refInd.rsi;

  // 1. Liquidity & Volume quality gate (eliminates thin DEX pump/dump traps like GEN/USDC)
  if (input.isDex) {
    if ((input.liquidityUsd ?? 0) < 500_000) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'DEX pool liquidity below $500k institutional minimum',
        ema20,
        ema50,
        rsi,
        volMult: 1,
        trendAligned: false,
      };
    }
    if ((input.volume24hUsd ?? 0) < 500_000) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'DEX 24h volume below $500k minimum',
        ema20,
        ema50,
        rsi,
        volMult: 1,
        trendAligned: false,
      };
    }
    if (
      typeof input.buys1h === 'number' &&
      typeof input.sells1h === 'number' &&
      input.buys1h + input.sells1h >= 20
    ) {
      const ratio1h = input.buys1h / Math.max(1, input.sells1h);
      if (side === 'BUY' && ratio1h < 0.85) {
        return {
          approved: false,
          score: 0,
          rejectReason: `1h DEX order flow net bearish (${ratio1h.toFixed(2)}x B/S)`,
          ema20,
          ema50,
          rsi,
          volMult: 1,
          trendAligned: false,
        };
      }
      if (side === 'SELL' && ratio1h > 1.25) {
        return {
          approved: false,
          score: 0,
          rejectReason: `1h DEX order flow net bullish (${ratio1h.toFixed(2)}x B/S)`,
          ema20,
          ema50,
          rsi,
          volMult: 1,
          trendAligned: false,
        };
      }
    }
  } else if ((input.volume24hUsd ?? 0) > 0 && (input.volume24hUsd ?? 0) < 3_000_000) {
    return {
      approved: false,
      score: 0,
      rejectReason: 'CEX 24h volume below $3M liquidity threshold',
      ema20,
      ema50,
      rsi,
      volMult: 1,
      trendAligned: false,
    };
  }

  // 2. Realized volatility / wick chop & dead-market filter
  const avgVolPct = estimateVolatilityPct(candles.slice(0, lastClosedIdx + 1), 14);
  if (avgVolPct > 2.2) {
    return {
      approved: false,
      score: 0,
      rejectReason: `Erratic bar volatility (${avgVolPct.toFixed(2)}%/bar) risks SL wick-out`,
      ema20,
      ema50,
      rsi,
      volMult: 1,
      trendAligned: false,
    };
  }
  if (avgVolPct < 0.04) {
    return {
      approved: false,
      score: 0,
      rejectReason: 'Dead range volatility (<0.04%/bar)',
      ema20,
      ema50,
      rsi,
      volMult: 1,
      trendAligned: false,
    };
  }

  // 3. 24h Exhaustion guard (never chase parabolic blow-offs or short capitulations)
  const ch24 = input.change24h ?? 0;
  if (side === 'BUY' && ch24 > 22) {
    return {
      approved: false,
      score: 0,
      rejectReason: `24h +${ch24.toFixed(1)}% parabolic overextension`,
      ema20,
      ema50,
      rsi,
      volMult: 1,
      trendAligned: false,
    };
  }
  if (side === 'SELL' && ch24 < -20) {
    return {
      approved: false,
      score: 0,
      rejectReason: `24h ${ch24.toFixed(1)}% oversold capitulation bounce risk`,
      ema20,
      ema50,
      rsi,
      volMult: 1,
      trendAligned: false,
    };
  }

  // 4. Volume expansion check on completed signal bar (never penalize an unclosed tick)
  const activeVolMult = input.volumeMult ?? refCandle.volume / avgCompletedVol;
  if (activeVolMult < 1.08) {
    return {
      approved: false,
      score: 0,
      rejectReason: `Low volume (${activeVolMult.toFixed(2)}x < 1.08x avg)`,
      ema20,
      ema50,
      rsi,
      volMult: activeVolMult,
      trendAligned: false,
    };
  }

  // 5. RSI & Overextension from EMA20 guard
  const distEma20Pct = ((lastCandle.close - ema20) / ema20) * 100;
  if (side === 'BUY' && (lastInd.rsi > 69 || lastInd.rsi < 24 || distEma20Pct > 1.6)) {
    return {
      approved: false,
      score: 0,
      rejectReason: `LONG blocked by RSI(${lastInd.rsi.toFixed(1)}) / EMA20 dist(${distEma20Pct.toFixed(2)}%)`,
      ema20,
      ema50,
      rsi,
      volMult: activeVolMult,
      trendAligned: false,
    };
  }
  if (side === 'SELL' && (lastInd.rsi < 31 || lastInd.rsi > 76 || distEma20Pct < -1.6)) {
    return {
      approved: false,
      score: 0,
      rejectReason: `SHORT blocked by RSI(${lastInd.rsi.toFixed(1)}) / EMA20 dist(${distEma20Pct.toFixed(2)}%)`,
      ema20,
      ema50,
      rsi,
      volMult: activeVolMult,
      trendAligned: false,
    };
  }

  // 6. Structural follow-through check on completed bars (no broken/invalidated setup)
  if (category === 'GOSHA') {
    const postBars = candles.slice(refIdx + 1, lastClosedIdx + 1);
    const invalidated =
      side === 'BUY'
        ? postBars.some((b) => b.close < refCandle.low)
        : postBars.some((b) => b.close > refCandle.high);
    if (invalidated) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'Gosha level already invalidated by subsequent close',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned: false,
      };
    }
    const barDeltaMatches = side === 'BUY' ? refBar.delta >= 0 : refBar.delta <= 0;
    if (!barDeltaMatches) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'Signal candle delta opposes trade direction',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned: false,
      };
    }
  } else {
    const closedMatches =
      side === 'BUY'
        ? closedCandle.close >= closedCandle.open && closedBar.delta >= 0
        : closedCandle.close <= closedCandle.open && closedBar.delta <= 0;
    if (!closedMatches) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'Latest completed bar & delta oppose signal direction',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned: false,
      };
    }
  }

  // 7. Macro EMA20/EMA50 + MACD alignment
  const trendAligned =
    side === 'BUY'
      ? (ema20 >= ema50 * 0.999 && closedCandle.close >= ema20 * 0.998) || (closedCandle.close > ema20 && ema20SlopeUp)
      : (ema20 <= ema50 * 1.001 && closedCandle.close <= ema20 * 1.002) || (closedCandle.close < ema20 && !ema20SlopeUp);
  const macdConfirmed = side === 'BUY' ? refInd.macdHist >= -0.05 : refInd.macdHist <= 0.05;
  const matchingDivs =
    input.divergences ??
    input.divMatrix.filter((d) => (side === 'BUY' ? d.state === 'BULL' : d.state === 'BEAR')).map((d) => d.oscillator);
  const opposingDivs = input.divMatrix.filter((d) => (side === 'BUY' ? d.state === 'BEAR' : d.state === 'BULL'));

  if (opposingDivs.length >= 2) {
    return {
      approved: false,
      score: 0,
      rejectReason: `${opposingDivs.length} oscillators diverging against ${side}`,
      ema20,
      ema50,
      rsi,
      volMult: activeVolMult,
      trendAligned,
    };
  }

  // 8. Category-specific structural validation
  if (category === 'GOSHA') {
    if (typeof input.candleIndex === 'number' && input.candleIndex < candles.length - 6) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'Stale Gosha signal (>5 bars old)',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned,
      };
    }
    if (!trendAligned && matchingDivs.length === 0 && activeVolMult < 1.25) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'Counter-trend Gosha requires ≥1.25x vol or divergence',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned,
      };
    }
  }

  if (category === 'FVG') {
    const z = input.fvgZone;
    if (!z) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'Missing FVG zone bounds',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned,
      };
    }
    const minGapPct = input.isDex ? 0.15 : 0.05;
    const barsSinceFvg = lastIdx - (z.endIndex >= z.startIndex ? z.startIndex + 1 : z.startIndex);
    if (barsSinceFvg > 16 || z.sizePct < minGapPct || z.sizePct > 1.35) {
      return {
        approved: false,
        score: 0,
        rejectReason: `FVG invalid age/size (${z.sizePct}%)`,
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned,
      };
    }
    // Must be actively retesting/holding near FVG (NOT chasing >0.65% away)
    if (side === 'BUY') {
      const distAboveTopPct = ((lastCandle.close - z.topPrice) / z.topPrice) * 100;
      if (lastCandle.close < z.bottomPrice || distAboveTopPct > 0.65) {
        return {
          approved: false,
          score: 0,
          rejectReason: `Price (${distAboveTopPct.toFixed(2)}%) not retesting bullish FVG`,
          ema20,
          ema50,
          rsi,
          volMult: activeVolMult,
          trendAligned,
        };
      }
    } else {
      const distBelowBotPct = ((z.bottomPrice - lastCandle.close) / z.bottomPrice) * 100;
      if (lastCandle.close > z.topPrice || distBelowBotPct > 0.65) {
        return {
          approved: false,
          score: 0,
          rejectReason: `Price (${distBelowBotPct.toFixed(2)}%) not retesting bearish FVG`,
          ema20,
          ema50,
          rsi,
          volMult: activeVolMult,
          trendAligned,
        };
      }
    }
    if (!trendAligned || !macdConfirmed) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'FVG lacks EMA20/EMA50 trend + MACD confirmation',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned,
      };
    }
  }

  if (category === 'DIVERGENCE') {
    if (matchingDivs.length < 2 || (!macdConfirmed && matchingDivs.length < 3)) {
      return {
        approved: false,
        score: 0,
        rejectReason: 'Divergence lacks multi-oscillator + MACD confirmation',
        ema20,
        ema50,
        rsi,
        volMult: activeVolMult,
        trendAligned,
      };
    }
  }

  // Calibrated Institutional Confluence Score (0-96)
  let score = category === 'FVG' ? 62 : category === 'DIVERGENCE' ? 64 : 66;
  if (trendAligned) score += 10;
  if (macdConfirmed) score += 6;
  if (activeVolMult >= 1.5) score += 8;
  else if (activeVolMult >= 1.2) score += 5;
  score += Math.min(14, matchingDivs.length * 6);
  if (refBar.hasRealPrints) score += 4;
  if (!input.isDex) score += 3;

  return {
    approved: true,
    score: Math.max(40, Math.min(96, Math.round(score))),
    ema20,
    ema50,
    rsi,
    volMult: activeVolMult,
    trendAligned,
  };
}



