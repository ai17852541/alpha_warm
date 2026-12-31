import type { RawExchangeMarket } from '../services/exchanges';
import type {
  AgentEvaluation,
  AgentId,
  AgentStatus,
  Chain,
  OnChainSafetyAudit,
  TokenCandidate,
  TokenSafety,
  TokenStatus,
} from '../types/terminal';

export const STARTING_EQUITY = 120;
export const MAX_OPEN_POSITIONS = 3;
export const SESSION_TRADE_TARGET = 22;

const AVATAR_PALETTES: Array<{ hue: string; accent: string; shape: TokenCandidate['avatarShape'] }> = [
  { hue: '#0F766E', accent: '#5EEAD4', shape: 'spark' },
  { hue: '#1D4ED8', accent: '#93C5FD', shape: 'orbit' },
  { hue: '#7C2D12', accent: '#FDBA74', shape: 'diamond' },
  { hue: '#4C1D95', accent: '#C4B5FD', shape: 'prism' },
  { hue: '#0E7490', accent: '#67E8F9', shape: 'bolt' },
  { hue: '#92400E', accent: '#FCD34D', shape: 'cube' },
  { hue: '#312E81', accent: '#A5B4FC', shape: 'wave' },
  { hue: '#065F46', accent: '#6EE7B7', shape: 'leaf' },
  { hue: '#334155', accent: '#CBD5E1', shape: 'rings' },
  { hue: '#155E75', accent: '#22D3EE', shape: 'arc' },
];

function deterministicIndex(input: string, len: number): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % len;
}

function getChainFeeLabel(chain: Chain, exchangeKind: TokenCandidate['exchangeKind']): string {
  if (exchangeKind === 'CEX') return 'Spot maker/taker';
  if (exchangeKind === 'PERP DEX') return '0% gas (L1)';
  if (chain === 'SOL') return 'SOL priority';
  if (chain === 'ETH') return 'ETH gas';
  if (chain === 'BASE') return 'Base L2 gas';
  if (chain === 'BSC') return 'BNB gas';
  if (chain === 'ARB') return 'Arb L2 gas';
  return 'Network fee';
}

