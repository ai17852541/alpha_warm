import { useCallback, useEffect, useMemo, useState } from 'react';
import { BellRing, Check, Copy, RefreshCw, Send, SlidersHorizontal, Zap } from 'lucide-react';
import {
  createTrackedSignal,
  dispatchSignalBatch,
  fetchTelegramStatus,
  formatGoshaTelegramMessage,
  scanMultiExchangeSignals,
  sendTelegramSignal,
  updateTelegramAutoConfig,
  type ServerGeneratedSignal,
  type TelegramStatus,
} from '../services/telegram';
import type { Chain, ExchangeId, RealTrade, Timeframe, TokenCandidate } from '../types/terminal';
import { formatCompactUsd, formatPrice } from '../utils/formatters';
import {
  buildDeltaRiverComment,
  buildFootprintBars,
  computeAutoLeverage,
  computeDivergenceMatrix,
  computeFootprintTelemetry,
  computeIndicators,
  DEFAULT_SIGNAL_SL_PCT,
  DEFAULT_SIGNAL_TP_PCT,
  detectFvgZones,
  estimateVolatilityPct,
  evaluateSignalQualityGate,
  formatTelegramSignalHtml,
  runGoshaAnalyzer,
} from '../utils/orderFlow';
import type { StrategyConfig } from './StrategyDrawer';

interface GoshaTelegramPanelProps {
  token: TokenCandidate;
  timeframe: Timeframe;
  realTrades: RealTrade[];
  strategy: StrategyConfig;
  goshaDepth: number;
  goshaMinVol: number;
  onGoshaDepthChange: (v: number) => void;
  onGoshaMinVolChange: (v: number) => void;
  onLogSignal: (ticker: string, chain: TokenCandidate['chain'], msg: string, isAlert?: boolean) => void;
  onNotify: (msg: string, tone: 'emerald' | 'rose' | 'info') => void;
}

interface DispatchLogItem {
  id: string;
  time: string;
  label: string;
  status: 'SENT' | 'SKIP' | 'ERR' | 'COPIED';
  detail: string;
}

