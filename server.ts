import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PriceWatcher } from './server/priceWatcher.ts';
import { SignalStore, type CloseReason } from './server/signalStore.ts';
import {
  formatLifecycleReply,
  getTelegramEnv,
  TelegramQueue,
} from './server/telegramQueue.ts';
import {
  buildDeltaRiverComment,
  buildFootprintBars,
  computeAutoLeverage,
  computeDivergenceMatrix,
  computeIndicators,
  DEFAULT_SIGNAL_SL_PCT,
  DEFAULT_SIGNAL_TP_PCT,
  detectFvgZones,
  estimateVolatilityPct,
  evaluateSignalQualityGate,
  formatSignalHeadline,
  formatTelegramSignalHtml,
  isCryptoOnlyTicker,
  runGoshaAnalyzer,
} from './src/utils/orderFlow.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

type Chain = 'SOL' | 'ETH' | 'BASE' | 'BSC' | 'ARB' | 'BTC' | 'OTHER';
type ExchangeId =
  | 'binance'
  | 'coinbase'
  | 'bybit'
  | 'okx'
  | 'kraken'
  | 'kucoin'
  | 'gate'
  | 'bitget'
  | 'mexc'
  | 'hyperliquid'
  | 'dexscreener'
  | 'geckoterminal';

type Timeframe = '1m' | '5m' | '15m' | '1h';

interface ExchangeHealth {
  id: ExchangeId;
  name: string;
  kind: 'CEX' | 'DEX' | 'PERP DEX';
  status: 'online' | 'degraded' | 'offline';
  pairsCount: number;
  latencyMs: number;
  error?: string;
}

interface RawMarket {
  id: string;
  exchange: ExchangeId;
  exchangeLabel: string;
  exchangeKind: 'CEX' | 'DEX' | 'PERP DEX';
  dexId?: string;
  symbol: string; // exchange-native pair symbol (or poolAddress for DEX)
  ticker: string;
  quoteTicker: string;
  name: string;
  chain: Chain;
  pairAddress: string;
  baseAddress?: string;
  price: number;
  marketCap: number | null;
  liquidity: number | null;
  volume24h: number;
  change24h: number;
  high24h?: number;
  low24h?: number;
  buys24h?: number;
  sells24h?: number;
  buys1h?: number;
  sells1h?: number;
  openInterestUsd?: number;
  fundingRatePct?: number;
  pairCreatedAt?: number;
  dexUrl?: string;
  updatedAt: number;
}

interface NormalizedCandle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface NormalizedTrade {
  id: string;
  timestamp: number;
  time: string;
  price: number;
  qty: number;
  sizeUsd: number;
  side: 'BUY' | 'SELL';
  txHash?: string;
}

interface NormalizedBookLevel {
  price: number;
  size: number;
  sizeUsd: number;
  cumulative: number;
  side: 'ask' | 'bid';
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): T | null {
  const hit = cache.get(key);
  if (!hit || Date.now() > hit.expiresAt) return null;
  return hit.value as T;
}

function setCached<T>(key: string, value: T, ttlMs: number): T {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function formatHHMM(tsMs: number): string {
  const d = new Date(tsMs);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function formatHHMMSS(tsMs: number): string {
  const d = new Date(tsMs);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
}

function inferChainFromTicker(ticker: string): Chain {
  const t = ticker.toUpperCase();
  if (t === 'SOL' || t === 'JUP' || t === 'BONK' || t === 'WIF' || t === 'RAY' || t === 'PYTH') return 'SOL';
  if (t === 'ETH' || t === 'LINK' || t === 'UNI' || t === 'AAVE' || t === 'PEPE' || t === 'MKR' || t === 'LDO') return 'ETH';
  if (t === 'BNB' || t === 'CAKE') return 'BSC';
  if (t === 'ARB' || t === 'GMX' || t === 'PENDLE') return 'ARB';
  if (t === 'AERO' || t === 'BRETT' || t === 'VIRTUAL') return 'BASE';
  if (t === 'BTC' || t === 'XBT' || t === 'WBTC') return 'BTC';
  return 'OTHER';
}

const DEX_CHAIN_MAP: Record<string, Chain> = {
  solana: 'SOL',
  ethereum: 'ETH',
  eth: 'ETH',
  base: 'BASE',
  bsc: 'BSC',
  arbitrum: 'ARB',
};

const GECKO_NETWORK_MAP: Record<string, string> = {
  SOL: 'solana',
  ETH: 'eth',
  BASE: 'base',
  BSC: 'bsc',
  ARB: 'arbitrum',
};

const GOPLUS_CHAIN_ID: Record<string, string> = {
  ETH: '1',
  BSC: '56',
  ARB: '42161',
  BASE: '8453',
};

const ALLOWED_EXCHANGES = new Set<ExchangeId>([
  'binance',
  'coinbase',
  'bybit',
  'okx',
  'kraken',
  'kucoin',
  'gate',
  'bitget',
  'mexc',
  'hyperliquid',
  'dexscreener',
  'geckoterminal',
]);

const ALLOWED_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '1h']);

function sanitizeSymbol(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9._:/-]{2,88}$/.test(trimmed)) return '';
  return trimmed;
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 6500): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'AlphaSwarmTerminal/1.0',
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

const BINANCE_BASES = ['https://data-api.binance.vision', 'https://api.binance.com'];