export function buildRealAgents(
  market: Pick<TokenCandidate, 'exchangeKind' | 'exchangeLabel' | 'volume24h' | 'change24h' | 'liquidity' | 'openInterestUsd' | 'fundingRatePct' | 'perpCvdUsd' | 'perpSource'>,
  safety: TokenSafety,
  status: TokenStatus
): Record<AgentId, AgentEvaluation> {
  const isCex = market.exchangeKind === 'CEX' || market.exchangeKind === 'PERP DEX';
  const volM = market.volume24h / 1_000_000;

  // Volume agent based strictly on real 24h USD volume
  const volStatus: AgentStatus =
    volM >= 1 ? 'pass' : volM >= 0.15 ? 'scanning' : 'risk';
  const volScore = Math.max(10, Math.min(99, Math.round(Math.log10(Math.max(market.volume24h, 10)) * 12)));

  // Liquidity & Safety agent based on real liquidity + real GoPlus/RugCheck audit
  const hasDanger = Boolean(safety.isHoneypotRisk) || safety.mintRevoked === false;
  const liqStatus: AgentStatus = isCex
    ? 'pass'
    : hasDanger
      ? 'risk'
      : (safety.liquidityUsd ?? 0) >= 50_000
        ? 'pass'
        : 'scanning';
  const liqScore = isCex
    ? 92
    : hasDanger
      ? 22
      : safety.liquidityUsd
        ? Math.max(25, Math.min(96, Math.round(Math.log10(Math.max(safety.liquidityUsd, 100)) * 16)))
        : 45;

  // Holders / Order Flow dispersion agent
  const holderStatus: AgentStatus =
    safety.top10HoldersPct !== null
      ? safety.top10HoldersPct > 40
        ? 'risk'
        : safety.top10HoldersPct <= 25
          ? 'pass'
          : 'scanning'
      : isCex
        ? 'pass'
        : 'scanning';
  const holderScore =
    safety.top10HoldersPct !== null
      ? Math.max(10, Math.min(98, Math.round(100 - safety.top10HoldersPct * 1.4)))
      : isCex
        ? 85
        : 55;

  // Momentum agent from real 24h change & real RSI when candles loaded
  const rsi = safety.rsi;
  const momStatus: AgentStatus =
    market.change24h < -10 || (rsi !== null && rsi > 80)
      ? 'risk'
      : market.change24h >= 1.5 && (rsi === null || (rsi >= 45 && rsi <= 76))
        ? 'pass'
        : 'scanning';
  const momScore = Math.max(
    15,
    Math.min(96, Math.round(52 + market.change24h * 1.4 + (rsi !== null ? (rsi - 50) * 0.35 : 0)))
  );

  // Flow/Order Ratio agent from real buys vs sells or funding rate
  const bsr = safety.buySellRatio;
  const sentStatus: AgentStatus =
    bsr !== null
      ? bsr >= 1.15
        ? 'pass'
        : bsr <= 0.85
          ? 'risk'
          : 'scanning'
      : status === 'DEPLOYED'
        ? 'pass'
        : 'scanning';
  const sentScore =
    bsr !== null
      ? Math.max(15, Math.min(96, Math.round(50 + (bsr - 1) * 45)))
      : Math.max(30, Math.min(90, Math.round(50 + market.change24h * 1.1)));

  return {
    volume: {
      id: 'volume',
      label: 'Volume Flow',
      shortLabel: 'VOLUME',
      status: volStatus,
      score: volScore,
      metric: volM >= 1000 ? `$${(volM / 1000).toFixed(1)}B` : volM >= 1 ? `$${volM.toFixed(1)}M` : `$${(market.volume24h / 1000).toFixed(0)}K`,
      detail: `Real 24h turnover reported by ${market.exchangeLabel}.`,
      color: '#0EA5E9',
    },
    liquidity: {
      id: 'liquidity',
      label: isCex ? 'Exchange Depth' : 'Liquidity & Audit',
      shortLabel: 'LIQUIDITY',
      status: liqStatus,
      score: liqScore,
      metric: isCex
        ? `${market.exchangeKind}`
        : safety.liquidityUsd
          ? `$${(safety.liquidityUsd / 1000).toFixed(0)}K`
          : '—',
      detail: isCex
        ? `Order book sourced live from ${market.exchangeLabel} CLOB.`
        : safety.risks.length > 0
          ? `${safety.oracleLabel}: ${safety.risks.join(', ')}`
          : `Pool reserve tracked live via ${market.exchangeLabel} · ${safety.oracleLabel}.`,
      color: '#10B981',
    },
    holders: {
      id: 'holders',
      label: 'Supply / Auth',
      shortLabel: 'HOLDERS',
      status: holderStatus,
      score: holderScore,
      metric:
        safety.top10HoldersPct !== null
          ? `top10 ${safety.top10HoldersPct.toFixed(1)}%`
          : isCex
            ? 'CLOB Spot'
            : 'Pending audit',
      detail:
        safety.top10HoldersPct !== null
          ? `GoPlus verified top-10 concentration: ${safety.top10HoldersPct.toFixed(1)}%.`
          : isCex
            ? `Listed asset on ${market.exchangeLabel} (no contract rug vector).`
            : `Select pair to query live GoPlus / RugCheck contract oracle.`,
      color: '#8B5CF6',
    },
    momentum: {
      id: 'momentum',
      label: 'Momentum',
      shortLabel: 'MOMENTUM',
      status: momStatus,
      score: momScore,
      metric: rsi !== null ? `RSI ${Math.round(rsi)}` : `${market.change24h >= 0 ? '+' : ''}${market.change24h.toFixed(1)}%`,
      detail: `Real 24h change ${market.change24h >= 0 ? '+' : ''}${market.change24h.toFixed(2)}%${rsi !== null ? ` · live RSI(14) ${rsi.toFixed(1)}` : ''}.`,
      color: '#F59E0B',
    },
    sentiment: {
      id: 'sentiment',
      label: 'Order Pressure',
      shortLabel: 'FLOW',
      status: sentStatus,
      score: sentScore,
      metric:
        market.fundingRatePct !== undefined
          ? `fund ${market.fundingRatePct >= 0 ? '+' : ''}${market.fundingRatePct.toFixed(4)}%`
          : bsr !== null
            ? `${bsr.toFixed(2)}x B/S`
            : 'Live tape',
      detail:
        market.openInterestUsd !== undefined && market.fundingRatePct !== undefined
          ? `${market.perpSource ?? market.exchangeLabel} perp OI $${market.openInterestUsd >= 1e9 ? `${(market.openInterestUsd / 1e9).toFixed(2)}B` : `${(market.openInterestUsd / 1e6).toFixed(1)}M`} · funding ${market.fundingRatePct >= 0 ? '+' : ''}${market.fundingRatePct.toFixed(4)}%${market.perpCvdUsd !== undefined ? ` · 60m perp CVD ${market.perpCvdUsd >= 0 ? '+' : '-'}$${(Math.abs(market.perpCvdUsd) / 1e3).toFixed(0)}K` : ''}.`
          : bsr !== null
            ? `Real buy/sell transaction ratio from live prints (${safety.buys24h ?? safety.buys1h ?? 0} buys vs ${safety.sells24h ?? safety.sells1h ?? 0} sells).`
            : `Derived from live trade tape on ${market.exchangeLabel}.`,
      color: '#F43F5E',
    },
  };
}

