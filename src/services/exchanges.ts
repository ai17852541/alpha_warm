import type {
  Candle,
  Chain,
  ExchangeHealth,
  ExchangeId,
  OnChainSafetyAudit,
  OrderBookSnapshot,
  RealTrade,
  Timeframe,
} from '../types/terminal';

export interface RawExchangeMarket {
  id: string;
  exchange: ExchangeId;
  exchangeLabel: string;
  exchangeKind: 'CEX' | 'DEX' | 'PERP DEX';
  dexId?: string;
  symbol: string;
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
  oiChangePct?: number;
  perpCvdUsd?: number;
  perpSource?: string;
  pairCreatedAt?: number;
  dexUrl?: string;
  updatedAt: number;
}

export interface MarketsResponse {
  timestamp: number;
  exchanges: ExchangeHealth[];
  markets: RawExchangeMarket[];
}

export async function fetchAllExchangeMarkets(signal?: AbortSignal): Promise<MarketsResponse> {
  const res = await fetch('/api/markets', { signal });
  if (!res.ok) throw new Error(`Markets API returned ${res.status}`);
  return (await res.json()) as MarketsResponse;
}

export async function fetchRealCandles(
  exchange: ExchangeId,
  symbol: string,
  timeframe: Timeframe,
  chain: Chain,
  signal?: AbortSignal
): Promise<Candle[] | null> {
  try {
    const q = new URLSearchParams({ exchange, symbol, timeframe, chain });
    const res = await fetch(`/api/candles?${q.toString()}`, { signal });
    if (!res.ok) return null;
    const data = (await res.json()) as { candles?: Candle[] };
    return Array.isArray(data.candles) ? data.candles : [];
  } catch {
    return null;
  }
}

export async function fetchRealOrderBook(
  exchange: ExchangeId,
  symbol: string,
  signal?: AbortSignal
): Promise<OrderBookSnapshot | null> {
  try {
    const q = new URLSearchParams({ exchange, symbol });
    const res = await fetch(`/api/orderbook?${q.toString()}`, { signal });
    if (!res.ok) return null;
    return (await res.json()) as OrderBookSnapshot;
  } catch {
    return null;
  }
}

export async function fetchRealTrades(
  exchange: ExchangeId,
  symbol: string,
  chain: Chain,
  signal?: AbortSignal
): Promise<RealTrade[] | null> {
  try {
    const q = new URLSearchParams({ exchange, symbol, chain });
    const res = await fetch(`/api/trades?${q.toString()}`, { signal });
    if (!res.ok) return null;
    const data = (await res.json()) as { trades?: RealTrade[] };
    return Array.isArray(data.trades) ? data.trades : [];
  } catch {
    return null;
  }
}

export async function fetchRealSafetyAudit(
  chain: Chain,
  address: string,
  signal?: AbortSignal
): Promise<OnChainSafetyAudit | null> {
  try {
    const q = new URLSearchParams({ chain, address });
    const res = await fetch(`/api/safety?${q.toString()}`, { signal });
    if (!res.ok) return null;
    return (await res.json()) as OnChainSafetyAudit;
  } catch {
    return null;
  }
}

export async function searchRealMarkets(query: string, signal?: AbortSignal): Promise<RawExchangeMarket[]> {
  try {
    const q = new URLSearchParams({ q: query });
    const res = await fetch(`/api/search?${q.toString()}`, { signal });
    if (!res.ok) return [];
    const data = (await res.json()) as { markets?: RawExchangeMarket[] };
    return Array.isArray(data.markets) ? data.markets : [];
  } catch {
    return [];
  }
}
