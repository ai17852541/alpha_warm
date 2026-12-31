export interface RecordedTradePrint {
  id: string;
  timestamp: number;
  time: string;
  price: number;
  qty: number;
  sizeUsd: number;
  side: 'BUY' | 'SELL';
}

type StreamProvider = 'binance-vision' | 'okx' | 'bybit' | 'binance-443';
type PerpProvider = 'okx-swap' | 'bybit-linear' | 'binance-fapi';
const STREAM_ORDER: StreamProvider[] = ['binance-vision', 'okx', 'bybit', 'binance-443'];
const PERP_STREAM_ORDER: PerpProvider[] = ['okx-swap', 'bybit-linear', 'binance-fapi'];

export interface PerpCvdSnapshot {
  ticker: string;
  buyUsd: number;
  sellUsd: number;
  perpCvdUsd: number;
  tradeCount: number;
  updatedAt: number;
}

const TARGET_PAIRS = [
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
  'UNIUSDT',
  'LTCUSDT',
];

const MAX_TRADES_PER_PAIR = 2400;
const RETENTION_MS = 4 * 60 * 60 * 1000; // Keep up to 4 hours of rolling tick history

function formatHHMMSS(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function normalizePairKey(symbol: string, ticker?: string, quoteTicker?: string): string {
  if (ticker && quoteTicker) {
    const t = ticker.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const q = quoteTicker.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const normalizedQuote = q === 'USD' || q === 'PERP' || q === 'USDC' ? 'USDT' : q;
    return `${t}${normalizedQuote}`;
  }
  const clean = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.endsWith('USD') && !clean.endsWith('USDT')) return `${clean}T`;
  return clean;
}

function toOkxInst(pair: string): string {
  return pair.endsWith('USDT') ? `${pair.slice(0, -4)}-USDT` : pair;
}

/**
 * Continuous WebSocket Trade-Print Recorder:
 * Accumulates real aggressive BUY/SELL trade prints (aggTrade / publicTrade) across the top 18 crypto pairs
 * so DeltaRiver Footprint bars have true historical tick-level bid/ask clusters, stacked imbalances,
 * unfinished auctions, and delta traps across multiple closed candles.
 */
export class FootprintRecorder {
  private readonly buffers = new Map<string, RecordedTradePrint[]>();
  private readonly dedupeIds = new Map<string, Set<string>>();
  private readonly perpPrints = new Map<string, Array<{ ts: number; deltaUsd: number; buyUsd: number; sellUsd: number }>>();
  private readonly perpSeenIds = new Set<string>();
  private ws: WebSocket | null = null;
  private perpWs: WebSocket | null = null;
  private providerIdx = 0;
  private perpProviderIdx = 0;
  private openFailures = 0;
  private perpOpenFailures = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private perpReconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private perpPingTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private connected = false;
  private perpConnected = false;
  private activeProvider: StreamProvider = 'binance-vision';
  private activePerpProvider: PerpProvider = 'okx-swap';
  private totalRecorded = 0;
  private totalPerpRecorded = 0;

  public start(): void {
    this.stopped = false;
    this.connect();
    this.connectPerp();
    this.pruneTimer = setInterval(() => this.pruneExpired(), 60_000);
    this.pruneTimer.unref();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.perpReconnectTimer) {
      clearTimeout(this.perpReconnectTimer);
      this.perpReconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.perpPingTimer) {
      clearInterval(this.perpPingTimer);
      this.perpPingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    if (this.perpWs) {
      try {
        this.perpWs.close();
      } catch {
        // Ignore close errors
      }
      this.perpWs = null;
    }
    this.connected = false;
    this.perpConnected = false;
  }

  public getStats() {
    let bufferedTrades = 0;
    let activePairs = 0;
    for (const arr of this.buffers.values()) {
      if (arr.length > 0) {
        activePairs += 1;
        bufferedTrades += arr.length;
      }
    }
    return {
      connected: this.connected,
      provider: this.activeProvider,
      activePairs,
      bufferedTrades,
      totalRecorded: this.totalRecorded,
      perpConnected: this.perpConnected,
      perpProvider: this.activePerpProvider,
      perpPairs: this.perpPrints.size,
      totalPerpRecorded: this.totalPerpRecorded,
    };
  }

  public getPerpCvd(ticker: string): PerpCvdSnapshot | null {
    const clean = String(ticker ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!clean) return null;
    const arr = this.perpPrints.get(clean);
    if (!arr || arr.length === 0) return null;
    let buyUsd = 0;
    let sellUsd = 0;
    let updatedAt = 0;
    for (const p of arr) {
      buyUsd += p.buyUsd;
      sellUsd += p.sellUsd;
      if (p.ts > updatedAt) updatedAt = p.ts;
    }
    return {
      ticker: clean,
      buyUsd: Math.round(buyUsd),
      sellUsd: Math.round(sellUsd),
      perpCvdUsd: Math.round(buyUsd - sellUsd),
      tradeCount: arr.length,
      updatedAt,
    };
  }

