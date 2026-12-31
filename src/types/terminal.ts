export type Chain = 'SOL' | 'ETH' | 'BASE' | 'BSC' | 'ARB' | 'BTC' | 'OTHER';

export type ChainFilter = 'ALL' | 'SOL' | 'ETH' | 'BASE' | 'BSC' | 'ARB' | 'BTC';

export type ExchangeId =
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

export type ExchangeFilter = 'ALL' | 'CEX' | 'DEX' | ExchangeId;

export type TokenStatus = 'ANALYZING' | 'DEPLOYED' | 'SKIPPED' | 'WATCHING';

export type AgentStatus = 'pass' | 'scanning' | 'risk';

export type AgentId = 'volume' | 'liquidity' | 'holders' | 'momentum' | 'sentiment';

export type Timeframe = '1m' | '5m' | '15m' | '1h';

export interface ExchangeHealth {
  id: ExchangeId;
  name: string;
  kind: 'CEX' | 'DEX' | 'PERP DEX';
  status: 'online' | 'degraded' | 'offline';
  pairsCount: number;
  latencyMs: number;
  error?: string;
}

export interface AgentEvaluation {
  id: AgentId;
  label: string;
  shortLabel: string;
  status: AgentStatus;
  score: number;
  metric: string;
  detail: string;
  color: string;
}

export interface Candle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface RealTrade {
  id: string;
  timestamp: number;
  time: string;
  price: number;
  qty: number;
  sizeUsd: number;
  side: 'BUY' | 'SELL';
  txHash?: string;
}

export interface DomLevel {
  price: number;
  size: number;
  sizeUsd: number;
  cumulative: number;
  side: 'ask' | 'bid';
}

export interface OrderBookSnapshot {
  supported: boolean;
  source: string;
  reason?: string;
  asks: DomLevel[];
  bids: DomLevel[];
  spread: number;
  spreadPct: number;
  imbalancePct: number;
  maxCumulative: number;
  updatedAt?: number;
}

export interface OnChainSafetyAudit {
  oracle: string;
  verified: boolean;
  riskScore?: number | null;
  mintRevoked?: boolean | null;
  freezeRevoked?: boolean | null;
  lpLockedPct?: number | null;
  isHoneypotRisk?: boolean | null;
  top10HoldersPct?: number | null;
  devWalletPct?: number | null;
  buyTaxPct?: number | null;
  sellTaxPct?: number | null;
  risks: string[];
}

export interface TradeMarker {
  id: string;
  candleIndex: number;
  timestamp: number;
  type: 'BUY' | 'SELL';
  price: number;
  label: string;
  pnlPct?: number;
}

export interface TokenSafety {
  oracleLabel: string;
  liquidityUsd: number | null;
  lpLockedPct: number | null;
  mintRevoked: boolean | null;
  freezeRevoked: boolean | null;
  top10HoldersPct: number | null;
  devWalletPct: number | null;
  buyTaxPct: number | null;
  sellTaxPct: number | null;
  riskScore: number | null;
  isHoneypotRisk: boolean | null;
  buys1h: number | null;
  sells1h: number | null;
  buys24h: number | null;
  sells24h: number | null;
  estImpactPct: number | null;
  priorityFeeLabel: string;
  confidenceScore: number;
  buySellRatio: number | null;
  rsi: number | null;
  ageMinutes: number | null;
  risks: string[];
}

export interface TokenCandidate {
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
  openInterestUsd?: number;
  fundingRatePct?: number;
  oiChangePct?: number;
  perpCvdUsd?: number;
  perpSource?: string;
  pairCreatedAt?: number;
  status: TokenStatus;
  tag: string;
  avatarHue: string;
  avatarAccent: string;
  avatarShape: 'diamond' | 'hex' | 'rings' | 'wave' | 'spark' | 'grid' | 'bolt' | 'orbit' | 'prism' | 'leaf' | 'arc' | 'cube';
  safety: TokenSafety;
  agents: Record<AgentId, AgentEvaluation>;
  candles: Partial<Record<Timeframe, Candle[]>>;
  markers: TradeMarker[];
  dexUrl?: string;
  updatedAt: number;
}

export interface OpenPosition {
  id: string;
  tokenId: string;
  ticker: string;
  chain: Chain;
  exchangeLabel: string;
  entryPrice: number;
  currentPrice: number;
  entryMc: number;
  currentMc: number;
  sizeUsd: number;
  openedAt: number;
  openedLabel: string;
  history: number[];
}

export interface ClosedTrade {
  id: string;
  tokenId: string;
  ticker: string;
  chain: Chain;
  exchangeLabel: string;
  entryPrice: number;
  exitPrice: number;
  entryMc: number;
  exitMc: number;
  sizeUsd: number;
  pnlUsd: number;
  pnlPct: number;
  reason: string;
  closedAt: string;
}

export interface EquityPoint {
  time: string;
  equity: number;
  tradeEvent?: 'win' | 'loss' | 'buy';
  label?: string;
}

export type LogLevel = 'SCAN' | 'BUY' | 'SELL' | 'SKIP' | 'PASS' | 'ALERT' | 'INFO';

export interface FeedLogEntry {
  id: string;
  time: string;
  chain: Chain | 'SYS';
  level: LogLevel;
  ticker?: string;
  message: string;
}
