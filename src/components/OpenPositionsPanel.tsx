import { X } from 'lucide-react';
import type { OpenPosition, TokenCandidate } from '../types/terminal';
import { MAX_OPEN_POSITIONS } from '../utils/swarmEngine';
import {
  formatCompactUsd,
  formatPrice,
  formatSignedPct,
  formatSignedUsd,
} from '../utils/formatters';
import { TokenAvatar } from './TokenAvatar';

interface OpenPositionsPanelProps {
  positions: OpenPosition[];
  tokensById: Record<string, TokenCandidate>;
  onSelectToken: (tokenId: string) => void;
  onClosePosition: (positionId: string) => void;
}

export function OpenPositionsPanel({
  positions,
  tokensById,
  onSelectToken,
  onClosePosition,
}: OpenPositionsPanelProps) {
  const slots = Array.from({ length: MAX_OPEN_POSITIONS }, (_, i) => positions[i] ?? null);

  return (
    <section className="flex flex-col bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 min-h-[372px] lg:h-[404px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex items-center justify-between mb-3 shrink-0">
        <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Open positions
        </h2>
        <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
          {positions.length} / {MAX_OPEN_POSITIONS}
        </span>
      </div>

      <div className="flex-1 flex flex-col gap-2.5 overflow-y-auto terminal-scroll">
        {slots.map((pos, idx) => {
          if (!pos) {
            return (
              <div
                key={`empty-slot-${idx}`}
                className="flex-1 min-h-[96px] rounded-xl border border-dashed border-[#E2E5EB] dark:border-[#242B3E] bg-[#FAFBFD] dark:bg-[#0C0F16] flex items-center justify-center text-[11px] font-mono text-slate-300 dark:text-slate-600"
              >
                slot {idx + 1} · free
              </div>
            );
          }

          const token = tokensById[pos.tokenId];
          const pnlPct = ((pos.currentPrice - pos.entryPrice) / pos.entryPrice) * 100;
          const pnlUsd = pos.sizeUsd * (pnlPct / 100);
          const isPositive = pnlUsd >= 0;
          const dotPct = Math.max(8, Math.min(92, 50 + pnlPct * 2.1));

          return (
            <div
              key={pos.id}
              className="flex-1 min-h-[98px] rounded-xl border border-[#ECEEF2] dark:border-[#232A3C] bg-white dark:bg-[#141824] p-3 flex flex-col justify-between transition-colors hover:border-slate-300 dark:hover:border-[#323C55] shadow-[0_1px_2px_rgba(15,23,42,0.02)]"
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectToken(pos.tokenId)}
                  className="flex items-center gap-2 text-left min-w-0 focus-visible:outline-none"
                >
                  {token && <TokenAvatar token={token} size={28} />}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12.5px] font-bold text-slate-900 dark:text-slate-100 truncate">
                        {pos.ticker}
                      </span>
                      <span className="text-[9px] font-mono text-slate-400">
                        {pos.chain}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                      {formatPrice(pos.entryPrice)} → {formatPrice(pos.currentPrice)}
                    </div>
                  </div>
                </button>

                <div className="flex items-start gap-1 shrink-0">
                  <div className="text-right">
                    <div
                      className={`text-[13px] font-mono font-bold tabular-nums leading-tight ${
                        isPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatSignedUsd(pnlUsd)}
                    </div>
                    <div
                      className={`text-[10px] font-mono font-semibold tabular-nums ${
                        isPositive ? 'text-emerald-500 dark:text-emerald-400/90' : 'text-rose-500 dark:text-rose-400/90'
                      }`}
                    >
                      {formatSignedPct(pnlPct)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onClosePosition(pos.id)}
                    title={`Close ${pos.ticker}`}
                    className="p-0.5 rounded text-slate-300 hover:text-rose-500 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Entry-to-Current Horizontal Range Track with Marker Dot (exact match to video!) */}
              <div className="relative my-2 flex items-center">
                <div className="w-full h-1.5 rounded-full bg-[#F1F3F5] dark:bg-slate-800 relative overflow-hidden">
                  <div
                    className={`absolute top-0 bottom-0 left-1/2 rounded-full ${
                      isPositive ? 'bg-emerald-400' : 'bg-rose-400'
                    }`}
                    style={{
                      left: isPositive ? '50%' : `${dotPct}%`,
                      right: isPositive ? `${100 - dotPct}%` : '50%',
                    }}
                  />
                </div>
                <span
                  className="absolute w-px h-2.5 bg-slate-300 dark:bg-slate-600 left-1/2 -translate-x-1/2"
                  aria-hidden="true"
                />
                <span
                  className={`absolute w-2.5 h-2.5 rounded-full border-2 border-white dark:border-[#141824] shadow-xs -translate-x-1/2 transition-all duration-300 ${
                    isPositive ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                  style={{ left: `${dotPct}%` }}
                  aria-hidden="true"
                />
              </div>

              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                <span>size ${pos.sizeUsd.toFixed(0)}</span>
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  MC {formatCompactUsd(pos.currentMc)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
