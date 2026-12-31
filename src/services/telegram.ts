import type { Chain, ExchangeId, Timeframe, TokenCandidate } from '../types/terminal';
import {
  buildDeltaRiverComment,
  computeAutoLeverage,
  DEFAULT_SIGNAL_SL_PCT,
  DEFAULT_SIGNAL_TP_PCT,
  estimateVolatilityPct,
  formatTelegramSignalHtml,
  type FvgZone,
  type GoshaSignal,
} from '../utils/orderFlow';

export interface ServerDispatchEntry {
  id: string;
  time: string;
  label: string;
  status: 'SENT' | 'SKIP' | 'ERR';
  detail: string;
  messageId?: number | null;
}

export interface ServerGeneratedSignal {
  id: string;
  dedupeKey: string;
  marketId: string;
  exchange: ExchangeId;
  exchangeLabel: string;
  symbol: string;
  ticker: string;
  quoteTicker: string;
  chain: Chain;
  timeframe: Timeframe;
  category: 'GOSHA' | 'FVG' | 'DIVERGENCE';
  pattern: string;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  levelPrice: number;
  leverage: number;
  leverageLabel: string;
  slPct: number;
  tpPct: number;
  tpPrice: number;
  slPrice: number;
  volumeMult: number;
  initiativeRatio: number;
  confluenceScore: number;
  divergences: string[];
  deltariverComment: string;
  formattedLine?: string;
  detail: string;
  time: string;
  dexUrl?: string;
  pairAddress?: string;
  telegramText: string;
  dispatchStatus: 'READY' | 'SENT' | 'SKIP' | 'PENDING_SECRETS' | 'ERR';
  generatedAt: number;
}

export interface TrackedSignalEvent {
  signal_id: string;
  event_type: 'CREATED' | 'EP' | 'TP' | 'SL' | 'MANUAL_CLOSE';
  trigger_price: number | null;
  telegram_message_id: number | null;
  warning: string | null;
  created_at: number;
}

export interface TrackedSignal {
  signal_id: string;
  dedupe_key: string;
  telegram_message_id: number | null;
  exchange: string;
  exchange_label: string;
  chain: string;
  symbol: string;
  pair_label: string;
  ticker: string;
  quote_ticker: string;
  timeframe: string;
  side: 'LONG' | 'SHORT';
  leverage: number;
  leverage_label: string;
  entry_price: number;
  stop_loss_price: number;
  take_profit_price: number;
  sl_pct: number;
  tp_pct: number;
  confluence_score: number;
  deltariver_comment: string;
  formatted_line: string;
  telegram_text: string;
  state: 'PENDING' | 'ACTIVE' | 'CLOSED';
  close_reason: 'TP' | 'SL' | 'MANUAL' | null;
  ep_sent: boolean;
  sl_sent: boolean;
  tp_sent: boolean;
  last_price: number | null;
  created_at: number;
  updated_at: number;
  activated_at: number | null;
  closed_at: number | null;
  events?: TrackedSignalEvent[];
}

export interface SignalWatcherHealth {
  wsConnected: boolean;
  wsMode: 'custom' | 'binance' | 'bybit' | 'okx' | 'rest-fallback';
  wsStreams: string[];
  lastTickAt: number | null;
  lastFallbackPollAt?: number | null;
  ambiguityWarnings: number;
}

export interface TrackedSignalsResponse {
  signals: TrackedSignal[];
  counts: { pending: number; active: number; closed: number; total: number };
  watcher: SignalWatcherHealth;
  queueDepth: number;
}

export interface TelegramStatus {
  configured: boolean;
  hasToken: boolean;
  hasChatId: boolean;
  chatPreview: string | null;
  mentionHandleSet?: boolean;
  mentionPreview?: string | null;
  cryptoOnly?: boolean;
  maxLeverage?: number;
  autoDispatchEnabled?: boolean;
  minConfluence?: number;
  timeframe?: Timeframe;
  lastScanAt?: number | null;
  scannedMarkets?: number;
  exchangesScanned?: string[];
  totalGenerated?: number;
  totalSent?: number;
  queueDepth?: number;
  watcher?: SignalWatcherHealth;
  signalCounts?: { pending: number; active: number; closed: number; total: number };
  dispatchLog?: ServerDispatchEntry[];
}

export interface TelegramSendResult {
  sent: boolean;
  configured: boolean;
  deduplicated?: boolean;
  messageId?: number | null;
  error?: string;
  message?: string;
  dispatchLog?: ServerDispatchEntry[];
}

