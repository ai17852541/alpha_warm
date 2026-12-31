import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Moon,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { AgentSwarmVisualizer } from './components/AgentSwarmVisualizer';
import { CandlestickChart } from './components/CandlestickChart';
import { CandidatesPanel } from './components/CandidatesPanel';
import { ClosedAndFeed } from './components/ClosedAndFeed';
import { EquityCard } from './components/EquityCard';
import { GoshaTelegramPanel } from './components/GoshaTelegramPanel';
import { OpenPositionsPanel } from './components/OpenPositionsPanel';
import { OfflineIndicator } from './components/OfflineIndicator';
import { OrderFlowSuite } from './components/OrderFlowSuite';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SafetyChecksCard } from './components/SafetyChecksCard';
import { SignalLifecyclePanel } from './components/SignalLifecyclePanel';
import { TelegramPreviewCard } from './components/TelegramPreviewCard';
import {
  DEFAULT_STRATEGY,
  StrategyDrawer,
  type StrategyConfig,
} from './components/StrategyDrawer';
import {
  fetchAllExchangeMarkets,
  fetchRealCandles,
  fetchRealOrderBook,
  fetchRealSafetyAudit,
  fetchRealTrades,
  searchRealMarkets,
} from './services/exchanges';
import type {
  AgentId,
  ChainFilter,
  ClosedTrade,
  EquityPoint,
  ExchangeFilter,
  ExchangeHealth,
  FeedLogEntry,
  LogLevel,
  OpenPosition,
  OrderBookSnapshot,
  RealTrade,
  Timeframe,
  TokenCandidate,
} from './types/terminal';
import {
  formatClockNow,
  formatPrice,
  formatSignedPct,
  formatSignedUsd,
  formatTimer,
} from './utils/formatters';
import { buildFootprintBars, computeIndicators } from './utils/orderFlow';
import {
  applySafetyAudit,
  buildRealAgents,
  hydrateRawMarket,
  MAX_OPEN_POSITIONS,
  SESSION_TRADE_TARGET,
  STARTING_EQUITY,
} from './utils/swarmEngine';

const CHAIN_FILTERS: ChainFilter[] = ['ALL', 'BTC', 'SOL', 'ETH', 'BASE', 'BSC', 'ARB'];
const AGENT_CYCLE: AgentId[] = ['volume', 'liquidity', 'holders', 'momentum', 'sentiment'];
const PREFS_KEY = 'alpha-swarm-real-prefs-v1';

interface ToastState {
  id: number;
  message: string;
  tone: 'emerald' | 'rose' | 'info';
}

function loadPrefs(): { isDark: boolean; strategy: StrategyConfig } {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { isDark: false, strategy: { ...DEFAULT_STRATEGY, autoTrade: false } };
    const parsed = JSON.parse(raw) as { isDark?: boolean; strategy?: Partial<StrategyConfig> };
    return {
      isDark: Boolean(parsed.isDark),
      strategy: { ...DEFAULT_STRATEGY, autoTrade: false, ...(parsed.strategy ?? {}) },
    };
  } catch {
    return { isDark: false, strategy: { ...DEFAULT_STRATEGY, autoTrade: false } };
  }
}

let uidCounter = 1;
const makeId = (prefix: string) => `${prefix}-${Date.now()}-${uidCounter++}`;

