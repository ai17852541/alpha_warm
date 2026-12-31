import type { TokenCandidate } from '../types/terminal';
import { formatCompactUsd } from '../utils/formatters';
import type { StrategyConfig } from './StrategyDrawer';
import { TokenAvatar } from './TokenAvatar';

interface SafetyChecksCardProps {
  token: TokenCandidate;
  strategy: StrategyConfig;
  cashBalance: number;
}

interface SafetyRow {
  label: string;
  pct: number;
  tone: 'blue' | 'amber' | 'slate' | 'sky' | 'indigo' | 'rose' | 'emerald';
  value: string;
  tag: string;
}

const BAR_COLORS: Record<SafetyRow['tone'], string> = {
  blue: 'bg-indigo-400',
  indigo: 'bg-blue-500',
  amber: 'bg-amber-400',
  slate: 'bg-slate-800 dark:bg-slate-300',
  sky: 'bg-sky-400',
  rose: 'bg-rose-400',
  emerald: 'bg-emerald-500',
};

const TAG_COLORS: Record<SafetyRow['tone'], string> = {
  blue: 'text-indigo-500 dark:text-indigo-400',
  indigo: 'text-blue-500 dark:text-blue-400',
  amber: 'text-amber-500 dark:text-amber-400',
  slate: 'text-slate-500 dark:text-slate-400',
  sky: 'text-sky-500 dark:text-sky-400',
  rose: 'text-rose-500 dark:text-rose-400',
  emerald: 'text-emerald-600 dark:text-emerald-400',
};

