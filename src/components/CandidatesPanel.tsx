import { useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ChevronDown } from 'lucide-react';
import type {
  ChainFilter,
  ExchangeFilter,
  ExchangeHealth,
  TokenCandidate,
  TokenStatus,
} from '../types/terminal';
import { formatCompactUsd, formatPrice, formatSignedPct } from '../utils/formatters';
import { TokenAvatar } from './TokenAvatar';

interface CandidatesPanelProps {
  tokens: TokenCandidate[];
  totalCount: number;
  selectedId: string;
  onSelect: (id: string) => void;
  activePositionTokenIds: Set<string>;
  exchanges?: ExchangeHealth[];
  exchangeFilter?: ExchangeFilter;
  onExchangeFilterChange?: (filter: ExchangeFilter) => void;
  chainFilter?: ChainFilter;
  onChainFilterChange?: (filter: ChainFilter) => void;
  isLoading?: boolean;
}

type SortKey = 'vol' | 'score' | 'change' | 'liq';

const CHAIN_OPTIONS: ChainFilter[] = ['ALL', 'BTC', 'SOL', 'ETH', 'BASE', 'BSC', 'ARB'];

const STATUS_TAG_COLORS: Record<TokenStatus, string> = {
  DEPLOYED: 'text-emerald-600 dark:text-emerald-400',
  ANALYZING: 'text-[#D97757] dark:text-orange-400',
  WATCHING: 'text-sky-600 dark:text-sky-400',
  SKIPPED: 'text-rose-500 dark:text-rose-400',
};

const BAR_COLORS: Record<TokenStatus, string> = {
  DEPLOYED: 'bg-emerald-500',
  ANALYZING: 'bg-[#D97757]',
  WATCHING: 'bg-sky-500',
  SKIPPED: 'bg-rose-400',
};

