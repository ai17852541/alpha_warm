import { useCallback, useEffect, useState } from 'react';
import { Activity, Plus, RefreshCw, XCircle } from 'lucide-react';
import {
  closeTrackedSignal,
  createTrackedSignal,
  fetchTrackedSignals,
  type SignalWatcherHealth,
  type TrackedSignal,
} from '../services/telegram';
import type { Timeframe, TokenCandidate } from '../types/terminal';
import { formatPrice } from '../utils/formatters';
import {
  buildDeltaRiverComment,
  DEFAULT_SIGNAL_SL_PCT,
  DEFAULT_SIGNAL_TP_PCT,
  estimateVolatilityPct,
} from '../utils/orderFlow';

interface SignalLifecyclePanelProps {
  selectedToken: TokenCandidate;
  timeframe: Timeframe;
  onNotify: (msg: string, tone: 'emerald' | 'rose' | 'info') => void;
}

export function SignalLifecyclePanel({
  selectedToken,
  timeframe,
  onNotify,
}: SignalLifecyclePanelProps) {
  const [signals, setSignals] = useState<TrackedSignal[]>([]);
  const [counts, setCounts] = useState({ pending: 0, active: 0, closed: 0, total: 0 });
  const [watcher, setWatcher] = useState<SignalWatcherHealth | null>(null);
  const [queueDepth, setQueueDepth] = useState(0);
  const [showClosed, setShowClosed] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchTrackedSignals(showClosed);
    if (!res) return;
    setSignals(res.signals);
    setCounts(res.counts);
    setWatcher(res.watcher);
    setQueueDepth(res.queueDepth);
  }, [showClosed]);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => {
      void load();
    }, 5_000);
    return () => window.clearInterval(id);
  }, [load]);

  const handleTrackSelected = async (side: 'LONG' | 'SHORT') => {
    setBusyId(`new-${side}`);
    try {
      const volPct = estimateVolatilityPct(selectedToken.candles[timeframe] ?? []);
      const comment = buildDeltaRiverComment({
        category: 'GOSHA',
        pattern: 'ABSORPTION',
        side: side === 'LONG' ? 'BUY' : 'SELL',
        volumeMult: Math.max(1.1, selectedToken.volume24h > 0 ? 1.6 : 1.2),
        initiativeRatio: 1.4,
        divergences: [],
      });
      const res = await createTrackedSignal({
        pair: `${selectedToken.ticker}/${selectedToken.quoteTicker}`,
        ticker: selectedToken.ticker,
        quoteTicker: selectedToken.quoteTicker,
        chain: selectedToken.chain,
        exchange: selectedToken.exchange,
        exchangeLabel: selectedToken.exchangeLabel,
        timeframe,
        side,
        entryPrice: selectedToken.price,
        confluenceScore: selectedToken.safety.confidenceScore || 75,
        volatilityPct: volPct,
        slPct: DEFAULT_SIGNAL_SL_PCT,
        tpPct: DEFAULT_SIGNAL_TP_PCT,
        deltariverComment: comment,
        pairAddress: selectedToken.exchangeKind === 'DEX' ? selectedToken.pairAddress : undefined,
        sendTelegram: true,
      });
      if (res.ok) {
        onNotify(
          `${selectedToken.ticker}/${selectedToken.quoteTicker} ${side} tracked${res.telegramSent ? ' & sent to Telegram' : ''}`,
          'emerald'
        );
        void load();
      } else {
        onNotify(res.error ?? 'Failed to create signal', 'rose');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleClose = async (signalId: string, pairLabel: string) => {
    setBusyId(signalId);
    try {
      const res = await closeTrackedSignal(signalId, 'MANUAL');
      if (res.ok) {
        onNotify(`Closed ${pairLabel} & threaded Telegram reply`, 'info');
        void load();
      } else {
        onNotify(res.error ?? 'Close failed', 'rose');
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 h-full flex flex-col shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Signal lifecycle watcher
          </h2>
          <span
            className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-bold border ${
              watcher?.wsConnected
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30'
                : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30'
            }`}
          >
            {watcher?.wsConnected ? `${watcher.wsMode.toUpperCase()} WS LIVE` : 'REST FALLBACK'}
          </span>
          <span className="text-[10px] font-mono text-slate-400 tabular-nums">
            {counts.pending} pending · {counts.active} active · {counts.closed} closed
            {queueDepth > 0 ? ` · queue ${queueDepth}` : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => void handleTrackSelected('LONG')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-mono font-semibold disabled:opacity-50"
          >
            <Plus className="w-3 h-3" />
            Track {selectedToken.ticker} LONG
          </button>
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => void handleTrackSelected('SHORT')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-mono font-semibold disabled:opacity-50"
          >
            <Plus className="w-3 h-3" />
            Track {selectedToken.ticker} SHORT
          </button>
          <button
            type="button"
            onClick={() => setShowClosed((v) => !v)}
            className="px-2 py-1 rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] text-[10px] font-mono text-slate-600 dark:text-slate-300"
          >
            {showClosed ? 'Hide closed' : 'Show closed'}
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="p-1 rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] text-slate-500 hover:text-slate-900 dark:hover:text-white"
            title="Refresh tracked signals"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {signals.length === 0 ? (
        <div className="py-6 text-center text-[11px] font-mono text-slate-400">
          No persisted signals yet — click Track LONG/SHORT above or Send Top in Telegram signals to start live EP / SL / TP monitoring.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 flex-1 max-h-[340px] overflow-y-auto terminal-scroll pr-1 content-start">
          {signals.map((sig) => {
            const stateTone =
              sig.state === 'ACTIVE'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30'
                : sig.state === 'PENDING'
                  ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30'
                  : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700';

            return (
              <div
                key={sig.signal_id}
                className="rounded-xl border border-[#EEF0F4] dark:border-[#1E2433] bg-[#FAFBFD] dark:bg-[#141824] p-2.5 flex flex-col gap-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-[10.5px] font-mono font-bold text-slate-900 dark:text-slate-100 leading-snug">
                    {sig.formatted_line}
                  </div>
                  <span className={`px-1.5 py-0.5 rounded text-[8.5px] font-mono font-bold border shrink-0 ${stateTone}`}>
                    {sig.state === 'CLOSED' && sig.close_reason ? sig.close_reason : sig.state}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[9.5px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span>Last {sig.last_price ? formatPrice(sig.last_price) : '—'}</span>
                  <span className="text-rose-600 dark:text-rose-400">SL {formatPrice(sig.stop_loss_price)}</span>
                  <span className="text-emerald-600 dark:text-emerald-400">TP {formatPrice(sig.take_profit_price)}</span>
                </div>

                <div className="text-[9.5px] text-slate-500 dark:text-slate-400 leading-snug line-clamp-2">
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">Deltariver comments:</span>{' '}
                  {sig.deltariver_comment}
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#EEF0F4] dark:border-[#1E2433] mt-auto">
                  <div className="flex items-center gap-1 text-[8.5px] font-mono">
                    <span
                      className={`px-1.5 py-0.5 rounded ${
                        sig.ep_sent
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-bold'
                          : 'bg-slate-200/70 dark:bg-slate-800 text-slate-400'
                      }`}
                    >
                      EP
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded ${
                        sig.sl_sent
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-400 font-bold'
                          : 'bg-slate-200/70 dark:bg-slate-800 text-slate-400'
                      }`}
                    >
                      SL
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded ${
                        sig.tp_sent
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-bold'
                          : 'bg-slate-200/70 dark:bg-slate-800 text-slate-400'
                      }`}
                    >
                      TP
                    </span>
                    {sig.telegram_message_id && (
                      <span className="text-sky-600 dark:text-sky-400 ml-1">TG #{sig.telegram_message_id}</span>
                    )}
                  </div>

                  {sig.state !== 'CLOSED' && (
                    <button
                      type="button"
                      disabled={busyId === sig.signal_id}
                      onClick={() => void handleClose(sig.signal_id, sig.pair_label)}
                      className="inline-flex items-center gap-1 text-[9px] font-mono font-semibold text-rose-600 hover:text-rose-700 disabled:opacity-40"
                    >
                      <XCircle className="w-3 h-3" />
                      Close
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