export function SafetyChecksCard({ token, strategy, cashBalance }: SafetyChecksCardProps) {
  const s = token.safety;
  const isCex = token.exchangeKind === 'CEX' || token.exchangeKind === 'PERP DEX';

  const statusMeta =
    token.status === 'DEPLOYED'
      ? { label: 'holding', cls: 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/12 border-emerald-200 dark:border-emerald-500/25' }
      : token.status === 'SKIPPED'
        ? { label: 'risk flag', cls: 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/12 border-rose-200 dark:border-rose-500/25' }
        : token.status === 'WATCHING'
          ? { label: 'watching', cls: 'text-sky-700 dark:text-sky-400 bg-sky-50 dark:bg-sky-500/12 border-sky-200 dark:border-sky-500/25' }
          : { label: 'verified', cls: 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/12 border-amber-200 dark:border-amber-500/25' };

  const orderSize = Math.max(10, cashBalance * (strategy.sizePct / 100));

  const rows: SafetyRow[] = isCex
    ? [
        {
          label: '24h volume',
          pct: Math.min(100, (Math.log10(Math.max(token.volume24h, 1000)) - 3) * 18),
          tone: 'blue',
          value: formatCompactUsd(token.volume24h),
          tag: token.exchangeLabel.toUpperCase().slice(0, 8),
        },
        {
          label: '24h range',
          pct: token.high24h && token.low24h && token.high24h > token.low24h
            ? Math.max(5, Math.min(100, ((token.price - token.low24h) / (token.high24h - token.low24h)) * 100))
            : 50,
          tone: 'emerald',
          value: token.low24h && token.high24h ? `${((token.high24h - token.low24h) / token.low24h * 100).toFixed(1)}% span` : 'live',
          tag: 'REAL',
        },
        {
          label: 'Exchange venue',
          pct: 100,
          tone: 'slate',
          value: token.exchangeKind,
          tag: 'CLOB',
        },
        {
          label: 'Open interest',
          pct: token.openInterestUsd ? Math.min(100, Math.log10(token.openInterestUsd) * 10) : 0,
          tone: 'sky',
          value: token.openInterestUsd ? formatCompactUsd(token.openInterestUsd) : 'Spot',
          tag: token.exchangeKind === 'PERP DEX' ? 'PERP' : 'SPOT',
        },
        {
          label: 'Funding / fee',
          pct: token.fundingRatePct !== undefined ? Math.min(100, Math.abs(token.fundingRatePct) * 800 + 18) : 15,
          tone: token.fundingRatePct !== undefined && token.fundingRatePct < 0 ? 'rose' : 'indigo',
          value: token.fundingRatePct !== undefined ? `${token.fundingRatePct.toFixed(4)}%` : '0% on-chain',
          tag: 'RATE',
        },
        {
          label: 'RSI (14)',
          pct: s.rsi ?? 50,
          tone: s.rsi !== null && s.rsi > 75 ? 'rose' : s.rsi !== null && s.rsi < 30 ? 'emerald' : 'amber',
          value: s.rsi !== null ? s.rsi.toFixed(1) : 'Loading…',
          tag: 'MOM',
        },
        {
          label: 'Contract risk',
          pct: 10,
          tone: 'emerald',
          value: 'Listed asset',
          tag: 'SAFE',
        },
      ]
    : [
        {
          label: 'Liquidity',
          pct: s.liquidityUsd ? Math.min(100, (s.liquidityUsd / 250_000) * 100) : 10,
          tone: s.liquidityUsd && s.liquidityUsd >= 50_000 ? 'blue' : 'amber',
          value: s.liquidityUsd !== null ? formatCompactUsd(s.liquidityUsd) : '—',
          tag: 'DEX',
        },
        {
          label: 'LP locked',
          pct: s.lpLockedPct ?? 0,
          tone: s.lpLockedPct === null ? 'slate' : s.lpLockedPct >= 80 ? 'emerald' : 'rose',
          value: s.lpLockedPct !== null ? `${s.lpLockedPct}%` : 'Unreported',
          tag: s.oracleLabel.split(' ')[0].toUpperCase().slice(0, 8),
        },
        {
          label: 'Mint authority',
          pct: s.mintRevoked === true ? 100 : s.mintRevoked === false ? 20 : 0,
          tone: s.mintRevoked === true ? 'emerald' : s.mintRevoked === false ? 'rose' : 'slate',
          value: s.mintRevoked === true ? 'revoked' : s.mintRevoked === false ? 'active!' : 'checking',
          tag: 'AUDIT',
        },
        {
          label: 'Top 10 holders',
          pct: s.top10HoldersPct ?? 0,
          tone: s.top10HoldersPct === null ? 'slate' : s.top10HoldersPct <= 25 ? 'sky' : s.top10HoldersPct <= 40 ? 'amber' : 'rose',
          value: s.top10HoldersPct !== null ? `${s.top10HoldersPct.toFixed(1)}%` : '—',
          tag: 'CHAIN',
        },
        {
          label: 'Dev wallet',
          pct: s.devWalletPct !== null ? Math.min(100, s.devWalletPct * 6) : 0,
          tone: s.devWalletPct === null ? 'slate' : s.devWalletPct <= 5 ? 'indigo' : 'rose',
          value: s.devWalletPct !== null ? `${s.devWalletPct.toFixed(2)}%` : '—',
          tag: 'CHAIN',
        },
        {
          label: 'Buys / sells',
          pct: s.buySellRatio !== null ? Math.min(100, s.buySellRatio * 45) : 0,
          tone: s.buySellRatio === null ? 'slate' : s.buySellRatio >= 1 ? 'emerald' : 'rose',
          value:
            s.buys1h !== null && s.sells1h !== null
              ? `${s.buys1h} / ${s.sells1h} (1h)`
              : s.buys24h !== null && s.sells24h !== null
                ? `${s.buys24h} / ${s.sells24h} (24h)`
                : '—',
          tag: 'TXNS',
        },
        {
          label: 'Tax (B/S)',
          pct: s.buyTaxPct !== null && s.sellTaxPct !== null ? Math.min(100, (s.buyTaxPct + s.sellTaxPct) * 5 + 8) : 0,
          tone: s.buyTaxPct !== null && s.sellTaxPct !== null && s.buyTaxPct + s.sellTaxPct > 5 ? 'rose' : 'emerald',
          value: s.buyTaxPct !== null && s.sellTaxPct !== null ? `${s.buyTaxPct}% / ${s.sellTaxPct}%` : '—',
          tag: 'ORACLE',
        },
      ];

  const edgeLabel =
    s.confidenceScore >= strategy.minConfidence
      ? `${s.confidenceScore}% high`
      : s.confidenceScore >= 50
        ? `${s.confidenceScore}% med`
        : `${s.confidenceScore}% low`;
  const edgeTone =
    s.confidenceScore >= strategy.minConfidence
      ? 'text-emerald-600 dark:text-emerald-400'
      : s.confidenceScore >= 50
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-rose-600 dark:text-rose-400';

  return (
    <section className="flex flex-col bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 min-h-[348px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
        <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Safety &amp; flow checks
        </h2>
        <div className="flex items-center gap-2">
          <TokenAvatar token={token} size={20} />
          <span className="text-[11.5px] font-bold text-slate-900 dark:text-slate-100">{token.ticker}</span>
          <span className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold border ${statusMeta.cls}`}>
            {statusMeta.label}
          </span>
        </div>
      </div>

      <div className="flex-1 flex flex-col justify-center gap-2.5">
        {rows.map((row) => (
          <div
            key={row.label}
            className="grid grid-cols-[110px_1fr_84px_54px] sm:grid-cols-[120px_1fr_96px_58px] items-center gap-2.5"
          >
            <span className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
              {row.label}
            </span>

            <div className="h-[10px] rounded-full bg-[#F1F3F6] dark:bg-[#192030] overflow-hidden">
              <div
                className={`h-full rounded-full transition-transform duration-300 origin-left ${BAR_COLORS[row.tone]}`}
                style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, row.pct / 100))})` }}
              />
            </div>

            <span className="text-[10.5px] font-mono font-semibold tabular-nums text-right text-slate-900 dark:text-slate-100 whitespace-nowrap">
              {row.value}
            </span>

            <span className={`text-[9px] font-mono font-bold tracking-wider text-right ${TAG_COLORS[row.tone]}`}>
              {row.tag}
            </span>
          </div>
        ))}
      </div>

      <div className="pt-3 mt-3 border-t border-[#F0F2F5] dark:border-[#1E2433] shrink-0 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-500 dark:text-slate-400">
            <span>
              Order Size <strong className="text-slate-900 dark:text-slate-100">${orderSize.toFixed(2)}</strong>
            </span>
            <span>
              Impact <strong className="text-slate-900 dark:text-slate-100">{s.estImpactPct !== null ? `${s.estImpactPct.toFixed(3)}%` : 'L2 book'}</strong>
            </span>
            <span>
              Source <strong className="text-slate-900 dark:text-slate-100">{s.oracleLabel}</strong>
            </span>
          </div>
          <span className={`font-bold ${edgeTone}`}>{edgeLabel}</span>
        </div>

        <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            Size rule: {strategy.sizePct}% of cash per entry · max 3 open
          </span>
          <span>TP +{strategy.takeProfitPct.toFixed(1)}% · SL -{strategy.stopLossPct.toFixed(1)}%</span>
        </div>
      </div>
    </section>
  );
}
