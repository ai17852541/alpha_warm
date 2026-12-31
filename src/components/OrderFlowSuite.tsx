import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { OrderBookSnapshot, RealTrade, Timeframe, TokenCandidate } from '../types/terminal';
import { formatCompactUsd, formatPrice } from '../utils/formatters';
import {
  buildFootprintBars,
  computeFootprintTelemetry,
  computeIndicators,
  detectFvgZones,
  extractOrderFlowSignals,
  runGoshaAnalyzer,
} from '../utils/orderFlow';

interface OrderFlowSuiteProps {
  token: TokenCandidate;
  timeframe: Timeframe;
  realTrades: RealTrade[];
  orderBook: OrderBookSnapshot | null;
  isDark: boolean;
  onDomClickOrder: (price: number, side: 'ask' | 'bid') => void;
}

type OscillatorTab = 'delta' | 'cvd' | 'rsi' | 'macd' | 'cci' | 'stoch';
type TapeTab = 'signals' | 'prints';

const OSC_TABS: { id: OscillatorTab; label: string }[] = [
  { id: 'delta', label: 'Delta' },
  { id: 'cvd', label: 'CVD' },
  { id: 'rsi', label: 'RSI 14' },
  { id: 'macd', label: 'MACD' },
  { id: 'cci', label: 'CCI 20' },
  { id: 'stoch', label: 'Stoch' },
];