export function CandidatesPanel({
  tokens,
  totalCount,
  selectedId,
  onSelect,
  activePositionTokenIds,
  exchanges = [],
  exchangeFilter = 'ALL',
  onExchangeFilterChange,
  chainFilter = 'ALL',
  onChainFilterChange,
  isLoading = false,
}: CandidatesPanelProps) {
  const [sortBy, setSortBy] = useState<SortKey>('vol');

  const displayedTokens = useMemo(() => {
    return [...tokens].sort((a, b) => {
      switch (sortBy) {
        case 'score':
          return b.safety.confidenceScore - a.safety.confidenceScore;
        case 'change':
          return b.change24h - a.change24h;
        case 'liq':
          return (b.liquidity ?? 0) - (a.liquidity ?? 0);
        case 'vol':
        default:
          return b.volume24h - a.volume24h;
      }
    });
  }, [tokens, sortBy]);

  const activeSelectValue = displayedTokens.some((t) => t.id === selectedId)
    ? selectedId
    : '';

  return (
    <section className="flex flex-col bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 min-h-[372px] lg:h-[404px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex items-center justify-between gap-2 mb-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            Live markets
          </h2>
          <span className="text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-slate-500 whitespace-nowrap">
            {displayedTokens.length}/{totalCount} pairs
          </span>
        </div>

        <label className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
          <ArrowDownWideNarrow className="w-3 h-3 shrink-0" />
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            aria-label="Sort markets"
            className="bg-transparent text-slate-600 dark:text-slate-300 font-semibold focus:outline-none cursor-pointer"
          >
            <option value="vol" className="dark:bg-[#0F121A]">24h Vol</option>
            <option value="score" className="dark:bg-[#0F121A]">Score</option>
            <option value="change" className="dark:bg-[#0F121A]">24h %</option>
            <option value="liq" className="dark:bg-[#0F121A]">Liq</option>
          </select>
        </label>
      </div>

      {/* Live markets dropdown controls: Quick pair jump + Exchange & Chain filters */}
      <div className="space-y-1.5 mb-2.5 shrink-0">
        <div className="relative">
          <select
            value={activeSelectValue}
            onChange={(e) => {
              if (e.target.value) onSelect(e.target.value);
            }}
            aria-label="Select live market pair"
            disabled={displayedTokens.length === 0}
            className="w-full appearance-none rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] bg-[#F4F5F7] dark:bg-[#151A26] pl-2.5 pr-7 py-1.5 text-[11px] font-mono font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#D97757]/40 cursor-pointer disabled:opacity-50"
          >
            {displayedTokens.length === 0 ? (
              <option value="" className="dark:bg-[#0F121A]">
                {isLoading ? 'Loading live pairs…' : 'No matching pairs'}
              </option>
            ) : (
              <>
                {!activeSelectValue && (
                  <option value="" className="dark:bg-[#0F121A]">
                    Jump to pair ({displayedTokens.length})…
                  </option>
                )}
                {displayedTokens.map((t) => (
                  <option key={t.id} value={t.id} className="dark:bg-[#0F121A]">
                    {t.ticker}/{t.quoteTicker} · {t.exchangeLabel} · {formatPrice(t.price)}
                  </option>
                ))}
              </>
            )}
          </select>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
        </div>

        {(onExchangeFilterChange || onChainFilterChange) && (
          <div className="grid grid-cols-2 gap-1.5">
            {onExchangeFilterChange && (
              <div className="relative min-w-0">
                <select
                  value={exchangeFilter}
                  onChange={(e) => onExchangeFilterChange(e.target.value as ExchangeFilter)}
                  aria-label="Filter markets by exchange"
                  className="w-full appearance-none rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] bg-[#F4F5F7] dark:bg-[#151A26] pl-2 pr-6 py-1 text-[10px] font-mono font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#D97757]/40 cursor-pointer truncate"
                >
                  <option value="ALL" className="dark:bg-[#0F121A]">All Exchanges</option>
                  <option value="CEX" className="dark:bg-[#0F121A]">CEX Only</option>
                  <option value="DEX" className="dark:bg-[#0F121A]">DEX / Perp</option>
                  {exchanges.map((ex) => (
                    <option key={ex.id} value={ex.id} className="dark:bg-[#0F121A]">
                      {ex.name} ({ex.pairsCount}){ex.status === 'offline' ? ' • off' : ''}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3 h-3 text-slate-400 pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2" />
              </div>
            )}

            {onChainFilterChange && (
              <div className="relative min-w-0">
                <select
                  value={chainFilter}
                  onChange={(e) => onChainFilterChange(e.target.value as ChainFilter)}
                  aria-label="Filter markets by chain"
                  className="w-full appearance-none rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] bg-[#F4F5F7] dark:bg-[#151A26] pl-2 pr-6 py-1 text-[10px] font-mono font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#D97757]/40 cursor-pointer"
                >
                  {CHAIN_OPTIONS.map((chain) => (
                    <option key={chain} value={chain} className="dark:bg-[#0F121A]">
                      {chain === 'ALL' ? 'All Chains' : chain}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3 h-3 text-slate-400 pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2" />
              </div>
            )}
          </div>
        )}
      </div>

      {isLoading && displayedTokens.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-4 text-xs text-slate-400 font-mono">
          <div className="w-5 h-5 border-2 border-[#D97757]/30 border-t-[#D97757] rounded-full animate-spin mb-2" />
          Connecting to live exchanges…
        </div>
      ) : displayedTokens.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-4 text-xs text-slate-400">
          <p className="font-semibold text-slate-600 dark:text-slate-300">No matching pairs</p>
          <p className="mt-1">Try another exchange, chain, or search query.</p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto terminal-scroll pr-1 space-y-1.5">
          {displayedTokens.map((token) => {
            const isSelected = token.id === selectedId;
            const isOpen = activePositionTokenIds.has(token.id);
            const scorePct = Math.max(8, Math.min(100, token.safety.confidenceScore));

            return (
              <button
                key={token.id}
                type="button"
                onClick={() => onSelect(token.id)}
                className={`w-full text-left rounded-xl px-2.5 py-2 transition-all border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]/50 ${
                  isSelected
                    ? 'bg-[#F7F8FA] dark:bg-[#171C28] border-[#DCE0E6] dark:border-[#2C354D]'
                    : 'bg-white dark:bg-transparent border-[#F0F2F5] dark:border-transparent hover:bg-[#FAFBFD] dark:hover:bg-[#141822]'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <TokenAvatar token={token} size={30} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[12px] font-bold text-slate-900 dark:text-slate-100 truncate">
                          {token.ticker}
                        </span>
                        <span className="text-[9px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
                          {token.chain === 'OTHER' ? token.quoteTicker : token.chain}
                        </span>
                        {isOpen && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" title="Open position" />
                        )}
                      </div>
                      <span className="text-[11px] font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 shrink-0">
                        {formatPrice(token.price)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 mt-0.5">
                      <span className={`text-[9.5px] font-mono font-bold uppercase tracking-wide truncate ${STATUS_TAG_COLORS[token.status]}`}>
                        {token.exchangeLabel}
                      </span>
                      <span
                        className={`text-[9.5px] font-mono font-semibold tabular-nums shrink-0 ${
                          token.change24h >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'
                        }`}
                      >
                        {formatSignedPct(token.change24h)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 mt-1.5 pl-[40px]">
                  <span className="text-[9.5px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                    vol {formatCompactUsd(token.volume24h)}
                  </span>
                  <div className="flex-1 h-1 rounded-full bg-[#F1F3F5] dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-transform duration-300 origin-left ${BAR_COLORS[token.status]}`}
                      style={{ transform: `scaleX(${scorePct / 100})` }}
                    />
                  </div>
                  <span className="text-[9.5px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                    {token.liquidity ? `liq ${formatCompactUsd(token.liquidity)}` : token.exchangeKind}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