async function fetchBinanceJson<T>(pathAndQuery: string): Promise<T> {
  let lastErr: unknown;
  for (const base of BINANCE_BASES) {
    try {
      return await fetchJson<T>(`${base}${pathAndQuery}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Binance unavailable');
}

const CEX_TARGET_BASES = ['BTC', 'ETH', 'SOL', 'BNB', 'ARB', 'DOGE', 'LINK', 'AVAX', 'SUI', 'PEPE', 'UNI', 'XRP'];

async function loadBinanceMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const syms = JSON.stringify(CEX_TARGET_BASES.map((b) => `${b}USDT`));
    const data = await fetchBinanceJson<Array<{
      symbol: string;
      lastPrice: string;
      priceChangePercent: string;
      quoteVolume: string;
      highPrice: string;
      lowPrice: string;
      count: number;
    }>>(`/api/v3/ticker/24hr?symbols=${encodeURIComponent(syms)}`);

    const markets: RawMarket[] = data
      .map((row) => {
        const base = row.symbol.replace(/USDT$/, '');
        const price = Number(row.lastPrice);
        if (!Number.isFinite(price) || price <= 0) return null;
        return {
          id: `binance:${row.symbol}`,
          exchange: 'binance' as ExchangeId,
          exchangeLabel: 'Binance',
          exchangeKind: 'CEX' as const,
          symbol: row.symbol,
          ticker: base,
          quoteTicker: 'USDT',
          name: `${base} / USDT`,
          chain: inferChainFromTicker(base),
          pairAddress: `binance:${row.symbol}`,
          price,
          marketCap: null,
          liquidity: null,
          volume24h: Number(row.quoteVolume) || 0,
          change24h: Number(row.priceChangePercent) || 0,
          high24h: Number(row.highPrice) || undefined,
          low24h: Number(row.lowPrice) || undefined,
          buys24h: Math.round((Number(row.count) || 0) * 0.5),
          sells24h: Math.round((Number(row.count) || 0) * 0.5),
          dexUrl: `https://www.binance.com/en/trade/${base}_USDT`,
          updatedAt: Date.now(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return {
      markets,
      health: { id: 'binance', name: 'Binance', kind: 'CEX', status: 'online', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'binance', name: 'Binance', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadCoinbaseMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  const ids = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'LINK-USD', 'AVAX-USD', 'SUI-USD', 'DOGE-USD', 'UNI-USD'];
  try {
    const settled = await Promise.allSettled(
      ids.map(async (id) => {
        const stats = await fetchJson<{
          open: string;
          high: string;
          low: string;
          last: string;
          volume: string;
        }>(`https://api.exchange.coinbase.com/products/${id}/stats`);
        const last = Number(stats.last);
        const open = Number(stats.open);
        if (!Number.isFinite(last) || last <= 0) return null;
        const base = id.split('-')[0];
        const chg = open > 0 ? ((last - open) / open) * 100 : 0;
        const volUsd = (Number(stats.volume) || 0) * last;
        return {
          id: `coinbase:${id}`,
          exchange: 'coinbase' as ExchangeId,
          exchangeLabel: 'Coinbase',
          exchangeKind: 'CEX' as const,
          symbol: id,
          ticker: base,
          quoteTicker: 'USD',
          name: `${base} / USD`,
          chain: inferChainFromTicker(base),
          pairAddress: `coinbase:${id}`,
          price: last,
          marketCap: null,
          liquidity: null,
          volume24h: volUsd,
          change24h: Number(chg.toFixed(2)),
          high24h: Number(stats.high) || undefined,
          low24h: Number(stats.low) || undefined,
          dexUrl: `https://www.coinbase.com/advanced-trade/spot/${id}`,
          updatedAt: Date.now(),
        } as RawMarket;
      })
    );
    const markets = settled
      .filter((s): s is PromiseFulfilledResult<RawMarket | null> => s.status === 'fulfilled')
      .map((s) => s.value)
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return {
      markets,
      health: {
        id: 'coinbase',
        name: 'Coinbase',
        kind: 'CEX',
        status: markets.length > 0 ? 'online' : 'offline',
        pairsCount: markets.length,
        latencyMs: Date.now() - started,
      },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'coinbase', name: 'Coinbase', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadBybitMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const res = await fetchJson<{
      result?: {
        list?: Array<{
          symbol: string;
          lastPrice: string;
          price24hPcnt: string;
          turnover24h: string;
          highPrice24h: string;
          lowPrice24h: string;
        }>;
      };
    }>('https://api.bybit.com/v5/market/tickers?category=spot');

    const want = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'ARBUSDT', 'SUIUSDT', 'DOGEUSDT', 'LINKUSDT']);
    const markets: RawMarket[] = (res.result?.list ?? [])
      .filter((r) => want.has(r.symbol))
      .map((r) => {
        const base = r.symbol.replace(/USDT$/, '');
        const price = Number(r.lastPrice);
        if (!Number.isFinite(price) || price <= 0) return null;
        return {
          id: `bybit:${r.symbol}`,
          exchange: 'bybit' as ExchangeId,
          exchangeLabel: 'Bybit',
          exchangeKind: 'CEX' as const,
          symbol: r.symbol,
          ticker: base,
          quoteTicker: 'USDT',
          name: `${base} / USDT`,
          chain: inferChainFromTicker(base),
          pairAddress: `bybit:${r.symbol}`,
          price,
          marketCap: null,
          liquidity: null,
          volume24h: Number(r.turnover24h) || 0,
          change24h: Number(((Number(r.price24hPcnt) || 0) * 100).toFixed(2)),
          high24h: Number(r.highPrice24h) || undefined,
          low24h: Number(r.lowPrice24h) || undefined,
          dexUrl: `https://www.bybit.com/en/trade/spot/${base}/USDT`,
          updatedAt: Date.now(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return {
      markets,
      health: { id: 'bybit', name: 'Bybit', kind: 'CEX', status: markets.length ? 'online' : 'degraded', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'bybit', name: 'Bybit', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadOkxMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const res = await fetchJson<{
      data?: Array<{
        instId: string;
        last: string;
        open24h: string;
        high24h: string;
        low24h: string;
        volCcy24h: string;
      }>;
    }>('https://www.okx.com/api/v5/market/tickers?instType=SPOT');
    const want = new Set(['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'BNB-USDT', 'ARB-USDT', 'SUI-USDT', 'DOGE-USDT', 'PEPE-USDT']);
    const markets: RawMarket[] = (res.data ?? [])
      .filter((r) => want.has(r.instId))
      .map((r) => {
        const base = r.instId.split('-')[0];
        const price = Number(r.last);
        const open = Number(r.open24h);
        if (!Number.isFinite(price) || price <= 0) return null;
        return {
          id: `okx:${r.instId}`,
          exchange: 'okx' as ExchangeId,
          exchangeLabel: 'OKX',
          exchangeKind: 'CEX' as const,
          symbol: r.instId,
          ticker: base,
          quoteTicker: 'USDT',
          name: `${base} / USDT`,
          chain: inferChainFromTicker(base),
          pairAddress: `okx:${r.instId}`,
          price,
          marketCap: null,
          liquidity: null,
          volume24h: Number(r.volCcy24h) || 0,
          change24h: open > 0 ? Number((((price - open) / open) * 100).toFixed(2)) : 0,
          high24h: Number(r.high24h) || undefined,
          low24h: Number(r.low24h) || undefined,
          dexUrl: `https://www.okx.com/trade-spot/${r.instId.toLowerCase()}`,
          updatedAt: Date.now(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return {
      markets,
      health: { id: 'okx', name: 'OKX', kind: 'CEX', status: markets.length ? 'online' : 'degraded', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'okx', name: 'OKX', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

const KRAKEN_PAIRS: Array<{ query: string; ticker: string }> = [
  { query: 'XBTUSD', ticker: 'BTC' },
  { query: 'ETHUSD', ticker: 'ETH' },
  { query: 'SOLUSD', ticker: 'SOL' },
  { query: 'ARBUSD', ticker: 'ARB' },
  { query: 'LINKUSD', ticker: 'LINK' },
  { query: 'AVAXUSD', ticker: 'AVAX' },
];

async function loadKrakenMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const pairStr = KRAKEN_PAIRS.map((p) => p.query).join(',');
    const res = await fetchJson<{
      result?: Record<string, { c: string[]; o: string; v: string[]; h: string[]; l: string[] }>;
    }>(`https://api.kraken.com/0/public/Ticker?pair=${pairStr}`);
    const result = res.result ?? {};
    const markets: RawMarket[] = [];
    for (const [key, val] of Object.entries(result)) {
      const match = KRAKEN_PAIRS.find((p) => key.toUpperCase().includes(p.query.replace('USD', '')));
      const ticker = match?.ticker ?? key.replace(/Z?USD$/, '').replace(/^X/, '');
      const price = Number(val.c?.[0]);
      const open = Number(val.o);
      if (!Number.isFinite(price) || price <= 0) continue;
      markets.push({
        id: `kraken:${key}`,
        exchange: 'kraken',
        exchangeLabel: 'Kraken',
        exchangeKind: 'CEX',
        symbol: key,
        ticker,
        quoteTicker: 'USD',
        name: `${ticker} / USD`,
        chain: inferChainFromTicker(ticker),
        pairAddress: `kraken:${key}`,
        price,
        marketCap: null,
        liquidity: null,
        volume24h: (Number(val.v?.[1]) || 0) * price,
        change24h: open > 0 ? Number((((price - open) / open) * 100).toFixed(2)) : 0,
        high24h: Number(val.h?.[1]) || undefined,
        low24h: Number(val.l?.[1]) || undefined,
        dexUrl: `https://pro.kraken.com/app/trade/${ticker.toLowerCase()}-usd`,
        updatedAt: Date.now(),
      });
    }
    return {
      markets,
      health: { id: 'kraken', name: 'Kraken', kind: 'CEX', status: markets.length ? 'online' : 'degraded', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'kraken', name: 'Kraken', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadKucoinMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const res = await fetchJson<{
      data?: {
        ticker?: Array<{
          symbol: string;
          last: string;
          changeRate: string;
          volValue: string;
          high: string;
          low: string;
        }>;
      };
    }>('https://api.kucoin.com/api/v1/market/allTickers');
    const want = new Set(['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'BNB-USDT', 'ARB-USDT', 'SUI-USDT']);
    const markets: RawMarket[] = (res.data?.ticker ?? [])
      .filter((r) => want.has(r.symbol))
      .map((r) => {
        const base = r.symbol.split('-')[0];
        const price = Number(r.last);
        if (!Number.isFinite(price) || price <= 0) return null;
        return {
          id: `kucoin:${r.symbol}`,
          exchange: 'kucoin' as ExchangeId,
          exchangeLabel: 'KuCoin',
          exchangeKind: 'CEX' as const,
          symbol: r.symbol,
          ticker: base,
          quoteTicker: 'USDT',
          name: `${base} / USDT`,
          chain: inferChainFromTicker(base),
          pairAddress: `kucoin:${r.symbol}`,
          price,
          marketCap: null,
          liquidity: null,
          volume24h: Number(r.volValue) || 0,
          change24h: Number(((Number(r.changeRate) || 0) * 100).toFixed(2)),
          high24h: Number(r.high) || undefined,
          low24h: Number(r.low) || undefined,
          dexUrl: `https://www.kucoin.com/trade/${r.symbol}`,
          updatedAt: Date.now(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return {
      markets,
      health: { id: 'kucoin', name: 'KuCoin', kind: 'CEX', status: markets.length ? 'online' : 'degraded', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'kucoin', name: 'KuCoin', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadGateMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  const pairs = ['BTC_USDT', 'ETH_USDT', 'SOL_USDT', 'BNB_USDT', 'ARB_USDT'];
  try {
    const settled = await Promise.allSettled(
      pairs.map((p) =>
        fetchJson<Array<{ currency_pair: string; last: string; change_percentage: string; quote_volume: string; high_24h: string; low_24h: string }>>(
          `https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${p}`
        )
      )
    );
    const markets: RawMarket[] = settled
      .filter((s): s is PromiseFulfilledResult<Array<{ currency_pair: string; last: string; change_percentage: string; quote_volume: string; high_24h: string; low_24h: string }>> => s.status === 'fulfilled')
      .flatMap((s) => s.value ?? [])
      .map((r) => {
        const base = r.currency_pair.split('_')[0];
        const price = Number(r.last);
        if (!Number.isFinite(price) || price <= 0) return null;
        return {
          id: `gate:${r.currency_pair}`,
          exchange: 'gate' as ExchangeId,
          exchangeLabel: 'Gate.io',
          exchangeKind: 'CEX' as const,
          symbol: r.currency_pair,
          ticker: base,
          quoteTicker: 'USDT',
          name: `${base} / USDT`,
          chain: inferChainFromTicker(base),
          pairAddress: `gate:${r.currency_pair}`,
          price,
          marketCap: null,
          liquidity: null,
          volume24h: Number(r.quote_volume) || 0,
          change24h: Number(r.change_percentage) || 0,
          high24h: Number(r.high_24h) || undefined,
          low24h: Number(r.low_24h) || undefined,
          dexUrl: `https://www.gate.io/trade/${r.currency_pair}`,
          updatedAt: Date.now(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return {
      markets,
      health: { id: 'gate', name: 'Gate.io', kind: 'CEX', status: markets.length ? 'online' : 'offline', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'gate', name: 'Gate.io', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadBitgetMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const res = await fetchJson<{
      data?: Array<{ symbol: string; lastPr: string; change24h: string; usdtVolume: string; high24h: string; low24h: string }>;
    }>('https://api.bitget.com/api/v2/spot/market/tickers');
    const want = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'ARBUSDT', 'SUIUSDT']);
    const markets: RawMarket[] = (res.data ?? [])
      .filter((r) => want.has(r.symbol))
      .map((r) => {
        const base = r.symbol.replace(/USDT$/, '');
        const price = Number(r.lastPr);
        if (!Number.isFinite(price) || price <= 0) return null;
        return {
          id: `bitget:${r.symbol}`,
          exchange: 'bitget' as ExchangeId,
          exchangeLabel: 'Bitget',
          exchangeKind: 'CEX' as const,
          symbol: r.symbol,
          ticker: base,
          quoteTicker: 'USDT',
          name: `${base} / USDT`,
          chain: inferChainFromTicker(base),
          pairAddress: `bitget:${r.symbol}`,
          price,
          marketCap: null,
          liquidity: null,
          volume24h: Number(r.usdtVolume) || 0,
          change24h: Number(((Number(r.change24h) || 0) * 100).toFixed(2)),
          high24h: Number(r.high24h) || undefined,
          low24h: Number(r.low24h) || undefined,
          dexUrl: `https://www.bitget.com/spot/${r.symbol}`,
          updatedAt: Date.now(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return {
      markets,
      health: { id: 'bitget', name: 'Bitget', kind: 'CEX', status: markets.length ? 'online' : 'degraded', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'bitget', name: 'Bitget', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadMexcMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  const pairs = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'ARBUSDT', 'BNBUSDT'];
  try {
    const settled = await Promise.allSettled(
      pairs.map((p) =>
        fetchJson<{ symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string; highPrice: string; lowPrice: string }>(
          `https://api.mexc.com/api/v3/ticker/24hr?symbol=${p}`
        )
      )
    );
    const markets: RawMarket[] = settled
      .filter((s): s is PromiseFulfilledResult<{ symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string; highPrice: string; lowPrice: string }> => s.status === 'fulfilled')
      .map((s) => s.value)
      .map((r) => {
        const base = r.symbol.replace(/USDT$/, '');
        const price = Number(r.lastPrice);
        if (!Number.isFinite(price) || price <= 0) return null;
        return {
          id: `mexc:${r.symbol}`,
          exchange: 'mexc' as ExchangeId,
          exchangeLabel: 'MEXC',
          exchangeKind: 'CEX' as const,
          symbol: r.symbol,
          ticker: base,
          quoteTicker: 'USDT',
          name: `${base} / USDT`,
          chain: inferChainFromTicker(base),
          pairAddress: `mexc:${r.symbol}`,
          price,
          marketCap: null,
          liquidity: null,
          volume24h: Number(r.quoteVolume) || 0,
          change24h: Number(((Number(r.priceChangePercent) || 0) * 100).toFixed(2)),
          high24h: Number(r.highPrice) || undefined,
          low24h: Number(r.lowPrice) || undefined,
          dexUrl: `https://www.mexc.com/exchange/${base}_USDT`,
          updatedAt: Date.now(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return {
      markets,
      health: { id: 'mexc', name: 'MEXC', kind: 'CEX', status: markets.length ? 'online' : 'offline', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'mexc', name: 'MEXC', kind: 'CEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadHyperliquidMarkets(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const res = await fetchJson<
      [{ universe: Array<{ name: string; maxLeverage: number }> }, Array<{ midPx: string; prevDayPx: string; dayNtlVlm: string; openInterest: string; funding: string; markPx: string }>]
    >('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
    });
    const universe = res[0]?.universe ?? [];
    const ctxs = res[1] ?? [];
    const want = new Set(['BTC', 'ETH', 'SOL', 'ARB', 'SUI', 'LINK', 'AVAX', 'DOGE', 'HYPE']);
    const markets: RawMarket[] = [];
    universe.forEach((u, i) => {
      if (!want.has(u.name)) return;
      const ctx = ctxs[i];
      if (!ctx) return;
      const price = Number(ctx.midPx || ctx.markPx);
      const prev = Number(ctx.prevDayPx);
      if (!Number.isFinite(price) || price <= 0) return;
      markets.push({
        id: `hyperliquid:${u.name}`,
        exchange: 'hyperliquid',
        exchangeLabel: 'Hyperliquid',
        exchangeKind: 'PERP DEX',
        symbol: u.name,
        ticker: u.name,
        quoteTicker: 'PERP',
        name: `${u.name}-PERP`,
        chain: inferChainFromTicker(u.name),
        pairAddress: `hyperliquid:${u.name}`,
        price,
        marketCap: null,
        liquidity: null,
        volume24h: Number(ctx.dayNtlVlm) || 0,
        change24h: prev > 0 ? Number((((price - prev) / prev) * 100).toFixed(2)) : 0,
        openInterestUsd: (Number(ctx.openInterest) || 0) * price,
        fundingRatePct: (Number(ctx.funding) || 0) * 100,
        dexUrl: `https://app.hyperliquid.xyz/trade/${u.name}`,
        updatedAt: Date.now(),
      });
    });
    return {
      markets,
      health: { id: 'hyperliquid', name: 'Hyperliquid', kind: 'PERP DEX', status: markets.length ? 'online' : 'degraded', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'hyperliquid', name: 'Hyperliquid', kind: 'PERP DEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadGeckoTerminalTrending(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  const networks: Array<{ net: string; chain: Chain }> = [
    { net: 'solana', chain: 'SOL' },
    { net: 'eth', chain: 'ETH' },
    { net: 'base', chain: 'BASE' },
    { net: 'bsc', chain: 'BSC' },
    { net: 'arbitrum', chain: 'ARB' },
  ];
  try {
    const settled = await Promise.allSettled(
      networks.map(async ({ net, chain }) => {
        const res = await fetchJson<{
          data?: Array<{
            id: string;
            attributes?: {
              name?: string;
              address?: string;
              base_token_price_usd?: string;
              fdv_usd?: string;
              market_cap_usd?: string;
              reserve_in_usd?: string;
              pool_created_at?: string;
              volume_usd?: { h24?: string };
              price_change_percentage?: { h24?: string };
              transactions?: { h1?: { buys?: number; sells?: number }; h24?: { buys?: number; sells?: number } };
            };
            relationships?: {
              base_token?: { data?: { id?: string } };
              dex?: { data?: { id?: string } };
            };
          }>;
        }>(`https://api.geckoterminal.com/api/v2/networks/${net}/trending_pools?page=1`);

        return (res.data ?? [])
          .slice(0, 4)
          .map((pool) => {
            const attr = pool.attributes;
            if (!attr?.address) return null;
            const price = Number(attr.base_token_price_usd);
            if (!Number.isFinite(price) || price <= 0) return null;
            const nameParts = (attr.name ?? '').split('/').map((s) => s.trim());
            const ticker = (nameParts[0] || 'TOKEN').replace(/\s+\d+(\.\d+)?%$/i, '').slice(0, 12);
            const rawQuote = (nameParts[1] || 'USD').replace(/\s+\d+(\.\d+)?%$/i, '').trim();
            const quote = (rawQuote || 'USD').slice(0, 8);
            const baseTokenId = pool.relationships?.base_token?.data?.id ?? '';
            const baseAddress = baseTokenId.includes('_') ? baseTokenId.split('_').slice(1).join('_') : undefined;
            const dexId = pool.relationships?.dex?.data?.id ?? 'dex';
            return {
              id: `geckoterminal:${chain}:${attr.address}`,
              exchange: 'geckoterminal' as ExchangeId,
              exchangeLabel: dexId.replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 22),
              exchangeKind: 'DEX' as const,
              dexId,
              symbol: attr.address,
              ticker,
              quoteTicker: quote,
              name: attr.name ?? `${ticker} / ${quote}`,
              chain,
              pairAddress: attr.address,
              baseAddress,
              price,
              marketCap: Number(attr.market_cap_usd || attr.fdv_usd) || null,
              liquidity: Number(attr.reserve_in_usd) || null,
              volume24h: Number(attr.volume_usd?.h24) || 0,
              change24h: Number(attr.price_change_percentage?.h24) || 0,
              buys1h: attr.transactions?.h1?.buys,
              sells1h: attr.transactions?.h1?.sells,
              buys24h: attr.transactions?.h24?.buys,
              sells24h: attr.transactions?.h24?.sells,
              pairCreatedAt: attr.pool_created_at ? Date.parse(attr.pool_created_at) : undefined,
              dexUrl: `https://www.geckoterminal.com/${net}/pools/${attr.address}`,
              updatedAt: Date.now(),
            } as RawMarket;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
      })
    );

    const markets = settled
      .filter((s): s is PromiseFulfilledResult<RawMarket[]> => s.status === 'fulfilled')
      .flatMap((s) => s.value);
    return {
      markets,
      health: { id: 'geckoterminal', name: 'GeckoTerminal', kind: 'DEX', status: markets.length ? 'online' : 'degraded', pairsCount: markets.length, latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'geckoterminal', name: 'GeckoTerminal', kind: 'DEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function loadDexScreenerBoosts(): Promise<{ markets: RawMarket[]; health: ExchangeHealth }> {
  const started = Date.now();
  try {
    const boosts = await fetchJson<Array<{ chainId?: string; tokenAddress?: string; url?: string }>>(
      'https://api.dexscreener.com/token-boosts/top/v1'
    );
    const wanted = boosts
      .filter((b) => b.chainId && b.tokenAddress && DEX_CHAIN_MAP[b.chainId])
      .slice(0, 12);

    const byChain = new Map<string, string[]>();
    for (const b of wanted) {
      const list = byChain.get(b.chainId!) ?? [];
      if (!list.includes(b.tokenAddress!)) list.push(b.tokenAddress!);
      byChain.set(b.chainId!, list);
    }

    const settled = await Promise.allSettled(
      Array.from(byChain.entries()).map(async ([chainId, addrs]) => {
        const res = await fetchJson<Array<{
          chainId?: string;
          dexId?: string;
          pairAddress?: string;
          url?: string;
          baseToken?: { address?: string; symbol?: string; name?: string };
          quoteToken?: { symbol?: string };
          priceUsd?: string;
          marketCap?: number;
          fdv?: number;
          liquidity?: { usd?: number };
          volume?: { h24?: number };
          priceChange?: { h24?: number };
          txns?: { h1?: { buys?: number; sells?: number }; h24?: { buys?: number; sells?: number } };
          pairCreatedAt?: number;
        }>>(`https://api.dexscreener.com/tokens/v1/${chainId}/${addrs.slice(0, 8).join(',')}`);
        return res ?? [];
      })
    );

    const seenPairs = new Set<string>();
    const markets: RawMarket[] = [];
    for (const s of settled) {
      if (s.status !== 'fulfilled') continue;
      for (const p of s.value) {
        if (!p.pairAddress || !p.chainId || !DEX_CHAIN_MAP[p.chainId]) continue;
        if (seenPairs.has(p.pairAddress)) continue;
        const price = Number(p.priceUsd);
        if (!Number.isFinite(price) || price <= 0) continue;
        if ((p.liquidity?.usd ?? 0) < 5_000) continue;
        seenPairs.add(p.pairAddress);
        const chain = DEX_CHAIN_MAP[p.chainId];
        markets.push({
          id: `dexscreener:${chain}:${p.pairAddress}`,
          exchange: 'dexscreener',
          exchangeLabel: (p.dexId ?? 'DexScreener').replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 14),
          exchangeKind: 'DEX',
          dexId: p.dexId,
          symbol: p.pairAddress,
          ticker: (p.baseToken?.symbol ?? 'TOKEN').slice(0, 12),
          quoteTicker: (p.quoteToken?.symbol ?? 'USD').slice(0, 8),
          name: p.baseToken?.name ?? p.baseToken?.symbol ?? 'Token',
          chain,
          pairAddress: p.pairAddress,
          baseAddress: p.baseToken?.address,
          price,
          marketCap: p.marketCap ?? p.fdv ?? null,
          liquidity: p.liquidity?.usd ?? null,
          volume24h: p.volume?.h24 ?? 0,
          change24h: p.priceChange?.h24 ?? 0,
          buys1h: p.txns?.h1?.buys,
          sells1h: p.txns?.h1?.sells,
          buys24h: p.txns?.h24?.buys,
          sells24h: p.txns?.h24?.sells,
          pairCreatedAt: p.pairCreatedAt,
          dexUrl: p.url,
          updatedAt: Date.now(),
        });
      }
    }

    return {
      markets: markets.slice(0, 14),
      health: { id: 'dexscreener', name: 'DexScreener', kind: 'DEX', status: markets.length ? 'online' : 'degraded', pairsCount: Math.min(markets.length, 14), latencyMs: Date.now() - started },
    };
  } catch (err) {
    return {
      markets: [],
      health: { id: 'dexscreener', name: 'DexScreener', kind: 'DEX', status: 'offline', pairsCount: 0, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : 'error' },
    };
  }
}

async function fetchCandlesForExchange(
  exchange: ExchangeId,
  symbol: string,
  timeframe: Timeframe,
  chain: string
): Promise<NormalizedCandle[]> {
  const limit = 48;
  switch (exchange) {
    case 'binance': {
      const data = await fetchBinanceJson<Array<[number, string, string, string, string, string]>>(
        `/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${timeframe}&limit=${limit}`
      );
      return data.map((k) => ({
        timestamp: k[0],
        time: formatHHMM(k[0]),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]) * Number(k[4]),
      }));
    }
    case 'mexc': {
      const tfMap: Record<Timeframe, string> = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '60m' };
      const data = await fetchJson<Array<[number, string, string, string, string, string]>>(
        `https://api.mexc.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${tfMap[timeframe]}&limit=${limit}`
      );
      return data.map((k) => ({
        timestamp: k[0],
        time: formatHHMM(k[0]),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]) * Number(k[4]),
      }));
    }
    case 'coinbase': {
      const granMap: Record<Timeframe, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };
      const data = await fetchJson<Array<[number, number, number, number, number, number]>>(
        `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}/candles?granularity=${granMap[timeframe]}`
      );
      return data
        .slice(0, limit)
        .reverse()
        .map((k) => ({
          timestamp: k[0] * 1000,
          time: formatHHMM(k[0] * 1000),
          low: k[1],
          high: k[2],
          open: k[3],
          close: k[4],
          volume: k[5] * k[4],
        }));
    }
    case 'bybit': {
      const tfMap: Record<Timeframe, string> = { '1m': '1', '5m': '5', '15m': '15', '1h': '60' };
      const res = await fetchJson<{ result?: { list?: Array<[string, string, string, string, string, string, string]> } }>(
        `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(symbol)}&interval=${tfMap[timeframe]}&limit=${limit}`
      );
      return (res.result?.list ?? [])
        .reverse()
        .map((k) => ({
          timestamp: Number(k[0]),
          time: formatHHMM(Number(k[0])),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[6]) || Number(k[5]) * Number(k[4]),
        }));
    }
    case 'okx': {
      const tfMap: Record<Timeframe, string> = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H' };
      const res = await fetchJson<{ data?: Array<[string, string, string, string, string, string, string]> }>(
        `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(symbol)}&bar=${tfMap[timeframe]}&limit=${limit}`
      );
      return (res.data ?? [])
        .reverse()
        .map((k) => ({
          timestamp: Number(k[0]),
          time: formatHHMM(Number(k[0])),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[6]) || Number(k[5]) * Number(k[4]),
        }));
    }
    case 'kraken': {
      const tfMap: Record<Timeframe, number> = { '1m': 1, '5m': 5, '15m': 15, '1h': 60 };
      const res = await fetchJson<{ result?: Record<string, Array<[number, string, string, string, string, string, string, number]>> }>(
        `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(symbol)}&interval=${tfMap[timeframe]}`
      );
      const key = Object.keys(res.result ?? {}).find((k) => k !== 'last');
      const rows = key ? res.result?.[key] ?? [] : [];
      return rows.slice(-limit).map((k) => ({
        timestamp: k[0] * 1000,
        time: formatHHMM(k[0] * 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[6]) * Number(k[4]),
      }));
    }
    case 'kucoin': {
      const tfMap: Record<Timeframe, string> = { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1hour' };
      const res = await fetchJson<{ data?: Array<[string, string, string, string, string, string, string]> }>(
        `https://api.kucoin.com/api/v1/market/candles?type=${tfMap[timeframe]}&symbol=${encodeURIComponent(symbol)}`
      );
      return (res.data ?? [])
        .slice(0, limit)
        .reverse()
        .map((k) => ({
          timestamp: Number(k[0]) * 1000,
          time: formatHHMM(Number(k[0]) * 1000),
          open: Number(k[1]),
          close: Number(k[2]),
          high: Number(k[3]),
          low: Number(k[4]),
          volume: Number(k[6]) || Number(k[5]) * Number(k[2]),
        }));
    }
    case 'gate': {
      const data = await fetchJson<Array<[string, string, string, string, string, string, string]>>(
        `https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${encodeURIComponent(symbol)}&interval=${timeframe}&limit=${limit}`
      );
      return data.map((k) => ({
        timestamp: Number(k[0]) * 1000,
        time: formatHHMM(Number(k[0]) * 1000),
        volume: Number(k[1]) || 0,
        close: Number(k[2]),
        high: Number(k[3]),
        low: Number(k[4]),
        open: Number(k[5]),
      }));
    }
    case 'bitget': {
      const tfMap: Record<Timeframe, string> = { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1h' };
      const res = await fetchJson<{ data?: Array<[string, string, string, string, string, string, string]> }>(
        `https://api.bitget.com/api/v2/spot/market/candles?symbol=${encodeURIComponent(symbol)}&granularity=${tfMap[timeframe]}&limit=${limit}`
      );
      return (res.data ?? [])
        .reverse()
        .map((k) => ({
          timestamp: Number(k[0]),
          time: formatHHMM(Number(k[0])),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[6]) || Number(k[5]) * Number(k[4]),
        }));
    }
    case 'hyperliquid': {
      const stepMsMap: Record<Timeframe, number> = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000 };
      const endTime = Date.now();
      const startTime = endTime - stepMsMap[timeframe] * (limit + 2);
      const data = await fetchJson<Array<{ t: number; o: string; h: string; l: string; c: string; v: string }>>(
        'https://api.hyperliquid.xyz/info',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'candleSnapshot',
            req: { coin: symbol, interval: timeframe, startTime, endTime },
          }),
        }
      );
      return (data ?? []).slice(-limit).map((k) => ({
        timestamp: k.t,
        time: formatHHMM(k.t),
        open: Number(k.o),
        high: Number(k.h),
        low: Number(k.l),
        close: Number(k.c),
        volume: Number(k.v) * Number(k.c),
      }));
    }
    case 'dexscreener':
    case 'geckoterminal': {
      const net = GECKO_NETWORK_MAP[chain.toUpperCase()] ?? 'solana';
      const pathTf = timeframe === '1h' ? 'hour?aggregate=1' : `minute?aggregate=${timeframe.replace('m', '')}`;
      const res = await fetchJson<{ data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } } }>(
        `https://api.geckoterminal.com/api/v2/networks/${net}/pools/${encodeURIComponent(symbol)}/ohlcv/${pathTf}&limit=${limit}`
      );
      return (res.data?.attributes?.ohlcv_list ?? [])
        .reverse()
        .map((k) => ({
          timestamp: k[0] * 1000,
          time: formatHHMM(k[0] * 1000),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[5]),
        }));
    }
  }
}

function normalizeBook(
  rawAsks: Array<{ price: number; size: number }>,
  rawBids: Array<{ price: number; size: number }>,
  source: string
) {
  const cleanAsks = rawAsks
    .filter((a) => Number.isFinite(a.price) && a.price > 0 && Number.isFinite(a.size) && a.size > 0)
    .sort((a, b) => a.price - b.price)
    .slice(0, 10);
  const cleanBids = rawBids
    .filter((b) => Number.isFinite(b.price) && b.price > 0 && Number.isFinite(b.size) && b.size > 0)
    .sort((a, b) => b.price - a.price)
    .slice(0, 10);

  let askCum = 0;
  const asks: NormalizedBookLevel[] = cleanAsks
    .map((l) => {
      const sizeUsd = l.price * l.size;
      askCum += sizeUsd;
      return { price: l.price, size: l.size, sizeUsd, cumulative: askCum, side: 'ask' as const };
    })
    .reverse();

  let bidCum = 0;
  const bids: NormalizedBookLevel[] = cleanBids.map((l) => {
    const sizeUsd = l.price * l.size;
    bidCum += sizeUsd;
    return { price: l.price, size: l.size, sizeUsd, cumulative: bidCum, side: 'bid' as const };
  });

  const bestAsk = cleanAsks[0]?.price ?? 0;
  const bestBid = cleanBids[0]?.price ?? 0;
  const mid = bestAsk > 0 && bestBid > 0 ? (bestAsk + bestBid) / 2 : bestAsk || bestBid || 1;
  const spread = bestAsk > 0 && bestBid > 0 ? bestAsk - bestBid : 0;
  const spreadPct = (spread / mid) * 100;
  const totalDepth = askCum + bidCum || 1;
  const imbalancePct = ((bidCum - askCum) / totalDepth) * 100;

  return {
    supported: asks.length > 0 || bids.length > 0,
    source,
    asks,
    bids,
    spread,
    spreadPct,
    imbalancePct,
    maxCumulative: Math.max(askCum, bidCum, 1),
    updatedAt: Date.now(),
  };
}

async function fetchOrderBookForExchange(exchange: ExchangeId, symbol: string) {
  switch (exchange) {
    case 'binance': {
      const d = await fetchBinanceJson<{ asks: [string, string][]; bids: [string, string][] }>(
        `/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=15`
      );
      return normalizeBook(
        d.asks.map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        d.bids.map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'Binance L2'
      );
    }
    case 'mexc': {
      const d = await fetchJson<{ asks: [string, string][]; bids: [string, string][] }>(
        `https://api.mexc.com/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=15`
      );
      return normalizeBook(
        d.asks.map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        d.bids.map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'MEXC L2'
      );
    }
    case 'coinbase': {
      const d = await fetchJson<{ asks: [string, string, number][]; bids: [string, string, number][] }>(
        `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}/book?level=2`
      );
      return normalizeBook(
        (d.asks ?? []).slice(0, 15).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        (d.bids ?? []).slice(0, 15).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'Coinbase L2'
      );
    }
    case 'bybit': {
      const res = await fetchJson<{ result?: { a?: [string, string][]; b?: [string, string][] } }>(
        `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${encodeURIComponent(symbol)}&limit=15`
      );
      return normalizeBook(
        (res.result?.a ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        (res.result?.b ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'Bybit L2'
      );
    }
    case 'okx': {
      const res = await fetchJson<{ data?: Array<{ asks: [string, string][]; bids: [string, string][] }> }>(
        `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(symbol)}&sz=15`
      );
      const book = res.data?.[0];
      return normalizeBook(
        (book?.asks ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        (book?.bids ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'OKX L2'
      );
    }
    case 'kraken': {
      const res = await fetchJson<{ result?: Record<string, { asks: [string, string, number][]; bids: [string, string, number][] }> }>(
        `https://api.kraken.com/0/public/Depth?pair=${encodeURIComponent(symbol)}&count=15`
      );
      const key = Object.keys(res.result ?? {})[0];
      const book = key ? res.result?.[key] : undefined;
      return normalizeBook(
        (book?.asks ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        (book?.bids ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'Kraken L2'
      );
    }
    case 'kucoin': {
      const res = await fetchJson<{ data?: { asks?: [string, string][]; bids?: [string, string][] } }>(
        `https://api.kucoin.com/api/v1/market/orderbook/level2_20?symbol=${encodeURIComponent(symbol)}`
      );
      return normalizeBook(
        (res.data?.asks ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        (res.data?.bids ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'KuCoin L2'
      );
    }
    case 'gate': {
      const d = await fetchJson<{ asks: [string, string][]; bids: [string, string][] }>(
        `https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${encodeURIComponent(symbol)}&limit=15`
      );
      return normalizeBook(
        (d.asks ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        (d.bids ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'Gate.io L2'
      );
    }
    case 'bitget': {
      const res = await fetchJson<{ data?: { asks?: [string, string][]; bids?: [string, string][] } }>(
        `https://api.bitget.com/api/v2/spot/market/orderbook?symbol=${encodeURIComponent(symbol)}&limit=15`
      );
      return normalizeBook(
        (res.data?.asks ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        (res.data?.bids ?? []).map(([p, s]) => ({ price: Number(p), size: Number(s) })),
        'Bitget L2'
      );
    }
    case 'hyperliquid': {
      const res = await fetchJson<{ levels?: [Array<{ px: string; sz: string }>, Array<{ px: string; sz: string }>] }>(
        'https://api.hyperliquid.xyz/info',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'l2Book', coin: symbol }),
        }
      );
      const bidsRaw = res.levels?.[0] ?? [];
      const asksRaw = res.levels?.[1] ?? [];
      return normalizeBook(
        asksRaw.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        bidsRaw.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        'Hyperliquid L2'
      );
    }
    case 'dexscreener':
    case 'geckoterminal':
      return {
        supported: false,
        source: 'AMM Pool',
        reason: 'On-chain AMM pools do not have a central limit order book. View real swap prints & liquidity flow.',
        asks: [],
        bids: [],
        spread: 0,
        spreadPct: 0,
        imbalancePct: 0,
        maxCumulative: 1,
        updatedAt: Date.now(),
      };
  }
}

async function fetchTradesForExchange(exchange: ExchangeId, symbol: string, chain: string): Promise<NormalizedTrade[]> {
  switch (exchange) {
    case 'binance': {
      const data = await fetchBinanceJson<Array<{ a: number; p: string; q: string; T: number; m: boolean }>>(
        `/api/v3/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=120`
      );
      return data.reverse().map((t) => {
        const price = Number(t.p);
        const qty = Number(t.q);
        return {
          id: `bn-${t.a}`,
          timestamp: t.T,
          time: formatHHMMSS(t.T),
          price,
          qty,
          sizeUsd: price * qty,
          side: t.m ? 'SELL' : 'BUY',
        };
      });
    }
    case 'mexc': {
      const data = await fetchJson<Array<{ id?: number; price: string; qty: string; quoteQty?: string; time: number; isBuyerMaker: boolean }>>(
        `https://api.mexc.com/api/v3/trades?symbol=${encodeURIComponent(symbol)}&limit=100`
      );
      return data.reverse().map((t, i) => {
        const price = Number(t.price);
        const qty = Number(t.qty);
        return {
          id: `mx-${t.id ?? i}-${t.time}`,
          timestamp: t.time,
          time: formatHHMMSS(t.time),
          price,
          qty,
          sizeUsd: Number(t.quoteQty) || price * qty,
          side: t.isBuyerMaker ? 'SELL' : 'BUY',
        };
      });
    }
    case 'coinbase': {
      const data = await fetchJson<Array<{ trade_id: number; time: string; price: string; size: string; side: string }>>(
        `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}/trades?limit=100`
      );
      return data.map((t) => {
        const price = Number(t.price);
        const qty = Number(t.size);
        const ts = Date.parse(t.time);
        // On Coinbase API, `side` is the maker side; taker aggressor is the opposite
        const takerSide: 'BUY' | 'SELL' = t.side === 'sell' ? 'BUY' : 'SELL';
        return {
          id: `cb-${t.trade_id}`,
          timestamp: ts,
          time: formatHHMMSS(ts),
          price,
          qty,
          sizeUsd: price * qty,
          side: takerSide,
        };
      });
    }
    case 'bybit': {
      const res = await fetchJson<{ result?: { list?: Array<{ execId: string; price: string; size: string; side: string; time: string }> } }>(
        `https://api.bybit.com/v5/market/recent-trade?category=spot&symbol=${encodeURIComponent(symbol)}&limit=100`
      );
      return (res.result?.list ?? []).map((t) => {
        const price = Number(t.price);
        const qty = Number(t.size);
        const ts = Number(t.time);
        return {
          id: `bb-${t.execId}`,
          timestamp: ts,
          time: formatHHMMSS(ts),
          price,
          qty,
          sizeUsd: price * qty,
          side: t.side === 'Buy' ? 'BUY' : 'SELL',
        };
      });
    }
    case 'okx': {
      const res = await fetchJson<{ data?: Array<{ tradeId: string; px: string; sz: string; side: string; ts: string }> }>(
        `https://www.okx.com/api/v5/market/trades?instId=${encodeURIComponent(symbol)}&limit=100`
      );
      return (res.data ?? []).map((t) => {
        const price = Number(t.px);
        const qty = Number(t.sz);
        const ts = Number(t.ts);
        return {
          id: `okx-${t.tradeId}`,
          timestamp: ts,
          time: formatHHMMSS(ts),
          price,
          qty,
          sizeUsd: price * qty,
          side: t.side === 'buy' ? 'BUY' : 'SELL',
        };
      });
    }
    case 'kraken': {
      const res = await fetchJson<{ result?: Record<string, Array<[string, string, number, string]>> }>(
        `https://api.kraken.com/0/public/Trades?pair=${encodeURIComponent(symbol)}&count=100`
      );
      const key = Object.keys(res.result ?? {}).find((k) => k !== 'last');
      const rows = key ? res.result?.[key] ?? [] : [];
      return rows.reverse().slice(0, 100).map((t, i) => {
        const price = Number(t[0]);
        const qty = Number(t[1]);
        const ts = Math.round(t[2] * 1000);
        return {
          id: `kr-${ts}-${i}`,
          timestamp: ts,
          time: formatHHMMSS(ts),
          price,
          qty,
          sizeUsd: price * qty,
          side: t[3] === 'b' ? 'BUY' : 'SELL',
        };
      });
    }
    case 'kucoin': {
      const res = await fetchJson<{ data?: Array<{ sequence: string; price: string; size: string; side: string; time: number }> }>(
        `https://api.kucoin.com/api/v1/market/histories?symbol=${encodeURIComponent(symbol)}`
      );
      return (res.data ?? []).slice(0, 100).map((t) => {
        const price = Number(t.price);
        const qty = Number(t.size);
        const ts = Math.floor(t.time / 1_000_000);
        return {
          id: `kc-${t.sequence}`,
          timestamp: ts,
          time: formatHHMMSS(ts),
          price,
          qty,
          sizeUsd: price * qty,
          side: t.side === 'buy' ? 'BUY' : 'SELL',
        };
      });
    }
    case 'gate': {
      const data = await fetchJson<Array<{ id: string; create_time_ms: string; side: string; amount: string; price: string }>>(
        `https://api.gateio.ws/api/v4/spot/trades?currency_pair=${encodeURIComponent(symbol)}&limit=100`
      );
      return data.map((t) => {
        const price = Number(t.price);
        const qty = Number(t.amount);
        const ts = Math.round(Number(t.create_time_ms));
        return {
          id: `gt-${t.id}`,
          timestamp: ts,
          time: formatHHMMSS(ts),
          price,
          qty,
          sizeUsd: price * qty,
          side: t.side === 'buy' ? 'BUY' : 'SELL',
        };
      });
    }
    case 'bitget': {
      const res = await fetchJson<{ data?: Array<{ tradeId: string; price: string; size: string; side: string; ts: string }> }>(
        `https://api.bitget.com/api/v2/spot/market/fills?symbol=${encodeURIComponent(symbol)}&limit=100`
      );
      return (res.data ?? []).map((t) => {
        const price = Number(t.price);
        const qty = Number(t.size);
        const ts = Number(t.ts);
        return {
          id: `bg-${t.tradeId}`,
          timestamp: ts,
          time: formatHHMMSS(ts),
          price,
          qty,
          sizeUsd: price * qty,
          side: t.side === 'buy' ? 'BUY' : 'SELL',
        };
      });
    }
    case 'hyperliquid': {
      const data = await fetchJson<Array<{ tid: number; side: string; px: string; sz: string; time: number; hash?: string }>>(
        'https://api.hyperliquid.xyz/info',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'recentTrades', coin: symbol }),
        }
      );
      return (data ?? []).map((t) => {
        const price = Number(t.px);
        const qty = Number(t.sz);
        return {
          id: `hl-${t.tid}`,
          timestamp: t.time,
          time: formatHHMMSS(t.time),
          price,
          qty,
          sizeUsd: price * qty,
          side: t.side === 'B' ? 'BUY' : 'SELL',
          txHash: t.hash,
        };
      });
    }
    case 'dexscreener':
    case 'geckoterminal': {
      const net = GECKO_NETWORK_MAP[chain.toUpperCase()] ?? 'solana';
      const res = await fetchJson<{
        data?: Array<{
          id: string;
          attributes?: {
            block_timestamp?: string;
            tx_hash?: string;
            kind?: string;
            price_from_in_usd?: string;
            price_to_in_usd?: string;
            from_token_amount?: string;
            to_token_amount?: string;
            volume_in_usd?: string;
          };
        }>;
      }>(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/${encodeURIComponent(symbol)}/trades`);
      return (res.data ?? [])
        .map((t) => {
          const a = t.attributes;
          if (!a) return null;
          const isBuy = a.kind === 'buy';
          const price = Number(isBuy ? a.price_to_in_usd : a.price_from_in_usd);
          const qty = Number(isBuy ? a.to_token_amount : a.from_token_amount);
          const sizeUsd = Number(a.volume_in_usd) || price * qty;
          const ts = a.block_timestamp ? Date.parse(a.block_timestamp) : Date.now();
          if (!Number.isFinite(sizeUsd) || sizeUsd <= 0) return null;
          return {
            id: `gttr-${t.id}`,
            timestamp: ts,
            time: formatHHMMSS(ts),
            price: Number.isFinite(price) && price > 0 ? price : 0,
            qty: Number.isFinite(qty) ? qty : 0,
            sizeUsd,
            side: isBuy ? ('BUY' as const) : ('SELL' as const),
            txHash: a.tx_hash,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  let marketsInFlight: Promise<{
    timestamp: number;
    exchanges: ExchangeHealth[];
    markets: RawMarket[];
  }> | null = null;
  const lastGoodByExchange = new Map<ExchangeId, RawMarket[]>();

  async function loadAllMarketsCached(): Promise<{
    timestamp: number;
    exchanges: ExchangeHealth[];
    markets: RawMarket[];
  }> {
    const cacheKey = 'all-markets-v1';
    const cached = getCached<{ timestamp: number; exchanges: ExchangeHealth[]; markets: RawMarket[] }>(cacheKey);
    if (cached) return cached;

    if (marketsInFlight) return marketsInFlight;

    marketsInFlight = (async () => {
      const loaders = [
        loadBinanceMarkets(),
        loadCoinbaseMarkets(),
        loadBybitMarkets(),
        loadOkxMarkets(),
        loadKrakenMarkets(),
        loadKucoinMarkets(),
        loadGateMarkets(),
        loadBitgetMarkets(),
        loadMexcMarkets(),
        loadHyperliquidMarkets(),
        loadGeckoTerminalTrending(),
        loadDexScreenerBoosts(),
      ];

      const results = await Promise.all(loaders);
      const mergedMarkets: RawMarket[] = [];
      const exchanges: ExchangeHealth[] = [];

      for (const r of results) {
        if (r.markets.length > 0) {
          lastGoodByExchange.set(r.health.id, r.markets);
          mergedMarkets.push(...r.markets);
          exchanges.push(r.health);
        } else {
          const fallback = lastGoodByExchange.get(r.health.id);
          if (fallback && fallback.length > 0) {
            mergedMarkets.push(...fallback);
            exchanges.push({
              ...r.health,
              status: 'degraded',
              pairsCount: fallback.length,
              error: r.health.error ?? 'Serving cached live pairs',
            });
          } else {
            exchanges.push(r.health);
          }
        }
      }

      const payload = { timestamp: Date.now(), exchanges, markets: mergedMarkets };
      setCached(cacheKey, payload, mergedMarkets.length >= 20 ? 12_000 : 4_000);
      return payload;
    })();

    try {
      return await marketsInFlight;
    } finally {
      marketsInFlight = null;
    }
  }

  app.get('/api/markets', async (_req: Request, res: Response) => {
    const payload = await loadAllMarketsCached();
    res.json(payload);
  });

  app.get('/api/candles', async (req: Request, res: Response) => {
    const exchange = String(req.query.exchange || '') as ExchangeId;
    const symbol = sanitizeSymbol(req.query.symbol);
    const tf = String(req.query.timeframe || '1m') as Timeframe;
    const chain = String(req.query.chain || 'SOL').toUpperCase();

    if (!ALLOWED_EXCHANGES.has(exchange) || !symbol || !ALLOWED_TIMEFRAMES.has(tf)) {
      res.status(400).json({ error: 'Invalid exchange, symbol, or timeframe' });
      return;
    }

    const key = `candles:${exchange}:${chain}:${symbol}:${tf}`;
    const cached = getCached<unknown>(key);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const candles = await fetchCandlesForExchange(exchange, symbol, tf, chain);
      const payload = { exchange, symbol, timeframe: tf, candles, updatedAt: Date.now() };
      setCached(key, payload, 4000);
      res.json(payload);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Candle fetch failed', candles: [] });
    }
  });

  app.get('/api/orderbook', async (req: Request, res: Response) => {
    const exchange = String(req.query.exchange || '') as ExchangeId;
    const symbol = sanitizeSymbol(req.query.symbol);

    if (!ALLOWED_EXCHANGES.has(exchange) || !symbol) {
      res.status(400).json({ error: 'Invalid exchange or symbol' });
      return;
    }

    const key = `book:${exchange}:${symbol}`;
    const cached = getCached<unknown>(key);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const book = await fetchOrderBookForExchange(exchange, symbol);
      setCached(key, book, 1800);
      res.json(book);
    } catch (err) {
      res.status(502).json({
        supported: false,
        source: exchange,
        reason: err instanceof Error ? err.message : 'Order book unavailable',
        asks: [],
        bids: [],
        spread: 0,
        spreadPct: 0,
        imbalancePct: 0,
        maxCumulative: 1,
      });
    }
  });

  app.get('/api/trades', async (req: Request, res: Response) => {
    const exchange = String(req.query.exchange || '') as ExchangeId;
    const symbol = sanitizeSymbol(req.query.symbol);
    const chain = String(req.query.chain || 'SOL').toUpperCase();

    if (!ALLOWED_EXCHANGES.has(exchange) || !symbol) {
      res.status(400).json({ error: 'Invalid exchange or symbol' });
      return;
    }

    const key = `trades:${exchange}:${chain}:${symbol}`;
    const cached = getCached<unknown>(key);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const trades = await fetchTradesForExchange(exchange, symbol, chain);
      const payload = { exchange, symbol, trades, updatedAt: Date.now() };
      setCached(key, payload, 2000);
      res.json(payload);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Trades fetch failed', trades: [] });
    }
  });

  app.get('/api/safety', async (req: Request, res: Response) => {
    const chain = String(req.query.chain || '').toUpperCase();
    const address = sanitizeSymbol(req.query.address);

    if (!address || !chain) {
      res.status(400).json({ error: 'Invalid chain or address' });
      return;
    }

    const key = `safety:${chain}:${address}`;
    const cached = getCached<unknown>(key);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      if (chain === 'SOL') {
        const d = await fetchJson<{
          score?: number;
          score_normalised?: number;
          risks?: Array<{ name?: string; level?: string; description?: string }>;
          tokenProgram?: string;
        }>(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(address)}/report/summary`);

        const risks = d.risks ?? [];
        const hasMintRisk = risks.some((r) => (r.name ?? '').toLowerCase().includes('mint'));
        const hasFreezeRisk = risks.some((r) => (r.name ?? '').toLowerCase().includes('freeze'));
        const hasLpRisk = risks.some((r) => (r.name ?? '').toLowerCase().includes('lp') && (r.level === 'danger' || r.level === 'warn'));
        const normalizedRisk = typeof d.score_normalised === 'number' ? d.score_normalised : null;
        const payload = {
          oracle: 'RugCheck',
          verified: true,
          riskScore: normalizedRisk,
          mintRevoked: !hasMintRisk,
          freezeRevoked: !hasFreezeRisk,
          lpLockedPct: hasLpRisk ? 0 : null,
          isHoneypotRisk: risks.some((r) => r.level === 'danger'),
          top10HoldersPct: null,
          devWalletPct: null,
          buyTaxPct: null,
          sellTaxPct: null,
          risks: risks.slice(0, 5).map((r) => `${r.name ?? 'Risk'} (${r.level ?? 'info'})`),
        };
        setCached(key, payload, 60_000);
        res.json(payload);
        return;
      }

      const gpChain = GOPLUS_CHAIN_ID[chain];
      if (gpChain) {
        const d = await fetchJson<{
          result?: Record<string, {
            is_honeypot?: string;
            is_mintable?: string;
            buy_tax?: string;
            sell_tax?: string;
            creator_percent?: string;
            holders?: Array<{ percent?: string }>;
            lp_holders?: Array<{ is_locked?: number; percent?: string }>;
          }>;
        }>(`https://api.gopluslabs.io/api/v1/token_security/${gpChain}?contract_addresses=${encodeURIComponent(address.toLowerCase())}`);

        const info = d.result?.[address.toLowerCase()];
        if (!info) {
          res.json({ oracle: 'GoPlus', verified: false, risks: [] });
          return;
        }
        const top10 = (info.holders ?? []).slice(0, 10).reduce((s, h) => s + (Number(h.percent) || 0) * 100, 0);
        const lpLocked = (info.lp_holders ?? []).filter((h) => h.is_locked === 1).reduce((s, h) => s + (Number(h.percent) || 0) * 100, 0);
        const payload = {
          oracle: 'GoPlus Security',
          verified: true,
          riskScore: null,
          mintRevoked: info.is_mintable === '0' ? true : info.is_mintable === '1' ? false : null,
          freezeRevoked: null,
          lpLockedPct: info.lp_holders?.length ? Number(Math.min(100, lpLocked).toFixed(1)) : null,
          isHoneypotRisk: info.is_honeypot === '1',
          top10HoldersPct: info.holders?.length ? Number(Math.min(100, top10).toFixed(1)) : null,
          devWalletPct: info.creator_percent !== undefined ? Number((Number(info.creator_percent) * 100).toFixed(2)) : null,
          buyTaxPct: info.buy_tax !== undefined ? Number((Number(info.buy_tax) * 100).toFixed(2)) : null,
          sellTaxPct: info.sell_tax !== undefined ? Number((Number(info.sell_tax) * 100).toFixed(2)) : null,
          risks: [
            info.is_honeypot === '1' ? 'Honeypot detected' : '',
            info.is_mintable === '1' ? 'Mintable supply' : '',
          ].filter(Boolean),
        };
        setCached(key, payload, 60_000);
        res.json(payload);
        return;
      }

      res.json({ oracle: 'None', verified: false, risks: [] });
    } catch {
      res.json({ oracle: 'Unavailable', verified: false, risks: [] });
    }
  });

  app.get('/api/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2 || q.length > 64) {
      res.json({ markets: [] });
      return;
    }
    try {
      const d = await fetchJson<{
        pairs?: Array<{
          chainId?: string;
          dexId?: string;
          pairAddress?: string;
          url?: string;
          baseToken?: { address?: string; symbol?: string; name?: string };
          quoteToken?: { symbol?: string };
          priceUsd?: string;
          marketCap?: number;
          fdv?: number;
          liquidity?: { usd?: number };
          volume?: { h24?: number };
          priceChange?: { h24?: number };
          txns?: { h1?: { buys?: number; sells?: number }; h24?: { buys?: number; sells?: number } };
          pairCreatedAt?: number;
        }>;
      }>(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(q)}`);

      const markets: RawMarket[] = (d.pairs ?? [])
        .filter((p) => p.pairAddress && p.chainId && DEX_CHAIN_MAP[p.chainId] && Number(p.priceUsd) > 0)
        .slice(0, 12)
        .map((p) => {
          const chain = DEX_CHAIN_MAP[p.chainId!];
          return {
            id: `dexscreener:${chain}:${p.pairAddress}`,
            exchange: 'dexscreener' as ExchangeId,
            exchangeLabel: (p.dexId ?? 'DexScreener').replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 14),
            exchangeKind: 'DEX' as const,
            dexId: p.dexId,
            symbol: p.pairAddress!,
            ticker: (p.baseToken?.symbol ?? 'TOKEN').slice(0, 12),
            quoteTicker: (p.quoteToken?.symbol ?? 'USD').slice(0, 8),
            name: p.baseToken?.name ?? p.baseToken?.symbol ?? 'Token',
            chain,
            pairAddress: p.pairAddress!,
            baseAddress: p.baseToken?.address,
            price: Number(p.priceUsd),
            marketCap: p.marketCap ?? p.fdv ?? null,
            liquidity: p.liquidity?.usd ?? null,
            volume24h: p.volume?.h24 ?? 0,
            change24h: p.priceChange?.h24 ?? 0,
            buys1h: p.txns?.h1?.buys,
            sells1h: p.txns?.h1?.sells,
            buys24h: p.txns?.h24?.buys,
            sells24h: p.txns?.h24?.sells,
            pairCreatedAt: p.pairCreatedAt,
            dexUrl: p.url,
            updatedAt: Date.now(),
          };
        });
      res.json({ markets });
    } catch {
      res.json({ markets: [] });
    }
  });

  // ─── Multi-Exchange Signal Engine & Server-Side Telegram Dispatcher ───────────
  interface ServerDispatchEntry {
    id: string;
    time: string;
    label: string;
    status: 'SENT' | 'SKIP' | 'ERR';
    detail: string;
    messageId?: number | null;
  }

  interface ServerGeneratedSignal {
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
    formattedLine: string;
    detail: string;
    time: string;
    dexUrl?: string;
    pairAddress?: string;
    telegramText: string;
    dispatchStatus: 'READY' | 'SENT' | 'SKIP' | 'PENDING_SECRETS' | 'ERR';
    generatedAt: number;
  }

  const recentTelegramHashes = new Map<string, number>();
  const telegramDispatchLog: ServerDispatchEntry[] = [];
  let latestGeneratedSignals: ServerGeneratedSignal[] = [];
  let lastScanAt: number | null = null;
  let lastScannedMarkets = 0;
  let lastExchangesScanned: string[] = [];
  let totalSignalsSent = 0;
  let scanInProgress = false;

  const autoSignalConfig: {
    enabled: boolean;
    minConfluence: number;
    timeframe: Timeframe;
    depth: number;
    minVol: number;
    tpPct: number;
    slPct: number;
  } = {
    enabled: true,
    minConfluence: 76,
    timeframe: '5m',
    depth: 5,
    minVol: 1.15,
    tpPct: DEFAULT_SIGNAL_TP_PCT,
    slPct: DEFAULT_SIGNAL_SL_PCT,
  };

  function getConfiguredMaxLeverage(): number {
    const raw = Number(process.env.MAX_LEVERAGE);
    if (Number.isFinite(raw) && raw >= 1) return Math.min(25, Math.floor(raw));
    return 12;
  }

  function getTelegramCreds() {
    return getTelegramEnv();
  }

  function formatClockShort(): string {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }

  function formatPriceServer(p: number): string {
    if (!Number.isFinite(p) || p <= 0) return '$0';
    if (p >= 1000) return `$${p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (p >= 1) return `$${p.toFixed(4)}`;
    if (p >= 0.001) return `$${p.toFixed(6)}`;
    return `$${p.toFixed(8)}`;
  }

  function pushDispatchLog(entry: Omit<ServerDispatchEntry, 'id' | 'time'>) {
    telegramDispatchLog.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      time: formatClockShort(),
      ...entry,
    });
    if (telegramDispatchLog.length > 30) {
      telegramDispatchLog.length = 30;
    }
  }

  const signalStore = new SignalStore();
  const telegramQueue = new TelegramQueue((entry) => {
    if (entry.status === 'SENT') totalSignalsSent += 1;
    pushDispatchLog(entry);
  });
  const priceWatcher = new PriceWatcher({
    store: signalStore,
    telegramQueue,
    getFallbackPrices: async () => {
      const map = new Map<string, number>();
      const { markets } = await loadAllMarketsCached();
      for (const m of markets) {
        if (m.price > 0) {
          map.set(`${m.exchange}:${m.symbol}`, m.price);
          const pk = `${m.ticker}${m.quoteTicker}`.toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (!map.has(pk)) map.set(pk, m.price);
        }
      }
      return map;
    },
    onEvent: (msg) => {
      pushDispatchLog({
        label: msg.includes('AMBIGUITY') ? 'Ambiguity Guard' : 'Price Watcher',
        status: msg.includes('AMBIGUITY') ? 'SKIP' : 'SENT',
        detail: msg.slice(0, 120),
      });
    },
  });
  priceWatcher.start();

  async function dispatchToTelegram(
    text: string,
    dedupeKey: string,
    label: string,
    replyToMessageId?: number | null,
    parseMode: 'HTML' | 'PLAIN' = 'HTML'
  ): Promise<{
    sent: boolean;
    configured: boolean;
    deduplicated?: boolean;
    messageId?: number | null;
    error?: string;
    message?: string;
    statusCode: number;
  }> {
    const creds = getTelegramCreds();
    if (!creds.configured) {
      return {
        sent: false,
        configured: false,
        statusCode: 400,
        error: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in AI Studio Secrets to enable live Telegram delivery.',
      };
    }

    const cleanText = text.trim().slice(0, 3500);
    const cleanKey = dedupeKey.trim().slice(0, 140);
    if (!cleanText) {
      return { sent: false, configured: true, statusCode: 400, error: 'Signal text is required.' };
    }

    const now = Date.now();
    for (const [k, exp] of recentTelegramHashes.entries()) {
      if (now > exp) recentTelegramHashes.delete(k);
    }
    if (cleanKey && recentTelegramHashes.has(cleanKey)) {
      pushDispatchLog({ label, status: 'SKIP', detail: 'Cooldown (5m dedupe)' });
      return {
        sent: false,
        configured: true,
        deduplicated: true,
        statusCode: 200,
        message: 'Duplicate signal suppressed (5m cooldown).',
      };
    }

    const qRes = await telegramQueue.enqueue({
      text: cleanText,
      label,
      parseMode,
      replyToMessageId,
    });
    if (qRes.sent) {
      if (cleanKey) recentTelegramHashes.set(cleanKey, now + 5 * 60_000);
      return { sent: true, configured: true, messageId: qRes.messageId, statusCode: 200 };
    }
    return {
      sent: false,
      configured: qRes.configured,
      messageId: null,
      error: qRes.error ?? 'Telegram delivery failed',
      statusCode: qRes.configured ? 502 : 400,
    };
  }

  function selectMarketsForScan(markets: RawMarket[]): RawMarket[] {
    const picked: RawMarket[] = [];
    const seenTickersPerEx = new Set<string>();
    const preferredExchanges: ExchangeId[] = [
      'binance',
      'bybit',
      'okx',
      'coinbase',
      'hyperliquid',
      'kraken',
      'kucoin',
      'bitget',
      'gate',
    ];

    // Strictly scan liquid crypto-only pairs (excluding forex, commodities, stocks, non-ASCII, and thin micro-cap DEX traps)
    const nowMs = Date.now();
    const cryptoMarkets = markets.filter(
      (m) => m.price > 0 && isCryptoOnlyTicker(m.ticker, m.quoteTicker, m.name)
    );

    // Pick diverse unique coins across exchanges (>= $3M 24h volume) rather than repeating BTC on every exchange
    const seenTickersGlobal = new Set<string>();
    for (const ex of preferredExchanges) {
      const exMarkets = cryptoMarkets
        .filter((m) => m.exchange === ex && (m.volume24h ?? 0) >= 3_000_000)
        .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0));

      // Prefer coins we haven't added from another exchange yet
      const freshCoins = exMarkets.filter((m) => !seenTickersGlobal.has(m.ticker.toUpperCase()));
      const candidates = freshCoins.length > 0 ? freshCoins : exMarkets;
      for (const m of candidates.slice(0, ex === 'binance' ? 5 : 2)) {
        const key = `${m.exchange}:${m.ticker}`;
        if (!seenTickersPerEx.has(key)) {
          seenTickersPerEx.add(key);
          seenTickersGlobal.add(m.ticker.toUpperCase());
          picked.push(m);
        }
      }
    }

    // Add up to 2 established high-liquidity DEX pools only (>= $500k liquidity, >= $500k 24h vol, >= 24h pool age)
    const dexMarkets = cryptoMarkets
      .filter(
        (m) =>
          m.exchange === 'geckoterminal' &&
          (m.liquidity ?? 0) >= 500_000 &&
          (m.volume24h ?? 0) >= 500_000 &&
          (!m.pairCreatedAt || nowMs - m.pairCreatedAt >= 24 * 60 * 60 * 1000)
      )
      .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0))
      .slice(0, 2);
    for (const m of dexMarkets) {
      picked.push(m);
    }

    return picked.slice(0, 18);
  }

  async function runMultiExchangeSignalScan(opts?: {
    timeframe?: Timeframe;
    depth?: number;
    minVol?: number;
    minConfluence?: number;
    tpPct?: number;
    slPct?: number;
  }): Promise<ServerGeneratedSignal[]> {
    const tf = opts?.timeframe && ALLOWED_TIMEFRAMES.has(opts.timeframe) ? opts.timeframe : autoSignalConfig.timeframe;
    const depth = Math.max(3, Math.min(10, Number(opts?.depth ?? autoSignalConfig.depth)));
    const minVol = Math.max(0.8, Math.min(3.0, Number(opts?.minVol ?? autoSignalConfig.minVol)));
    const tpPct = Math.max(0.3, Math.min(25, Number(opts?.tpPct ?? autoSignalConfig.tpPct)));
    const slPct = Math.max(0.2, Math.min(15, Number(opts?.slPct ?? autoSignalConfig.slPct)));

    const creds = getTelegramCreds();
    const { markets } = await loadAllMarketsCached();
    const targets = selectMarketsForScan(markets);
    const scannedExchanges = new Set<string>();
    const generated: ServerGeneratedSignal[] = [];

    const results = await Promise.allSettled(
      targets.map(async (m, idx) => {
        const cKey = `candles:${m.exchange}:${m.chain}:${m.symbol}:${tf}`;
        let candles = (getCached<{ candles: NormalizedCandle[] }>(cKey)?.candles) ?? [];
        if (candles.length === 0) {
          candles = await fetchCandlesForExchange(m.exchange, m.symbol, tf, m.chain);
          if (candles.length > 0) {
            setCached(cKey, { exchange: m.exchange, symbol: m.symbol, timeframe: tf, candles, updatedAt: Date.now() }, 8000);
          }
        }
        if (candles.length < 15) return [];

        let trades: NormalizedTrade[] = [];
        if (idx < 4) {
          try {
            trades = await fetchTradesForExchange(m.exchange, m.symbol, m.chain);
          } catch {
            trades = [];
          }
        }

        scannedExchanges.add(m.exchangeLabel);
        const fp = buildFootprintBars(candles, trades, 6);
        const ind = computeIndicators(candles, fp);
        const goshaSignals = runGoshaAnalyzer(fp, ind, depth, minVol);
        const fvgZones = detectFvgZones(candles);
        const divMatrix = computeDivergenceMatrix(ind);
        const lastCandle = candles[candles.length - 1];
        const volatilityPct = estimateVolatilityPct(candles);
        const isDex = m.exchangeKind === 'DEX';
        const out: ServerGeneratedSignal[] = [];

        const maxLev = getConfiguredMaxLeverage();
        const buildMsg = (p: {
          side: 'BUY' | 'SELL';
          leverageLabel: string;
          entryPrice: number;
          slPrice: number;
          tpPrice: number;
          comment: string;
        }) => {
          const dir = p.side === 'BUY' ? 'LONG' : 'SHORT';
          const headline = formatSignalHeadline({
            pairLabel: `${m.ticker}/${m.quoteTicker}`,
            side: dir,
            leverageLabel: p.leverageLabel,
            entryPriceText: formatPriceServer(p.entryPrice),
            slPct,
            tpPct,
          });
          return {
            headline,
            text: formatTelegramSignalHtml({
              pairLabel: `${m.ticker}/${m.quoteTicker}`,
              side: dir,
              leverageMode: p.leverageLabel,
              exchange: m.exchangeLabel,
              timeframe: tf,
              entryPrice: p.entryPrice,
              slPrice: p.slPrice,
              tpPrice: p.tpPrice,
              slPct,
              tpPct,
              deltariverComments: p.comment,
            }),
          };
        };

        // Top Gosha signals gated by multi-factor institutional quality check
        for (const sig of goshaSignals.slice(0, 2)) {
          const gate = evaluateSignalQualityGate({
            candles,
            bars: fp,
            indicators: ind,
            divMatrix,
            side: sig.side,
            category: 'GOSHA',
            entryPrice: sig.entryPrice,
            change24h: m.change24h,
            isDex,
            liquidityUsd: m.liquidity,
            volume24hUsd: m.volume24h,
            buys1h: m.buys1h,
            sells1h: m.sells1h,
            candleIndex: sig.candleIndex,
            volumeMult: sig.volumeMult,
            divergences: sig.divergences,
          });
          if (!gate.approved) continue;

          const finalScore = Math.round((sig.confluenceScore + gate.score) / 2);
          const tpPrice = sig.side === 'BUY' ? sig.entryPrice * (1 + tpPct / 100) : sig.entryPrice * (1 - tpPct / 100);
          const slPrice = sig.side === 'BUY' ? sig.entryPrice * (1 - slPct / 100) : sig.entryPrice * (1 + slPct / 100);
          const lev = computeAutoLeverage({
            confluenceScore: finalScore,
            slPct,
            volatilityPct,
            isDex,
            volumeMult: sig.volumeMult,
            maxLeverage: maxLev,
          });
          const comment = buildDeltaRiverComment({
            category: 'GOSHA',
            pattern: sig.pattern,
            side: sig.side,
            volumeMult: sig.volumeMult,
            initiativeRatio: sig.initiativeRatio,
            divergences: sig.divergences,
            depth,
          });
          const dedupeKey = `srv:${m.id}:${tf}:${sig.pattern}:${sig.side}:${sig.time}`;
          const built = buildMsg({
            side: sig.side,
            leverageLabel: lev.label,
            entryPrice: sig.entryPrice,
            slPrice,
            tpPrice,
            comment,
          });

          const existingStored = signalStore.getByDedupeKey(dedupeKey);
          out.push({
            id: `${m.id}-${sig.id}`,
            dedupeKey,
            marketId: m.id,
            exchange: m.exchange,
            exchangeLabel: m.exchangeLabel,
            symbol: m.symbol,
            ticker: m.ticker,
            quoteTicker: m.quoteTicker,
            chain: m.chain,
            timeframe: tf,
            category: 'GOSHA',
            pattern: sig.pattern.replace('_', ' '),
            side: sig.side,
            entryPrice: sig.entryPrice,
            levelPrice: sig.levelPrice,
            leverage: lev.leverage,
            leverageLabel: lev.label,
            slPct,
            tpPct,
            tpPrice,
            slPrice,
            volumeMult: sig.volumeMult,
            initiativeRatio: sig.initiativeRatio,
            confluenceScore: finalScore,
            divergences: sig.divergences,
            deltariverComment: comment,
            formattedLine: built.headline,
            detail: sig.detail,
            time: sig.time,
            dexUrl: m.dexUrl,
            pairAddress: m.exchangeKind === 'DEX' ? m.pairAddress : undefined,
            telegramText: built.text,
            dispatchStatus: existingStored || recentTelegramHashes.has(dedupeKey) ? 'SENT' : creds.configured ? 'READY' : 'PENDING_SECRETS',
            generatedAt: Date.now(),
          });
        }

        // Open FVG Impulse Level signals — strictly gated (retest + delta + volume + EMA20/50 + MACD + liquidity)
        const openFvg = fvgZones.filter((z) => !z.mitigated).slice(-1)[0];
        if (openFvg) {
          const side: 'BUY' | 'SELL' = openFvg.side === 'BULL' ? 'BUY' : 'SELL';
          const entryPrice = lastCandle.close;
          const matchingDivs = divMatrix
            .filter((d) => (side === 'BUY' ? d.state === 'BULL' : d.state === 'BEAR'))
            .map((d) => d.oscillator);
          const gate = evaluateSignalQualityGate({
            candles,
            bars: fp,
            indicators: ind,
            divMatrix,
            side,
            category: 'FVG',
            entryPrice,
            change24h: m.change24h,
            isDex,
            liquidityUsd: m.liquidity,
            volume24hUsd: m.volume24h,
            buys1h: m.buys1h,
            sells1h: m.sells1h,
            fvgZone: openFvg,
            divergences: matchingDivs,
          });
          if (gate.approved) {
            const levelPrice = (openFvg.topPrice + openFvg.bottomPrice) / 2;
            const tpPrice = side === 'BUY' ? entryPrice * (1 + tpPct / 100) : entryPrice * (1 - tpPct / 100);
            const slPrice = side === 'BUY' ? entryPrice * (1 - slPct / 100) : entryPrice * (1 + slPct / 100);
            const lev = computeAutoLeverage({
              confluenceScore: gate.score,
              slPct,
              volatilityPct,
              isDex,
              volumeMult: gate.volMult,
              maxLeverage: maxLev,
            });
            const comment = buildDeltaRiverComment({
              category: 'FVG',
              pattern: `${openFvg.side} FVG`,
              side,
              volumeMult: gate.volMult,
              initiativeRatio: gate.volMult,
              divergences: matchingDivs,
              fvgSizePct: openFvg.sizePct,
            });
            const dedupeKey = `srv:${m.id}:${tf}:FVG:${openFvg.side}:${openFvg.time}`;
            const built = buildMsg({
              side,
              leverageLabel: lev.label,
              entryPrice,
              slPrice,
              tpPrice,
              comment,
            });

            out.push({
              id: `${m.id}-${openFvg.id}`,
              dedupeKey,
              marketId: m.id,
              exchange: m.exchange,
              exchangeLabel: m.exchangeLabel,
              symbol: m.symbol,
              ticker: m.ticker,
              quoteTicker: m.quoteTicker,
              chain: m.chain,
              timeframe: tf,
              category: 'FVG',
              pattern: `${openFvg.side} FVG`,
              side,
              entryPrice,
              levelPrice,
              leverage: lev.leverage,
              leverageLabel: lev.label,
              slPct,
              tpPct,
              tpPrice,
              slPrice,
              volumeMult: Number(gate.volMult.toFixed(2)),
              initiativeRatio: Number(gate.volMult.toFixed(2)),
              confluenceScore: gate.score,
              divergences: matchingDivs,
              deltariverComment: comment,
              formattedLine: built.headline,
              detail: `Confirmed ${openFvg.sizePct}% FVG retest · EMA/MACD aligned`,
              time: openFvg.time,
              dexUrl: m.dexUrl,
              pairAddress: m.exchangeKind === 'DEX' ? m.pairAddress : undefined,
              telegramText: built.text,
              dispatchStatus: signalStore.getByDedupeKey(dedupeKey) || recentTelegramHashes.has(dedupeKey) ? 'SENT' : creds.configured ? 'READY' : 'PENDING_SECRETS',
              generatedAt: Date.now(),
            });
          }
        }

        // Multi-oscillator Divergence confluence (gated by active candle, delta, volume, MACD, and RSI)
        const bullDivs = divMatrix.filter((d) => d.state === 'BULL');
        const bearDivs = divMatrix.filter((d) => d.state === 'BEAR');
        const topDivGroup = bullDivs.length >= 2 ? { side: 'BUY' as const, list: bullDivs } : bearDivs.length >= 2 ? { side: 'SELL' as const, list: bearDivs } : null;
        if (topDivGroup) {
          const oscNames = topDivGroup.list.map((d) => d.oscillator);
          const entryPrice = lastCandle.close;
          const gate = evaluateSignalQualityGate({
            candles,
            bars: fp,
            indicators: ind,
            divMatrix,
            side: topDivGroup.side,
            category: 'DIVERGENCE',
            entryPrice,
            change24h: m.change24h,
            isDex,
            liquidityUsd: m.liquidity,
            volume24hUsd: m.volume24h,
            buys1h: m.buys1h,
            sells1h: m.sells1h,
            divergences: oscNames,
          });
          if (gate.approved) {
            const tpPrice = topDivGroup.side === 'BUY' ? entryPrice * (1 + tpPct / 100) : entryPrice * (1 - tpPct / 100);
            const slPrice = topDivGroup.side === 'BUY' ? entryPrice * (1 - slPct / 100) : entryPrice * (1 + slPct / 100);
            const lev = computeAutoLeverage({
              confluenceScore: gate.score,
              slPct,
              volatilityPct,
              isDex,
              volumeMult: gate.volMult,
              maxLeverage: maxLev,
            });
            const comment = buildDeltaRiverComment({
              category: 'DIVERGENCE',
              pattern: `${oscNames.length}x DIV`,
              side: topDivGroup.side,
              volumeMult: gate.volMult,
              initiativeRatio: gate.volMult,
              divergences: oscNames,
            });
            const dedupeKey = `srv:${m.id}:${tf}:DIV:${topDivGroup.side}:${oscNames.join('-')}:${lastCandle.time}`;
            const built = buildMsg({
              side: topDivGroup.side,
              leverageLabel: lev.label,
              entryPrice,
              slPrice,
              tpPrice,
              comment,
            });

            out.push({
              id: `${m.id}-div-${topDivGroup.side}-${lastCandle.timestamp}`,
              dedupeKey,
              marketId: m.id,
              exchange: m.exchange,
              exchangeLabel: m.exchangeLabel,
              symbol: m.symbol,
              ticker: m.ticker,
              quoteTicker: m.quoteTicker,
              chain: m.chain,
              timeframe: tf,
              category: 'DIVERGENCE',
              pattern: `${oscNames.length}x DIV`,
              side: topDivGroup.side,
              entryPrice,
              levelPrice: entryPrice,
              leverage: lev.leverage,
              leverageLabel: lev.label,
              slPct,
              tpPct,
              tpPrice,
              slPrice,
              volumeMult: Number(gate.volMult.toFixed(2)),
              initiativeRatio: Number(gate.volMult.toFixed(2)),
              confluenceScore: gate.score,
              divergences: oscNames,
              deltariverComment: comment,
              formattedLine: built.headline,
              detail: `${oscNames.join(' + ')} divergence aligned`,
              time: lastCandle.time,
              dexUrl: m.dexUrl,
              pairAddress: m.exchangeKind === 'DEX' ? m.pairAddress : undefined,
              telegramText: built.text,
              dispatchStatus: signalStore.getByDedupeKey(dedupeKey) || recentTelegramHashes.has(dedupeKey) ? 'SENT' : creds.configured ? 'READY' : 'PENDING_SECRETS',
              generatedAt: Date.now(),
            });
          }
        }

        return out;
      })
    );

    for (const r of results) {
      if (r.status === 'fulfilled') generated.push(...r.value);
    }

    generated.sort((a, b) => b.confluenceScore - a.confluenceScore);
    latestGeneratedSignals = generated.slice(0, 30);
    lastScanAt = Date.now();
    lastScannedMarkets = targets.length;
    lastExchangesScanned = Array.from(scannedExchanges);
    return latestGeneratedSignals;
  }

  async function dispatchEligibleSignals(signals: ServerGeneratedSignal[], minConfluence: number, maxPerRun = 3) {
    const creds = getTelegramCreds();
    let sentCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const outcomes: Array<{ id: string; ticker: string; pattern: string; status: string; error?: string }> = [];

    const openTickers = new Set(signalStore.listOpenSignals().map((s) => s.ticker.toUpperCase()));
    const eligible = signals.filter((s) => s.confluenceScore >= minConfluence).slice(0, maxPerRun);
    if (!creds.configured) {
      return {
        configured: false,
        sentCount: 0,
        skippedCount: eligible.length,
        failedCount: 0,
        outcomes: eligible.map((s) => ({
          id: s.id,
          ticker: s.ticker,
          pattern: s.pattern,
          status: 'PENDING_SECRETS',
        })),
      };
    }

    for (const sig of eligible) {
      const tickerKey = sig.ticker.toUpperCase();
      if (openTickers.has(tickerKey)) {
        sig.dispatchStatus = 'SKIP';
        skippedCount += 1;
        outcomes.push({ id: sig.id, ticker: sig.ticker, pattern: sig.pattern, status: 'SKIP' });
        continue;
      }

      const sideWord: 'LONG' | 'SHORT' = sig.side === 'BUY' ? 'LONG' : 'SHORT';
      const signalId = `sig-${crypto.randomUUID().slice(0, 12)}`;
      const { signal: persisted, created } = signalStore.createSignal({
        signal_id: signalId,
        dedupe_key: sig.dedupeKey,
        exchange: sig.exchange,
        exchange_label: sig.exchangeLabel,
        chain: sig.chain,
        symbol: sig.symbol,
        pair_label: `${sig.ticker}/${sig.quoteTicker}`,
        ticker: sig.ticker,
        quote_ticker: sig.quoteTicker,
        timeframe: sig.timeframe,
        side: sideWord,
        leverage: sig.leverage,
        leverage_label: sig.leverageLabel,
        entry_price: sig.entryPrice,
        stop_loss_price: sig.slPrice,
        take_profit_price: sig.tpPrice,
        sl_pct: sig.slPct,
        tp_pct: sig.tpPct,
        confluence_score: sig.confluenceScore,
        deltariver_comment: sig.deltariverComment,
        formatted_line: sig.formattedLine,
        telegram_text: sig.telegramText,
        pair_address: sig.pairAddress ?? null,
        last_price: sig.entryPrice,
      });
      if (created) openTickers.add(tickerKey);

      if (!created && persisted.telegram_message_id) {
        sig.dispatchStatus = 'SKIP';
        skippedCount += 1;
        outcomes.push({ id: persisted.signal_id, ticker: sig.ticker, pattern: sig.pattern, status: 'SKIP' });
        continue;
      }

      const label = `${sig.ticker} ${sig.pattern} (${sig.exchangeLabel})`;
      const res = await dispatchToTelegram(sig.telegramText, sig.dedupeKey, label);
      if (res.sent) {
        if (res.messageId) {
          signalStore.setTelegramMessageId(persisted.signal_id, res.messageId);
        }
        sig.dispatchStatus = 'SENT';
        sentCount += 1;
        outcomes.push({ id: persisted.signal_id, ticker: sig.ticker, pattern: sig.pattern, status: 'SENT' });
      } else if (res.deduplicated) {
        sig.dispatchStatus = 'SKIP';
        skippedCount += 1;
        outcomes.push({ id: persisted.signal_id, ticker: sig.ticker, pattern: sig.pattern, status: 'SKIP' });
      } else {
        sig.dispatchStatus = 'ERR';
        failedCount += 1;
        outcomes.push({ id: persisted.signal_id, ticker: sig.ticker, pattern: sig.pattern, status: 'ERR', error: res.error });
      }
    }

    if (sentCount > 0) priceWatcher.syncStreams();
    return { configured: true, sentCount, skippedCount, failedCount, outcomes };
  }

  // Background scanner: continuously generates live signals across exchanges
  // and auto-sends high-confluence signals to Telegram when Secrets are configured.
  const runScheduledScan = async () => {
    if (scanInProgress) return;
    scanInProgress = true;
    try {
      const sigs = await runMultiExchangeSignalScan();
      if (autoSignalConfig.enabled && getTelegramCreds().configured && sigs.length > 0) {
        await dispatchEligibleSignals(sigs, autoSignalConfig.minConfluence, 2);
      }
    } catch {
      // Non-fatal background refresh error
    } finally {
      scanInProgress = false;
    }
  };
  setTimeout(() => { void runScheduledScan(); }, 10_000);
  const bgInterval = setInterval(() => { void runScheduledScan(); }, 60_000);
  bgInterval.unref();

  // ─── Tracked Signal Lifecycle REST & Webhook Endpoints ──────────────────────
  const healthHandler = (_req: Request, res: Response) => {
    const creds = getTelegramEnv();
    const counts = signalStore.countByState();
    const watcher = priceWatcher.getHealth();
    res.json({
      ok: true,
      uptimeSec: Math.floor(process.uptime()),
      sqlite: signalStore.isHealthy() ? 'ok' : 'error',
      wsConnected: watcher.wsConnected,
      wsMode: watcher.wsMode,
      wsStreams: watcher.wsStreams,
      lastTickAt: watcher.lastTickAt,
      ambiguityWarnings: watcher.ambiguityWarnings,
      queueDepth: telegramQueue.depth,
      telegramConfigured: creds.configured,
      mentionHandleSet: Boolean(creds.mentionHandle),
      maxLeverage: getConfiguredMaxLeverage(),
      signals: counts,
      timestamp: Date.now(),
    });
  };
  app.get('/health', healthHandler);
  app.get('/api/signal-health', healthHandler);

  const createSignalHandler = async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      symbol?: unknown;
      pair?: unknown;
      ticker?: unknown;
      quoteTicker?: unknown;
      chain?: unknown;
      exchange?: unknown;
      exchangeLabel?: unknown;
      timeframe?: unknown;
      side?: unknown;
      entryPrice?: unknown;
      entry_price?: unknown;
      confluenceScore?: unknown;
      volatilityPct?: unknown;
      volumeMult?: unknown;
      slPct?: unknown;
      tpPct?: unknown;
      deltariverComment?: unknown;
      deltariver_comment?: unknown;
      pairAddress?: unknown;
      dedupeKey?: unknown;
      sendTelegram?: unknown;
    };

    const rawPair = String(body.pair ?? body.symbol ?? '').trim().toUpperCase();
    const sideRaw = String(body.side ?? '').trim().toUpperCase();
    const side: 'LONG' | 'SHORT' | null =
      sideRaw === 'LONG' || sideRaw === 'BUY'
        ? 'LONG'
        : sideRaw === 'SHORT' || sideRaw === 'SELL'
          ? 'SHORT'
          : null;
    const entryPrice = Number(body.entryPrice ?? body.entry_price);

    if (!rawPair || !side || !Number.isFinite(entryPrice) || entryPrice <= 0) {
      res.status(400).json({
        error: 'Valid symbol/pair, side (LONG or SHORT), and positive entryPrice are required.',
      });
      return;
    }

    let ticker = typeof body.ticker === 'string' ? body.ticker.trim().toUpperCase().slice(0, 14) : '';
    let quoteTicker = typeof body.quoteTicker === 'string' ? body.quoteTicker.trim().toUpperCase().slice(0, 8) : '';
    if (!ticker || !quoteTicker) {
      if (rawPair.includes('/')) {
        const [a, b] = rawPair.split('/');
        ticker = ticker || a.replace(/[^A-Z0-9]/g, '').slice(0, 14);
        quoteTicker = quoteTicker || (b || 'USDT').replace(/[^A-Z0-9]/g, '').slice(0, 8);
      } else if (rawPair.endsWith('USDT')) {
        ticker = rawPair.slice(0, -4);
        quoteTicker = 'USDT';
      } else if (rawPair.endsWith('USD')) {
        ticker = rawPair.slice(0, -3);
        quoteTicker = 'USD';
      } else {
        ticker = rawPair.replace(/[^A-Z0-9]/g, '').slice(0, 14);
        quoteTicker = 'USDT';
      }
    }

    if (!isCryptoOnlyTicker(ticker, quoteTicker)) {
      res.status(400).json({
        error: 'Crypto-only scanner: non-crypto assets (forex, commodities, equities) are disabled.',
      });
      return;
    }

    const pairLabel = `${ticker}/${quoteTicker}`;
    const symbol = rawPair.replace('/', '');
    const chain = (String(body.chain ?? 'OTHER').toUpperCase() || 'OTHER') as Chain;
    const exchange = String(body.exchange ?? 'binance').toLowerCase().slice(0, 20);
    const exchangeLabel = String(body.exchangeLabel ?? exchange.toUpperCase()).slice(0, 20);
    const timeframe = ALLOWED_TIMEFRAMES.has(String(body.timeframe ?? '5m') as Timeframe)
      ? String(body.timeframe ?? '5m')
      : '5m';
    const slPct =
      typeof body.slPct === 'number' && Number.isFinite(body.slPct) && body.slPct > 0.2 && body.slPct <= 50
        ? Number(body.slPct)
        : DEFAULT_SIGNAL_SL_PCT;
    const tpPct =
      typeof body.tpPct === 'number' && Number.isFinite(body.tpPct) && body.tpPct > 0.2 && body.tpPct <= 200
        ? Number(body.tpPct)
        : DEFAULT_SIGNAL_TP_PCT;
    const confluenceScore =
      typeof body.confluenceScore === 'number' && Number.isFinite(body.confluenceScore)
        ? Math.max(0, Math.min(100, Math.round(body.confluenceScore)))
        : 76;
    const volatilityPct =
      typeof body.volatilityPct === 'number' && Number.isFinite(body.volatilityPct)
        ? Math.max(0.1, Math.min(15, body.volatilityPct))
        : 0.6;
    const volumeMult =
      typeof body.volumeMult === 'number' && Number.isFinite(body.volumeMult)
        ? Math.max(0.5, Math.min(50, body.volumeMult))
        : 1.5;

    const lev = computeAutoLeverage({
      confluenceScore,
      slPct,
      volatilityPct,
      isDex: ['dexscreener', 'geckoterminal'].includes(exchange),
      volumeMult,
      maxLeverage: getConfiguredMaxLeverage(),
    });

    const slPrice = side === 'LONG' ? entryPrice * (1 - slPct / 100) : entryPrice * (1 + slPct / 100);
    const tpPrice = side === 'LONG' ? entryPrice * (1 + tpPct / 100) : entryPrice * (1 - tpPct / 100);
    const commentRaw = String(body.deltariverComment ?? body.deltariver_comment ?? '').trim();
    const comment =
      commentRaw.slice(0, 450) ||
      buildDeltaRiverComment({
        category: 'GOSHA',
        pattern: 'ABSORPTION',
        side: side === 'LONG' ? 'BUY' : 'SELL',
        volumeMult,
        initiativeRatio: Math.max(1, volumeMult * 0.9),
        divergences: [],
      });

    const formattedLine = formatSignalHeadline({
      pairLabel,
      side,
      leverageLabel: lev.label,
      entryPriceText: formatPriceServer(entryPrice),
      slPct,
      tpPct,
    });
    const telegramText = formatTelegramSignalHtml({
      pairLabel,
      side,
      leverageMode: lev.label,
      exchange: exchangeLabel,
      timeframe,
      entryPrice,
      slPrice,
      tpPrice,
      slPct,
      tpPct,
      deltariverComments: comment,
    });

    const dedupeKey =
      typeof body.dedupeKey === 'string' && body.dedupeKey.trim()
        ? body.dedupeKey.trim().slice(0, 140)
        : `api:${exchange}:${symbol}:${side}:${entryPrice.toFixed(6)}:${Math.floor(Date.now() / 60_000)}`;
    const pairAddress =
      typeof body.pairAddress === 'string' && /^[a-zA-Z0-9]{10,90}$/.test(body.pairAddress.trim())
        ? body.pairAddress.trim()
        : null;

    const signalId = `sig-${crypto.randomUUID().slice(0, 12)}`;
    const { signal, created } = signalStore.createSignal({
      signal_id: signalId,
      dedupe_key: dedupeKey,
      exchange,
      exchange_label: exchangeLabel,
      chain,
      symbol,
      pair_label: pairLabel,
      ticker,
      quote_ticker: quoteTicker,
      timeframe,
      side,
      leverage: lev.leverage,
      leverage_label: lev.label,
      entry_price: entryPrice,
      stop_loss_price: slPrice,
      take_profit_price: tpPrice,
      sl_pct: slPct,
      tp_pct: tpPct,
      confluence_score: confluenceScore,
      deltariver_comment: comment,
      formatted_line: formattedLine,
      telegram_text: telegramText,
      pair_address: pairAddress,
      last_price: entryPrice,
    });

    let telegramResult: { sent: boolean; configured: boolean; messageId: number | null; error?: string } | null = null;
    if (created && body.sendTelegram !== false) {
      const qRes = await telegramQueue.enqueue({
        text: telegramText,
        label: `NEW ${pairLabel} ${side}`,
      });
      telegramResult = {
        sent: qRes.sent,
        configured: qRes.configured,
        messageId: qRes.messageId,
        error: qRes.error,
      };
      if (qRes.sent && qRes.messageId) {
        signalStore.setTelegramMessageId(signal.signal_id, qRes.messageId);
      }
    }

    if (created) priceWatcher.syncStreams();

    const fresh = signalStore.getById(signal.signal_id) ?? signal;
    res.status(created ? 201 : 200).json({
      created,
      signal: fresh,
      formattedLine: fresh.formatted_line,
      telegram: telegramResult,
    });
  };
  app.post('/signals', createSignalHandler);
  app.post('/api/signals', createSignalHandler);

  const listActiveSignalsHandler = (req: Request, res: Response) => {
    const includeClosed = req.query.includeClosed === '1' || req.query.all === '1';
    const limit = Number(req.query.limit || 50);
    const signals = signalStore.listSignals(includeClosed, Number.isFinite(limit) ? limit : 50).map((s) => ({
      ...s,
      events: signalStore.listEvents(s.signal_id),
    }));
    res.json({
      signals,
      counts: signalStore.countByState(),
      watcher: priceWatcher.getHealth(),
      queueDepth: telegramQueue.depth,
    });
  };
  app.get('/signals/active', listActiveSignalsHandler);
  app.get('/api/signals/active', listActiveSignalsHandler);

  const closeSignalHandler = async (req: Request, res: Response) => {
    const signalId = String(req.params.id || '').trim().slice(0, 64);
    const existing = signalStore.getById(signalId);
    if (!existing) {
      res.status(404).json({ error: 'Signal not found.' });
      return;
    }

    const body = (req.body ?? {}) as { reason?: unknown; price?: unknown };
    const reasonRaw = String(body.reason ?? 'MANUAL').toUpperCase();
    const reason: CloseReason =
      reasonRaw === 'TP' ? 'TP' : reasonRaw === 'SL' ? 'SL' : 'MANUAL';
    const triggerPrice =
      typeof body.price === 'number' && Number.isFinite(body.price) && body.price > 0
        ? body.price
        : existing.last_price ?? existing.entry_price;

    const closed = signalStore.tryTransitionToClosed(signalId, reason, triggerPrice);
    if (!closed) {
      res.status(409).json({
        error: 'Signal is already closed or cannot transition.',
        signal: signalStore.getById(signalId),
      });
      return;
    }

    const eventType = reason === 'MANUAL' ? 'MANUAL_CLOSE' : reason;
    const replyText = formatLifecycleReply({
      event: eventType,
      pairLabel: closed.pair_label,
      priceText: formatPriceServer(triggerPrice),
      slPct: closed.sl_pct,
      tpPct: closed.tp_pct,
    });
    const sendRes = await telegramQueue.enqueue({
      text: replyText,
      label: `${reason} CLOSE ${closed.pair_label}`,
      replyToMessageId: closed.telegram_message_id,
    });
    if (sendRes.messageId) {
      signalStore.attachEventMessageId(closed.signal_id, eventType, sendRes.messageId);
    }

    res.json({
      closed: true,
      signal: signalStore.getById(closed.signal_id),
      events: signalStore.listEvents(closed.signal_id),
      telegram: { sent: sendRes.sent, messageId: sendRes.messageId, error: sendRes.error },
    });
  };
  app.post('/signals/:id/close', closeSignalHandler);
  app.post('/api/signals/:id/close', closeSignalHandler);

  app.get('/api/telegram/status', (_req: Request, res: Response) => {
    const creds = getTelegramCreds();
    res.json({
      configured: creds.configured,
      hasToken: creds.hasToken,
      hasChatId: creds.hasChatId,
      chatPreview: creds.chatPreview,
      mentionHandleSet: Boolean(creds.mentionHandle),
      mentionPreview: creds.mentionHandle || null,
      cryptoOnly: true,
      maxLeverage: getConfiguredMaxLeverage(),
      autoDispatchEnabled: autoSignalConfig.enabled,
      minConfluence: autoSignalConfig.minConfluence,
      timeframe: autoSignalConfig.timeframe,
      lastScanAt,
      scannedMarkets: lastScannedMarkets,
      exchangesScanned: lastExchangesScanned,
      totalGenerated: latestGeneratedSignals.length,
      totalSent: totalSignalsSent,
      queueDepth: telegramQueue.depth,
      watcher: priceWatcher.getHealth(),
      signalCounts: signalStore.countByState(),
      dispatchLog: telegramDispatchLog.slice(0, 20),
    });
  });

  app.post('/api/telegram/auto', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      enabled?: unknown;
      minConfluence?: unknown;
      timeframe?: unknown;
      depth?: unknown;
      minVol?: unknown;
    };
    if (typeof body.enabled === 'boolean') autoSignalConfig.enabled = body.enabled;
    if (typeof body.minConfluence === 'number' && Number.isFinite(body.minConfluence)) {
      autoSignalConfig.minConfluence = Math.max(45, Math.min(95, Math.round(body.minConfluence)));
    }
    if (typeof body.timeframe === 'string' && ALLOWED_TIMEFRAMES.has(body.timeframe as Timeframe)) {
      autoSignalConfig.timeframe = body.timeframe as Timeframe;
    }
    if (typeof body.depth === 'number' && Number.isFinite(body.depth)) {
      autoSignalConfig.depth = Math.max(3, Math.min(10, Math.round(body.depth)));
    }
    if (typeof body.minVol === 'number' && Number.isFinite(body.minVol)) {
      autoSignalConfig.minVol = Math.max(0.8, Math.min(3.0, Number(body.minVol)));
    }
    res.json({ ok: true, config: autoSignalConfig });
  });

  app.get('/api/signals/scan', async (req: Request, res: Response) => {
    const tf = String(req.query.timeframe || autoSignalConfig.timeframe) as Timeframe;
    const depth = Number(req.query.depth || autoSignalConfig.depth);
    const minVol = Number(req.query.minVol || autoSignalConfig.minVol);
    const minConfluence = Number(req.query.minConfluence || 0);
    const fresh = req.query.fresh === '1';

    try {
      const signals =
        !fresh && latestGeneratedSignals.length > 0 && lastScanAt && Date.now() - lastScanAt < 12_000
          ? latestGeneratedSignals
          : await runMultiExchangeSignalScan({ timeframe: tf, depth, minVol, minConfluence });

      const filtered = minConfluence > 0 ? signals.filter((s) => s.confluenceScore >= minConfluence) : signals;
      res.json({
        signals: filtered,
        totalGenerated: signals.length,
        scannedMarkets: lastScannedMarkets,
        exchangesScanned: lastExchangesScanned,
        generatedAt: lastScanAt,
        telegramConfigured: getTelegramCreds().configured,
      });
    } catch (err) {
      res.status(502).json({
        signals: [],
        error: err instanceof Error ? err.message : 'Signal scan failed',
      });
    }
  });

  app.post('/api/signals/dispatch-batch', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      minConfluence?: unknown;
      maxCount?: unknown;
      timeframe?: unknown;
      depth?: unknown;
      minVol?: unknown;
      tpPct?: unknown;
      slPct?: unknown;
      refresh?: unknown;
    };
    const minConfluence =
      typeof body.minConfluence === 'number' && Number.isFinite(body.minConfluence)
        ? Math.max(40, Math.min(95, body.minConfluence))
        : autoSignalConfig.minConfluence;
    const maxCount =
      typeof body.maxCount === 'number' && Number.isFinite(body.maxCount)
        ? Math.max(1, Math.min(8, Math.round(body.maxCount)))
        : 3;

    try {
      const signals =
        body.refresh !== false || latestGeneratedSignals.length === 0
          ? await runMultiExchangeSignalScan({
              timeframe:
                typeof body.timeframe === 'string' && ALLOWED_TIMEFRAMES.has(body.timeframe as Timeframe)
                  ? (body.timeframe as Timeframe)
                  : undefined,
              depth: typeof body.depth === 'number' ? body.depth : undefined,
              minVol: typeof body.minVol === 'number' ? body.minVol : undefined,
              tpPct: typeof body.tpPct === 'number' ? body.tpPct : undefined,
              slPct: typeof body.slPct === 'number' ? body.slPct : undefined,
            })
          : latestGeneratedSignals;

      const batch = await dispatchEligibleSignals(signals, minConfluence, maxCount);
      res.json({
        ...batch,
        signals,
        scannedMarkets: lastScannedMarkets,
        exchangesScanned: lastExchangesScanned,
        generatedAt: lastScanAt,
        totalSent: totalSignalsSent,
        dispatchLog: telegramDispatchLog.slice(0, 20),
      });
    } catch (err) {
      res.status(502).json({
        configured: getTelegramCreds().configured,
        sentCount: 0,
        skippedCount: 0,
        failedCount: 0,
        error: err instanceof Error ? err.message : 'Batch dispatch failed',
      });
    }
  });

  app.post('/api/telegram/send', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      text?: unknown;
      dedupeKey?: unknown;
      label?: unknown;
      replyToMessageId?: unknown;
      parseMode?: unknown;
    };
    const text = typeof body.text === 'string' ? body.text : '';
    const dedupeKey = typeof body.dedupeKey === 'string' ? body.dedupeKey : '';
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 60) : 'Signal Alert';
    const replyToMessageId =
      typeof body.replyToMessageId === 'number' && Number.isInteger(body.replyToMessageId)
        ? body.replyToMessageId
        : null;
    const parseMode: 'HTML' | 'PLAIN' = body.parseMode === 'PLAIN' ? 'PLAIN' : 'HTML';

    const result = await dispatchToTelegram(text, dedupeKey, label, replyToMessageId, parseMode);
    res.status(result.statusCode).json({
      sent: result.sent,
      configured: result.configured,
      deduplicated: result.deduplicated,
      messageId: result.messageId,
      error: result.error,
      message: result.message,
      dispatchLog: telegramDispatchLog.slice(0, 20),
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(
        express.static(distDir, {
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
              res.setHeader('Cache-Control', 'no-cache');
            }
          },
        })
      );
      app.use((_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ALPHA SWARM live exchange server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
