import type { PersistedSignal, SignalStore } from './signalStore.ts';
import { formatLifecycleReply, type TelegramQueue } from './telegramQueue.ts';

export interface WatcherHealth {
  wsConnected: boolean;
  wsMode: 'custom' | 'binance' | 'rest-fallback';
  wsStreams: string[];
  lastTickAt: number | null;
  lastFallbackPollAt: number | null;
  ambiguityWarnings: number;
}

export interface PriceSample {
  symbol: string;
  price: number;
  high?: number;
  low?: number;
  source: 'ws' | 'rest' | 'dexscreener' | 'manual';
}

const KNOWN_BINANCE_STREAMS = new Set([
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'SUIUSDT',
  'ARBUSDT',
  'LINKUSDT',
  'PEPEUSDT',
  'WIFUSDT',
  'OPUSDT',
  'NEARUSDT',
  'TONUSDT',
]);

function formatPriceWatch(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '$0';
  if (p >= 1000) return `$${p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (p >= 1) return `$${p.toFixed(4)}`;
  if (p >= 0.001) return `$${p.toFixed(6)}`;
  return `$${p.toFixed(8)}`;
}

function normalizePairKey(ticker: string, quoteTicker: string): string {
  return `${ticker.toUpperCase().replace(/[^A-Z0-9]/g, '')}${quoteTicker.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
}

function isAllowedWsUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return u.protocol === 'wss:' || u.protocol === 'ws:';
  } catch {
    return false;
  }
}

/**
 * Deterministic price watcher:
 * 1. Connects to WS_PROVIDER_URL (if configured) or Binance combined miniTicker WebSocket.
 * 2. Falls back to REST market cache + DexScreener for non-USDT/DEX tokens or during WS reconnects.
 * 3. Evaluates PENDING -> ACTIVE (EP) strictly before ACTIVE -> CLOSED (TP/SL),
 *    logging ambiguity warnings when a single candle/wick touches both EP and TP/SL.
 */
export class PriceWatcher {
  private readonly store: SignalStore;
  private readonly telegramQueue: TelegramQueue;
  private readonly getFallbackPrices: () => Promise<Map<string, number>>;
  private readonly onEvent?: (msg: string) => void;

  private ws: WebSocket | null = null;
  private wsConnected = false;
  private wsMode: 'custom' | 'binance' | 'rest-fallback' = 'rest-fallback';
  private activeStreams: string[] = [];
  private reconnectTimer: NodeJS.Timeout | null = null;
  private fallbackTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopped = false;

  private readonly lastWsTickBySymbol = new Map<string, number>();
  private lastTickAt: number | null = null;
  private lastFallbackPollAt: number | null = null;
  private ambiguityWarnings = 0;
  private fallbackInFlight = false;

  constructor(params: {
    store: SignalStore;
    telegramQueue: TelegramQueue;
    getFallbackPrices: () => Promise<Map<string, number>>;
    onEvent?: (msg: string) => void;
  }) {
    this.store = params.store;
    this.telegramQueue = params.telegramQueue;
    this.getFallbackPrices = params.getFallbackPrices;
    this.onEvent = params.onEvent;
  }