export interface SignalScanResponse {
  signals: ServerGeneratedSignal[];
  totalGenerated: number;
  scannedMarkets: number;
  exchangesScanned: string[];
  generatedAt: number | null;
  telegramConfigured: boolean;
  error?: string;
}

export interface BatchDispatchResponse {
  configured: boolean;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  totalSent?: number;
  signals?: ServerGeneratedSignal[];
  scannedMarkets?: number;
  exchangesScanned?: string[];
  generatedAt?: number | null;
  dispatchLog?: ServerDispatchEntry[];
  error?: string;
}

export async function fetchTelegramStatus(): Promise<TelegramStatus> {
  try {
    const res = await fetch('/api/telegram/status');
    if (!res.ok) {
      return { configured: false, hasToken: false, hasChatId: false, chatPreview: null };
    }
    return (await res.json()) as TelegramStatus;
  } catch {
    return { configured: false, hasToken: false, hasChatId: false, chatPreview: null };
  }
}

export async function fetchTrackedSignals(includeClosed = true): Promise<TrackedSignalsResponse | null> {
  try {
    const res = await fetch(`/api/signals/active${includeClosed ? '?includeClosed=1' : ''}`);
    if (!res.ok) return null;
    return (await res.json()) as TrackedSignalsResponse;
  } catch {
    return null;
  }
}