export function GoshaTelegramPanel({
  token,
  timeframe,
  realTrades,
  strategy,
  goshaDepth,
  goshaMinVol,
  onGoshaDepthChange,
  onGoshaMinVolChange,
  onLogSignal,
  onNotify,
}: GoshaTelegramPanelProps) {
  const [minPrintUsd, setMinPrintUsd] = useState<number>(0);
  const [tgStatus, setTgStatus] = useState<TelegramStatus | null>(null);
  const [autoDispatch, setAutoDispatch] = useState<boolean>(true);
  const [minConfluence, setMinConfluence] = useState<number>(76);
  const [isSending, setIsSending] = useState<boolean>(false);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [localLog, setLocalLog] = useState<DispatchLogItem[]>([]);
  const [marketSignals, setMarketSignals] = useState<ServerGeneratedSignal[]>([]);
  const [scannedMeta, setScannedMeta] = useState<{ markets: number; exchanges: string[] }>({
    markets: 0,
    exchanges: [],
  });

  const syncStatusAndLog = useCallback(async () => {
    const st = await fetchTelegramStatus();
    setTgStatus(st);
    if (typeof st.autoDispatchEnabled === 'boolean') setAutoDispatch(st.autoDispatchEnabled);
    if (typeof st.minConfluence === 'number') setMinConfluence(st.minConfluence);
  }, []);

  const runLiveScan = useCallback(
    async (fresh = false) => {
      setIsScanning(true);
      try {
        const res = await scanMultiExchangeSignals({
          timeframe,
          depth: goshaDepth,
          minVol: goshaMinVol,
          fresh,
        });
        setMarketSignals(res.signals);
        setScannedMeta({ markets: res.scannedMarkets, exchanges: res.exchangesScanned });
        if (fresh) {
          onNotify(
            `Scanned ${res.scannedMarkets} markets · ${res.signals.length} signals generated`,
            res.signals.length > 0 ? 'emerald' : 'info'
          );
        }
      } finally {
        setIsScanning(false);
      }
    },
    [timeframe, goshaDepth, goshaMinVol, onNotify]
  );

  // Initial status check + multi-exchange signal scan
  useEffect(() => {
    void syncStatusAndLog();
    void runLiveScan(false);
  }, [syncStatusAndLog, runLiveScan]);

  // Periodically refresh server status & newly auto-generated signals (every 20s)
  useEffect(() => {
    const id = window.setInterval(() => {
      void syncStatusAndLog();
      void runLiveScan(false);
    }, 20_000);
    return () => window.clearInterval(id);
  }, [syncStatusAndLog, runLiveScan]);

  const candles = token.candles[timeframe] ?? [];

  const { gatedGoshaSignals, gatedFvgs, divMatrix, fpTelemetry, filteredBigCount } = useMemo(() => {
    const fp = buildFootprintBars(candles, realTrades, 8);
    const ind = computeIndicators(candles, fp);
    const gosha = runGoshaAnalyzer(fp, ind, goshaDepth, goshaMinVol);
    const fvgs = detectFvgZones(candles);
    const divs = computeDivergenceMatrix(ind);
    const tel = computeFootprintTelemetry(fp, ind);
    const bigPrints = realTrades.filter((t) => t.sizeUsd >= minPrintUsd).length;
    const isDex = token.exchangeKind === 'DEX';

    const goshaWithGate = gosha.map((sig) => {
      const gate = evaluateSignalQualityGate({
        candles,
        bars: fp,
        indicators: ind,
        divMatrix: divs,
        side: sig.side,
        category: 'GOSHA',
        entryPrice: sig.entryPrice,
        change24h: token.change24h,
        isDex,
        liquidityUsd: token.liquidity,
        volume24hUsd: token.volume24h,
        buys1h: token.safety.buys1h ?? undefined,
        sells1h: token.safety.sells1h ?? undefined,
        candleIndex: sig.candleIndex,
        volumeMult: sig.volumeMult,
        divergences: sig.divergences,
        openInterestUsd: token.openInterestUsd,
        fundingRatePct: token.fundingRatePct,
        oiChangePct: token.oiChangePct,
        perpCvdUsd: token.perpCvdUsd,
      });
      return { sig, gate };
    });

    const fvgsWithGate = fvgs
      .filter((z) => !z.mitigated)
      .map((z) => {
        const side: 'BUY' | 'SELL' = z.side === 'BULL' ? 'BUY' : 'SELL';
        const matchingDivs = divs
          .filter((d) => (side === 'BUY' ? d.state === 'BULL' : d.state === 'BEAR'))
          .map((d) => d.oscillator);
        const gate = evaluateSignalQualityGate({
          candles,
          bars: fp,
          indicators: ind,
          divMatrix: divs,
          side,
          category: 'FVG',
          entryPrice: token.price,
          change24h: token.change24h,
          isDex,
          liquidityUsd: token.liquidity,
          volume24hUsd: token.volume24h,
          buys1h: token.safety.buys1h ?? undefined,
          sells1h: token.safety.sells1h ?? undefined,
          fvgZone: z,
          divergences: matchingDivs,
          openInterestUsd: token.openInterestUsd,
          fundingRatePct: token.fundingRatePct,
          oiChangePct: token.oiChangePct,
          perpCvdUsd: token.perpCvdUsd,
        });
        return { zone: z, gate };
      });

    return {
      gatedGoshaSignals: goshaWithGate,
      gatedFvgs: fvgsWithGate,
      divMatrix: divs,
      fpTelemetry: tel,
      filteredBigCount: bigPrints,
    };
  }, [candles, realTrades, goshaDepth, goshaMinVol, minPrintUsd, token]);

  const addLocalLog = (item: Omit<DispatchLogItem, 'id' | 'time'>) => {
    const d = new Date();
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    setLocalLog((prev) => [{ ...item, id: `${Date.now()}-${Math.random()}`, time }, ...prev].slice(0, 12));
  };

  const mergedLog = useMemo(() => {
    const serverItems: DispatchLogItem[] = (tgStatus?.dispatchLog ?? []).map((e) => ({
      id: `srv-${e.id}`,
      time: e.time,
      label: e.label,
      status: e.status,
      detail: e.detail,
    }));
    const localOnly = localLog.filter((l) => l.status === 'COPIED');
    return [...localOnly, ...serverItems].slice(0, 16);
  }, [tgStatus?.dispatchLog, localLog]);

  const handleDispatch = async (text: string, label: string, dedupeKey: string) => {
    setIsSending(true);
    try {
      const res = await sendTelegramSignal(text, dedupeKey, label);
      if (res.dispatchLog) {
        setTgStatus((prev) => (prev ? { ...prev, dispatchLog: res.dispatchLog } : prev));
      }
      if (res.sent) {
        onLogSignal(token.ticker, token.chain, `Telegram sent: ${label}`);
        onNotify(`Telegram signal sent (${label})`, 'emerald');
        void syncStatusAndLog();
      } else if (res.deduplicated) {
        onNotify('Signal suppressed (already sent within 5m)', 'info');
      } else {
        onNotify(res.error ?? 'Telegram unavailable', 'rose');
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleTrackAndSend = async (params: {
    exchange: ExchangeId;
    exchangeLabel: string;
    chain: Chain;
    pair: string;
    ticker: string;
    quoteTicker: string;
    timeframe: Timeframe;
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    slPct: number;
    tpPct: number;
    confluenceScore: number;
    volatilityPct?: number;
    volumeMult?: number;
    deltariverComment: string;
    pairAddress?: string;
    label: string;
  }) => {
    setIsSending(true);
    try {
      const res = await createTrackedSignal({
        exchange: params.exchange,
        exchangeLabel: params.exchangeLabel,
        chain: params.chain,
        pair: params.pair,
        ticker: params.ticker,
        quoteTicker: params.quoteTicker,
        timeframe: params.timeframe,
        side: params.side,
        entryPrice: params.entryPrice,
        slPct: params.slPct,
        tpPct: params.tpPct,
        confluenceScore: params.confluenceScore,
        volatilityPct: params.volatilityPct,
        volumeMult: params.volumeMult,
        deltariverComment: params.deltariverComment,
        pairAddress: params.pairAddress,
        sendTelegram: true,
      });

      if (res.ok && res.signal) {
        if (res.telegramSent) {
          onLogSignal(token.ticker, token.chain, `Tracked & sent: ${params.label}`);
          onNotify(`Tracked & sent to Telegram (${params.label})`, 'emerald');
        } else if (res.created === false) {
          onNotify(`Already tracked (${params.label})`, 'info');
        } else {
          onNotify(`Tracked live signal (${params.label})`, 'emerald');
        }
        void syncStatusAndLog();
      } else {
        onNotify(res.error ?? 'Failed to track signal', 'rose');
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleBatchSend = async () => {
    setIsSending(true);
    try {
      const res = await dispatchSignalBatch({
        minConfluence,
        maxCount: 3,
        timeframe,
        depth: goshaDepth,
        minVol: goshaMinVol,
        tpPct: DEFAULT_SIGNAL_TP_PCT,
        slPct: DEFAULT_SIGNAL_SL_PCT,
        refresh: true,
      });
      if (res.signals) setMarketSignals(res.signals);
      if (res.dispatchLog) {
        setTgStatus((prev) =>
          prev
            ? {
                ...prev,
                configured: res.configured,
                totalSent: res.totalSent ?? prev.totalSent,
                dispatchLog: res.dispatchLog,
              }
            : prev
        );
      }
      if (!res.configured) {
        onNotify(
          'Add TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID in Secrets to send signals live',
          'rose'
        );
        return;
      }
      if (res.sentCount > 0) {
        onLogSignal(token.ticker, token.chain, `Sent ${res.sentCount} live signal(s) to Telegram`);
        onNotify(`Sent ${res.sentCount} signal(s) to Telegram`, 'emerald');
      } else if (res.failedCount > 0) {
        onNotify(`Failed to send ${res.failedCount} signal(s) — check Telegram log`, 'rose');
      } else {
        onNotify(`No new signals ≥ ${minConfluence}% (${res.skippedCount} skipped/cooldown)`, 'info');
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleToggleAuto = async (enabled: boolean) => {
    setAutoDispatch(enabled);
    await updateTelegramAutoConfig({ enabled, minConfluence, timeframe, depth: goshaDepth, minVol: goshaMinVol });
    onNotify(enabled ? `Auto-send ON (≥ ${minConfluence}%)` : 'Auto-send paused', 'info');
  };

  const handleConfluenceChange = async (val: number) => {
    setMinConfluence(val);
    await updateTelegramAutoConfig({ minConfluence: val });
  };

  const handleCopy = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      addLocalLog({ label, status: 'COPIED', detail: 'Ready to paste in Telegram' });
      onNotify(`Copied ${label} alert`, 'info');
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      onNotify('Clipboard unavailable', 'rose');
    }
  };

  const openFvgs = gatedFvgs;
  const readyCount = marketSignals.filter((s) => s.confluenceScore >= minConfluence).length;

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
      {/* Column 1: DeltaRiver Gosha Analyzer (Dontwanter, Absorption, Hammer, Shooting Star) */}
      <div className="lg:col-span-5 bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 flex flex-col min-h-[290px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Gosha analyzer
            </h2>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-[#FDF2EE] text-[#C2410C] border border-[#D97757]/30 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/30">
              {gatedGoshaSignals.filter((g) => g.gate.approved).length}/{gatedGoshaSignals.length} chart · {marketSignals.length} all
            </span>
          </div>

          <div className="flex items-center gap-2 text-[9.5px] font-mono text-slate-500 dark:text-slate-400">
            <SlidersHorizontal className="w-3 h-3" />
            <label className="inline-flex items-center gap-1">
              Depth
              <select
                value={goshaDepth}
                onChange={(e) => onGoshaDepthChange(Number(e.target.value))}
                className="bg-[#F4F5F7] dark:bg-[#151A26] rounded px-1.5 py-0.5 text-slate-800 dark:text-slate-200 font-semibold focus:outline-none"
              >
                {[3, 4, 5, 6, 8, 10].map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </label>
            <label className="inline-flex items-center gap-1">
              Vol
              <select
                value={goshaMinVol}
                onChange={(e) => onGoshaMinVolChange(Number(e.target.value))}
                className="bg-[#F4F5F7] dark:bg-[#151A26] rounded px-1.5 py-0.5 text-slate-800 dark:text-slate-200 font-semibold focus:outline-none"
              >
                {[0.9, 1.05, 1.25, 1.5, 2.0].map((v) => (
                  <option key={v} value={v}>{v}x</option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {/* Single-trade print filter row */}
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 mb-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <span>Min print filter:</span>
            {[0, 500, 2500, 10000].map((amt) => (
              <button
                key={amt}
                type="button"
                onClick={() => setMinPrintUsd(amt)}
                className={`px-1.5 py-0.5 rounded border transition-colors ${
                  minPrintUsd === amt
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300'
                    : 'border-[#ECEEF2] dark:border-[#22293B] hover:text-slate-700'
                }`}
              >
                {amt === 0 ? 'All' : formatCompactUsd(amt)}
              </button>
            ))}
          </div>
          <span className="tabular-nums">{filteredBigCount} prints</span>
        </div>

        <div className="flex-1 overflow-y-auto terminal-scroll space-y-1.5 pr-1 max-h-[212px]">
          {gatedGoshaSignals.length === 0 ? (
            <div className="py-10 text-center text-[11px] font-mono text-slate-400">
              No Dontwanter / Absorption patterns on {token.ticker} at {goshaMinVol}x vol
            </div>
          ) : (
            gatedGoshaSignals.map(({ sig, gate }) => {
              const isLong = sig.side === 'BUY';
              const effectiveScore = gate.approved
                ? Math.round((sig.confluenceScore + gate.score) / 2)
                : sig.confluenceScore;
              const tpPrice = isLong
                ? sig.entryPrice * (1 + DEFAULT_SIGNAL_TP_PCT / 100)
                : sig.entryPrice * (1 - DEFAULT_SIGNAL_TP_PCT / 100);
              const slPrice = isLong
                ? sig.entryPrice * (1 - DEFAULT_SIGNAL_SL_PCT / 100)
                : sig.entryPrice * (1 + DEFAULT_SIGNAL_SL_PCT / 100);
              const volPct = estimateVolatilityPct(candles);
              const lev = computeAutoLeverage({
                confluenceScore: effectiveScore,
                slPct: DEFAULT_SIGNAL_SL_PCT,
                volatilityPct: volPct,
                isDex: token.exchangeKind === 'DEX',
                volumeMult: sig.volumeMult,
              });
              const comment = buildDeltaRiverComment({
                category: 'GOSHA',
                pattern: sig.pattern,
                side: sig.side,
                volumeMult: sig.volumeMult,
                initiativeRatio: sig.initiativeRatio,
                divergences: sig.divergences,
                depth: goshaDepth,
                deltaZ: gate.deltaZ ?? fpTelemetry.deltaZ,
                stackedCount: gate.stackedCount ?? fpTelemetry.stackedCount,
                trappedSide: gate.trappedSide ?? fpTelemetry.trappedSide,
                vwapDistPct: gate.vwapDistPct ?? fpTelemetry.vwapDistPct,
                openInterestUsd: token.openInterestUsd,
                fundingRatePct: token.fundingRatePct,
                oiChangePct: token.oiChangePct,
                perpCvdUsd: token.perpCvdUsd,
              });
              const tgText = formatGoshaTelegramMessage(
                token,
                timeframe,
                sig,
                DEFAULT_SIGNAL_TP_PCT,
                DEFAULT_SIGNAL_SL_PCT,
                goshaDepth
              );
              return (
                <div
                  key={sig.id}
                  title={gate.approved ? `Gate passed (${effectiveScore}%)` : `Blocked: ${gate.rejectReason}`}
                  className="rounded-xl border border-[#F0F2F5] dark:border-[#1E2433] bg-[#FAFBFD] dark:bg-[#141824] px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[8.5px] font-mono font-bold ${
                          isLong
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {isLong ? 'LONG' : 'SHORT'}
                      </span>
                      <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100 truncate">
                        {token.ticker}/{token.quoteTicker} · {sig.pattern.replace('_', ' ')}
                      </span>
                      <span className="px-1 py-0.5 rounded text-[8.5px] font-mono font-bold bg-sky-500/12 text-sky-700 dark:text-sky-300 shrink-0">
                        {lev.leverage}x
                      </span>
                      <span
                        className={`px-1 py-0.5 rounded text-[8px] font-mono font-bold shrink-0 ${
                          gate.approved
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                            : 'bg-slate-200/70 dark:bg-slate-800 text-slate-400'
                        }`}
                      >
                        {gate.approved ? `${effectiveScore}%` : 'WAIT'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopy(sig.id, tgText, `${token.ticker} ${sig.pattern}`)}
                        title="Copy formatted Telegram signal"
                        className="p-1 rounded border border-[#E6E8EC] dark:border-[#242B3E] text-slate-500 hover:text-slate-900 dark:hover:text-white"
                      >
                        {copiedId === sig.id ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      </button>
                      <button
                        type="button"
                        disabled={isSending}
                        onClick={() => {
                          if (!gate.approved) {
                            onNotify(`Gosha blocked: ${gate.rejectReason}`, 'info');
                            return;
                          }
                          void handleTrackAndSend({
                            exchange: token.exchange,
                            exchangeLabel: token.exchangeLabel,
                            chain: token.chain,
                            pair: token.symbol,
                            ticker: token.ticker,
                            quoteTicker: token.quoteTicker,
                            timeframe,
                            side: isLong ? 'LONG' : 'SHORT',
                            entryPrice: sig.entryPrice,
                            slPct: DEFAULT_SIGNAL_SL_PCT,
                            tpPct: DEFAULT_SIGNAL_TP_PCT,
                            confluenceScore: effectiveScore,
                            volatilityPct: volPct,
                            volumeMult: sig.volumeMult,
                            deltariverComment: comment,
                            pairAddress: token.pairAddress,
                            label: `${token.ticker} ${sig.pattern}`,
                          });
                        }}
                        title={gate.approved ? 'Track EP/SL/TP & send this signal to Telegram' : `Blocked: ${gate.rejectReason}`}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-white text-[9px] font-mono font-semibold disabled:opacity-50 ${
                          gate.approved
                            ? 'bg-sky-600 hover:bg-sky-700'
                            : 'bg-slate-400 dark:bg-slate-700 cursor-not-allowed'
                        }`}
                      >
                        <Send className="w-2.5 h-2.5" />
                        TG
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[9.5px] font-mono text-slate-600 dark:text-slate-300 mt-1 tabular-nums">
                    <span>Entry <strong>{formatPrice(sig.entryPrice)}</strong></span>
                    <span className="text-rose-600 dark:text-rose-400">SL 6% ({formatPrice(slPrice)})</span>
                    <span className="text-emerald-600 dark:text-emerald-400">TP 12% ({formatPrice(tpPrice)})</span>
                  </div>
                  <div className="text-[9.5px] font-sans text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">DeltaRiver:</span> {comment}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Column 2: 5-Oscillator Divergence Matrix + Open FVG Impulse Levels */}
      <div className="lg:col-span-3 bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 flex flex-col min-h-[290px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100 mb-2 shrink-0">
          Divergence &amp; FVG
        </h2>

        {/* All 5 DeltaRiver Oscillators (CVD, RSI, MACD, CCI, Stoch) */}
        <div className="space-y-1 mb-3 shrink-0">
          {divMatrix.map((d) => (
            <div
              key={d.oscillator}
              className="flex items-center justify-between px-2 py-1 rounded-lg bg-[#FAFBFD] dark:bg-[#141824] border border-[#F0F2F5] dark:border-[#1E2433] text-[10px] font-mono tabular-nums"
            >
              <span className="font-bold text-slate-700 dark:text-slate-200">{d.oscillator}</span>
              <span className="text-slate-400">{d.value}</span>
              <span
                className={`font-bold ${
                  d.state === 'BULL'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : d.state === 'BEAR'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-400'
                }`}
              >
                {d.state === 'NONE' ? 'ALIGNED' : `${d.state} DIV`}
              </span>
            </div>
          ))}
        </div>

        {/* Open Impulse Levels / FVG */}
        <div className="text-[9.5px] font-mono font-bold uppercase tracking-wider text-slate-400 mb-1 shrink-0">
          Open FVG levels ({openFvgs.length})
        </div>
        <div className="flex-1 overflow-y-auto terminal-scroll space-y-1 max-h-[104px]">
          {openFvgs.length === 0 ? (
            <div className="text-[10.5px] font-mono text-slate-400 py-2">All recent gaps mitigated</div>
          ) : (
            openFvgs.slice(-4).reverse().map(({ zone: z, gate }) => (
              <div
                key={z.id}
                title={gate.approved ? `Confirmed setup (${gate.score}%)` : `Blocked: ${gate.rejectReason}`}
                className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg border border-[#F0F2F5] dark:border-[#1E2433] text-[9.5px] font-mono tabular-nums"
              >
                <span className={z.side === 'BULL' ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                  {z.side} {z.sizePct}%
                </span>
                <span className="text-slate-600 dark:text-slate-300 truncate">
                  {formatPrice(z.bottomPrice)}–{formatPrice(z.topPrice)}
                </span>
                <span
                  className={`text-[8px] font-bold px-1 rounded shrink-0 ${
                    gate.approved
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      : 'bg-slate-200/70 dark:bg-slate-800 text-slate-400'
                  }`}
                >
                  {gate.approved ? `${gate.score}%` : 'WAIT'}
                </span>
                <button
                  type="button"
                  disabled={isSending}
                  onClick={() => {
                    if (!gate.approved) {
                      onNotify(`FVG blocked: ${gate.rejectReason}`, 'info');
                      return;
                    }
                    const isLong = z.side === 'BULL';
                    const comment = buildDeltaRiverComment({
                      category: 'FVG',
                      pattern: `${z.side} FVG`,
                      side: isLong ? 'BUY' : 'SELL',
                      volumeMult: gate.volMult,
                      initiativeRatio: gate.volMult,
                      divergences: [],
                      fvgSizePct: z.sizePct,
                      deltaZ: gate.deltaZ ?? fpTelemetry.deltaZ,
                      stackedCount: gate.stackedCount ?? fpTelemetry.stackedCount,
                      trappedSide: gate.trappedSide ?? fpTelemetry.trappedSide,
                      vwapDistPct: gate.vwapDistPct ?? fpTelemetry.vwapDistPct,
                      openInterestUsd: token.openInterestUsd,
                      fundingRatePct: token.fundingRatePct,
                      oiChangePct: token.oiChangePct,
                      perpCvdUsd: token.perpCvdUsd,
                    });
                    void handleTrackAndSend({
                      exchange: token.exchange,
                      exchangeLabel: token.exchangeLabel,
                      chain: token.chain,
                      pair: token.symbol,
                      ticker: token.ticker,
                      quoteTicker: token.quoteTicker,
                      timeframe,
                      side: isLong ? 'LONG' : 'SHORT',
                      entryPrice: token.price,
                      slPct: DEFAULT_SIGNAL_SL_PCT,
                      tpPct: DEFAULT_SIGNAL_TP_PCT,
                      confluenceScore: gate.score,
                      volumeMult: gate.volMult,
                      deltariverComment: comment,
                      pairAddress: token.pairAddress,
                      label: `${token.ticker} ${z.side} FVG`,
                    });
                  }}
                  className={`shrink-0 ${gate.approved ? 'text-sky-600 hover:text-sky-700' : 'text-slate-300 dark:text-slate-600 cursor-not-allowed'}`}
                  title={gate.approved ? 'Track EP/SL/TP & send FVG alert' : `Blocked: ${gate.rejectReason}`}
                >
                  <Send className="w-2.5 h-2.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Column 3: Server-Side Multi-Exchange Signal Engine & Telegram Dispatcher */}
      <div className="lg:col-span-4 bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 flex flex-col min-h-[290px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-center justify-between gap-2 mb-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <BellRing className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              Telegram signals
            </h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-bold border ${
                tgStatus?.configured
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30'
                  : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30'
              }`}
            >
              {tgStatus?.configured ? `BOT READY (${tgStatus.chatPreview})` : 'SECRETS NEEDED'}
            </span>
            <button
              type="button"
              onClick={() => void syncStatusAndLog()}
              title="Refresh Telegram bot status"
              className="p-1 rounded border border-[#E6E8EC] dark:border-[#242B3E] text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
          </div>
        </div>

        {!tgStatus?.configured && (
          <div className="rounded-xl border border-amber-200/80 dark:border-amber-500/25 bg-amber-50/70 dark:bg-amber-500/10 px-2.5 py-1.5 text-[9.5px] font-mono text-amber-800 dark:text-amber-200 mb-2 shrink-0 leading-snug">
            Add <strong>TELEGRAM_BOT_TOKEN</strong> &amp; <strong>TELEGRAM_CHAT_ID</strong> in AI Studio Secrets for automatic bot delivery. {marketSignals.length} live signals queued below.
          </div>
        )}

        {/* Controls row: Auto-send + Scan + Send Top Batch + Test */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 mb-2 shrink-0">
          <label className="inline-flex items-center gap-1.5 text-[10px] font-mono text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={autoDispatch}
              onChange={(e) => void handleToggleAuto(e.target.checked)}
              className="rounded border-slate-300 accent-sky-600"
            />
            Auto ≥
            <select
              value={minConfluence}
              onChange={(e) => void handleConfluenceChange(Number(e.target.value))}
              className="bg-[#F4F5F7] dark:bg-[#151A26] rounded px-1 py-0.5 text-[10px] font-bold"
            >
              {[65, 76, 82, 88].map((c) => (
                <option key={c} value={c}>{c}%</option>
              ))}
            </select>
          </label>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isScanning}
              onClick={() => void runLiveScan(true)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] bg-[#FAFBFD] dark:bg-[#141824] text-slate-700 dark:text-slate-200 text-[9.5px] font-mono font-semibold hover:bg-slate-100 disabled:opacity-50"
            >
              <Zap className={`w-2.5 h-2.5 ${isScanning ? 'animate-pulse text-amber-500' : 'text-amber-500'}`} />
              Scan
            </button>
            <button
              type="button"
              disabled={isSending}
              onClick={() => void handleBatchSend()}
              title="Send top new high-confluence signals across exchanges to Telegram"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[9.5px] font-mono font-semibold disabled:opacity-50 whitespace-nowrap"
            >
              <Send className="w-2.5 h-2.5" />
              Send Top ({readyCount})
            </button>
          </div>
        </div>

        {/* Multi-exchange generated signals queue */}
        <div className="text-[9px] font-mono uppercase tracking-wider text-slate-400 flex items-center justify-between mb-1 shrink-0">
          <span>
            Live queue · {scannedMeta.markets || tgStatus?.scannedMarkets || 0} pairs ({scannedMeta.exchanges.length || tgStatus?.exchangesScanned?.length || 0} exch)
          </span>
          <span className="tabular-nums text-emerald-600 dark:text-emerald-400 font-bold">
            {tgStatus?.totalSent ?? 0} sent
          </span>
        </div>

        <div className="flex-1 overflow-y-auto terminal-scroll space-y-1 max-h-[108px] pr-1 mb-2">
          {marketSignals.length === 0 ? (
            <div className="py-4 text-center text-[10px] font-mono text-slate-400">
              {isScanning ? 'Scanning live exchanges…' : 'Click Scan to generate live signals'}
            </div>
          ) : (
            marketSignals.slice(0, 6).map((s) => (
              <div
                key={s.id}
                className="px-2 py-1.5 rounded-lg bg-[#FAFBFD] dark:bg-[#141824] border border-[#F0F2F5] dark:border-[#1E2433] text-[9.5px] font-mono"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`px-1 py-0.5 rounded text-[8px] font-bold shrink-0 ${
                        s.side === 'BUY'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {s.side === 'BUY' ? 'LONG' : 'SHORT'}
                    </span>
                    <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                      {s.ticker}/{s.quoteTicker}
                    </span>
                    <span className="px-1 py-0.5 rounded text-[8px] font-bold bg-sky-500/12 text-sky-700 dark:text-sky-300 shrink-0">
                      {s.leverage}x
                    </span>
                    <span className="text-slate-400 truncate text-[8.5px]">
                      {s.exchangeLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopy(s.id, s.telegramText, `${s.ticker} ${s.pattern}`)}
                      className="p-0.5 text-slate-400 hover:text-slate-800 dark:hover:text-white"
                      title="Copy signal"
                    >
                      {copiedId === s.id ? <Check className="w-2.5 h-2.5 text-emerald-500" /> : <Copy className="w-2.5 h-2.5" />}
                    </button>
                    <button
                      type="button"
                      disabled={isSending}
                      onClick={() =>
                        void handleTrackAndSend({
                          exchange: s.exchange,
                          exchangeLabel: s.exchangeLabel,
                          chain: s.chain,
                          pair: s.symbol,
                          ticker: s.ticker,
                          quoteTicker: s.quoteTicker,
                          timeframe: s.timeframe,
                          side: s.side === 'BUY' ? 'LONG' : 'SHORT',
                          entryPrice: s.entryPrice,
                          slPct: s.slPct ?? DEFAULT_SIGNAL_SL_PCT,
                          tpPct: s.tpPct ?? DEFAULT_SIGNAL_TP_PCT,
                          confluenceScore: s.confluenceScore,
                          volumeMult: s.volumeMult,
                          deltariverComment: s.deltariverComment,
                          pairAddress: s.pairAddress,
                          label: `${s.ticker} ${s.pattern} (${s.exchangeLabel})`,
                        })
                      }
                      className="text-sky-600 hover:text-sky-700 disabled:opacity-40"
                      title="Track EP/SL/TP & send to Telegram"
                    >
                      <Send className="w-2.5 h-2.5" />
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-[8.5px] mt-0.5 tabular-nums text-slate-600 dark:text-slate-300">
                  <span className="truncate font-semibold">
                    {s.formattedLine ?? `${s.ticker}/${s.quoteTicker} ${s.side === 'BUY' ? 'LONG' : 'SHORT'} · ${s.leverageLabel} · Entry ${formatPrice(s.entryPrice)} · SL ${s.slPct ?? 6}% · TP ${s.tpPct ?? 12}%`}
                  </span>
                </div>
                {s.deltariverComment && (
                  <div className="text-[8.5px] font-sans text-slate-500 dark:text-slate-400 truncate mt-0.5" title={s.deltariverComment}>
                    {s.deltariverComment}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {/* Dispatch status log */}
        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#F0F2F5] dark:border-[#1E2433] shrink-0">
          <span className="text-[9px] font-mono uppercase tracking-wider text-slate-400">
            Delivery log ({mergedLog.length})
          </span>
          <button
            type="button"
            disabled={isSending}
            onClick={() =>
              void handleDispatch(
                formatTelegramSignalHtml({
                  pairLabel: `${token.ticker}/${token.quoteTicker}`,
                  side: token.change24h >= 0 ? 'LONG' : 'SHORT',
                  leverageMode: '8x Isolated (Auto)',
                  exchange: token.exchangeLabel,
                  timeframe,
                  entryPrice: token.price,
                  slPct: DEFAULT_SIGNAL_SL_PCT,
                  tpPct: DEFAULT_SIGNAL_TP_PCT,
                  deltariverComments: `Live test signal connected to ${token.exchangeLabel} · crypto-only scanner active.`,
                }),
                'Test HTML Signal',
                `test:${Math.floor(Date.now() / 10000)}`
              )
            }
            className="text-[9px] font-mono font-semibold text-sky-600 hover:text-sky-700 disabled:opacity-50"
          >
            Send Test
          </button>
        </div>

        {mergedLog.length > 0 && (
          <div className="overflow-y-auto terminal-scroll space-y-1 max-h-[58px] mt-1 pr-1">
            {mergedLog.slice(0, 4).map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 px-1.5 py-0.5 rounded bg-[#FAFBFD] dark:bg-[#141824] text-[9px] font-mono"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`font-bold shrink-0 ${
                      item.status === 'SENT'
                        ? 'text-emerald-600'
                        : item.status === 'COPIED'
                          ? 'text-sky-600'
                          : item.status === 'SKIP'
                            ? 'text-amber-600'
                            : 'text-rose-600'
                    }`}
                  >
                    {item.status}
                  </span>
                  <span className="truncate text-slate-600 dark:text-slate-300">{item.label}</span>
                </div>
                <span className="text-slate-400 shrink-0 tabular-nums">{item.time}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