export default function App() {
  const [savedPrefs] = useState(() => loadPrefs());
  const [isDark, setIsDark] = useState<boolean>(() => savedPrefs.isDark);
  const [strategy, setStrategy] = useState<StrategyConfig>(() => savedPrefs.strategy);
  const [strategyOpen, setStrategyOpen] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const [tokens, setTokens] = useState<TokenCandidate[]>([]);
  const [exchanges, setExchanges] = useState<ExchangeHealth[]>([]);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastSyncLabel, setLastSyncLabel] = useState<string>('—');

  const [selectedTokenId, setSelectedTokenId] = useState<string>('');
  const [chainFilter, setChainFilter] = useState<ChainFilter>('ALL');
  const [exchangeFilter, setExchangeFilter] = useState<ExchangeFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [timeframe, setTimeframe] = useState<Timeframe>('1m');

  // Real live order-flow streams for the active selected market
  const [realOrderBook, setRealOrderBook] = useState<OrderBookSnapshot | null>(null);
  const [realTrades, setRealTrades] = useState<RealTrade[]>([]);
  const [isLoadingCandles, setIsLoadingCandles] = useState<boolean>(false);
  const [goshaDepth, setGoshaDepth] = useState<number>(5);
  const [goshaMinVol, setGoshaMinVol] = useState<number>(1.05);

  const [isRunning, setIsRunning] = useState<boolean>(true);
  const [sessionSeconds, setSessionSeconds] = useState<number>(0);
  const [activeScanAgent, setActiveScanAgent] = useState<AgentId>('volume');

  // Clean paper portfolio (starts at $120 cash, ZERO fake pre-opened or fake closed trades)
  const [positions, setPositions] = useState<OpenPosition[]>([]);
  const [cashBalance, setCashBalance] = useState<number>(STARTING_EQUITY);
  const [closedTrades, setClosedTrades] = useState<ClosedTrade[]>([]);
  const [realizedPnl, setRealizedPnl] = useState<number>(0);
  const [equitySeries, setEquitySeries] = useState<EquityPoint[]>(() => [
    { time: formatClockNow().slice(0, 5), equity: STARTING_EQUITY },
  ]);
  const [logs, setLogs] = useState<FeedLogEntry[]>(() => [
    {
      id: makeId('log'),
      time: formatClockNow(),
      chain: 'SYS',
      level: 'INFO',
      message: 'Connecting to 12 live exchanges (Binance, Coinbase, Bybit, OKX, Kraken, KuCoin, Gate.io, Bitget, MEXC, Hyperliquid, DexScreener, GeckoTerminal)…',
    },
  ]);

  const toastTimerRef = useRef<number | null>(null);
  const auditedSetRef = useRef<Set<string>>(new Set());
  const positionsRef = useRef(positions);
  const cashRef = useRef(cashBalance);
  const realizedRef = useRef(realizedPnl);
  const strategyRef = useRef(strategy);
  const tokensRef = useRef(tokens);
  const tickCountRef = useRef(0);
  const inFlightMarketsRef = useRef(false);
  const inFlightFeedRef = useRef(false);

  useEffect(() => { positionsRef.current = positions; }, [positions]);
  useEffect(() => { cashRef.current = cashBalance; }, [cashBalance]);
  useEffect(() => { realizedRef.current = realizedPnl; }, [realizedPnl]);
  useEffect(() => { strategyRef.current = strategy; }, [strategy]);
  useEffect(() => { tokensRef.current = tokens; }, [tokens]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify({ isDark, strategy }));
    } catch {
      // Ignore storage quota errors
    }
  }, [isDark, strategy]);

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ id: Date.now(), message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const appendLog = useCallback((entry: Omit<FeedLogEntry, 'id' | 'time'>) => {
    setLogs((prev) => {
      const next = [...prev, { ...entry, id: makeId('log'), time: formatClockNow() }];
      return next.length > 100 ? next.slice(next.length - 100) : next;
    });
  }, []);

  // Load real markets from ALL exchanges
  const refreshMarkets = useCallback(async (isFirst = false) => {
    if (inFlightMarketsRef.current && !isFirst) return;
    inFlightMarketsRef.current = true;
    if (isFirst) setIsInitialLoading(true);
    setIsRefreshing(true);
    try {
      const res = await fetchAllExchangeMarkets();
      setExchanges(res.exchanges);
      setLastSyncLabel(formatClockNow());

      const onlineCount = res.exchanges.filter((e) => e.status === 'online').length;
      setTokens((prev) => {
        const prevMap = new Map(prev.map((t) => [t.id, t]));
        const nextMap = new Map<string, TokenCandidate>();
        for (const m of res.markets) {
          nextMap.set(m.id, hydrateRawMarket(m, prevMap.get(m.id)));
        }
        // Merge: preserve previously loaded markets when an exchange transiently times out
        // or when the user added searched DEX pairs, while always updating matched IDs.
        for (const p of prev) {
          if (!nextMap.has(p.id)) {
            nextMap.set(p.id, p);
          }
        }
        return Array.from(nextMap.values());
      });

      // Update live mark prices for all open paper positions
      const priceMap = new Map(res.markets.map((m) => [m.id, m]));
      setPositions((prevPos) =>
        prevPos.map((pos) => {
          const fresh = priceMap.get(pos.tokenId);
          if (!fresh) return pos;
          return {
            ...pos,
            currentPrice: fresh.price,
            currentMc: fresh.marketCap ?? pos.currentMc,
            history: [...pos.history.slice(-19), fresh.price],
          };
        })
      );

      setSelectedTokenId((prevId) => {
        if (prevId && (res.markets.some((m) => m.id === prevId) || tokensRef.current.some((t) => t.id === prevId))) {
          return prevId;
        }
        const binanceBtc = res.markets.find((m) => m.id === 'binance:BTCUSDT');
        return binanceBtc?.id ?? res.markets[0]?.id ?? prevId;
      });

      if (isFirst) {
        appendLog({
          chain: 'SYS',
          level: 'PASS',
          message: `Live feed active · ${onlineCount}/${res.exchanges.length} exchanges online · ${res.markets.length} real markets loaded`,
        });
      }
    } catch (err) {
      appendLog({
        chain: 'SYS',
        level: 'ALERT',
        message: `Market sync failed: ${err instanceof Error ? err.message : 'network error'}`,
      });
    } finally {
      inFlightMarketsRef.current = false;
      setIsInitialLoading(false);
      setIsRefreshing(false);
    }
  }, [appendLog]);

  useEffect(() => {
    void refreshMarkets(true);
  }, [refreshMarkets]);

  // Periodic live exchange refresh (every 8s)
  useEffect(() => {
    if (!isRunning) return;
    const id = window.setInterval(() => {
      void refreshMarkets(false);
    }, 8000);
    return () => window.clearInterval(id);
  }, [isRunning, refreshMarkets]);

  // Live session timer + scanning animation
  useEffect(() => {
    if (!isRunning) return;
    const id = window.setInterval(() => {
      setSessionSeconds((s) => s + 1);
      tickCountRef.current += 1;
      setActiveScanAgent(AGENT_CYCLE[tickCountRef.current % AGENT_CYCLE.length]);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRunning]);

  // Live DexScreener search for any real on-chain token when user types >= 3 chars
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 3) return;
    const timer = window.setTimeout(async () => {
      const results = await searchRealMarkets(q);
      if (results.length === 0) return;
      setTokens((prev) => {
        const existing = new Set(prev.map((t) => t.id));
        const additions = results
          .filter((r) => !existing.has(r.id))
          .map((r) => hydrateRawMarket(r));
        return additions.length > 0 ? [...additions, ...prev] : prev;
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const selectedToken = useMemo(() => {
    return tokens.find((t) => t.id === selectedTokenId) ?? tokens[0] ?? null;
  }, [tokens, selectedTokenId]);

  // Fetch REAL candles, REAL L2 order book, and REAL executed trades for selected pair
  const fetchSelectedLiveFeed = useCallback(async (tok: TokenCandidate, tf: Timeframe, showSpin: boolean) => {
    if (inFlightFeedRef.current && !showSpin) return;
    inFlightFeedRef.current = true;
    if (showSpin) setIsLoadingCandles(true);
    try {
      const [candles, book, trades] = await Promise.all([
        fetchRealCandles(tok.exchange, tok.symbol, tf, tok.chain),
        fetchRealOrderBook(tok.exchange, tok.symbol),
        fetchRealTrades(tok.exchange, tok.symbol, tok.chain),
      ]);

      if (book !== null) setRealOrderBook(book);
      if (trades !== null) setRealTrades(trades);

      if (candles && candles.length > 0) {
        const latestPrice = candles[candles.length - 1].close;
        const fp = buildFootprintBars(candles, trades ?? [], 6);
        const ind = computeIndicators(candles, fp);
        const liveRsi = ind[ind.length - 1]?.rsi ?? null;

        setTokens((prev) =>
          prev.map((item) => {
            if (item.id !== tok.id) return item;
            const nextSafety = { ...item.safety, rsi: liveRsi };
            return {
              ...item,
              price: latestPrice,
              candles: { ...item.candles, [tf]: candles },
              safety: nextSafety,
              agents: buildRealAgents({ ...item, price: latestPrice } as TokenCandidate, nextSafety, item.status),
              updatedAt: Date.now(),
            };
          })
        );

        // Also update open position mark if holding this exact token
        setPositions((prevPos) =>
          prevPos.map((p) => (p.tokenId === tok.id ? { ...p, currentPrice: latestPrice } : p))
        );
      }
    } catch {
      // Transient network interruption; next poll retries automatically
    } finally {
      inFlightFeedRef.current = false;
      if (showSpin) setIsLoadingCandles(false);
    }
  }, []);

  // Load selected pair on selection or timeframe change
  useEffect(() => {
    if (!selectedToken) return;
    setRealOrderBook(null);
    setRealTrades([]);
    void fetchSelectedLiveFeed(selectedToken, timeframe, true);

    // Trigger real on-chain safety audit (RugCheck / GoPlus) once per DEX token
    if (
      selectedToken.exchangeKind === 'DEX' &&
      selectedToken.baseAddress &&
      !auditedSetRef.current.has(selectedToken.id)
    ) {
      auditedSetRef.current.add(selectedToken.id);
      void fetchRealSafetyAudit(selectedToken.chain, selectedToken.baseAddress).then((audit) => {
        if (!audit) return;
        setTokens((prev) =>
          prev.map((t) => (t.id === selectedToken.id ? applySafetyAudit(t, audit) : t))
        );
        appendLog({
          chain: selectedToken.chain,
          level: audit.isHoneypotRisk ? 'ALERT' : 'PASS',
          ticker: selectedToken.ticker,
          message: `${audit.oracle} audit complete${audit.risks.length ? ` · ${audit.risks.join(', ')}` : ' · clean check'}`,
        });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedToken?.id, timeframe]);

  // Poll live order book, trades, and active candle every 3.5 seconds
  useEffect(() => {
    if (!isRunning || !selectedToken) return;
    const id = window.setInterval(() => {
      void fetchSelectedLiveFeed(selectedToken, timeframe, false);
    }, 3500);
    return () => window.clearInterval(id);
  }, [isRunning, selectedToken, timeframe, fetchSelectedLiveFeed]);

  // Open paper position at exact REAL live exchange price (or clicked DOM level)
  const openTrade = useCallback(
    (token: TokenCandidate, sizeUsd: number, source: 'manual' | 'swarm', fillPriceOverride?: number) => {
      const currentPositions = positionsRef.current;
      if (currentPositions.length >= MAX_OPEN_POSITIONS) {
        appendLog({ chain: token.chain, level: 'INFO', ticker: token.ticker, message: `All ${MAX_OPEN_POSITIONS} slots filled` });
        showToast(`Max ${MAX_OPEN_POSITIONS} concurrent positions`, 'info');
        return;
      }
      if (currentPositions.some((p) => p.tokenId === token.id)) {
        appendLog({ chain: token.chain, level: 'INFO', ticker: token.ticker, message: `Already holding $${token.ticker}` });
        showToast(`Already holding $${token.ticker}`, 'info');
        return;
      }
      const actualSize = Math.min(sizeUsd, Math.floor(cashRef.current));
      if (actualSize < 5) {
        appendLog({ chain: token.chain, level: 'ALERT', ticker: token.ticker, message: 'Insufficient paper cash' });
        showToast('Insufficient paper cash', 'rose');
        return;
      }

      const fillPrice = fillPriceOverride && fillPriceOverride > 0 ? fillPriceOverride : token.price;
      const newPos: OpenPosition = {
        id: makeId('pos'),
        tokenId: token.id,
        ticker: token.ticker,
        chain: token.chain,
        exchangeLabel: token.exchangeLabel,
        entryPrice: fillPrice,
        currentPrice: token.price,
        entryMc: token.marketCap ?? token.volume24h,
        currentMc: token.marketCap ?? token.volume24h,
        sizeUsd: actualSize,
        openedAt: Date.now(),
        openedLabel: formatClockNow(),
        history: [fillPrice, token.price],
      };

      setPositions((prev) => [...prev, newPos]);
      setCashBalance((prev) => Number((prev - actualSize).toFixed(2)));
      setTokens((prev) =>
        prev.map((t) => {
          if (t.id !== token.id) return t;
          const tfCandles = t.candles[timeframe] ?? [];
          const idx = Math.max(0, tfCandles.length - 1);
          return {
            ...t,
            status: 'DEPLOYED',
            markers: [
              ...t.markers.slice(-10),
              { id: makeId('mk'), candleIndex: idx, timestamp: Date.now(), type: 'BUY', price: fillPrice, label: source === 'manual' ? 'BUY' : 'AUTO BUY' },
            ],
          };
        })
      );

      appendLog({
        chain: token.chain,
        level: 'BUY',
        ticker: token.ticker,
        message: `${token.exchangeLabel} fill $${actualSize.toFixed(2)} @ ${formatPrice(fillPrice)} (${source})`,
      });
      showToast(`Bought $${token.ticker} $${actualSize.toFixed(0)} @ ${formatPrice(fillPrice)}`, 'emerald');
    },
    [appendLog, showToast, timeframe]
  );

  const closeTrade = useCallback(
    (positionId: string, reason: string) => {
      const target = positionsRef.current.find((p) => p.id === positionId);
      if (!target) return;

      const pnlPct = ((target.currentPrice - target.entryPrice) / target.entryPrice) * 100;
      const pnlUsd = target.sizeUsd * (pnlPct / 100);
      const returnedCash = Math.max(0, target.sizeUsd + pnlUsd);
      const nextRealized = Number((realizedRef.current + pnlUsd).toFixed(2));

      setPositions((prev) => prev.filter((p) => p.id !== positionId));
      setCashBalance((prev) => Number((prev + returnedCash).toFixed(2)));
      setRealizedPnl(nextRealized);

      const closed: ClosedTrade = {
        id: makeId('cls'),
        tokenId: target.tokenId,
        ticker: target.ticker,
        chain: target.chain,
        exchangeLabel: target.exchangeLabel,
        entryPrice: target.entryPrice,
        exitPrice: target.currentPrice,
        entryMc: target.entryMc,
        exitMc: target.currentMc,
        sizeUsd: target.sizeUsd,
        pnlUsd: Number(pnlUsd.toFixed(2)),
        pnlPct: Number(pnlPct.toFixed(2)),
        reason,
        closedAt: formatClockNow(),
      };
      setClosedTrades((prev) => [closed, ...prev].slice(0, 40));

      setTokens((prev) =>
        prev.map((t) => {
          if (t.id !== target.tokenId) return t;
          const tfCandles = t.candles[timeframe] ?? [];
          const idx = Math.max(0, tfCandles.length - 1);
          return {
            ...t,
            status: t.safety.confidenceScore >= 72 ? 'ANALYZING' : 'WATCHING',
            markers: [
              ...t.markers.slice(-10),
              { id: makeId('mk'), candleIndex: idx, timestamp: Date.now(), type: 'SELL', price: target.currentPrice, label: 'EXIT', pnlPct: Number(pnlPct.toFixed(1)) },
            ],
          };
        })
      );

      appendLog({
        chain: target.chain,
        level: 'SELL',
        ticker: target.ticker,
        message: `Closed @ ${formatPrice(target.currentPrice)} (${reason}) · ${formatSignedUsd(pnlUsd)} (${formatSignedPct(pnlPct)})`,
      });
      showToast(`Closed $${target.ticker} ${formatSignedUsd(pnlUsd)}`, pnlUsd >= 0 ? 'emerald' : 'rose');
    },
    [appendLog, showToast, timeframe]
  );

  // Monitor real live TP/SL exits for open positions
  useEffect(() => {
    if (!isRunning || positions.length === 0) return;
    for (const pos of positions) {
      const pnlPct = ((pos.currentPrice - pos.entryPrice) / pos.entryPrice) * 100;
      if (pnlPct >= strategy.takeProfitPct) {
        closeTrade(pos.id, `take profit +${strategy.takeProfitPct.toFixed(1)}%`);
      } else if (pnlPct <= -strategy.stopLossPct) {
        closeTrade(pos.id, `stop loss -${strategy.stopLossPct.toFixed(1)}%`);
      }
    }
  }, [positions, isRunning, strategy.takeProfitPct, strategy.stopLossPct, closeTrade]);

  // Derived portfolio KPIs
  const openValue = useMemo(
    () => positions.reduce((sum, p) => sum + p.sizeUsd * (p.currentPrice / p.entryPrice), 0),
    [positions]
  );
  const openPnl = useMemo(
    () => positions.reduce((sum, p) => sum + p.sizeUsd * ((p.currentPrice - p.entryPrice) / p.entryPrice), 0),
    [positions]
  );
  const totalEquity = Number((cashBalance + openValue).toFixed(2));
  const netPnl = Number((totalEquity - STARTING_EQUITY).toFixed(2));
  const totalTrades = closedTrades.length;
  const wins = closedTrades.filter((t) => t.pnlUsd >= 0).length;
  const winRate = totalTrades > 0 ? Math.round((wins / totalTrades) * 100) : 0;
  const skippedCount = tokens.filter((t) => t.status === 'SKIPPED').length;
  const deployedPct = totalEquity > 0 ? Math.round((openValue / totalEquity) * 100) : 0;

  // Record equity curve points when real equity updates
  useEffect(() => {
    setEquitySeries((prev) => {
      const last = prev[prev.length - 1];
      if (last && Math.abs(last.equity - totalEquity) < 0.01 && prev.length > 1) return prev;
      const next = [...prev, { time: formatClockNow().slice(0, 5), equity: totalEquity }];
      return next.length > 48 ? next.slice(next.length - 48) : next;
    });
  }, [totalEquity]);

  const tokensById = useMemo(() => {
    const map: Record<string, TokenCandidate> = {};
    for (const t of tokens) map[t.id] = t;
    return map;
  }, [tokens]);

  const activePositionTokenIds = useMemo(() => new Set(positions.map((p) => p.tokenId)), [positions]);

  const filteredTokens = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tokens.filter((t) => {
      if (chainFilter !== 'ALL' && t.chain !== chainFilter) return false;
      if (exchangeFilter === 'CEX' && t.exchangeKind !== 'CEX') return false;
      if (exchangeFilter === 'DEX' && t.exchangeKind === 'CEX') return false;
      if (exchangeFilter !== 'ALL' && exchangeFilter !== 'CEX' && exchangeFilter !== 'DEX' && t.exchange !== exchangeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        t.ticker.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.exchangeLabel.toLowerCase().includes(q) ||
        t.pairAddress.toLowerCase().includes(q)
      );
    });
  }, [tokens, chainFilter, exchangeFilter, searchQuery]);

  const activePositionForSelected = selectedToken
    ? positions.find((p) => p.tokenId === selectedToken.id) ?? null
    : null;

  const onlineExchangesCount = exchanges.filter((e) => e.status === 'online').length;
  const sessionClosed = totalTrades >= SESSION_TRADE_TARGET;

  const handleResetSession = () => {
    setPositions([]);
    setCashBalance(STARTING_EQUITY);
    setClosedTrades([]);
    setRealizedPnl(0);
    setSessionSeconds(0);
    setEquitySeries([{ time: formatClockNow().slice(0, 5), equity: STARTING_EQUITY }]);
    showToast('Paper account reset to $120.00', 'info');
  };

  const handleExportCsv = () => {
    if (closedTrades.length === 0) {
      showToast('No closed trades to export', 'info');
      return;
    }
    const header = 'Time,Exchange,Chain,Ticker,Entry,Exit,SizeUSD,PnLUSD,PnLPct,Reason';
    const rows = closedTrades.map(
      (t) => `${t.closedAt},${t.exchangeLabel},${t.chain},${t.ticker},${t.entryPrice},${t.exitPrice},${t.sizeUsd},${t.pnlUsd},${t.pnlPct},"${t.reason}"`
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `alpha-swarm-trades-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${closedTrades.length} trades`, 'emerald');
  };

  return (
    <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#090A0F] text-slate-900 dark:text-slate-100 transition-colors">
      <div className="max-w-[1460px] mx-auto px-3 sm:px-5 py-3.5 space-y-3">
        {/* Top Header Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 px-1 py-1">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#D97757]/12 dark:bg-[#D97757]/20 border border-[#D97757]/30 flex items-center justify-center shrink-0">
              <span className="text-[#D97757] text-[15px] font-black leading-none">✳</span>
            </div>

            <div className="flex flex-wrap items-baseline gap-2.5 min-w-0">
              <h1 className="text-[19px] sm:text-[21px] font-extrabold tracking-tight text-slate-900 dark:text-white leading-none">
                ALPHA SWARM
              </h1>
              <span className="text-[12px] font-medium text-slate-400 dark:text-slate-500">
                100% live exchange terminal
              </span>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {onlineExchangesCount}/{exchanges.length || 12} LIVE
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="flex items-baseline gap-4 pr-2 sm:pr-3 border-r border-slate-200 dark:border-[#1E2433]">
              <div className="text-right">
                <div className="text-[9.5px] font-mono uppercase tracking-wider text-slate-400 dark:text-slate-500 leading-none">
                  Paper Equity
                </div>
                <div className="text-[18px] font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 leading-tight mt-0.5">
                  ${totalEquity.toFixed(2)}
                </div>
              </div>

              <div className="hidden sm:block text-right">
                <div className="text-[9.5px] font-mono uppercase tracking-wider text-slate-400 dark:text-slate-500 leading-none">
                  Synced
                </div>
                <div className="text-[13px] font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200 leading-tight mt-0.5">
                  {lastSyncLabel === '—' ? formatTimer(sessionSeconds) : lastSyncLabel}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsRunning((r) => !r)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-mono font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isRunning
                  ? 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-emerald-500 dark:text-slate-950'
                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
              }`}
            >
              {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isRunning ? 'Live' : 'Paused'}
            </button>

            <button
              type="button"
              onClick={() => void refreshMarkets(false)}
              disabled={isRefreshing}
              title="Force refresh all exchanges now"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold border border-slate-200 dark:border-[#232A3C] bg-white dark:bg-[#141824] text-slate-700 dark:text-cyan-300 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              Sync
            </button>

            <button
              type="button"
              onClick={() => setStrategyOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold border border-slate-200 dark:border-[#232A3C] bg-white dark:bg-[#141824] text-slate-600 dark:text-slate-300 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Rules
            </button>

            <button
              type="button"
              onClick={handleResetSession}
              title="Reset paper balance to $120.00"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-[#232A3C] bg-white dark:bg-[#141824] text-slate-500 hover:text-slate-900 dark:text-slate-400"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <PWAInstallButton onNotify={showToast} />

            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-[#232A3C] bg-white dark:bg-[#141824] text-slate-500 hover:text-slate-900 dark:text-slate-400"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
          </div>
        </header>

        {/* Live Exchange Connection Strip (Click any exchange to filter its real markets) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 terminal-scroll px-1">
          <button
            type="button"
            onClick={() => setExchangeFilter('ALL')}
            className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border transition-colors whitespace-nowrap shrink-0 ${
              exchangeFilter === 'ALL'
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-cyan-500/20 dark:text-cyan-300 dark:border-cyan-500/40'
                : 'bg-white dark:bg-[#0F121A] border-[#E6E8EC] dark:border-[#1E2433] text-slate-500 hover:text-slate-900'
            }`}
          >
            <Radio className="w-3 h-3 inline mr-1 -mt-0.5" />
            ALL ({tokens.length})
          </button>
          {(['CEX', 'DEX'] as const).map((grp) => (
            <button
              key={grp}
              type="button"
              onClick={() => setExchangeFilter(grp)}
              className={`px-2 py-1 rounded-lg text-[10px] font-mono font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                exchangeFilter === grp
                  ? 'bg-[#FDF2EE] text-[#C2410C] border-[#D97757]/50 dark:bg-cyan-500/15 dark:text-cyan-300 dark:border-cyan-500/40'
                  : 'bg-white dark:bg-[#0F121A] border-[#E6E8EC] dark:border-[#1E2433] text-slate-500 hover:text-slate-900'
              }`}
            >
              {grp}
            </button>
          ))}
          {exchanges.map((ex) => {
            const active = exchangeFilter === ex.id;
            return (
              <button
                key={ex.id}
                type="button"
                onClick={() => setExchangeFilter(active ? 'ALL' : ex.id)}
                title={`${ex.name} (${ex.kind}) · ${ex.pairsCount} pairs · ${ex.latencyMs}ms`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-mono font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-cyan-500/20 dark:text-cyan-300 dark:border-cyan-500/40'
                    : 'bg-white dark:bg-[#0F121A] border-[#E6E8EC] dark:border-[#1E2433] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#141824]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    ex.status === 'online'
                      ? 'bg-emerald-500'
                      : ex.status === 'degraded'
                        ? 'bg-amber-400'
                        : 'bg-rose-500'
                  }`}
                />
                {ex.name}
                <span className="text-[9px] opacity-60">{ex.pairsCount}</span>
              </button>
            );
          })}
        </div>

        {/* Chain Filter + Global Real Search + Session KPIs */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-1">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#0F121A] border border-slate-200/80 dark:border-[#1E2433]">
              {CHAIN_FILTERS.map((chain) => (
                <button
                  key={chain}
                  type="button"
                  onClick={() => setChainFilter(chain)}
                  className={`px-2.5 py-1 rounded-lg text-[10.5px] font-mono font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    chainFilter === chain
                      ? 'bg-slate-900 text-white dark:bg-cyan-500/20 dark:text-cyan-300'
                      : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {chain}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search any live token or pair…"
                className="w-52 sm:w-64 pl-8 pr-3 py-1.5 rounded-xl bg-white dark:bg-[#0F121A] border border-slate-200/80 dark:border-[#1E2433] text-[12px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500/40"
              />
            </div>
          </div>

          <div className="flex items-center gap-4 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>
              Win rate{' '}
              <strong className={totalTrades === 0 ? 'text-slate-500' : winRate >= 50 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                {totalTrades === 0 ? '—' : `${winRate}%`}
              </strong>
            </span>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span>
              Trades <strong className="text-slate-900 dark:text-slate-100">{totalTrades}</strong>
            </span>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span>
              Paper PnL{' '}
              <strong className={netPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                {formatSignedUsd(netPnl)}
              </strong>
            </span>
          </div>
        </div>

        {/* Row 1: Live Markets | Agent Swarm Hub | Open Paper Positions */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
          <div className="lg:col-span-3">
            <CandidatesPanel
              tokens={filteredTokens}
              totalCount={tokens.length}
              selectedId={selectedToken?.id ?? ''}
              onSelect={setSelectedTokenId}
              activePositionTokenIds={activePositionTokenIds}
              exchanges={exchanges}
              exchangeFilter={exchangeFilter}
              onExchangeFilterChange={setExchangeFilter}
              chainFilter={chainFilter}
              onChainFilterChange={setChainFilter}
              isLoading={isInitialLoading}
            />
          </div>

          <div className="lg:col-span-6">
            {selectedToken ? (
              <AgentSwarmVisualizer
                token={selectedToken}
                openCount={positions.length}
                activeScanAgent={activeScanAgent}
                isRunning={isRunning && !sessionClosed}
                sessionClosed={sessionClosed}
                startEquity={STARTING_EQUITY}
                finalEquity={totalEquity}
                onRestartSession={handleResetSession}
                onCopyAddress={(_addr, ticker) => showToast(`Copied $${ticker} identifier`, 'info')}
              />
            ) : (
              <div className="bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-6 h-full min-h-[372px] flex flex-col items-center justify-center text-xs font-mono text-slate-400">
                <div className="w-6 h-6 border-2 border-[#D97757]/30 border-t-[#D97757] rounded-full animate-spin mb-3" />
                Connecting to real exchanges…
              </div>
            )}
          </div>

          <div className="lg:col-span-3">
            <OpenPositionsPanel
              positions={positions}
              tokensById={tokensById}
              onSelectToken={setSelectedTokenId}
              onClosePosition={(id) => closeTrade(id, 'manual exit')}
            />
          </div>
        </div>

        {/* Row 2: Real Candlestick / Footprint Chart | Real Safety & Flow Checks */}
        {selectedToken && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
            <div className="lg:col-span-6">
              <CandlestickChart
                token={selectedToken}
                timeframe={timeframe}
                realTrades={realTrades}
                isLoadingCandles={isLoadingCandles}
                goshaDepth={goshaDepth}
                goshaMinVol={goshaMinVol}
                onTimeframeChange={setTimeframe}
                openPosition={activePositionForSelected}
                cashBalance={cashBalance}
                canOpenMore={positions.length < MAX_OPEN_POSITIONS}
                onPaperBuy={(tok, size) => openTrade(tok, size, 'manual')}
                onClosePosition={(id) => closeTrade(id, 'manual exit')}
              />
            </div>

            <div className="lg:col-span-6">
              <SafetyChecksCard token={selectedToken} strategy={strategy} cashBalance={cashBalance} />
            </div>
          </div>
        )}

        {/* Row 3: Real DeltaRiver Order-Flow Suite (Oscillators | Live L2 DOM | Real Trade Tape & Signals) */}
        {selectedToken && (
          <OrderFlowSuite
            token={selectedToken}
            timeframe={timeframe}
            realTrades={realTrades}
            orderBook={realOrderBook}
            isDark={isDark}
            onDomClickOrder={(price, side) => {
              const stake = Math.max(15, Number((cashBalance * (strategy.sizePct / 100)).toFixed(2)));
              openTrade(selectedToken, stake, 'manual', price);
              appendLog({
                chain: selectedToken.chain,
                level: 'INFO',
                ticker: selectedToken.ticker,
                message: `DOM ${side.toUpperCase()} click @ ${formatPrice(price)} · routed $${stake.toFixed(2)}`,
              });
            }}
          />
        )}

        {/* Row 4: DeltaRiver Gosha Analyzer + All-Oscillator Divergence Matrix + Telegram Signal Engine */}
        {selectedToken && (
          <GoshaTelegramPanel
            token={selectedToken}
            timeframe={timeframe}
            realTrades={realTrades}
            strategy={strategy}
            goshaDepth={goshaDepth}
            goshaMinVol={goshaMinVol}
            onGoshaDepthChange={setGoshaDepth}
            onGoshaMinVolChange={setGoshaMinVol}
            onLogSignal={(ticker, chain, msg, isAlert) =>
              appendLog({ chain, level: isAlert ? 'ALERT' : 'INFO', ticker, message: msg })
            }
            onNotify={showToast}
          />
        )}

        {/* Row 5: Persistent SQLite Signal Lifecycle Watcher + Live Telegram HTML Preview */}
        {selectedToken && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
            <div className="lg:col-span-7">
              <SignalLifecyclePanel
                selectedToken={selectedToken}
                timeframe={timeframe}
                onNotify={showToast}
              />
            </div>
            <div className="lg:col-span-5">
              <TelegramPreviewCard
                token={selectedToken}
                timeframe={timeframe}
                onNotify={showToast}
              />
            </div>
          </div>
        )}

        {/* Row 5: Equity Curve + KPI Grid */}
        <EquityCard
          equitySeries={equitySeries}
          totalEquity={totalEquity}
          realizedPnl={realizedPnl}
          openPnl={openPnl}
          totalTrades={totalTrades}
          wins={wins}
          skippedCount={skippedCount}
          deployedPct={deployedPct}
          isDark={isDark}
        />

        {/* Row 5: Closed Trades Horizontal Strip + Live Feed */}
        <ClosedAndFeed
          closedTrades={closedTrades}
          tokensById={tokensById}
          logs={logs}
          onSelectToken={setSelectedTokenId}
          onClearLogs={() => setLogs([])}
          onExportCsv={handleExportCsv}
        />
      </div>

      <StrategyDrawer
        open={strategyOpen}
        onClose={() => setStrategyOpen(false)}
        config={strategy}
        onChange={setStrategy}
        onResetDefaults={() => {
          setStrategy({ ...DEFAULT_STRATEGY, autoTrade: false });
          showToast('Rules reset to defaults', 'info');
        }}
      />

      <OfflineIndicator />

      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-xl text-[11.5px] font-mono font-semibold shadow-lg border transition-opacity ${
            toast.tone === 'emerald'
              ? 'bg-emerald-600 text-white border-emerald-500'
              : toast.tone === 'rose'
                ? 'bg-rose-600 text-white border-rose-500'
                : 'bg-slate-900 text-white border-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-300'
          }`}
          role="status"
          aria-live="polite"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