export async function createTrackedSignal(payload: {
  pair: string;
  ticker: string;
  quoteTicker: string;
  chain: Chain;
  exchange: ExchangeId;
  exchangeLabel: string;
  timeframe: Timeframe;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  confluenceScore: number;
  volatilityPct?: number;
  volumeMult?: number;
  slPct?: number;
  tpPct?: number;
  deltariverComment: string;
  pairAddress?: string;
  sendTelegram?: boolean;
}): Promise<{ ok: boolean; created?: boolean; signal?: TrackedSignal; error?: string; telegramSent?: boolean }> {
  try {
    const res = await fetch('/api/signals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as {
      created?: boolean;
      signal?: TrackedSignal;
      error?: string;
      telegram?: { sent?: boolean } | null;
    };
    if (!res.ok) return { ok: false, error: data.error ?? `HTTP ${res.status}` };
    return {
      ok: true,
      created: data.created,
      signal: data.signal,
      telegramSent: Boolean(data.telegram?.sent),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function closeTrackedSignal(
  signalId: string,
  reason: 'MANUAL' | 'TP' | 'SL' = 'MANUAL'
): Promise<{ ok: boolean; signal?: TrackedSignal; error?: string }> {
  try {
    const res = await fetch(`/api/signals/${encodeURIComponent(signalId)}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
    const data = (await res.json()) as { signal?: TrackedSignal; error?: string };
    if (!res.ok) return { ok: false, error: data.error ?? `HTTP ${res.status}` };
    return { ok: true, signal: data.signal };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function updateTelegramAutoConfig(patch: {
  enabled?: boolean;
  minConfluence?: number;
  timeframe?: Timeframe;
  depth?: number;
  minVol?: number;
}): Promise<boolean> {
  try {
    const res = await fetch('/api/telegram/auto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function scanMultiExchangeSignals(params: {
  timeframe: Timeframe;
  depth: number;
  minVol: number;
  minConfluence?: number;
  fresh?: boolean;
}): Promise<SignalScanResponse> {
  try {
    const q = new URLSearchParams({
      timeframe: params.timeframe,
      depth: String(params.depth),
      minVol: String(params.minVol),
      minConfluence: String(params.minConfluence ?? 0),
    });
    if (params.fresh) q.set('fresh', '1');
    const res = await fetch(`/api/signals/scan?${q.toString()}`);
    if (!res.ok) {
      return {
        signals: [],
        totalGenerated: 0,
        scannedMarkets: 0,
        exchangesScanned: [],
        generatedAt: null,
        telegramConfigured: false,
        error: `HTTP ${res.status}`,
      };
    }
    return (await res.json()) as SignalScanResponse;
  } catch (err) {
    return {
      signals: [],
      totalGenerated: 0,
      scannedMarkets: 0,
      exchangesScanned: [],
      generatedAt: null,
      telegramConfigured: false,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function dispatchSignalBatch(params: {
  minConfluence: number;
  maxCount?: number;
  timeframe: Timeframe;
  depth: number;
  minVol: number;
  tpPct?: number;
  slPct?: number;
  refresh?: boolean;
}): Promise<BatchDispatchResponse> {
  try {
    const res = await fetch('/api/signals/dispatch-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...params,
        tpPct: params.tpPct ?? DEFAULT_SIGNAL_TP_PCT,
        slPct: params.slPct ?? DEFAULT_SIGNAL_SL_PCT,
      }),
    });
    return (await res.json()) as BatchDispatchResponse;
  } catch (err) {
    return {
      configured: false,
      sentCount: 0,
      skippedCount: 0,
      failedCount: 0,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function sendTelegramSignal(
  text: string,
  dedupeKey?: string,
  label?: string,
  replyToMessageId?: number | null,
  parseMode: 'HTML' | 'PLAIN' = 'HTML'
): Promise<TelegramSendResult> {
  try {
    const res = await fetch('/api/telegram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, dedupeKey, label, replyToMessageId, parseMode }),
    });
    return (await res.json()) as TelegramSendResult;
  } catch (err) {
    return {
      sent: false,
      configured: false,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function formatGoshaTelegramMessage(
  token: TokenCandidate,
  timeframe: Timeframe,
  signal: GoshaSignal,
  tpPct = DEFAULT_SIGNAL_TP_PCT,
  slPct = DEFAULT_SIGNAL_SL_PCT,
  depth = 5
): string {
  const isLong = signal.side === 'BUY';
  const tpPrice = isLong
    ? signal.entryPrice * (1 + tpPct / 100)
    : signal.entryPrice * (1 - tpPct / 100);
  const slPrice = isLong
    ? signal.entryPrice * (1 - slPct / 100)
    : signal.entryPrice * (1 + slPct / 100);
  const volPct = estimateVolatilityPct(token.candles[timeframe] ?? []);
  const lev = computeAutoLeverage({
    confluenceScore: signal.confluenceScore,
    slPct,
    volatilityPct: volPct,
    isDex: token.exchangeKind === 'DEX',
    volumeMult: signal.volumeMult,
  });
  const comment = buildDeltaRiverComment({
    category: 'GOSHA',
    pattern: signal.pattern,
    side: signal.side,
    volumeMult: signal.volumeMult,
    initiativeRatio: signal.initiativeRatio,
    divergences: signal.divergences,
    depth,
    openInterestUsd: token.openInterestUsd,
    fundingRatePct: token.fundingRatePct,
    oiChangePct: token.oiChangePct,
    perpCvdUsd: token.perpCvdUsd,
  });

  return formatTelegramSignalHtml({
    pairLabel: `${token.ticker}/${token.quoteTicker}`,
    side: isLong ? 'LONG' : 'SHORT',
    leverageMode: lev.label,
    exchange: token.exchangeLabel,
    timeframe,
    entryPrice: signal.entryPrice,
    slPrice,
    tpPrice,
    slPct,
    tpPct,
    deltariverComments: comment,
  });
}

export function formatFvgTelegramMessage(
  token: TokenCandidate,
  timeframe: Timeframe,
  zone: FvgZone,
  tpPct = DEFAULT_SIGNAL_TP_PCT,
  slPct = DEFAULT_SIGNAL_SL_PCT
): string {
  const isLong = zone.side === 'BULL';
  const entryPrice = token.price;
  const tpPrice = isLong ? entryPrice * (1 + tpPct / 100) : entryPrice * (1 - tpPct / 100);
  const slPrice = isLong ? entryPrice * (1 - slPct / 100) : entryPrice * (1 + slPct / 100);
  const score = Math.min(90, Math.round(56 + zone.sizePct * 18));
  const volPct = estimateVolatilityPct(token.candles[timeframe] ?? []);
  const lev = computeAutoLeverage({
    confluenceScore: score,
    slPct,
    volatilityPct: volPct,
    isDex: token.exchangeKind === 'DEX',
  });
  const comment = buildDeltaRiverComment({
    category: 'FVG',
    pattern: `${zone.side} FVG`,
    side: isLong ? 'BUY' : 'SELL',
    volumeMult: 1,
    initiativeRatio: 1,
    divergences: [],
    fvgSizePct: zone.sizePct,
    openInterestUsd: token.openInterestUsd,
    fundingRatePct: token.fundingRatePct,
    oiChangePct: token.oiChangePct,
    perpCvdUsd: token.perpCvdUsd,
  });

  return formatTelegramSignalHtml({
    pairLabel: `${token.ticker}/${token.quoteTicker}`,
    side: isLong ? 'LONG' : 'SHORT',
    leverageMode: lev.label,
    exchange: token.exchangeLabel,
    timeframe,
    entryPrice,
    slPrice,
    tpPrice,
    slPct,
    tpPct,
    deltariverComments: comment,
  });
}