  public seedFromRest(symbol: string, trades: RecordedTradePrint[], ticker?: string, quoteTicker?: string): void {
    const key = normalizePairKey(symbol, ticker, quoteTicker);
    for (const t of trades) {
      this.pushTrade(key, t);
    }
  }

  public getTrades(symbol: string, ticker?: string, quoteTicker?: string, limit = 600): RecordedTradePrint[] {
    const key = normalizePairKey(symbol, ticker, quoteTicker);
    const arr = this.buffers.get(key);
    if (!arr || arr.length === 0) return [];
    // Return newest-first (matching REST normalized trade order)
    return arr.slice(-limit).reverse();
  }

  private pushTrade(pairKey: string, trade: RecordedTradePrint): void {
    if (!pairKey || !Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(trade.sizeUsd) || trade.sizeUsd <= 0) {
      return;
    }

    let seen = this.dedupeIds.get(pairKey);
    if (!seen) {
      seen = new Set<string>();
      this.dedupeIds.set(pairKey, seen);
    }
    const sig = `${trade.timestamp}:${trade.price}:${trade.qty}:${trade.side}`;
    if (seen.has(trade.id) || seen.has(sig)) return;
    seen.add(trade.id);
    seen.add(sig);
    if (seen.size > MAX_TRADES_PER_PAIR * 4) {
      // Trim oldest half of dedupe set
      const keep = Array.from(seen).slice(-MAX_TRADES_PER_PAIR * 2);
      this.dedupeIds.set(pairKey, new Set(keep));
    }

    let arr = this.buffers.get(pairKey);
    if (!arr) {
      arr = [];
      this.buffers.set(pairKey, arr);
    }
    arr.push(trade);
    if (arr.length > MAX_TRADES_PER_PAIR) {
      arr.splice(0, arr.length - MAX_TRADES_PER_PAIR);
    }
    this.totalRecorded += 1;
  }