  public start(): void {
    this.stopped = false;
    this.connectWs();
    this.fallbackTimer = setInterval(() => {
      void this.runRestFallbackPoll();
    }, 6_000);
    this.fallbackTimer.unref();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.fallbackTimer) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.wsConnected = false;
  }

  public getHealth(): WatcherHealth {
    return {
      wsConnected: this.wsConnected,
      wsMode: this.wsConnected ? this.wsMode : 'rest-fallback',
      wsStreams: this.activeStreams,
      lastTickAt: this.lastTickAt,
      lastFallbackPollAt: this.lastFallbackPollAt,
      ambiguityWarnings: this.ambiguityWarnings,
    };
  }

  public syncStreams(): void {
    if (this.stopped || this.wsMode === 'custom') return;
    const desired = this.getDesiredBinanceStreams();
    const currentSet = new Set(this.activeStreams);
    const hasNew = desired.some((s) => !currentSet.has(s));
    if (!hasNew) return;

    this.activeStreams = desired;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Close triggers clean reconnect with updated stream list
      }
    } else {
      this.connectWs();
    }
  }

  private getDesiredBinanceStreams(): string[] {
    const streams = new Set<string>(['btcusdt@miniTicker', 'ethusdt@miniTicker', 'solusdt@miniTicker']);
    const open = this.store.listOpenSignals();
    for (const sig of open) {
      const pairKey = normalizePairKey(sig.ticker, sig.quote_ticker);
      if (KNOWN_BINANCE_STREAMS.has(pairKey)) {
        streams.add(`${pairKey.toLowerCase()}@miniTicker`);
      }
    }
    return Array.from(streams).slice(0, 16);
  }

  private connectWs(): void {
    if (this.stopped) return;
    const customUrl = process.env.WS_PROVIDER_URL?.trim() ?? '';
    let wsUrl = '';
    if (customUrl && isAllowedWsUrl(customUrl)) {
      wsUrl = customUrl;
      this.wsMode = 'custom';
      this.activeStreams = ['custom-feed'];
    } else {
      const streams = this.getDesiredBinanceStreams();
      this.activeStreams = streams;
      wsUrl = `wss://stream.binance.com:9443/stream?streams=${streams.join('/')}`;
      this.wsMode = 'binance';
    }

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.wsConnected = true;
        this.reconnectAttempts = 0;
        this.onEvent?.(`Price watcher connected (${this.wsMode} WS · ${this.activeStreams.length} streams)`);
      });

      ws.addEventListener('message', (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
          // Binance combined stream format: { stream, data: { s, c, h, l } }
          const payload = (parsed.data ?? parsed) as {
            s?: string;
            symbol?: string;
            c?: string;
            p?: string;
            price?: string | number;
            h?: string;
            l?: string;
          };
          const sym = String(payload.s ?? payload.symbol ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          const price = Number(payload.c ?? payload.p ?? payload.price);
          if (!sym || !Number.isFinite(price) || price <= 0) return;

          const high = payload.h !== undefined ? Number(payload.h) : undefined;
          const low = payload.l !== undefined ? Number(payload.l) : undefined;
          this.lastWsTickBySymbol.set(sym, Date.now());
          this.lastTickAt = Date.now();
          void this.evaluateMatchingSignals({
            symbol: sym,
            price,
            high: high && Number.isFinite(high) ? high : undefined,
            low: low && Number.isFinite(low) ? low : undefined,
            source: 'ws',
          });
        } catch {
          // Ignore malformed WS frame
        }
      });

      ws.addEventListener('close', () => {
        this.wsConnected = false;
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        this.wsConnected = false;
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
      });
    } catch {
      this.wsConnected = false;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempts = Math.min(8, this.reconnectAttempts + 1);
    const delayMs = Math.min(30_000, 1500 * Math.pow(2, this.reconnectAttempts - 1));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWs();
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private async runRestFallbackPoll(): Promise<void> {
    if (this.stopped || this.fallbackInFlight) return;
    const openSignals = this.store.listOpenSignals();
    if (openSignals.length === 0) return;

    this.fallbackInFlight = true;
    try {
      const fallbackMap = await this.getFallbackPrices();
      this.lastFallbackPollAt = Date.now();
      const now = Date.now();

      for (const sig of openSignals) {
        const pairKey = normalizePairKey(sig.ticker, sig.quote_ticker);
        const lastWs = this.lastWsTickBySymbol.get(pairKey) ?? 0;
        // Skip REST fallback if WebSocket delivered a fresh tick within 10s
        if (this.wsConnected && now - lastWs < 10_000) continue;

        let livePrice =
          fallbackMap.get(`${sig.exchange}:${sig.symbol}`) ??
          fallbackMap.get(pairKey) ??
          null;

        // DexScreener fallback for DEX tokens with a pair address
        if ((!livePrice || livePrice <= 0) && sig.pair_address && /^[a-zA-Z0-9]{10,90}$/.test(sig.pair_address)) {
          livePrice = await this.fetchDexScreenerPairPrice(sig.chain, sig.pair_address);
        }

        if (livePrice && Number.isFinite(livePrice) && livePrice > 0) {
          this.lastTickAt = Date.now();
          await this.evaluateSignalTick(sig, {
            symbol: pairKey,
            price: livePrice,
            source: sig.pair_address ? 'dexscreener' : 'rest',
          });
        }
      }
    } finally {
      this.fallbackInFlight = false;
    }
  }

  private async fetchDexScreenerPairPrice(chain: string, pairAddress: string): Promise<number | null> {
    const chainMap: Record<string, string> = {
      SOL: 'solana',
      ETH: 'ethereum',
      BASE: 'base',
      BSC: 'bsc',
      ARB: 'arbitrum',
    };
    const slug = chainMap[chain.toUpperCase()];
    if (!slug) return null;
    try {
      const res = await fetch(
        `https://api.dexscreener.com/latest/dex/pairs/${encodeURIComponent(slug)}/${encodeURIComponent(pairAddress)}`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (!res.ok) return null;
      const data = (await res.json()) as { pair?: { priceUsd?: string } };
      const p = Number(data.pair?.priceUsd);
      return Number.isFinite(p) && p > 0 ? p : null;
    } catch {
      return null;
    }
  }

  public async evaluateMatchingSignals(sample: PriceSample): Promise<void> {
    const open = this.store.listOpenSignals();
    for (const sig of open) {
      const pairKey = normalizePairKey(sig.ticker, sig.quote_ticker);
      const rawSym = sig.symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (pairKey === sample.symbol || rawSym === sample.symbol) {
        await this.evaluateSignalTick(sig, sample);
      }
    }
  }

  /**
   * Deterministic state evaluation for a single signal:
   * - Always evaluates PENDING -> ACTIVE (EP) BEFORE ACTIVE -> CLOSED (TP/SL).
   * - Detects same-candle/wick ambiguity when both EP and TP/SL are crossed at once,
   *   logs an ambiguity warning, and resolves conservatively (SL before TP).
   */
  public async evaluateSignalTick(initialSignal: PersistedSignal, sample: PriceSample): Promise<void> {
    let sig = this.store.getById(initialSignal.signal_id);
    if (!sig || sig.state === 'CLOSED') return;

    const hi = sample.high ?? sample.price;
    const lo = sample.low ?? sample.price;
    const isLong = sig.side === 'LONG';

    // Always persist latest live mark price
    this.store.updateLastPrice(sig.signal_id, sample.price);

    // Check EP trigger (using a tight 0.05% live-crossing tolerance for exact market touches)
    const epTolerance = sig.entry_price * 0.0005;
    const epCrossed = isLong
      ? lo <= sig.entry_price + epTolerance
      : hi >= sig.entry_price - epTolerance;

    const tpCrossed = isLong ? hi >= sig.take_profit_price : lo <= sig.take_profit_price;
    const slCrossed = isLong ? lo <= sig.stop_loss_price : hi >= sig.stop_loss_price;

    // 1. Evaluate PENDING -> ACTIVE (EP) strictly first
    if (sig.state === 'PENDING' && epCrossed) {
      let warning: string | undefined;
      if (tpCrossed || slCrossed) {
        this.ambiguityWarnings += 1;
        warning = `Same-candle ambiguity: EP and ${slCrossed ? 'SL' : 'TP'} crossed together on ${sample.source}. Evaluated EP first.`;
        this.onEvent?.(`[AMBIGUITY] ${sig.pair_label} (${sig.signal_id}): ${warning}`);
      }

      const activated = this.store.tryTransitionPendingToActive(sig.signal_id, sample.price, warning);
      if (activated) {
        sig = activated;
        const replyText = formatLifecycleReply({
          event: 'EP',
          pairLabel: sig.pair_label,
          priceText: formatPriceWatch(sample.price),
          slPct: sig.sl_pct,
          tpPct: sig.tp_pct,
        });
        const sendRes = await this.telegramQueue.enqueue({
          text: replyText,
          label: `EP HIT ${sig.pair_label}`,
          replyToMessageId: sig.telegram_message_id,
        });
        if (sendRes.messageId) {
          this.store.attachEventMessageId(sig.signal_id, 'EP', sendRes.messageId);
        }
      }
    }

    // 2. Evaluate ACTIVE -> CLOSED (SL / TP)
    if (sig.state === 'ACTIVE' && (slCrossed || tpCrossed)) {
      let closeReason: 'TP' | 'SL' = tpCrossed ? 'TP' : 'SL';
      let warning: string | undefined;
      if (slCrossed && tpCrossed) {
        this.ambiguityWarnings += 1;
        closeReason = 'SL';
        warning = `Same-candle ambiguity: both SL and TP crossed on ${sample.source}; closed conservatively at SL.`;
        this.onEvent?.(`[AMBIGUITY] ${sig.pair_label} (${sig.signal_id}): ${warning}`);
      }

      const triggerPrice = closeReason === 'TP' ? sig.take_profit_price : sig.stop_loss_price;
      const closed = this.store.tryTransitionToClosed(sig.signal_id, closeReason, triggerPrice, warning);
      if (closed) {
        const replyText = formatLifecycleReply({
          event: closeReason,
          pairLabel: closed.pair_label,
          priceText: formatPriceWatch(triggerPrice),
          slPct: closed.sl_pct,
          tpPct: closed.tp_pct,
        });
        const sendRes = await this.telegramQueue.enqueue({
          text: replyText,
          label: `${closeReason} HIT ${closed.pair_label}`,
          replyToMessageId: closed.telegram_message_id,
        });
        if (sendRes.messageId) {
          this.store.attachEventMessageId(closed.signal_id, closeReason, sendRes.messageId);
        }
      }
    }
  }
}
