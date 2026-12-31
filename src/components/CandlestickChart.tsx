import { useMemo, useState } from 'react';
import type { OpenPosition, RealTrade, Timeframe, TokenCandidate } from '../types/terminal';
import { formatCompactUsd, formatPrice, formatSignedPct } from '../utils/formatters';
import {
  buildFootprintBars,
  computeFootprintTelemetry,
  computeIndicators,
  computeVolumeProfile,
  computeZonerLevels,
  detectFvgZones,
  runGoshaAnalyzer,
  type BarClassification,
} from '../utils/orderFlow';
import { TokenAvatar } from './TokenAvatar';

interface CandlestickChartProps {
  token: TokenCandidate;
  timeframe: Timeframe;
  realTrades: RealTrade[];
  isLoadingCandles?: boolean;
  goshaDepth?: number;
  goshaMinVol?: number;
  onTimeframeChange: (tf: Timeframe) => void;
  openPosition: OpenPosition | null;
  cashBalance: number;
  canOpenMore: boolean;
  onPaperBuy: (token: TokenCandidate, sizeUsd: number) => void;
  onClosePosition: (positionId: string) => void;
}

const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h'];
type ChartMode = 'candles' | 'footprint' | 'both';

const BAR_CLASS_META: Record<BarClassification, { label: string; color: string }> = {
  PUSH_UP: { label: 'PUSH ↑', color: '#10B981' },
  PUSH_DOWN: { label: 'PUSH ↓', color: '#EF4444' },
  BREAK_UP: { label: 'BREAK ↑', color: '#0EA5E9' },
  BREAK_DOWN: { label: 'BREAK ↓', color: '#F97316' },
  STOP: { label: 'STOP', color: '#F59E0B' },
  NEUTRAL: { label: '', color: '' },
};