  private pushPerpPrint(ticker: string, id: string, ts: number, side: 'BUY' | 'SELL', sizeUsd: number): void {
    if (!ticker || !Number.isFinite(sizeUsd) || sizeUsd <= 0) return;
    if (this.perpSeenIds.has(id)) return;
    this.perpSeenIds.add(id);
    if (this.perpSeenIds.size > 12_000) {
      const keep = Array.from(this.perpSeenIds).slice(-6000);
      this.perpSeenIds.clear();
      for (const k of keep) this.perpSeenIds.add(k);
    }
    let arr = this.perpPrints.get(ticker);
    if (!arr) {
      arr = [];
      this.perpPrints.set(ticker, arr);
    }
    arr.push({
      ts,
      deltaUsd: side === 'BUY' ? sizeUsd : -sizeUsd,
      buyUsd: side === 'BUY' ? sizeUsd : 0,
      sellUsd: side === 'SELL' ? sizeUsd : 0,
    });
    if (arr.length > 2400) {
      arr.splice(0, arr.length - 2400);
    }
    this.totalPerpRecorded += 1;
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - RETENTION_MS;
    for (const [key, arr] of this.buffers.entries()) {
      const idx = arr.findIndex((t) => t.timestamp >= cutoff);
      if (idx === -1) {
        this.buffers.delete(key);
        this.dedupeIds.delete(key);
      } else if (idx > 0) {
        arr.splice(0, idx);
      }
    }
    const perpCutoff = Date.now() - 60 * 60_000;
    for (const [key, arr] of this.perpPrints.entries()) {
      const idx = arr.findIndex((t) => t.ts >= perpCutoff);
      if (idx === -1) this.perpPrints.delete(key);
      else if (idx > 0) arr.splice(0, idx);
    }
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    const provider = STREAM_ORDER[this.providerIdx % STREAM_ORDER.length];
    this.activeProvider = provider;
    let url = '';

    if (provider === 'binance-vision') {
      const streams = TARGET_PAIRS.map((p) => `${p.toLowerCase()}@aggTrade`).join('/');
      url = `wss://data-stream.binance.vision/stream?streams=${streams}`;
    } else if (provider === 'okx') {
      url = 'wss://ws.okx.com:8443/ws/v5/public';
    } else if (provider === 'bybit') {
      url = 'wss://stream.bybit.com/v5/public/spot';
    } else {
      const streams = TARGET_PAIRS.map((p) => `${p.toLowerCase()}@aggTrade`).join('/');
      url = `wss://stream.binance.com:443/stream?streams=${streams}`;
    }

    let didOpen = false;
    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        didOpen = true;
        this.connected = true;
        this.openFailures = 0;

        if (provider === 'okx') {
          ws.send(
            JSON.stringify({
              op: 'subscribe',
              args: TARGET_PAIRS.map((p) => ({ channel: 'trades', instId: toOkxInst(p) })),
            })
          );
          this.pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send('ping');
          }, 22_000);
          this.pingTimer.unref();
        } else if (provider === 'bybit') {
          // Bybit limits args per subscribe call to 10 topics
          for (let i = 0; i < TARGET_PAIRS.length; i += 10) {
            ws.send(
              JSON.stringify({
                op: 'subscribe',
                args: TARGET_PAIRS.slice(i, i + 10).map((p) => `publicTrade.${p}`),
              })
            );
          }
          this.pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'ping' }));
          }, 20_000);
          this.pingTimer.unref();
        }
      });

      ws.addEventListener('message', (event) => {
        const raw = String(event.data);
        if (raw === 'pong') return;
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;

          // Binance aggTrade: { stream, data: { e: 'aggTrade', s, a, p, q, T, m } }
          if (parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)) {
            const d = parsed.data as {
              e?: string;
              s?: string;
              a?: number;
              p?: string;
              q?: string;
              T?: number;
              m?: boolean;
            };
            if (d.e === 'aggTrade' && d.s) {
              const price = Number(d.p);
              const qty = Number(d.q);
              const ts = Number(d.T) || Date.now();
              this.pushTrade(d.s.toUpperCase(), {
                id: `wsbn-${d.s}-${d.a ?? ts}`,
                timestamp: ts,
                time: formatHHMMSS(ts),
                price,
                qty,
                sizeUsd: price * qty,
                side: d.m ? 'SELL' : 'BUY',
              });
              return;
            }
          }

          // OKX trades: { arg: { channel: 'trades', instId }, data: [{ tradeId, px, sz, side, ts }] }
          if (
            parsed.arg &&
            typeof parsed.arg === 'object' &&
            Array.isArray(parsed.data) &&
            (parsed.arg as { channel?: string }).channel === 'trades'
          ) {
            for (const tr of parsed.data as Array<{
              instId?: string;
              tradeId?: string;
              px?: string;
              sz?: string;
              side?: string;
              ts?: string;
            }>) {
              const inst = String(tr.instId ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
              const price = Number(tr.px);
              const qty = Number(tr.sz);
              const ts = Number(tr.ts) || Date.now();
              this.pushTrade(inst, {
                id: `wsokx-${tr.tradeId ?? ts}`,
                timestamp: ts,
                time: formatHHMMSS(ts),
                price,
                qty,
                sizeUsd: price * qty,
                side: tr.side === 'buy' ? 'BUY' : 'SELL',
              });
            }
            return;
          }

          // Bybit publicTrade: { topic: 'publicTrade.BTCUSDT', data: [{ i, T, p, v, S, s }] }
          if (typeof parsed.topic === 'string' && parsed.topic.startsWith('publicTrade.') && Array.isArray(parsed.data)) {
            for (const tr of parsed.data as Array<{
              i?: string;
              T?: number;
              p?: string;
              v?: string;
              S?: string;
              s?: string;
            }>) {
              const sym = String(tr.s ?? parsed.topic.slice(12)).toUpperCase();
              const price = Number(tr.p);
              const qty = Number(tr.v);
              const ts = Number(tr.T) || Date.now();
              this.pushTrade(sym, {
                id: `wsbb-${tr.i ?? ts}`,
                timestamp: ts,
                time: formatHHMMSS(ts),
                price,
                qty,
                sizeUsd: price * qty,
                side: tr.S === 'Buy' ? 'BUY' : 'SELL',
              });
            }
          }
        } catch {
          // Ignore malformed frame
        }
      });

      ws.addEventListener('close', () => {
        this.connected = false;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!didOpen) {
          this.openFailures += 1;
          this.providerIdx = (this.providerIdx + 1) % STREAM_ORDER.length;
        }
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        this.connected = false;
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
      });
    } catch {
      this.connected = false;
      this.openFailures += 1;
      this.providerIdx = (this.providerIdx + 1) % STREAM_ORDER.length;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delayMs = this.openFailures > 0 && this.openFailures < STREAM_ORDER.length ? 800 : 6000;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private connectPerp(): void {
    if (this.stopped) return;
    if (this.perpPingTimer) {
      clearInterval(this.perpPingTimer);
      this.perpPingTimer = null;
    }

    const provider = PERP_STREAM_ORDER[this.perpProviderIdx % PERP_STREAM_ORDER.length];
    this.activePerpProvider = provider;
    let url = '';
    if (provider === 'okx-swap') {
      url = 'wss://ws.okx.com:8443/ws/v5/public';
    } else if (provider === 'bybit-linear') {
      url = 'wss://stream.bybit.com/v5/public/linear';
    } else {
      const streams = TARGET_PAIRS.map((p) => `${p.toLowerCase()}@aggTrade`).join('/');
      url = `wss://fstream.binance.com/stream?streams=${streams}`;
    }

    let didOpen = false;
    try {
      const ws = new WebSocket(url);
      this.perpWs = ws;

      ws.addEventListener('open', () => {
        didOpen = true;
        this.perpConnected = true;
        this.perpOpenFailures = 0;

        if (provider === 'okx-swap') {
          ws.send(
            JSON.stringify({
              op: 'subscribe',
              args: TARGET_PAIRS.map((p) => ({ channel: 'trades', instId: `${toOkxInst(p)}-SWAP` })),
            })
          );
          this.perpPingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send('ping');
          }, 22_000);
          this.perpPingTimer.unref();
        } else if (provider === 'bybit-linear') {
          for (let i = 0; i < TARGET_PAIRS.length; i += 10) {
            ws.send(
              JSON.stringify({
                op: 'subscribe',
                args: TARGET_PAIRS.slice(i, i + 10).map((p) => `publicTrade.${p}`),
              })
            );
          }
          this.perpPingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'ping' }));
          }, 20_000);
          this.perpPingTimer.unref();
        }
      });

      ws.addEventListener('message', (event) => {
        const raw = String(event.data);
        if (raw === 'pong') return;
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (
            parsed.arg &&
            typeof parsed.arg === 'object' &&
            Array.isArray(parsed.data) &&
            (parsed.arg as { channel?: string }).channel === 'trades'
          ) {
            for (const tr of parsed.data as Array<{
              instId?: string;
              tradeId?: string;
              px?: string;
              sz?: string;
              side?: string;
              ts?: string;
            }>) {
              const ticker = String(tr.instId ?? '').split('-')[0].toUpperCase();
              const price = Number(tr.px);
              const qty = Number(tr.sz);
              const ts = Number(tr.ts) || Date.now();
              this.pushPerpPrint(ticker, `pokx-${tr.tradeId ?? ts}`, ts, tr.side === 'buy' ? 'BUY' : 'SELL', price * qty);
            }
            return;
          }

          if (typeof parsed.topic === 'string' && parsed.topic.startsWith('publicTrade.') && Array.isArray(parsed.data)) {
            for (const tr of parsed.data as Array<{
              i?: string;
              T?: number;
              p?: string;
              v?: string;
              S?: string;
              s?: string;
            }>) {
              const sym = String(tr.s ?? parsed.topic.slice(12)).toUpperCase();
              const ticker = sym.replace(/USDT$/, '');
              const price = Number(tr.p);
              const qty = Number(tr.v);
              const ts = Number(tr.T) || Date.now();
              this.pushPerpPrint(ticker, `pbb-${tr.i ?? ts}`, ts, tr.S === 'Buy' ? 'BUY' : 'SELL', price * qty);
            }
            return;
          }

          if (parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)) {
            const d = parsed.data as {
              e?: string;
              s?: string;
              a?: number;
              p?: string;
              q?: string;
              T?: number;
              m?: boolean;
            };
            if (d.e === 'aggTrade' && d.s) {
              const ticker = d.s.toUpperCase().replace(/USDT$/, '');
              const price = Number(d.p);
              const qty = Number(d.q);
              const ts = Number(d.T) || Date.now();
              this.pushPerpPrint(ticker, `pbn-${d.s}-${d.a ?? ts}`, ts, d.m ? 'SELL' : 'BUY', price * qty);
            }
          }
        } catch {
          // Ignore malformed perp frame
        }
      });

      ws.addEventListener('close', () => {
        this.perpConnected = false;
        if (this.perpPingTimer) {
          clearInterval(this.perpPingTimer);
          this.perpPingTimer = null;
        }
        if (!didOpen) {
          this.perpOpenFailures += 1;
          this.perpProviderIdx = (this.perpProviderIdx + 1) % PERP_STREAM_ORDER.length;
        }
        this.schedulePerpReconnect();
      });

      ws.addEventListener('error', () => {
        this.perpConnected = false;
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
      });
    } catch {
      this.perpConnected = false;
      this.perpOpenFailures += 1;
      this.perpProviderIdx = (this.perpProviderIdx + 1) % PERP_STREAM_ORDER.length;
      this.schedulePerpReconnect();
    }
  }

  private schedulePerpReconnect(): void {
    if (this.stopped || this.perpReconnectTimer) return;
    const delayMs = this.perpOpenFailures > 0 && this.perpOpenFailures < PERP_STREAM_ORDER.length ? 800 : 6000;
    this.perpReconnectTimer = setTimeout(() => {
      this.perpReconnectTimer = null;
      this.connectPerp();
    }, delayMs);
    this.perpReconnectTimer.unref();
  }
}
