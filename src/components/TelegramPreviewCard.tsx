import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCheck,
  Copy,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import {
  fetchTelegramStatus,
  sendTelegramSignal,
  type TelegramStatus,
} from '../services/telegram';
import type { Timeframe, TokenCandidate } from '../types/terminal';
import {
  buildDeltaRiverComment,
  buildTelegramSignalFormatted,
  computeAutoLeverage,
  DEFAULT_SIGNAL_SL_PCT,
  DEFAULT_SIGNAL_TP_PCT,
  estimateVolatilityPct,
  formatPctClean,
  formatTelegramReplyHtml,
  TELEGRAM_DIVIDER,
} from '../utils/orderFlow';

interface TelegramPreviewCardProps {
  token: TokenCandidate;
  timeframe: Timeframe;
  onNotify: (msg: string, tone: 'emerald' | 'rose' | 'info') => void;
}

type PreviewTab = 'signal' | 'ep' | 'tp' | 'sl' | 'html';

export function TelegramPreviewCard({
  token,
  timeframe,
  onNotify,
}: TelegramPreviewCardProps) {
  const [side, setSide] = useState<'LONG' | 'SHORT'>(() =>
    token.change24h >= 0 ? 'LONG' : 'SHORT'
  );
  const [tab, setTab] = useState<PreviewTab>('signal');
  const [tgStatus, setTgStatus] = useState<TelegramStatus | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const syncStatus = useCallback(async () => {
    const st = await fetchTelegramStatus();
    setTgStatus(st);
  }, []);

  useEffect(() => {
    void syncStatus();
    const id = window.setInterval(() => {
      void syncStatus();
    }, 15_000);
    return () => window.clearInterval(id);
  }, [syncStatus]);

  const preview = useMemo(() => {
    const candles = token.candles[timeframe] ?? [];
    const volPct = estimateVolatilityPct(candles);
    const lev = computeAutoLeverage({
      confluenceScore: Math.max(68, token.safety.confidenceScore || 78),
      slPct: DEFAULT_SIGNAL_SL_PCT,
      volatilityPct: volPct,
      isDex: token.exchangeKind === 'DEX',
      volumeMult: 1.9,
      maxLeverage: tgStatus?.maxLeverage,
    });
    const comment = buildDeltaRiverComment({
      category: 'GOSHA',
      pattern: 'DONTWANTER',
      side: side === 'LONG' ? 'BUY' : 'SELL',
      volumeMult: 1.9,
      initiativeRatio: 1.9,
      divergences: ['STOCH'],
      depth: 5,
    });

    return buildTelegramSignalFormatted({
      pairLabel: `${token.ticker}/${token.quoteTicker}`,
      side,
      leverageMode: lev.label,
      exchange: token.exchangeLabel,
      timeframe,
      entryPrice: token.price,
      slPct: DEFAULT_SIGNAL_SL_PCT,
      tpPct: DEFAULT_SIGNAL_TP_PCT,
      deltariverComments: comment,
    });
  }, [token, timeframe, side, tgStatus?.maxLeverage]);

  const mentionLabel = tgStatus?.mentionPreview ?? '@username';

  const activeRawHtml = useMemo(() => {
    if (tab === 'ep') {
      return formatTelegramReplyHtml({
        event: 'EP',
        pairLabel: preview.pairLabel,
        priceText: preview.entryText,
        slPct: preview.slPct,
        tpPct: preview.tpPct,
        mentionHandle: mentionLabel,
      });
    }
    if (tab === 'tp') {
      return formatTelegramReplyHtml({
        event: 'TP',
        pairLabel: preview.pairLabel,
        priceText: preview.tpText,
        slPct: preview.slPct,
        tpPct: preview.tpPct,
        mentionHandle: mentionLabel,
      });
    }
    if (tab === 'sl') {
      return formatTelegramReplyHtml({
        event: 'SL',
        pairLabel: preview.pairLabel,
        priceText: preview.slText,
        slPct: preview.slPct,
        tpPct: preview.tpPct,
        mentionHandle: mentionLabel,
      });
    }
    return preview.html;
  }, [tab, preview, mentionLabel]);

  const handleCopyHtml = async () => {
    try {
      await navigator.clipboard.writeText(activeRawHtml);
      setCopied(true);
      onNotify('Copied Telegram HTML payload', 'info');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onNotify('Clipboard unavailable', 'rose');
    }
  };

  const handleSendTest = async () => {
    setIsSending(true);
    setLastError(null);
    try {
      const payloadHtml = tab === 'signal' || tab === 'html' ? preview.html : activeRawHtml;
      const res = await sendTelegramSignal(
        payloadHtml,
        `preview-test:${token.id}:${side}:${Math.floor(Date.now() / 5000)}`,
        `TEST ${preview.pairLabel} ${side}`,
        null,
        'HTML'
      );
      if (res.dispatchLog) {
        setTgStatus((prev) => (prev ? { ...prev, dispatchLog: res.dispatchLog } : prev));
      }
      if (res.sent) {
        onNotify(`Test HTML signal delivered (${preview.pairLabel} ${side})`, 'emerald');
        void syncStatus();
      } else if (res.deduplicated) {
        onNotify('Suppressed duplicate test send (5s window)', 'info');
      } else {
        const msg = res.error ?? 'Telegram delivery failed';
        setLastError(msg);
        onNotify(msg, 'rose');
      }
    } finally {
      setIsSending(false);
    }
  };

  const clockStr = new Date().toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const latestEntries = tgStatus?.dispatchLog?.slice(0, 3) ?? [];
  const lastDelivery = latestEntries[0] ?? null;

  return (
    <section className="bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 flex flex-col h-full shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            Telegram Preview
          </h2>
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30">
            <ShieldCheck className="w-2.5 h-2.5" />
            CRYPTO ONLY
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-bold border ${
              tgStatus?.configured
                ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30'
                : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30'
            }`}
          >
            {tgStatus?.configured ? `HTML · ${tgStatus.chatPreview}` : 'SECRETS NEEDED'}
          </span>
          <button
            type="button"
            onClick={() => void syncStatus()}
            title="Refresh delivery status"
            className="p-1 rounded border border-[#E6E8EC] dark:border-[#242B3E] text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Controls: LONG/SHORT toggle + Preview tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 shrink-0">
        <div className="inline-flex rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] bg-[#F4F5F7] dark:bg-[#151A26] p-0.5 text-[9.5px] font-mono font-bold">
          <button
            type="button"
            onClick={() => setSide('LONG')}
            className={`px-2 py-0.5 rounded-md transition-colors ${
              side === 'LONG'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            🟢 LONG
          </button>
          <button
            type="button"
            onClick={() => setSide('SHORT')}
            className={`px-2 py-0.5 rounded-md transition-colors ${
              side === 'SHORT'
                ? 'bg-rose-600 text-white'
                : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            🔴 SHORT
          </button>
        </div>

        <div className="inline-flex items-center gap-0.5 rounded-lg border border-[#E6E8EC] dark:border-[#242B3E] bg-[#F4F5F7] dark:bg-[#151A26] p-0.5 text-[9px] font-mono font-semibold">
          {(
            [
              ['signal', 'Signal'],
              ['ep', 'EP'],
              ['tp', 'TP'],
              ['sl', 'SL'],
              ['html', 'HTML'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-1.5 py-0.5 rounded-md transition-colors ${
                tab === id
                  ? 'bg-white dark:bg-[#0F121A] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Rendered Telegram Bubble (Light/Dark authentic theme, safe React JSX) */}
      <div className="rounded-2xl bg-gradient-to-br from-[#D9E8F5] via-[#E6EFF8] to-[#DCEBE5] dark:from-[#0E1621] dark:via-[#121D2B] dark:to-[#101A27] p-3 border border-[#CFE0F0] dark:border-[#1E2E42] flex-1 flex flex-col justify-center">
        <div className="rounded-[14px] rounded-tl-[4px] bg-white dark:bg-[#182533] border border-slate-200/80 dark:border-[#233447] px-3 py-2.5 shadow-sm text-[11.5px] leading-[1.45] text-slate-900 dark:text-[#F5F5F5]">
          {tab === 'html' ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-[9.5px] leading-relaxed text-slate-700 dark:text-sky-100 max-h-[190px] overflow-y-auto terminal-scroll">
              {preview.html}
            </pre>
          ) : tab === 'ep' ? (
            <div className="space-y-1">
              <div className="text-[9.5px] font-mono text-sky-600 dark:text-sky-400 border-l-2 border-sky-500 pl-2 mb-1.5 opacity-85 truncate">
                Replying to {preview.pairLabel} · {preview.side}
              </div>
              <div>
                ⚡ <strong>EP HIT</strong>{' '}
                <span className="text-sky-600 dark:text-sky-400">{mentionLabel}</span> —{' '}
                <strong>{preview.pairLabel}</strong> @{' '}
                <code className="font-mono text-[10.5px] bg-slate-100 dark:bg-[#233447] px-1 py-0.5 rounded">
                  {preview.entryText}
                </code>{' '}
                (Active)
              </div>
            </div>
          ) : tab === 'tp' ? (
            <div className="space-y-1">
              <div className="text-[9.5px] font-mono text-emerald-600 dark:text-emerald-400 border-l-2 border-emerald-500 pl-2 mb-1.5 opacity-85 truncate">
                Replying to {preview.pairLabel} · {preview.side}
              </div>
              <div>
                🎯 <strong>TP HIT (+{formatPctClean(preview.tpPct)}%)</strong>{' '}
                <span className="text-sky-600 dark:text-sky-400">{mentionLabel}</span> —{' '}
                <strong>{preview.pairLabel}</strong> @{' '}
                <code className="font-mono text-[10.5px] bg-slate-100 dark:bg-[#233447] px-1 py-0.5 rounded">
                  {preview.tpText}
                </code>
              </div>
            </div>
          ) : tab === 'sl' ? (
            <div className="space-y-1">
              <div className="text-[9.5px] font-mono text-rose-600 dark:text-rose-400 border-l-2 border-rose-500 pl-2 mb-1.5 opacity-85 truncate">
                Replying to {preview.pairLabel} · {preview.side}
              </div>
              <div>
                🛑 <strong>SL HIT (-{formatPctClean(preview.slPct)}%)</strong>{' '}
                <span className="text-sky-600 dark:text-sky-400">{mentionLabel}</span> —{' '}
                <strong>{preview.pairLabel}</strong> @{' '}
                <code className="font-mono text-[10.5px] bg-slate-100 dark:bg-[#233447] px-1 py-0.5 rounded">
                  {preview.slText}
                </code>
              </div>
            </div>
          ) : (
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>
                  {preview.emoji} <strong>{preview.pairLabel} · {preview.side}</strong>
                </span>
                <code className="font-mono text-[10px] bg-slate-100 dark:bg-[#233447] text-sky-700 dark:text-sky-300 px-1.5 py-0.5 rounded">
                  {preview.leverageMode}
                </code>
              </div>
              <div className="text-[11px]">
                🏦 <strong>Exchange:</strong> {preview.exchange} &nbsp;|&nbsp; ⏱ <strong>TF:</strong> {preview.timeframe}
              </div>
              <div className="text-slate-300 dark:text-[#3A4D63] font-mono text-[10px] tracking-tighter overflow-hidden whitespace-nowrap select-none py-0.5">
                {TELEGRAM_DIVIDER}
              </div>
              <div>
                🎯 <strong>Entry (EP):</strong>{' '}
                <code className="font-mono text-[10.5px] bg-slate-100 dark:bg-[#233447] px-1 rounded tabular-nums">
                  {preview.entryText}
                </code>
              </div>
              <div>
                🛑 <strong>Stop Loss ({formatPctClean(preview.slPct)}%):</strong>{' '}
                <code className="font-mono text-[10.5px] bg-slate-100 dark:bg-[#233447] text-rose-700 dark:text-rose-300 px-1 rounded tabular-nums">
                  {preview.slText}
                </code>
              </div>
              <div>
                ✅ <strong>Take Profit ({formatPctClean(preview.tpPct)}%):</strong>{' '}
                <code className="font-mono text-[10.5px] bg-slate-100 dark:bg-[#233447] text-emerald-700 dark:text-emerald-300 px-1 rounded tabular-nums">
                  {preview.tpText}
                </code>
              </div>
              <div>
                ⚖️ <strong>R:R:</strong>{' '}
                <code className="font-mono text-[10.5px] bg-slate-100 dark:bg-[#233447] px-1 rounded tabular-nums">
                  {preview.rrText}
                </code>
              </div>
              <div className="text-slate-300 dark:text-[#3A4D63] font-mono text-[10px] tracking-tighter overflow-hidden whitespace-nowrap select-none py-0.5">
                {TELEGRAM_DIVIDER}
              </div>
              <div>
                💬 <strong>Deltariver Comments:</strong>
              </div>
              <p className="italic text-[10.5px] text-slate-600 dark:text-slate-300 leading-snug">
                {preview.commentClean}
              </p>
              <div className="pt-1.5 text-[10px] font-medium text-sky-600 dark:text-[#6AB3F3] flex flex-wrap gap-x-1.5">
                {preview.hashtags.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            </div>
          )}

          {/* Telegram timestamp + double check */}
          <div className="flex items-center justify-end gap-1 mt-1.5 text-[9px] font-mono text-slate-400 dark:text-[#6B8099]">
            <span>{clockStr}</span>
            <CheckCheck className="w-3 h-3 text-sky-500 dark:text-[#6AB3F3]" />
          </div>
        </div>
      </div>

      {/* Action buttons */}
      <div className="flex items-center gap-2 mt-2.5 shrink-0">
        <button
          type="button"
          disabled={isSending}
          onClick={() => void handleSendTest()}
          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-mono font-bold transition-colors disabled:opacity-50"
        >
          <Send className="w-3 h-3" />
          {isSending ? 'Sending…' : 'Send Test Signal'}
        </button>
        <button
          type="button"
          onClick={() => void handleCopyHtml()}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-[#E6E8EC] dark:border-[#242B3E] text-[10.5px] font-mono font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#151A26]"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy HTML'}
        </button>
      </div>

      {/* Last Delivery Status & Error Log */}
      <div className="mt-2.5 pt-2 border-t border-[#F0F2F5] dark:border-[#1E2433] shrink-0">
        <div className="flex items-center justify-between text-[9px] font-mono uppercase tracking-wider text-slate-400 mb-1">
          <span>Last delivery status</span>
          {lastDelivery && (
            <span
              className={`font-bold ${
                lastDelivery.status === 'SENT'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : lastDelivery.status === 'SKIP'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {lastDelivery.status} · {lastDelivery.time}
            </span>
          )}
        </div>

        {lastError && (
          <div className="mb-1.5 px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-[9.5px] font-mono text-rose-700 dark:text-rose-300">
            {lastError}
          </div>
        )}

        {latestEntries.length === 0 ? (
          <div className="text-[9.5px] font-mono text-slate-400">
            No deliveries yet — click Send Test Signal to verify HTML formatting.
          </div>
        ) : (
          <div className="space-y-1 max-h-[66px] overflow-y-auto terminal-scroll pr-1">
            {latestEntries.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 px-2 py-0.5 rounded bg-[#FAFBFD] dark:bg-[#141824] text-[9px] font-mono"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`font-bold shrink-0 ${
                      item.status === 'SENT'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : item.status === 'SKIP'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {item.status}
                  </span>
                  <span className="truncate text-slate-700 dark:text-slate-300">
                    {item.label}
                  </span>
                  <span className="truncate text-slate-400 hidden sm:inline">
                    · {item.detail}
                  </span>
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