export function computeConfidenceScore(
  market: Pick<TokenCandidate, 'exchangeKind' | 'volume24h' | 'change24h' | 'liquidity'>,
  safety: TokenSafety
): number {
  let score = 50;
  // Volume weight
  if (market.volume24h > 100_000_000) score += 20;
  else if (market.volume24h > 5_000_000) score += 14;
  else if (market.volume24h > 500_000) score += 8;
  else if (market.volume24h < 50_000) score -= 12;

  // Liquidity / exchange weight
  if (market.exchangeKind === 'CEX' || market.exchangeKind === 'PERP DEX') {
    score += 14;
  } else if (safety.liquidityUsd !== null) {
    if (safety.liquidityUsd > 150_000) score += 12;
    else if (safety.liquidityUsd > 40_000) score += 6;
    else if (safety.liquidityUsd < 15_000) score -= 15;
  }

  // Buy/sell pressure
  if (safety.buySellRatio !== null) {
    if (safety.buySellRatio > 1.25) score += 8;
    else if (safety.buySellRatio < 0.75) score -= 10;
  }

  // Momentum
  if (market.change24h > 2 && market.change24h < 45) score += 6;
  else if (market.change24h < -10) score -= 12;

  // Real security penalties
  if (safety.isHoneypotRisk) score -= 45;
  if (safety.mintRevoked === false) score -= 18;
  if ((safety.sellTaxPct ?? 0) > 8) score -= 20;
  if ((safety.top10HoldersPct ?? 0) > 45) score -= 12;

  return Math.max(5, Math.min(98, Math.round(score)));
}