export function OrderFlowSuite({
  token,
  timeframe,
  realTrades,
  orderBook,
  isDark,
  onDomClickOrder,
}: OrderFlowSuiteProps) {
  const [oscTab, setOscTab] = useState<OscillatorTab>('cvd');
  const [cvdMode, setCvdMode] = useState<'session' | 'rolling12'>('session');
  const [tapeTab, setTapeTab] = useState<TapeTab>('prints');

  const candles = token.candles[timeframe] ?? [];

  const { indicators, signals, telemetry, latestDelta, latestCvd, avgTradeUsd } = useMemo(() => {
    const fp = buildFootprintBars(candles, realTrades, 8);
    const ind = computeIndicators(candles, fp, cvdMode);
    const gosha = runGoshaAnalyzer(fp, ind, 5, 1.05);
    const fvgs = detectFvgZones(candles);
    const sigs = extractOrderFlowSignals(fp, ind, gosha, fvgs);
    const tel = computeFootprintTelemetry(fp, ind);
    const last = ind[ind.length - 1];
    const avg =
      realTrades.length > 0
        ? realTrades.reduce((s, t) => s + t.sizeUsd, 0) / realTrades.length
        : 0;
    return {
      indicators: ind,
      signals: sigs,
      telemetry: tel,
      latestDelta: last?.delta ?? 0,
      latestCvd: last?.cvd ?? 0,
      avgTradeUsd: avg,
    };
  }, [candles, realTrades, cvdMode]);

  const axisColor = isDark ? '#64748B' : '#94A3B8';
  const gridStroke = isDark ? '#1E2433' : '#ECEEF2';
  const divergence = signals.find((s) => s.kind.endsWith('_DIV'));

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
      {/* Left: Real Oscillator & Divergence Chart */}
      <div className="lg:col-span-6 bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 flex flex-col min-h-[252px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Order flow &amp; oscillators
            </h2>
            {divergence && (
              <span
                className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold border ${
                  divergence.side === 'BULL'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/25'
                    : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-400 dark:border-rose-500/25'
                }`}
              >
                {divergence.kind.replace('_', ' ')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 bg-[#F4F5F7] dark:bg-[#151A26] p-0.5 rounded-lg overflow-x-auto">
            {OSC_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setOscTab(t.id)}
                className={`px-2 py-0.5 rounded-md text-[9.5px] font-mono font-semibold transition-colors whitespace-nowrap ${
                  oscTab === t.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#232B3F] dark:text-cyan-300'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[10.5px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mb-2 shrink-0">
          <span>
            Bar Δ{' '}
            <strong className={latestDelta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
              {latestDelta >= 0 ? '+' : '-'}
              {formatCompactUsd(Math.abs(latestDelta)).replace('$', '')}
            </strong>
          </span>
          <span>
            ΔZ{' '}
            <strong
              className={
                telemetry.deltaZ >= 1.2
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : telemetry.deltaZ <= -1.2
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-900 dark:text-slate-100'
              }
            >
              {telemetry.deltaZ >= 0 ? '+' : ''}
              {telemetry.deltaZ.toFixed(1)}
            </strong>
          </span>
          <span>
            CVD{' '}
            <strong className={latestCvd >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
              {latestCvd >= 0 ? '+' : '-'}
              {formatCompactUsd(Math.abs(latestCvd)).replace('$', '')}
            </strong>
          </span>
          <span>
            VWAP{' '}
            <strong className="text-cyan-600 dark:text-cyan-400">
              {telemetry.vwapDistPct >= 0 ? '+' : ''}
              {telemetry.vwapDistPct.toFixed(2)}%
            </strong>
          </span>
          <span>
            RSI <strong className="text-slate-900 dark:text-slate-100">{indicators[indicators.length - 1]?.rsi.toFixed(1) ?? '—'}</strong>
          </span>
          {typeof token.openInterestUsd === 'number' && token.openInterestUsd > 0 && (
            <span title={`Live Perp OI (${token.perpSource ?? 'Bybit/OKX'})`}>
              OI <strong className="text-slate-900 dark:text-slate-100">{formatCompactUsd(token.openInterestUsd)}</strong>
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
          {telemetry.stackedCount >= 2 && (
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                telemetry.stackedSide === 'BUY'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
              }`}
            >
              {telemetry.stackedCount}× {telemetry.stackedSide}
            </span>
          )}
          {telemetry.trappedSide !== 'NONE' && (
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">
              TRAPPED {telemetry.trappedSide}
            </span>
          )}
          {oscTab === 'cvd' && (
            <button
              type="button"
              onClick={() => setCvdMode((m) => (m === 'session' ? 'rolling12' : 'session'))}
              className="px-1.5 py-0.5 rounded border border-[#E6E8EC] dark:border-[#242B3E] text-[9px] font-bold hover:text-slate-900 dark:hover:text-white"
              title="Switch CumDelta mode (Session vs Rolling 12-bar)"
            >
              {cvdMode === 'session' ? 'Session' : '12-bar'}
            </button>
          )}
          <span
            className="ml-auto text-[10px] text-slate-400"
            title="Live tick-recorded footprint bars vs total candles"
          >
            Ticks {telemetry.realPrintBars}/{telemetry.totalBars} · POC {telemetry.pocTrend === 'STEPPING_UP' ? '↑' : telemetry.pocTrend === 'STEPPING_DOWN' ? '↓' : '≈'}
          </span>
        </div>

        <div className="flex-1 min-h-[168px] w-full">
          {indicators.length === 0 ? (
            <div className="h-full flex items-center justify-center text-[11px] font-mono text-slate-400">
              Loading live {token.exchangeLabel} candles…
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              {oscTab === 'delta' ? (
                <BarChart data={indicators} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} minTickGap={30} />
                  <YAxis tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} width={44} tickFormatter={(v) => formatCompactUsd(Number(v)).replace('$', '')} />
                  <ReferenceLine y={0} stroke={gridStroke} />
                  <Tooltip contentStyle={{ fontSize: 10, fontFamily: 'JetBrains Mono, monospace', borderRadius: 10, borderColor: gridStroke, background: isDark ? '#121622' : '#ffffff' }} />
                  <Bar dataKey="delta" isAnimationActive={false} radius={[2, 2, 0, 0]}>
                    {indicators.map((entry, idx) => (
                      <Cell key={idx} fill={entry.delta >= 0 ? '#10B981' : '#EF4444'} fillOpacity={0.85} />
                    ))}
                  </Bar>
                </BarChart>
              ) : oscTab === 'cvd' ? (
                <AreaChart data={indicators} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                  <defs>
                    <linearGradient id="cvdGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={latestCvd >= 0 ? '#10B981' : '#EF4444'} stopOpacity={0.22} />
                      <stop offset="100%" stopColor={latestCvd >= 0 ? '#10B981' : '#EF4444'} stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} minTickGap={30} />
                  <YAxis tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} width={46} tickFormatter={(v) => formatCompactUsd(Number(v)).replace('$', '')} />
                  <ReferenceLine y={0} stroke={gridStroke} strokeDasharray="3 3" />
                  <Tooltip contentStyle={{ fontSize: 10, fontFamily: 'JetBrains Mono, monospace', borderRadius: 10, borderColor: gridStroke, background: isDark ? '#121622' : '#ffffff' }} />
                  <Area type="monotone" dataKey="cvd" stroke={latestCvd >= 0 ? '#10B981' : '#EF4444'} strokeWidth={2} fill="url(#cvdGrad)" isAnimationActive={false} />
                </AreaChart>
              ) : oscTab === 'rsi' ? (
                <LineChart data={indicators} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} minTickGap={30} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} width={36} />
                  <ReferenceLine y={70} stroke="#EF4444" strokeDasharray="3 3" strokeOpacity={0.6} />
                  <ReferenceLine y={30} stroke="#10B981" strokeDasharray="3 3" strokeOpacity={0.6} />
                  <Tooltip contentStyle={{ fontSize: 10, fontFamily: 'JetBrains Mono, monospace', borderRadius: 10, borderColor: gridStroke, background: isDark ? '#121622' : '#ffffff' }} />
                  <Line type="monotone" dataKey="rsi" stroke="#8B5CF6" strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              ) : oscTab === 'macd' ? (
                <ComposedChart data={indicators} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} minTickGap={30} />
                  <YAxis tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} width={40} />
                  <ReferenceLine y={0} stroke={gridStroke} />
                  <Tooltip contentStyle={{ fontSize: 10, fontFamily: 'JetBrains Mono, monospace', borderRadius: 10, borderColor: gridStroke, background: isDark ? '#121622' : '#ffffff' }} />
                  <Bar dataKey="macdHist" isAnimationActive={false}>
                    {indicators.map((entry, idx) => (
                      <Cell key={idx} fill={entry.macdHist >= 0 ? '#10B981' : '#EF4444'} fillOpacity={0.55} />
                    ))}
                  </Bar>
                  <Line type="monotone" dataKey="macd" stroke="#0EA5E9" strokeWidth={1.8} dot={false} isAnimationActive={false} />
                  <Line type="monotone" dataKey="macdSignal" stroke="#F59E0B" strokeWidth={1.4} dot={false} isAnimationActive={false} />
                </ComposedChart>
              ) : oscTab === 'cci' ? (
                <LineChart data={indicators} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} minTickGap={30} />
                  <YAxis domain={[-220, 220]} tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} width={40} />
                  <ReferenceLine y={100} stroke="#EF4444" strokeDasharray="3 3" strokeOpacity={0.6} />
                  <ReferenceLine y={-100} stroke="#10B981" strokeDasharray="3 3" strokeOpacity={0.6} />
                  <Tooltip contentStyle={{ fontSize: 10, fontFamily: 'JetBrains Mono, monospace', borderRadius: 10, borderColor: gridStroke, background: isDark ? '#121622' : '#ffffff' }} />
                  <Line type="monotone" dataKey="cci" stroke="#D97757" strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              ) : (
                <LineChart data={indicators} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} minTickGap={30} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 9, fill: axisColor, fontFamily: 'JetBrains Mono, monospace' }} axisLine={false} tickLine={false} width={36} />
                  <ReferenceLine y={80} stroke="#EF4444" strokeDasharray="3 3" strokeOpacity={0.55} />
                  <ReferenceLine y={20} stroke="#10B981" strokeDasharray="3 3" strokeOpacity={0.55} />
                  <Tooltip contentStyle={{ fontSize: 10, fontFamily: 'JetBrains Mono, monospace', borderRadius: 10, borderColor: gridStroke, background: isDark ? '#121622' : '#ffffff' }} />
                  <Line type="monotone" dataKey="stochK" stroke="#0EA5E9" strokeWidth={1.8} dot={false} isAnimationActive={false} />
                  <Line type="monotone" dataKey="stochD" stroke="#F59E0B" strokeWidth={1.4} dot={false} isAnimationActive={false} />
                </LineChart>
              )}
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Middle: 100% Real Level-2 DOM Ladder */}
      <div className="lg:col-span-3 bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 flex flex-col min-h-[252px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-center justify-between gap-2 mb-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
              DOM ladder
            </h2>
            {orderBook?.supported && (
              <span className="text-[9px] font-mono text-slate-400">{orderBook.source}</span>
            )}
          </div>
          {orderBook?.supported && (
            <span
              className={`text-[10px] font-mono font-bold tabular-nums ${
                orderBook.imbalancePct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {orderBook.imbalancePct >= 0 ? '+' : ''}
              {orderBook.imbalancePct.toFixed(1)}% imb
            </span>
          )}
        </div>

        {!orderBook ? (
          <div className="flex-1 flex items-center justify-center text-[11px] font-mono text-slate-400">
            Loading L2 order book…
          </div>
        ) : !orderBook.supported ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-3 gap-2">
            <span className="px-2 py-0.5 rounded text-[9.5px] font-mono font-bold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {orderBook.source}
            </span>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              {orderBook.reason ?? 'No central limit order book for this AMM pool.'}
            </p>
            {token.liquidity !== null && (
              <div className="text-[10.5px] font-mono text-slate-700 dark:text-slate-200 mt-1">
                Pool Reserve: <strong>{formatCompactUsd(token.liquidity)}</strong>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 text-[9px] font-mono uppercase tracking-wider text-slate-400 pb-1 border-b border-[#F0F2F5] dark:border-[#1E2433]">
              <span>Price</span>
              <span className="text-right">USD</span>
              <span className="text-right">Cum</span>
            </div>

            <div className="flex-1 flex flex-col justify-between py-1 font-mono text-[10px] tabular-nums">
              <div className="space-y-0.5">
                {orderBook.asks.slice(-5).map((lvl, idx) => {
                  const safeMax = orderBook.maxCumulative > 0 ? orderBook.maxCumulative : 1;
                  const depthPct = Math.min(100, (lvl.cumulative / safeMax) * 100);
                  return (
                    <button
                      key={`ask-${idx}`}
                      type="button"
                      onClick={() => onDomClickOrder(lvl.price, 'ask')}
                      className="w-full relative grid grid-cols-3 items-center px-1 py-0.5 rounded hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors text-left"
                      title="Click to route paper order at this ask level"
                    >
                      <span
                        className="absolute right-0 top-0 bottom-0 bg-rose-500/10 dark:bg-rose-500/15 rounded-r pointer-events-none"
                        style={{ width: `${depthPct}%` }}
                      />
                      <span className="relative text-rose-600 dark:text-rose-400 font-semibold">{formatPrice(lvl.price)}</span>
                      <span className="relative text-right text-slate-700 dark:text-slate-300">{formatCompactUsd(lvl.sizeUsd)}</span>
                      <span className="relative text-right text-slate-400">{formatCompactUsd(lvl.cumulative)}</span>
                    </button>
                  );
                })}
              </div>

              <div className="my-1 px-2 py-0.5 rounded-md bg-[#F5F6F8] dark:bg-[#141824] flex items-center justify-between text-[9.5px] font-mono">
                <span className="font-bold text-slate-900 dark:text-slate-100">{formatPrice(token.price)}</span>
                <span className="text-slate-400">spread {orderBook.spreadPct.toFixed(3)}%</span>
              </div>

              <div className="space-y-0.5">
                {orderBook.bids.slice(0, 5).map((lvl, idx) => {
                  const safeMax = orderBook.maxCumulative > 0 ? orderBook.maxCumulative : 1;
                  const depthPct = Math.min(100, (lvl.cumulative / safeMax) * 100);
                  return (
                    <button
                      key={`bid-${idx}`}
                      type="button"
                      onClick={() => onDomClickOrder(lvl.price, 'bid')}
                      className="w-full relative grid grid-cols-3 items-center px-1 py-0.5 rounded hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition-colors text-left"
                      title="Click to route paper order at this bid level"
                    >
                      <span
                        className="absolute right-0 top-0 bottom-0 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-r pointer-events-none"
                        style={{ width: `${depthPct}%` }}
                      />
                      <span className="relative text-emerald-600 dark:text-emerald-400 font-semibold">{formatPrice(lvl.price)}</span>
                      <span className="relative text-right text-slate-700 dark:text-slate-300">{formatCompactUsd(lvl.sizeUsd)}</span>
                      <span className="relative text-right text-slate-400">{formatCompactUsd(lvl.cumulative)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Right: 100% Real Executed Trade Prints & Automated Structure Signals */}
      <div className="lg:col-span-3 bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 flex flex-col min-h-[252px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-center justify-between gap-2 mb-2 shrink-0">
          <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Live prints &amp; signals
          </h2>
          <div className="flex items-center gap-0.5 bg-[#F4F5F7] dark:bg-[#151A26] p-0.5 rounded-lg">
            {([
              { id: 'prints', label: 'Tape' },
              { id: 'signals', label: 'Signals' },
            ] as { id: TapeTab; label: string }[]).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTapeTab(t.id)}
                className={`px-2 py-0.5 rounded-md text-[9.5px] font-mono font-semibold transition-colors whitespace-nowrap ${
                  tapeTab === t.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#232B3F] dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto terminal-scroll space-y-1.5 pr-1 max-h-[192px]">
          {tapeTab === 'prints' ? (
            realTrades.length === 0 ? (
              <div className="py-10 text-center text-[11px] font-mono text-slate-400">
                Loading real exchange trades…
              </div>
            ) : (
              realTrades.slice(0, 28).map((tr) => {
                const isBig = avgTradeUsd > 0 && tr.sizeUsd >= avgTradeUsd * 2.2;
                return (
                  <div
                    key={tr.id}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1 font-mono text-[10px] tabular-nums ${
                      isBig
                        ? tr.side === 'BUY'
                          ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/25 dark:bg-emerald-500/10'
                          : 'border-rose-200 bg-rose-50/70 dark:border-rose-500/25 dark:bg-rose-500/10'
                        : 'border-[#F0F2F5] dark:border-[#1E2433] bg-[#FAFBFD] dark:bg-[#141824]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[8.5px] font-bold ${
                          tr.side === 'BUY'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {tr.side}
                      </span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                        {formatCompactUsd(tr.sizeUsd)}
                      </span>
                      {isBig && <span className="text-[8.5px] text-amber-600 dark:text-amber-400 font-bold">★</span>}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-slate-600 dark:text-slate-300">{formatPrice(tr.price)}</div>
                      <div className="text-[8.5px] text-slate-400">{tr.time}</div>
                    </div>
                  </div>
                );
              })
            )
          ) : signals.length === 0 ? (
            <div className="py-10 text-center text-[11px] font-mono text-slate-400">
              No structure signals in window
            </div>
          ) : (
            signals.map((sig) => (
              <div
                key={sig.id}
                className="rounded-xl border border-[#F0F2F5] dark:border-[#1E2433] bg-[#FAFBFD] dark:bg-[#141824] px-2.5 py-1.5"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    className={`text-[10.5px] font-bold truncate ${
                      sig.side === 'BULL'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : sig.side === 'BEAR'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {sig.title}
                  </span>
                  <span className="text-[9.5px] font-mono text-slate-400 shrink-0">{sig.time}</span>
                </div>
                <div className="text-[9.5px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {sig.detail}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
