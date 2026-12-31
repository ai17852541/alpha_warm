import { useEffect, useMemo, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import type { ClosedTrade, FeedLogEntry, LogLevel, TokenCandidate } from '../types/terminal';
import { formatCompactUsd, formatSignedPct, formatSignedUsd } from '../utils/formatters';
import { TokenAvatar } from './TokenAvatar';

interface ClosedAndFeedProps {
  closedTrades: ClosedTrade[];
  tokensById: Record<string, TokenCandidate>;
  logs: FeedLogEntry[];
  onSelectToken: (tokenId: string) => void;
  onClearLogs: () => void;
  onExportCsv: () => void;
}

type LogFilter = 'ALL' | 'BUY' | 'SELL' | 'PASS' | 'SKIP';

const LOG_LEVEL_STYLE: Record<LogLevel, string> = {
  BUY: 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/25',
  SELL: 'bg-sky-50 text-sky-700 border border-sky-200 dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/25',
  PASS: 'bg-emerald-50 text-emerald-700 border border-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20',
  SKIP: 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-400 dark:border-rose-500/25',
  ALERT: 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-400 dark:border-rose-500/25',
  SCAN: 'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/25',
  INFO: 'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

const LOG_FILTERS: LogFilter[] = ['ALL', 'BUY', 'SELL', 'PASS', 'SKIP'];

export function ClosedAndFeed({
  closedTrades,
  tokensById,
  logs,
  onSelectToken,
  onClearLogs,
  onExportCsv,
}: ClosedAndFeedProps) {
  const [logFilter, setLogFilter] = useState<LogFilter>('ALL');
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const feedRef = useRef<HTMLDivElement>(null);

  const visibleLogs = useMemo(() => {
    if (logFilter === 'ALL') return logs;
    return logs.filter((entry) => entry.level === logFilter);
  }, [logs, logFilter]);

  useEffect(() => {
    if (autoScroll && feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [visibleLogs.length, autoScroll]);

  return (
    <div className="space-y-3">
      {/* Closed Trades Horizontal Strip matching video */}
      <section className="bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h2 className="text-[10.5px] font-mono font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
            Closed trades
          </h2>

          <div className="flex items-center gap-2.5">
            <span className="text-[10px] font-mono tabular-nums text-slate-400">
              {closedTrades.length} settled
            </span>
            <button
              type="button"
              disabled={closedTrades.length === 0}
              onClick={onExportCsv}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold border border-[#E6E8EC] dark:border-[#232A3C] text-slate-500 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#141824] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
            >
              <Download className="w-2.5 h-2.5" />
              CSV
            </button>
          </div>
        </div>

        {closedTrades.length === 0 ? (
          <div className="py-2.5 text-[11px] font-mono text-slate-400 dark:text-slate-500">
            no closed trades yet
          </div>
        ) : (
          <div className="flex items-stretch gap-2 overflow-x-auto terminal-scroll pb-1">
            {closedTrades.map((trade) => {
              const token = tokensById[trade.tokenId];
              const isWin = trade.pnlUsd >= 0;
              return (
                <button
                  key={trade.id}
                  type="button"
                  onClick={() => onSelectToken(trade.tokenId)}
                  className="shrink-0 min-w-[152px] text-left rounded-xl border border-[#ECEEF2] dark:border-[#232A3C] bg-white dark:bg-[#141824] hover:border-slate-300 dark:hover:border-[#34405B] px-3 py-2 transition-colors shadow-[0_1px_2px_rgba(15,23,42,0.02)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {token && <TokenAvatar token={token} size={18} />}
                      <span className="text-[11.5px] font-bold text-slate-900 dark:text-slate-100">
                        {trade.ticker}
                      </span>
                    </div>
                    <span className="text-[9px] font-mono text-slate-400">{trade.chain}</span>
                  </div>

                  <div className="flex items-baseline justify-between gap-2 mt-1.5 font-mono tabular-nums">
                    <span
                      className={`text-[12px] font-bold ${
                        isWin ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatSignedUsd(trade.pnlUsd)}
                    </span>
                    <span
                      className={`text-[10px] font-semibold ${
                        isWin ? 'text-emerald-500 dark:text-emerald-400/80' : 'text-rose-500 dark:text-rose-400/80'
                      }`}
                    >
                      {formatSignedPct(trade.pnlPct)}
                    </span>
                  </div>

                  <div className="mt-1.5 h-1 rounded-full bg-[#F1F3F5] dark:bg-slate-800 overflow-hidden">
                    <div className={`h-full w-full rounded-full ${isWin ? 'bg-emerald-500' : 'bg-rose-400'}`} />
                  </div>

                  <div className="text-[9px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-1 truncate">
                    {formatCompactUsd(trade.entryMc)} → {formatCompactUsd(trade.exitMc)}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Live Agent Feed matching video */}
      <section className="bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[10.5px] font-mono font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Agent feed
            </h2>
            <div className="flex items-center gap-1 bg-[#F5F6F8] dark:bg-[#141824] p-0.5 rounded-lg">
              {LOG_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setLogFilter(f)}
                  className={`px-2 py-0.5 rounded-md text-[9px] font-mono font-semibold transition-colors ${
                    logFilter === f
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-[#222A3E] dark:text-slate-100'
                      : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 text-[10px] font-mono">
            <button
              type="button"
              onClick={() => setAutoScroll((v) => !v)}
              className={autoScroll ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 hover:text-slate-700'}
            >
              {autoScroll ? 'auto-scroll' : 'paused scroll'}
            </button>
            <button
              type="button"
              onClick={onClearLogs}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
            >
              clear
            </button>
          </div>
        </div>

        <div
          ref={feedRef}
          className="h-[112px] overflow-y-auto terminal-scroll font-mono text-[10.5px] leading-[1.65] space-y-1 pr-1"
        >
          {visibleLogs.length === 0 ? (
            <div className="text-slate-400 dark:text-slate-500 py-6 text-center">
              waiting for next swarm tick…
            </div>
          ) : (
            visibleLogs.map((entry) => (
              <div
                key={entry.id}
                className="flex items-baseline gap-2 px-1 py-0.5 rounded hover:bg-[#F7F8FA] dark:hover:bg-[#141824] transition-colors"
              >
                <span className="text-slate-300 dark:text-slate-600 tabular-nums shrink-0">
                  {entry.time}
                </span>
                <span className={`px-1.5 py-px rounded text-[8.5px] font-bold tracking-wider shrink-0 ${LOG_LEVEL_STYLE[entry.level]}`}>
                  {entry.level}
                </span>
                <span className="text-slate-400 shrink-0">{entry.chain}</span>
                <span className="text-slate-600 dark:text-slate-300 truncate">
                  {entry.ticker ? <strong className="text-slate-900 dark:text-slate-100">${entry.ticker} </strong> : null}
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-2 px-1 text-[10px] font-mono text-slate-400 dark:text-slate-500">
        <span>simulated paper execution · no real funds</span>
        <span>ALPHA SWARM · multi-chain terminal</span>
      </footer>
    </div>
  );
}