export function hydrateRawMarket(raw: RawExchangeMarket, prev?: TokenCandidate): TokenCandidate {
  const palette = AVATAR_PALETTES[deterministicIndex(raw.id, AVATAR_PALETTES.length)];
  const buys = raw.buys1h ?? raw.buys24h ?? null;
  const sells = raw.sells1h ?? raw.sells24h ?? null;
  const buySellRatio =
    buys !== null && sells !== null && buys + sells > 0
      ? Number((buys / Math.max(sells, 1)).toFixed(2))
      : prev?.safety.buySellRatio ?? null;
  const ageMinutes = raw.pairCreatedAt ? Math.max(1, Math.round((Date.now() - raw.pairCreatedAt) / 60_000)) : null;

  const isCex = raw.exchangeKind === 'CEX' || raw.exchangeKind === 'PERP DEX';
  const baseSafety: TokenSafety = prev?.safety
    ? {
        ...prev.safety,
        liquidityUsd: raw.liquidity,
        buys1h: raw.buys1h ?? prev.safety.buys1h,
        sells1h: raw.sells1h ?? prev.safety.sells1h,
        buys24h: raw.buys24h ?? prev.safety.buys24h,
        sells24h: raw.sells24h ?? prev.safety.sells24h,
        buySellRatio,
        ageMinutes,
      }
    : {
        oracleLabel: isCex ? `${raw.exchangeLabel} Verified` : 'Pending Audit',
        liquidityUsd: raw.liquidity,
        lpLockedPct: null,
        mintRevoked: null,
        freezeRevoked: null,
        top10HoldersPct: null,
        devWalletPct: null,
        buyTaxPct: null,
        sellTaxPct: null,
        riskScore: null,
        isHoneypotRisk: isCex ? false : null,
        buys1h: raw.buys1h ?? null,
        sells1h: raw.sells1h ?? null,
        buys24h: raw.buys24h ?? null,
        sells24h: raw.sells24h ?? null,
        estImpactPct: raw.liquidity && raw.liquidity > 0 ? Number(((100 / raw.liquidity) * 100).toFixed(3)) : null,
        priorityFeeLabel: getChainFeeLabel(raw.chain, raw.exchangeKind),
        confidenceScore: 50,
        buySellRatio,
        rsi: null,
        ageMinutes,
        risks: [],
      };

  const confidenceScore = computeConfidenceScore(raw, baseSafety);
  const safety: TokenSafety = { ...baseSafety, confidenceScore };

  const status: TokenStatus = prev?.status === 'DEPLOYED'
    ? 'DEPLOYED'
    : safety.isHoneypotRisk
      ? 'SKIPPED'
      : confidenceScore >= 72
        ? 'ANALYZING'
        : 'WATCHING';

  const tag =
    status === 'SKIPPED'
      ? 'risk flag'
      : raw.exchangeKind === 'PERP DEX'
        ? 'perp live'
        : raw.exchangeKind === 'CEX'
          ? raw.exchangeLabel.toLowerCase()
          : buySellRatio !== null && buySellRatio >= 1.3
            ? 'buy flow'
            : raw.change24h >= 15
              ? 'momentum'
              : 'trending';

  const agents = buildRealAgents(raw, safety, status);

  return {
    ...raw,
    status,
    tag,
    avatarHue: palette.hue,
    avatarAccent: palette.accent,
    avatarShape: palette.shape,
    safety,
    agents,
    candles: prev?.candles ?? {},
    markers: prev?.markers ?? [],
  };
}

export function applySafetyAudit(token: TokenCandidate, audit: OnChainSafetyAudit): TokenCandidate {
  const safety: TokenSafety = {
    ...token.safety,
    oracleLabel: audit.oracle,
    lpLockedPct: audit.lpLockedPct ?? token.safety.lpLockedPct,
    mintRevoked: audit.mintRevoked ?? token.safety.mintRevoked,
    freezeRevoked: audit.freezeRevoked ?? token.safety.freezeRevoked,
    top10HoldersPct: audit.top10HoldersPct ?? token.safety.top10HoldersPct,
    devWalletPct: audit.devWalletPct ?? token.safety.devWalletPct,
    buyTaxPct: audit.buyTaxPct ?? token.safety.buyTaxPct,
    sellTaxPct: audit.sellTaxPct ?? token.safety.sellTaxPct,
    riskScore: audit.riskScore ?? token.safety.riskScore,
    isHoneypotRisk: audit.isHoneypotRisk ?? token.safety.isHoneypotRisk,
    risks: audit.risks,
  };
  safety.confidenceScore = computeConfidenceScore(token, safety);
  const status: TokenStatus =
    token.status === 'DEPLOYED'
      ? 'DEPLOYED'
      : safety.isHoneypotRisk
        ? 'SKIPPED'
        : safety.confidenceScore >= 72
          ? 'ANALYZING'
          : 'WATCHING';

  return {
    ...token,
    status,
    tag: status === 'SKIPPED' ? 'risk flag' : token.tag,
    safety,
    agents: buildRealAgents(token, safety, status),
  };
}