export function CandlestickChart({
  token,
  timeframe,
  realTrades,
  isLoadingCandles = false,
  goshaDepth = 5,
  goshaMinVol = 1.05,
  onTimeframeChange,
  openPosition,
  cashBalance,
  canOpenMore,
  onPaperBuy,
  onClosePosition,
}: CandlestickChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [chartMode, setChartMode] = useState<ChartMode>('candles');
  const [showEma, setShowEma] = useState<boolean>(true);
  const [showVwap, setShowVwap] = useState<boolean>(true);
  const [showVp, setShowVp] = useState<boolean>(true);
  const [vpDeltaMode, setVpDeltaMode] = useState<boolean>(false);
  const [showZones, setShowZones] = useState<boolean>(false);
  const [showFvg, setShowFvg] = useState<boolean>(true);
  const [showGosha, setShowGosha] = useState<boolean>(true);
  const [showArrows, setShowArrows] = useState<boolean>(true);
  const [showBigTrades, setShowBigTrades] = useState<boolean>(true);
  const [rulerActive, setRulerActive] = useState<boolean>(false);
  const [rulerStartIdx, setRulerStartIdx] = useState<number | null>(null);
  const [rulerEndIdx, setRulerEndIdx] = useState<number | null>(null);
  const [hoveredMarkerId, setHoveredMarkerId] = useState<string | null>(null);

  const candles = token.candles[timeframe] ?? [];

  const { footprintSlice, indicators, fpTelemetry, fvgZones, goshaSignals } = useMemo(() => {
    const fp = buildFootprintBars(candles, realTrades, 8);
    const ind = computeIndicators(candles, fp);
    return {
      footprintSlice: fp,
      indicators: ind,
      fpTelemetry: computeFootprintTelemetry(fp, ind),
      fvgZones: detectFvgZones(candles),
      goshaSignals: runGoshaAnalyzer(fp, ind, goshaDepth, goshaMinVol),
    };
  }, [candles, realTrades, goshaDepth, goshaMinVol]);

  const volumeProfile = useMemo(() => computeVolumeProfile(footprintSlice, 16), [footprintSlice]);
  const zonerLevels = useMemo(() => computeZonerLevels(candles), [candles]);

  const sliceCount = chartMode === 'footprint' ? 11 : chartMode === 'both' ? 14 : candles.length;
  const visibleCandles = sliceCount < candles.length ? candles.slice(-sliceCount) : candles;
  const visibleFp = sliceCount < footprintSlice.length ? footprintSlice.slice(-sliceCount) : footprintSlice;
  const visibleInd = sliceCount < indicators.length ? indicators.slice(-sliceCount) : indicators;
  const sliceOffset = candles.length - visibleCandles.length;

  const chart = useMemo(() => {
    const w = 660;
    const h = 248;
    const padLeft = showVp ? 64 : 8;
    const padRight = 72;
    const padTop = 16;
    const padBottom = 46;
    const plotW = w - padLeft - padRight;
    const plotH = h - padTop - padBottom;

    const minLow = Math.min(...visibleCandles.map((c) => c.low));
    const maxHigh = Math.max(...visibleCandles.map((c) => c.high));
    const rawRange = maxHigh - minLow || maxHigh * 0.05 || 1;
    const yMin = minLow - rawRange * 0.1;
    const yMax = maxHigh + rawRange * 0.13;
    const yRange = yMax - yMin || 1;

    const maxVol = Math.max(...visibleCandles.map((c) => c.volume), 1);

    const priceToY = (p: number) => padTop + ((yMax - p) / yRange) * plotH;
    const stepX = plotW / Math.max(visibleCandles.length, 1);
    const bodyW = Math.max(4, Math.min(11, stepX * 0.62));

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
      const val = yMax - ratio * yRange;
      return { val, y: padTop + ratio * plotH };
    });

    const k = 2 / (9 + 1);
    const emaValues: number[] = [];
    visibleCandles.forEach((c, i) => {
      if (i === 0) emaValues.push(c.close);
      else emaValues.push(c.close * k + emaValues[i - 1] * (1 - k));
    });
    const emaPath = emaValues
      .map((val, i) => {
        const x = padLeft + i * stepX + stepX / 2;
        const y = priceToY(val);
        return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');

    const vwapPath = visibleInd
      .map((indPt, i) => {
        const x = padLeft + i * stepX + stepX / 2;
        const y = priceToY(indPt.vwap);
        return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');

    return {
      w,
      h,
      padLeft,
      padRight,
      padTop,
      padBottom,
      plotW,
      plotH,
      priceToY,
      stepX,
      bodyW,
      yTicks,
      maxVol,
      emaPath,
      vwapPath,
      lastEma: emaValues[emaValues.length - 1],
      yMin,
      yMax,
    };
  }, [visibleCandles, visibleInd, showVp]);

  const hasCandles = visibleCandles.length > 0;
  const lastCandle = hasCandles ? visibleCandles[visibleCandles.length - 1] : null;
  const inspected = hasCandles ? (hoverIdx !== null && visibleCandles[hoverIdx] ? visibleCandles[hoverIdx] : lastCandle!) : null;
  const inspectedFp = hasCandles ? (hoverIdx !== null && visibleFp[hoverIdx] ? visibleFp[hoverIdx] : visibleFp[visibleFp.length - 1]) : null;
  const inspectedInd = hasCandles ? (hoverIdx !== null && visibleInd[hoverIdx] ? visibleInd[hoverIdx] : visibleInd[visibleInd.length - 1]) : null;
  const lastY = lastCandle ? chart.priceToY(lastCandle.close) : chart.padTop;
  const lastUp = lastCandle ? lastCandle.close >= lastCandle.open : true;

  const entryY = openPosition ? chart.priceToY(openPosition.entryPrice) : null;
  const isHolding = Boolean(openPosition);
  const buy100Disabled = !openPosition && (!canOpenMore || cashBalance < 100);
  const buy500Disabled = !openPosition && (!canOpenMore || cashBalance < 500);
  const hoveredMarker = hoveredMarkerId
    ? token.markers.find((m) => m.id === hoveredMarkerId) ?? null
    : null;

  return (
    <section className="flex flex-col bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 min-h-[372px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <TokenAvatar token={token} size={26} />
          <span className="text-[13.5px] font-bold text-slate-900 dark:text-slate-100">
            {token.ticker}
          </span>
          <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
            {token.exchangeLabel} · {timeframe}
          </span>
          <span
            className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded ${
              isHolding
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/12 dark:text-emerald-400 dark:border-emerald-500/25'
                : token.status === 'SKIPPED'
                  ? 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/12 dark:text-rose-400 dark:border-rose-500/25'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            {isHolding ? 'holding' : token.status.toLowerCase()}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Candles vs DeltaRiver Footprint Cluster vs Both Mode */}
          <div className="flex items-center gap-0.5 bg-[#F4F5F7] dark:bg-[#151A26] p-0.5 rounded-lg">
            {(['candles', 'footprint', 'both'] as ChartMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setChartMode(m)}
                className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold transition-colors whitespace-nowrap ${
                  chartMode === m
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#232B3F] dark:text-cyan-300'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {m === 'candles' ? 'Candles' : m === 'footprint' ? 'Footprint' : 'Both'}
              </button>
            ))}
          </div>

          {/* Timeframe Selector */}
          <div className="flex items-center gap-0.5 bg-[#F4F5F7] dark:bg-[#151A26] p-0.5 rounded-lg">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold transition-colors whitespace-nowrap ${
                  timeframe === tf
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#232B3F] dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* DeltaRiver Pro Overlay Toggles + Live OHLCV/Delta Readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 shrink-0">
        <div className="flex flex-wrap items-center gap-1">
          {[
            { label: 'VP', active: showVp, onClick: () => setShowVp((v) => !v), title: 'Session Volume Profile + POC / VAH / VAL' },
            ...(showVp
              ? [{ label: vpDeltaMode ? 'Δ Prof' : 'Vol Prof', active: vpDeltaMode, onClick: () => setVpDeltaMode((v) => !v), title: 'Toggle Volume vs Delta Profile' }]
              : []),
            { label: 'Gosha', active: showGosha, onClick: () => setShowGosha((v) => !v), title: 'Auto-plot Gosha Dontwanter & Absorption levels' },
            { label: 'FVG', active: showFvg, onClick: () => setShowFvg((v) => !v), title: 'Impulse Level / Fair Value Gap imbalance zones' },
            { label: 'Zones', active: showZones, onClick: () => setShowZones((v) => !v), title: 'Zoner Murrey Support / Resistance Levels' },
            { label: 'Arrows', active: showArrows, onClick: () => setShowArrows((v) => !v), title: 'DeltaRiver Arrow Assistant (Push/Break/Stop bars)' },
            { label: 'Big Trades', active: showBigTrades, onClick: () => setShowBigTrades((v) => !v), title: 'Big player volume bubbles' },
            {
              label: 'Ruler',
              active: rulerActive,
              onClick: () => {
                setRulerActive((v) => !v);
                setRulerStartIdx(null);
                setRulerEndIdx(null);
              },
              title: 'Click two candles to measure % move and estimated profit ($)',
            },
            { label: 'EMA 9', active: showEma, onClick: () => setShowEma((v) => !v), title: 'EMA-9 trend overlay' },
            { label: 'VWAP', active: showVwap, onClick: () => setShowVwap((v) => !v), title: 'Session VWAP institutional anchor' },
          ].map((btn) => (
            <button
              key={btn.label}
              type="button"
              onClick={btn.onClick}
              title={btn.title}
              className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold border transition-colors whitespace-nowrap ${
                btn.active
                  ? 'border-[#D97757]/50 bg-[#FDF2EE] text-[#C2410C] dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300'
                  : 'border-[#ECEEF2] dark:border-[#22293B] text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-300'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {inspected && inspectedFp ? (
            <>
              <span>
                O <strong className="text-slate-800 dark:text-slate-200">{formatPrice(inspected.open)}</strong>
              </span>
              <span>
                C <strong className={inspected.close >= inspected.open ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{formatPrice(inspected.close)}</strong>
              </span>
              <span>
                Δ{' '}
                <strong className={inspectedFp.delta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                  {inspectedFp.delta >= 0 ? '+' : '-'}
                  {formatCompactUsd(Math.abs(inspectedFp.delta)).replace('$', '')}
                </strong>
              </span>
              {inspectedInd && (
                <span title="Rolling 20-bar Delta Z-score">
                  ΔZ{' '}
                  <strong
                    className={
                      inspectedInd.deltaZ >= 1.2
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : inspectedInd.deltaZ <= -1.2
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-700 dark:text-slate-300'
                    }
                  >
                    {inspectedInd.deltaZ >= 0 ? '+' : ''}
                    {inspectedInd.deltaZ.toFixed(1)}
                  </strong>
                </span>
              )}
              <span title="Session VWAP distance %">
                VWAP{' '}
                <strong className="text-cyan-600 dark:text-cyan-400">
                  {fpTelemetry.vwapDistPct >= 0 ? '+' : ''}
                  {fpTelemetry.vwapDistPct.toFixed(2)}%
                </strong>
              </span>
              {(inspectedFp.stackedBuyImbalances >= 3 || inspectedFp.stackedSellImbalances >= 3) && (
                <span
                  className={`font-bold ${
                    inspectedFp.stackedBuyImbalances >= inspectedFp.stackedSellImbalances
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {Math.max(inspectedFp.stackedBuyImbalances, inspectedFp.stackedSellImbalances)}×STK
                </span>
              )}
              {(inspectedFp.trappedBuyers || inspectedFp.trappedSellers) && (
                <span className="font-bold text-amber-600 dark:text-amber-400">
                  {inspectedFp.trappedSellers ? 'TRAP↑' : 'TRAP↓'}
                </span>
              )}
              {inspectedFp.barType !== 'NEUTRAL' && (
                <span className="font-bold" style={{ color: BAR_CLASS_META[inspectedFp.barType].color }}>
                  {BAR_CLASS_META[inspectedFp.barType].label}
                </span>
              )}
              {typeof token.openInterestUsd === 'number' && token.openInterestUsd > 0 && (
                <span title={`Live Perpetual Open Interest (${token.perpSource ?? 'Perps'})`}>
                  OI <strong className="text-slate-700 dark:text-slate-200">{formatCompactUsd(token.openInterestUsd)}</strong>
                  {typeof token.oiChangePct === 'number' && Math.abs(token.oiChangePct) >= 0.01 && (
                    <span className={token.oiChangePct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                      {' '}({token.oiChangePct >= 0 ? '+' : ''}{token.oiChangePct.toFixed(2)}%)
                    </span>
                  )}
                </span>
              )}
              {typeof token.fundingRatePct === 'number' && Number.isFinite(token.fundingRatePct) && (
                <span title="Perpetual Funding Rate">
                  Fund{' '}
                  <strong className={token.fundingRatePct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                    {token.fundingRatePct >= 0 ? '+' : ''}{token.fundingRatePct.toFixed(4)}%
                  </strong>
                </span>
              )}
              {typeof token.perpCvdUsd === 'number' && Math.abs(token.perpCvdUsd) > 0 && (
                <span title="60m Rolling Perpetual Futures CVD">
                  pCVD{' '}
                  <strong className={token.perpCvdUsd >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                    {token.perpCvdUsd >= 0 ? '+' : '-'}{formatCompactUsd(Math.abs(token.perpCvdUsd)).replace('$', '')}
                  </strong>
                </span>
              )}
            </>
          ) : (
            <span className="text-slate-400">Fetching {token.exchangeLabel} OHLCV…</span>
          )}
          <span
            className={`font-semibold ${
              token.change24h >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatSignedPct(token.change24h)}
          </span>
        </div>
      </div>

      {/* Main SVG Canvas: Real Candles OR Cluster Footprint + VP + Zoner + Arrows + Big Trades */}
      <div className="relative flex-1 min-h-[218px] w-full">
        {!hasCandles ? (
          <div className="h-full min-h-[218px] flex flex-col items-center justify-center text-[11px] font-mono text-slate-400 gap-2">
            {isLoadingCandles && (
              <div className="w-5 h-5 border-2 border-[#D97757]/30 border-t-[#D97757] rounded-full animate-spin" />
            )}
            <span>{isLoadingCandles ? `Loading real ${timeframe} candles from ${token.exchangeLabel}…` : `No ${timeframe} candles returned by ${token.exchangeLabel}`}</span>
          </div>
        ) : (
        <>
        {hoveredMarker && (
          <div className="absolute top-1.5 left-16 z-10 pointer-events-none rounded-lg border border-slate-200 dark:border-[#2A334B] bg-white/95 dark:bg-[#121622]/95 px-2 py-1 text-[10px] font-mono tabular-nums shadow-sm">
            <span className={hoveredMarker.type === 'BUY' ? 'text-emerald-600 font-bold' : 'text-rose-600 font-bold'}>
              {hoveredMarker.label}
            </span>{' '}
            @ {formatPrice(hoveredMarker.price)}
            {hoveredMarker.pnlPct !== undefined && (
              <span className={hoveredMarker.pnlPct >= 0 ? ' text-emerald-600' : ' text-rose-600'}>
                {' '}({formatSignedPct(hoveredMarker.pnlPct)})
              </span>
            )}
          </div>
        )}

        <svg
          viewBox={`0 0 ${chart.w} ${chart.h}`}
          className="w-full h-full max-h-[248px] select-none"
          onMouseLeave={() => {
            setHoverIdx(null);
            setHoveredMarkerId(null);
          }}
          role="img"
          aria-label={`${chartMode === 'footprint' ? 'Footprint cluster' : chartMode === 'both' ? 'Candlestick and footprint cluster' : 'Candlestick'} chart for ${token.ticker}`}
        >
          {/* Horizontal dashed gridlines & right Y-axis labels */}
          {chart.yTicks.map((t, i) => (
            <g key={i}>
              <line
                x1={chart.padLeft}
                y1={t.y}
                x2={chart.w - chart.padRight}
                y2={t.y}
                className="stroke-slate-200/80 dark:stroke-[#1E2433]"
                strokeDasharray="3 4"
                strokeWidth="1"
              />
              <text
                x={chart.w - chart.padRight + 6}
                y={t.y + 3.5}
                className="fill-slate-400 dark:fill-slate-500 font-mono text-[8.5px] tabular-nums"
              >
                {formatPrice(t.val)}
              </text>
            </g>
          ))}

          {/* FVG / Impulse Level Zones */}
          {showFvg &&
            fvgZones.map((z) => {
              const sIdx = z.startIndex - sliceOffset;
              if (sIdx >= visibleCandles.length - 1) return null;
              const x1 = chart.padLeft + Math.max(0, sIdx) * chart.stepX;
              const x2 = chart.w - chart.padRight;
              const yTop = Math.max(chart.padTop, chart.priceToY(z.topPrice));
              const yBot = Math.min(chart.padTop + chart.plotH, chart.priceToY(z.bottomPrice));
              if (yBot <= yTop) return null;
              const color = z.side === 'BULL' ? '#10B981' : '#EF4444';
              return (
                <rect
                  key={z.id}
                  x={x1}
                  y={yTop}
                  width={Math.max(4, x2 - x1)}
                  height={Math.max(3, yBot - yTop)}
                  fill={color}
                  fillOpacity={z.mitigated ? 0.05 : 0.13}
                  stroke={color}
                  strokeWidth="0.7"
                  strokeOpacity={z.mitigated ? 0.2 : 0.45}
                  strokeDasharray={z.mitigated ? '2 3' : undefined}
                />
              );
            })}

          {/* Auto-Plotted Gosha Signal Levels */}
          {showGosha &&
            goshaSignals.slice(0, 3).map((g) => {
              const y = chart.priceToY(g.levelPrice);
              if (y < chart.padTop || y > chart.padTop + chart.plotH) return null;
              const color = g.side === 'BUY' ? '#059669' : '#DC2626';
              return (
                <g key={`glvl-${g.id}`}>
                  <line
                    x1={chart.padLeft}
                    y1={y}
                    x2={chart.w - chart.padRight}
                    y2={y}
                    stroke={color}
                    strokeWidth="0.9"
                    strokeDasharray="3 3"
                    opacity="0.55"
                  />
                  <text
                    x={chart.w - chart.padRight - 4}
                    y={y - 2.5}
                    textAnchor="end"
                    fill={color}
                    className="font-mono text-[6.5px] font-bold"
                  >
                    GOSHA {g.side}
                  </text>
                </g>
              );
            })}

          {/* Zoner (Murrey Math) S/R/Pivot bands */}
          {showZones &&
            zonerLevels.map((z) => {
              const y = chart.priceToY(z.price);
              if (y < chart.padTop || y > chart.padTop + chart.plotH) return null;
              const stroke = z.kind === 'resistance' ? '#EF4444' : z.kind === 'support' ? '#10B981' : '#8B5CF6';
              return (
                <g key={z.label}>
                  <line
                    x1={chart.padLeft}
                    y1={y}
                    x2={chart.w - chart.padRight}
                    y2={y}
                    stroke={stroke}
                    strokeWidth="0.9"
                    strokeDasharray="5 4"
                    opacity="0.45"
                  />
                  <text
                    x={chart.padLeft + 4}
                    y={y - 2.5}
                    fill={stroke}
                    opacity="0.8"
                    className="font-mono text-[7px] font-bold"
                  >
                    {z.label}
                  </text>
                </g>
              );
            })}

          {/* Session Volume / Delta Profile (Left Edge) + VAH / VAL / POC lines */}
          {showVp && (
            <g>
              {volumeProfile.bins.map((bin, i) => {
                const y = chart.priceToY(bin.price);
                if (y < chart.padTop - 4 || y > chart.padTop + chart.plotH + 4) return null;
                const barW = (bin.total / volumeProfile.maxBinTotal) * 52;
                const barH = Math.max(4, (chart.plotH / volumeProfile.bins.length) - 1.5);

                if (vpDeltaMode) {
                  const isPos = bin.delta >= 0;
                  const dw = Math.min(52, (Math.abs(bin.delta) / (volumeProfile.maxBinTotal * 0.48)) * 52);
                  return (
                    <rect
                      key={`vp-${i}`}
                      x={4}
                      y={y - barH / 2}
                      width={Math.max(2, dw)}
                      height={barH}
                      rx="1.5"
                      fill={isPos ? '#10B981' : '#EF4444'}
                      opacity={bin.isPoc ? 0.9 : bin.inValueArea ? 0.58 : 0.3}
                    />
                  );
                }

                return (
                  <rect
                    key={`vp-${i}`}
                    x={4}
                    y={y - barH / 2}
                    width={Math.max(2, barW)}
                    height={barH}
                    rx="1.5"
                    fill={bin.isPoc ? '#F59E0B' : bin.inValueArea ? '#6366F1' : '#CBD5E1'}
                    opacity={bin.isPoc ? 0.9 : bin.inValueArea ? 0.48 : 0.35}
                  />
                );
              })}

              {/* Session POC Line */}
              <line
                x1={chart.padLeft}
                y1={chart.priceToY(volumeProfile.pocPrice)}
                x2={chart.w - chart.padRight}
                y2={chart.priceToY(volumeProfile.pocPrice)}
                stroke="#F59E0B"
                strokeWidth="1.2"
                strokeDasharray="6 3"
                opacity="0.7"
              />
              {/* VAH / VAL dashed boundaries */}
              <line
                x1={chart.padLeft}
                y1={chart.priceToY(volumeProfile.vahPrice)}
                x2={chart.w - chart.padRight}
                y2={chart.priceToY(volumeProfile.vahPrice)}
                stroke="#6366F1"
                strokeWidth="0.8"
                strokeDasharray="2 4"
                opacity="0.45"
              />
              <line
                x1={chart.padLeft}
                y1={chart.priceToY(volumeProfile.valPrice)}
                x2={chart.w - chart.padRight}
                y2={chart.priceToY(volumeProfile.valPrice)}
                stroke="#6366F1"
                strokeWidth="0.8"
                strokeDasharray="2 4"
                opacity="0.45"
              />
              <text
                x={4}
                y={chart.padTop - 4}
                className="fill-slate-400 dark:fill-slate-500 font-mono text-[7px] font-bold"
              >
                {vpDeltaMode ? 'Δ PROF' : 'VP·POC'}
              </text>
            </g>
          )}

          {/* Avg Max Volume horizontal reference line */}
          <line
            x1={chart.padLeft}
            y1={chart.h - 18 - (visibleCandles.reduce((s, c) => s + c.volume, 0) / Math.max(visibleCandles.length, 1) / chart.maxVol) * 22}
            x2={chart.w - chart.padRight}
            y2={chart.h - 18 - (visibleCandles.reduce((s, c) => s + c.volume, 0) / Math.max(visibleCandles.length, 1) / chart.maxVol) * 22}
            stroke="#94A3B8"
            strokeWidth="0.7"
            strokeDasharray="2 3"
            opacity="0.5"
          />

          {/* Volume histogram bars at bottom */}
          {visibleCandles.map((c, i) => {
            const cx = chart.padLeft + i * chart.stepX + chart.stepX / 2;
            const volH = (c.volume / chart.maxVol) * 22;
            const baseY = chart.h - 18;
            const isUp = c.close >= c.open;
            return (
              <rect
                key={`vol-${i}`}
                x={cx - (chartMode !== 'candles' ? chart.stepX * 0.36 : chart.bodyW / 2)}
                y={baseY - volH}
                width={chartMode !== 'candles' ? chart.stepX * 0.72 : chart.bodyW}
                height={Math.max(1.5, volH)}
                rx="1"
                fill={isUp ? '#10B981' : '#EF4444'}
                opacity={hoverIdx === i ? 0.58 : 0.2}
              />
            );
          })}

          {/* Open position entry reference line */}
          {entryY !== null && entryY >= chart.padTop && entryY <= chart.padTop + chart.plotH && (
            <g>
              <line
                x1={chart.padLeft}
                y1={entryY}
                x2={chart.w - chart.padRight}
                y2={entryY}
                stroke="#0EA5E9"
                strokeWidth="1"
                strokeDasharray="4 4"
              />
              <rect x={chart.padLeft + 4} y={entryY - 9} width="42" height="13" rx="4" fill="#0EA5E9" />
              <text x={chart.padLeft + 25} y={entryY + 0.5} textAnchor="middle" className="fill-white font-mono text-[7px] font-bold">
                ENTRY
              </text>
            </g>
          )}

          {/* Last price dashed line + right price pill */}
          <line
            x1={chart.padLeft}
            y1={lastY}
            x2={chart.w - chart.padRight}
            y2={lastY}
            stroke={lastUp ? '#10B981' : '#EF4444'}
            strokeWidth="1"
            strokeDasharray="2 3"
            opacity="0.7"
          />
          <rect
            x={chart.w - chart.padRight + 2}
            y={lastY - 8.5}
            width="67"
            height="17"
            rx="4"
            fill={lastUp ? '#10B981' : '#EF4444'}
          />
          {lastCandle && (
            <text
              x={chart.w - chart.padRight + 35.5}
              y={lastY + 3}
              textAnchor="middle"
              className="fill-white font-mono text-[8.5px] font-bold tabular-nums"
            >
              {formatPrice(lastCandle.close)}
            </text>
          )}

          {/* RENDER MODE A: Classic Candlesticks */}
          {chartMode === 'candles' &&
            visibleCandles.map((c, i) => {
              const cx = chart.padLeft + i * chart.stepX + chart.stepX / 2;
              const isUp = c.close >= c.open;
              const color = isUp ? '#10B981' : '#EF4444';
              const highY = chart.priceToY(c.high);
              const lowY = chart.priceToY(c.low);
              const openY = chart.priceToY(c.open);
              const closeY = chart.priceToY(c.close);
              const bodyTop = Math.min(openY, closeY);
              const bodyH = Math.max(2, Math.abs(closeY - openY));
              const fp = visibleFp[i];

              return (
                <g
                  key={`c-${i}`}
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => {
                    if (!rulerActive) return;
                    if (rulerStartIdx === null || rulerEndIdx !== null) {
                      setRulerStartIdx(i);
                      setRulerEndIdx(null);
                    } else {
                      setRulerEndIdx(i);
                    }
                  }}
                  className="cursor-crosshair"
                >
                  <rect
                    x={chart.padLeft + i * chart.stepX}
                    y={chart.padTop}
                    width={chart.stepX}
                    height={chart.h - chart.padTop - 16}
                    fill="transparent"
                  />
                  {hoverIdx === i && (
                    <line
                      x1={cx}
                      y1={chart.padTop}
                      x2={cx}
                      y2={chart.h - 18}
                      className="stroke-slate-300 dark:stroke-slate-600"
                      strokeWidth="1"
                      strokeDasharray="2 3"
                    />
                  )}
                  <line x1={cx} y1={highY} x2={cx} y2={lowY} stroke={color} strokeWidth="1.25" />
                  <rect x={cx - chart.bodyW / 2} y={bodyTop} width={chart.bodyW} height={bodyH} rx="1.2" fill={color} />

                  {/* Big Trade Volume Bubble Overlay */}
                  {showBigTrades && fp?.hasBigTrade && (
                    <circle
                      cx={cx}
                      cy={chart.priceToY(fp.pocPrice)}
                      r={Math.max(4, Math.min(8, 3.6 + (fp.bigTradeVol / Math.max(chart.maxVol, 1)) * 4.4))}
                      fill={fp.bigTradeSide === 'BUY' ? '#10B981' : '#EF4444'}
                      fillOpacity="0.28"
                      stroke={fp.bigTradeSide === 'BUY' ? '#10B981' : '#EF4444'}
                      strokeWidth="1.1"
                    />
                  )}

                  {/* Arrow Assistant Bar Classification */}
                  {showArrows && fp && fp.barType !== 'NEUTRAL' && (
                    <text
                      x={cx}
                      y={fp.barType === 'PUSH_UP' || fp.barType === 'BREAK_UP' ? highY - 4 : lowY + 9}
                      textAnchor="middle"
                      fill={BAR_CLASS_META[fp.barType].color}
                      className="font-mono text-[8px] font-bold"
                    >
                      {fp.barType === 'PUSH_UP' ? '↑' : fp.barType === 'PUSH_DOWN' ? '↓' : fp.barType === 'BREAK_UP' || fp.barType === 'BREAK_DOWN' ? '◆' : '■'}
                    </text>
                  )}
                </g>
              );
            })}

          {/* RENDER MODE B/C: DeltaRiver True Cluster Footprint Bars (pure Footprint OR paired Candlestick + Footprint Both) */}
          {(chartMode === 'footprint' || chartMode === 'both') &&
            visibleFp.map((fp, i) => {
              const slotX = chart.padLeft + i * chart.stepX;
              const candle = visibleCandles[i];
              const isBoth = chartMode === 'both';
              const candleW = isBoth ? Math.max(4, Math.min(7, chart.stepX * 0.2)) : 0;
              const candleCx = slotX + Math.max(4, chart.stepX * 0.14);
              const colX = isBoth ? slotX + Math.max(9, chart.stepX * 0.27) : slotX + 2;
              const colW = isBoth ? Math.max(18, chart.stepX * 0.7) : Math.max(24, chart.stepX - 4);
              const maxCellVol = Math.max(...fp.cells.map((cl) => cl.total), 1);
              const highY = chart.priceToY(fp.high);
              const lowY = chart.priceToY(fp.low);
              const totalH = Math.max(58, lowY - highY);
              const cellH = totalH / fp.cells.length;
              const startY = Math.min(chart.plotH + chart.padTop - totalH, Math.max(chart.padTop, highY));

              const isUp = candle ? candle.close >= candle.open : fp.delta >= 0;
              const cColor = isUp ? '#10B981' : '#EF4444';
              const cOpenY = candle ? chart.priceToY(candle.open) : highY;
              const cCloseY = candle ? chart.priceToY(candle.close) : lowY;
              const cBodyTop = Math.min(cOpenY, cCloseY);
              const cBodyH = Math.max(2, Math.abs(cCloseY - cOpenY));

              return (
                <g
                  key={`fp-${i}`}
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => {
                    if (!rulerActive) return;
                    if (rulerStartIdx === null || rulerEndIdx !== null) {
                      setRulerStartIdx(i);
                      setRulerEndIdx(null);
                    } else {
                      setRulerEndIdx(i);
                    }
                  }}
                  className="cursor-crosshair"
                >
                  <rect
                    x={slotX}
                    y={chart.padTop}
                    width={chart.stepX}
                    height={chart.h - chart.padTop - 16}
                    fill="transparent"
                  />

                  {/* Paired Candlestick inside Left Track when Both mode is active */}
                  {isBoth && candle && (
                    <g>
                      <line x1={candleCx} y1={highY} x2={candleCx} y2={lowY} stroke={cColor} strokeWidth="1.2" />
                      <rect
                        x={candleCx - candleW / 2}
                        y={cBodyTop}
                        width={candleW}
                        height={cBodyH}
                        rx="1"
                        fill={cColor}
                      />
                      {showBigTrades && fp.hasBigTrade && (
                        <circle
                          cx={candleCx}
                          cy={chart.priceToY(fp.pocPrice)}
                          r={Math.max(3, Math.min(6, 2.8 + (fp.bigTradeVol / Math.max(chart.maxVol, 1)) * 3.2))}
                          fill={fp.bigTradeSide === 'BUY' ? '#10B981' : '#EF4444'}
                          fillOpacity="0.28"
                          stroke={fp.bigTradeSide === 'BUY' ? '#10B981' : '#EF4444'}
                          strokeWidth="1"
                        />
                      )}
                      {showArrows && fp.barType !== 'NEUTRAL' && (
                        <text
                          x={candleCx}
                          y={fp.barType === 'PUSH_UP' || fp.barType === 'BREAK_UP' ? highY - 4 : lowY + 9}
                          textAnchor="middle"
                          fill={BAR_CLASS_META[fp.barType].color}
                          className="font-mono text-[7px] font-bold"
                        >
                          {fp.barType === 'PUSH_UP' ? '↑' : fp.barType === 'PUSH_DOWN' ? '↓' : fp.barType === 'BREAK_UP' || fp.barType === 'BREAK_DOWN' ? '◆' : '■'}
                        </text>
                      )}
                    </g>
                  )}

                  {/* Cluster frame */}
                  <rect
                    x={colX}
                    y={startY}
                    width={colW}
                    height={totalH}
                    rx="3"
                    className="fill-slate-50/60 dark:fill-[#141824]/70 stroke-slate-200 dark:stroke-[#232A3C]"
                    strokeWidth={hoverIdx === i ? 1.4 : 0.8}
                  />
                  {/* Individual price cluster rows */}
                  {fp.cells.map((cell, r) => {
                    // Highest price at top
                    const rowY = startY + (fp.cells.length - 1 - r) * cellH;
                    const isBuyDom = cell.delta >= 0;
                    const intensity =
                      cell.stackedBuy || cell.stackedSell
                        ? 0.42 + (cell.total / maxCellVol) * 0.48
                        : 0.14 + (cell.total / maxCellVol) * 0.54;
                    const fill = cell.buyImbalance
                      ? '#059669'
                      : cell.sellImbalance
                        ? '#DC2626'
                        : isBuyDom
                          ? '#10B981'
                          : '#EF4444';

                    return (
                      <g key={`cl-${i}-${r}`}>
                        <rect
                          x={colX + 1.5}
                          y={rowY + 0.6}
                          width={Math.max(2, colW - 3)}
                          height={Math.max(4, cellH - 1.2)}
                          rx="1.5"
                          fill={fill}
                          fillOpacity={intensity}
                          stroke={
                            cell.isPoc
                              ? '#F59E0B'
                              : cell.stackedBuy
                                ? '#34D399'
                                : cell.stackedSell
                                  ? '#FB7185'
                                  : 'none'
                          }
                          strokeWidth={cell.isPoc ? 1.25 : cell.stackedBuy || cell.stackedSell ? 0.9 : 0}
                        />
                        {cellH >= 7.1 && colW >= 20 && (
                          <text
                            x={colX + colW / 2}
                            y={rowY + cellH / 2 + 2.1}
                            textAnchor="middle"
                            className={`font-mono font-bold fill-slate-900 dark:fill-white tabular-nums ${isBoth ? 'text-[4.6px]' : 'text-[5.4px]'}`}
                          >
                            {formatCompactUsd(cell.bid).replace('$', '')}×{formatCompactUsd(cell.ask).replace('$', '')}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Stacked Imbalance / Unfinished Auction / Trap header badge */}
                  {(fp.stackedBuyImbalances >= 3 || fp.stackedSellImbalances >= 3 || fp.trappedBuyers || fp.trappedSellers) && (
                    <text
                      x={colX + colW / 2}
                      y={Math.max(chart.padTop - 3, startY - 3)}
                      textAnchor="middle"
                      fill={
                        fp.trappedSellers || fp.stackedBuyImbalances >= 3
                          ? '#10B981'
                          : '#EF4444'
                      }
                      className="font-mono text-[5.8px] font-bold"
                    >
                      {fp.stackedBuyImbalances >= 3
                        ? `${fp.stackedBuyImbalances}×↑`
                        : fp.stackedSellImbalances >= 3
                          ? `${fp.stackedSellImbalances}×↓`
                          : fp.trappedSellers
                            ? 'TRAP↑'
                            : 'TRAP↓'}
                    </text>
                  )}
                  {fp.unfinishedHigh && (
                    <circle cx={colX + colW - 3} cy={startY + 2} r="2" fill="#F59E0B" />
                  )}
                  {fp.unfinishedLow && (
                    <circle cx={colX + colW - 3} cy={startY + totalH - 2} r="2" fill="#F59E0B" />
                  )}

                  {/* Cluster net delta badge right below footprint bar */}
                  <text
                    x={colX + colW / 2}
                    y={Math.min(chart.h - 42, startY + totalH + 9)}
                    textAnchor="middle"
                    fill={fp.delta >= 0 ? '#059669' : '#DC2626'}
                    className="font-mono text-[6px] font-bold tabular-nums"
                  >
                    {fp.delta >= 0 ? '+' : '-'}
                    {formatCompactUsd(Math.abs(fp.delta)).replace('$', '')}
                  </text>
                </g>
              );
            })}

          {/* Session VWAP Institutional Overlay */}
          {showVwap && chart.vwapPath && (
            <path
              d={chart.vwapPath}
              fill="none"
              stroke="#06B6D4"
              strokeWidth="1.35"
              strokeDasharray="4 3"
              opacity="0.86"
              className="pointer-events-none"
            />
          )}

          {/* EMA-9 Trend Line */}
          {showEma && (
            <path
              d={chart.emaPath}
              fill="none"
              stroke="#8B5CF6"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.82"
              className="pointer-events-none"
            />
          )}

          {/* Crosshair Y-axis price pill on hover */}
          {hoverIdx !== null && visibleCandles[hoverIdx] && (
            <g className="pointer-events-none">
              <rect
                x={chart.w - chart.padRight + 2}
                y={chart.priceToY(visibleCandles[hoverIdx].close) - 8}
                width="67"
                height="16"
                rx="4"
                className="fill-slate-800 dark:fill-slate-200"
              />
              <text
                x={chart.w - chart.padRight + 35.5}
                y={chart.priceToY(visibleCandles[hoverIdx].close) + 3}
                textAnchor="middle"
                className="fill-white dark:fill-slate-900 font-mono text-[8.5px] font-bold tabular-nums"
              >
                {formatPrice(visibleCandles[hoverIdx].close)}
              </text>
            </g>
          )}

          {/* Simulated AI Entry / Exit Triangle Markers */}
          {(chartMode === 'candles' || chartMode === 'both') &&
            token.markers.map((marker) => {
              const idx = Math.max(0, Math.min(visibleCandles.length - 1, marker.candleIndex));
              const candle = visibleCandles[idx];
              const cx = chart.padLeft + idx * chart.stepX + chart.stepX / 2;
              const isBuy = marker.type === 'BUY';
              const yAnchor = isBuy ? chart.priceToY(candle.low) + 9 : chart.priceToY(candle.high) - 9;
              const color = isBuy ? '#10B981' : '#EF4444';
              const points = isBuy
                ? `${cx},${yAnchor - 6} ${cx - 5},${yAnchor + 3} ${cx + 5},${yAnchor + 3}`
                : `${cx},${yAnchor + 6} ${cx - 5},${yAnchor - 3} ${cx + 5},${yAnchor - 3}`;

              return (
                <g
                  key={marker.id}
                  onMouseEnter={() => setHoveredMarkerId(marker.id)}
                  onMouseLeave={() => setHoveredMarkerId(null)}
                  className="cursor-pointer"
                >
                  <polygon points={points} fill={color} stroke="white" strokeWidth="1.2" className="dark:stroke-[#0F121A]" />
                </g>
              );
            })}

          {/* Measurement Ruler Profit Calculator Overlay */}
          {rulerActive && rulerStartIdx !== null && (() => {
            const endIdx = rulerEndIdx ?? hoverIdx ?? rulerStartIdx;
            const cA = visibleCandles[rulerStartIdx];
            const cB = visibleCandles[endIdx];
            if (!cA || !cB) return null;
            const x1 = chart.padLeft + rulerStartIdx * chart.stepX + chart.stepX / 2;
            const x2 = chart.padLeft + endIdx * chart.stepX + chart.stepX / 2;
            const y1 = chart.priceToY(cA.close);
            const y2 = chart.priceToY(cB.close);
            const pct = ((cB.close - cA.close) / cA.close) * 100;
            const estProfit = cashBalance * (pct / 100);
            const boxX = Math.min(x1, x2);
            const boxY = Math.min(y1, y2);
            const col = pct >= 0 ? '#10B981' : '#EF4444';
            return (
              <g className="pointer-events-none">
                <rect x={boxX} y={boxY} width={Math.max(2, Math.abs(x2 - x1))} height={Math.max(2, Math.abs(y2 - y1))} fill={col} fillOpacity="0.14" stroke={col} strokeWidth="1" strokeDasharray="3 2" />
                <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={col} strokeWidth="1.4" />
                <rect x={boxX + Math.abs(x2 - x1) / 2 - 54} y={Math.max(chart.padTop, boxY - 22)} width="108" height="18" rx="4" fill={col} />
                <text x={boxX + Math.abs(x2 - x1) / 2} y={Math.max(chart.padTop + 12, boxY - 10)} textAnchor="middle" className="fill-white font-mono text-[7.5px] font-bold tabular-nums">
                  {pct >= 0 ? '+' : ''}{pct.toFixed(2)}% ({estProfit >= 0 ? '+' : ''}${estProfit.toFixed(2)})
                </text>
              </g>
            );
          })()}

          {/* X-axis timestamps */}
          {[0, Math.floor(visibleCandles.length / 3), Math.floor((visibleCandles.length * 2) / 3), visibleCandles.length - 1].map((idx) => {
            const c = visibleCandles[idx];
            if (!c) return null;
            const cx = chart.padLeft + idx * chart.stepX + chart.stepX / 2;
            return (
              <text
                key={`x-${idx}`}
                x={cx}
                y={chart.h - 4}
                textAnchor={idx === 0 ? 'start' : idx === visibleCandles.length - 1 ? 'end' : 'middle'}
                className="fill-slate-400 dark:fill-slate-500 font-mono text-[8.5px]"
              >
                {c.time}
              </text>
            );
          })}
        </svg>
        </>
        )}
      </div>

      {/* Quick Paper-Trade Execution Bar (Executes at LIVE exchange market price) */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 mt-1 border-t border-[#F0F2F5] dark:border-[#1E2433] shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={buy100Disabled}
            onClick={() => onPaperBuy(token, 100)}
            className="px-3 py-1.5 rounded-lg text-[10.5px] font-mono font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            Buy $100
          </button>
          <button
            type="button"
            disabled={buy500Disabled}
            onClick={() => onPaperBuy(token, 500)}
            className="px-3 py-1.5 rounded-lg text-[10.5px] font-mono font-semibold bg-slate-900 hover:bg-slate-800 text-white dark:bg-emerald-500/15 dark:text-emerald-300 dark:border dark:border-emerald-500/30 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            Buy $500
          </button>
          <button
            type="button"
            disabled={!openPosition}
            onClick={() => openPosition && onClosePosition(openPosition.id)}
            className="px-3 py-1.5 rounded-lg text-[10.5px] font-mono font-semibold border border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10 disabled:opacity-35 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            Close Position
          </button>
        </div>

        <span className="text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
          Cash ${cashBalance.toFixed(2)} · {volumeProfile.pocPrice > 0 ? `POC ${formatPrice(volumeProfile.pocPrice)}` : token.exchangeLabel}
        </span>
      </div>
    </section>
  );
}
