import { useState } from 'react';
import {
  Activity,
  BarChart3,
  Check,
  Copy,
  ExternalLink,
  MessageSquare,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { AgentId, AgentStatus, TokenCandidate } from '../types/terminal';
import { formatCompactUsd, formatSignedUsd, shortenAddress } from '../utils/formatters';
import { TokenAvatar } from './TokenAvatar';

interface AgentSwarmVisualizerProps {
  token: TokenCandidate;
  openCount: number;
  activeScanAgent: AgentId;
  isRunning: boolean;
  sessionClosed?: boolean;
  startEquity?: number;
  finalEquity?: number;
  onRestartSession?: () => void;
  onCopyAddress?: (addr: string, ticker: string) => void;
}

// Exact video geometry: 2 left nodes, 3 right nodes orbiting a glowing center robot core
const NODE_COORDS: Record<AgentId, { x: number; y: number; side: 'left' | 'right'; tabLabel: string }> = {
  volume: { x: 106, y: 68, side: 'left', tabLabel: 'DISCOVERY' },
  holders: { x: 106, y: 158, side: 'left', tabLabel: 'FILTER' },
  liquidity: { x: 494, y: 54, side: 'right', tabLabel: 'FLOW' },
  momentum: { x: 514, y: 120, side: 'right', tabLabel: 'MOMENTUM' },
  sentiment: { x: 490, y: 184, side: 'right', tabLabel: 'DECISION' },
};

const CORE_X = 300;
const CORE_Y = 108;

function getStatusColor(status: AgentStatus): string {
  if (status === 'pass') return '#10B981';
  if (status === 'risk') return '#EF4444';
  return '#E07A5F';
}

function getAgentBadgePalette(id: AgentId): { bg: string; icon: string; activeBg: string } {
  switch (id) {
    case 'volume':
      return { bg: '#EEF2FF', icon: '#4F46E5', activeBg: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30' };
    case 'holders':
      return { bg: '#F5F3FF', icon: '#7C3AED', activeBg: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30' };
    case 'liquidity':
      return { bg: '#ECFDF5', icon: '#059669', activeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30' };
    case 'momentum':
      return { bg: '#F0F9FF', icon: '#0284C7', activeBg: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30' };
    case 'sentiment':
      return { bg: '#FFF7ED', icon: '#EA580C', activeBg: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/30' };
  }
}

function AgentIcon({ id, color }: { id: AgentId; color: string }) {
  const props = { className: 'w-[14px] h-[14px]', style: { color } };
  switch (id) {
    case 'volume':
      return <BarChart3 {...props} />;
    case 'liquidity':
      return <ShieldCheck {...props} />;
    case 'holders':
      return <Users {...props} />;
    case 'momentum':
      return <Activity {...props} />;
    case 'sentiment':
      return <MessageSquare {...props} />;
  }
}

export function AgentSwarmVisualizer({
  token,
  openCount,
  activeScanAgent,
  isRunning,
  sessionClosed = false,
  startEquity = 120,
  finalEquity = 120,
  onRestartSession,
  onCopyAddress,
}: AgentSwarmVisualizerProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId>('liquidity');
  const [copied, setCopied] = useState(false);

  const agentOrder: AgentId[] = ['volume', 'holders', 'liquidity', 'momentum', 'sentiment'];
  const inspectedAgent = token.agents[selectedAgentId];

  const riskCount = agentOrder.filter((id) => token.agents[id].status === 'risk').length;

  // Match the exact video coral/terracotta scanning state, emerald BUY, crimson SKIP
  const coreTheme =
    sessionClosed
      ? { label: 'DONE', stroke: '#D97757', fill: '#D97757', soft: 'rgba(217,119,87,0.16)', pillCls: 'bg-[#D97757] text-white' }
      : token.status === 'DEPLOYED'
        ? { label: 'BUY', stroke: '#10B981', fill: '#10B981', soft: 'rgba(16,185,129,0.16)', pillCls: 'bg-emerald-500 text-white' }
        : token.status === 'SKIPPED' || riskCount >= 2
          ? { label: 'SKIP', stroke: '#EF4444', fill: '#EF4444', soft: 'rgba(239,68,68,0.14)', pillCls: 'bg-rose-500 text-white' }
          : { label: 'SCAN', stroke: '#D97757', fill: '#D97757', soft: 'rgba(217,119,87,0.16)', pillCls: 'bg-amber-500 text-white' };

  const buildCurve = (id: AgentId) => {
    const p = NODE_COORDS[id];
    const startX = p.side === 'left' ? p.x + 26 : p.x - 26;
    const endX = p.side === 'left' ? CORE_X - 54 : CORE_X + 54;
    const cpX = (startX + endX) / 2;
    return `M ${startX} ${p.y} C ${cpX} ${p.y}, ${cpX} ${CORE_Y}, ${endX} ${CORE_Y}`;
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(token.pairAddress);
    } catch {
      // Fallback safely
    }
    setCopied(true);
    onCopyAddress?.(token.pairAddress, token.ticker);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <section className="flex flex-col bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 min-h-[372px] lg:h-[404px] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      {/* Header matching video */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Agent swarm
        </h2>
        <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 dark:text-slate-500">
          <span>{openCount} open</span>
          <span>·</span>
          <span className={sessionClosed ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : isRunning ? 'text-[#D97757] dark:text-orange-400' : 'text-amber-600'}>
            {sessionClosed ? 'complete' : isRunning ? 'scanning' : 'paused'}
          </span>
        </div>
      </div>

      {/* Main SVG Hub & Orbital Diagram */}
      <div className="relative flex-1 min-h-[208px] w-full flex items-center justify-center select-none">
        <svg
          viewBox="0 0 600 220"
          className="w-full h-full max-h-[228px]"
          role="img"
          aria-label={`Agent swarm scanning ${token.ticker}`}
        >
          <defs>
            <radialGradient id="swarmCoreHalo" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={coreTheme.stroke} stopOpacity="0.24" />
              <stop offset="55%" stopColor={coreTheme.stroke} stopOpacity="0.09" />
              <stop offset="100%" stopColor={coreTheme.stroke} stopOpacity="0" />
            </radialGradient>
            <filter id="videoCardShadow" x="-25%" y="-25%" width="150%" height="150%">
              <feDropShadow dx="0" dy="3" stdDeviation="6" floodColor="#0F172A" floodOpacity="0.06" />
            </filter>
          </defs>

          {/* Subtle concentric dotted orbital rings matching video */}
          <g className="text-slate-200 dark:text-slate-800">
            <circle cx={CORE_X} cy={CORE_Y} r="70" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="3 5" />
            <circle cx={CORE_X} cy={CORE_Y} r="108" fill="none" stroke="currentColor" strokeWidth="1" />
            <ellipse
              cx={CORE_X}
              cy={CORE_Y}
              rx="192"
              ry="84"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              strokeDasharray="2 6"
              opacity="0.85"
              className={isRunning ? 'swarm-orbit-ring' : ''}
            />
          </g>

          {/* Warm peach/emerald ambient halo behind center box */}
          <circle
            cx={CORE_X}
            cy={CORE_Y}
            r="80"
            fill="url(#swarmCoreHalo)"
            className={isRunning ? 'swarm-halo' : ''}
          />

          {/* Curved dashed connector paths & flowing signal beads */}
          {agentOrder.map((id) => {
            const agent = token.agents[id];
            const pathD = buildCurve(id);
            const palette = getAgentBadgePalette(id);
            const strokeColor = agent.status === 'risk' ? '#EF4444' : palette.icon;
            const isActiveScan = activeScanAgent === id && isRunning;
            const isFocused = selectedAgentId === id;

            return (
              <g key={id}>
                <path
                  d={pathD}
                  fill="none"
                  stroke={strokeColor}
                  strokeOpacity={isFocused || isActiveScan ? 0.72 : 0.28}
                  strokeWidth={isFocused ? 1.8 : 1.2}
                  className={isRunning ? (NODE_COORDS[id].side === 'left' ? 'swarm-dash' : 'swarm-dash-reverse') : ''}
                />
                {isRunning && (
                  <circle r={isActiveScan ? 3.5 : 2.3} fill={strokeColor} opacity={isActiveScan ? 0.95 : 0.7}>
                    <animateMotion dur={isActiveScan ? '1.35s' : '2.3s'} repeatCount="indefinite" path={pathD} />
                  </circle>
                )}
              </g>
            );
          })}

          {/* Central Glowing Swarm Bot Character (signature visual from the video!) */}
          <g transform={`translate(${CORE_X}, ${CORE_Y})`}>
            {/* Outer rounded dashed coral/emerald box */}
            <rect
              x="-52"
              y="-50"
              width="104"
              height="100"
              rx="22"
              fill={coreTheme.soft}
              stroke={coreTheme.stroke}
              strokeOpacity="0.45"
              strokeWidth="1.2"
              strokeDasharray="5 4"
            />
            {/* Inner rounded white ring card */}
            <rect
              x="-42"
              y="-40"
              width="84"
              height="80"
              rx="18"
              className="fill-white dark:fill-[#151A26]"
              stroke={coreTheme.stroke}
              strokeWidth="2.4"
              filter="url(#videoCardShadow)"
            />

            {/* Cute minimalist coral/emerald/crimson swarm mascot block (iconic in video!) */}
            <g transform="translate(0, 1)">
              {/* Body */}
              <rect x="-18" y="-13" width="36" height="22" rx="4" fill={coreTheme.fill} />
              {/* Side arms */}
              <rect x="-23" y="-6" width="5" height="9" rx="1.5" fill={coreTheme.fill} />
              <rect x="18" y="-6" width="5" height="9" rx="1.5" fill={coreTheme.fill} />
              {/* Four stubby legs */}
              <rect x="-14" y="8" width="4.5" height="8" rx="1.5" fill={coreTheme.fill} />
              <rect x="-6.5" y="8" width="4.5" height="8" rx="1.5" fill={coreTheme.fill} />
              <rect x="2" y="8" width="4.5" height="8" rx="1.5" fill={coreTheme.fill} />
              <rect x="9.5" y="8" width="4.5" height="8" rx="1.5" fill={coreTheme.fill} />
              {/* Eyes */}
              <rect x="-10" y="-6" width="4" height="5.5" rx="1" fill="white" className="dark:fill-[#0F121A]" />
              <rect x="6" y="-6" width="4" height="5.5" rx="1" fill="white" className="dark:fill-[#0F121A]" />
            </g>

            {/* Verdict pill tucked cleanly on top edge */}
            <rect x="-22" y="-48" width="44" height="14" rx="7" fill={coreTheme.fill} />
            <text
              x="0"
              y="-38"
              textAnchor="middle"
              className="fill-white font-mono text-[7.5px] font-bold tracking-wider"
            >
              {token.safety.confidenceScore}%
            </text>
          </g>

          {/* 5 Orbiting Sub-Agent Nodes (crisp pastel circles matching video) */}
          {agentOrder.map((id) => {
            const agent = token.agents[id];
            const pos = NODE_COORDS[id];
            const pal = getAgentBadgePalette(id);
            const statusDot = getStatusColor(agent.status);
            const isSelected = selectedAgentId === id;
            const isScanningPulse = activeScanAgent === id && isRunning;

            return (
              <g
                key={id}
                transform={`translate(${pos.x}, ${pos.y})`}
                onClick={() => setSelectedAgentId(id)}
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedAgentId(id);
                  }
                }}
              >
                {isScanningPulse && (
                  <circle r="27" fill={pal.icon} fillOpacity="0.14" className="swarm-halo" />
                )}
                {isSelected && (
                  <circle
                    r="26"
                    fill="none"
                    stroke={pal.icon}
                    strokeOpacity="0.5"
                    strokeWidth="1.3"
                    strokeDasharray="3 3"
                  />
                )}
                {/* Soft white outer disk */}
                <circle
                  r="20"
                  className="fill-white dark:fill-[#151A26]"
                  stroke={isSelected ? pal.icon : '#E5E7EB'}
                  strokeWidth={isSelected ? 2 : 1.2}
                  filter="url(#videoCardShadow)"
                />
                {/* Inner soft pastel icon circle */}
                <circle r="13" fill={pal.bg} className="dark:opacity-20" />
                {/* Semantic status dot */}
                <circle
                  cx="14"
                  cy="-13"
                  r="4"
                  fill={statusDot}
                  stroke="white"
                  strokeWidth="1.4"
                  className="dark:stroke-[#0F121A]"
                />
                <foreignObject x="-9" y="-9" width="18" height="18">
                  <div className="w-full h-full flex items-center justify-center">
                    <AgentIcon id={id} color={pal.icon} />
                  </div>
                </foreignObject>

                {/* Label + live value */}
                <text
                  x={pos.side === 'left' ? -28 : 28}
                  y="-2"
                  textAnchor={pos.side === 'left' ? 'end' : 'start'}
                  className="fill-slate-800 dark:fill-slate-100 text-[10px] font-semibold"
                >
                  {agent.label}
                </text>
                <text
                  x={pos.side === 'left' ? -28 : 28}
                  y="10"
                  textAnchor={pos.side === 'left' ? 'end' : 'start'}
                  className="fill-slate-400 dark:fill-slate-500 font-mono text-[9px]"
                >
                  {agent.metric}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Floating Inspected Token Card / Session Closed Banner (EXACT match to video frame 00:05 & 00:27!) */}
      {sessionClosed ? (
        <div className="mx-auto w-full max-w-[360px] rounded-2xl border border-[#E6E8EC] dark:border-[#242B3E] bg-slate-50/70 dark:bg-[#141824] px-4 py-2.5 text-center mb-2.5">
          <div className="text-[11px] font-mono font-bold tracking-wider text-slate-900 dark:text-slate-100 uppercase">
            Session Closed
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
            ${startEquity.toFixed(2)} → <strong className="text-emerald-600 dark:text-emerald-400">${finalEquity.toFixed(2)}</strong> ({formatSignedUsd(finalEquity - startEquity)})
          </div>
          {onRestartSession && (
            <button
              type="button"
              onClick={onRestartSession}
              className="mt-1.5 px-3 py-1 rounded-lg text-[10px] font-mono font-semibold bg-slate-900 text-white hover:bg-slate-800 dark:bg-emerald-500 dark:text-slate-950 transition-colors"
            >
              Run New Session
            </button>
          )}
        </div>
      ) : (
        <div className="mx-auto w-full max-w-[440px] rounded-2xl border border-[#ECEEF2] dark:border-[#242B3E] bg-white dark:bg-[#141824] shadow-[0_2px_10px_rgba(15,23,42,0.04)] px-3 py-2 flex items-center justify-between gap-3 mb-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <TokenAvatar token={token} size={30} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[12.5px] font-bold text-slate-900 dark:text-slate-100 truncate">
                  {token.ticker}
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  title="Copy pair address"
                  className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                >
                  <span>{token.exchangeKind === 'DEX' ? `${token.chain} · ${shortenAddress(token.pairAddress)}` : `${token.exchangeLabel} · ${token.symbol}`}</span>
                  {copied ? <Check className="w-2.5 h-2.5 text-emerald-500" /> : <Copy className="w-2.5 h-2.5 opacity-60" />}
                </button>
                {token.dexUrl && (
                  <a href={token.dexUrl} target="_blank" rel="noopener noreferrer" className="text-sky-600 hover:text-sky-700">
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
              </div>
              <div className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 truncate">
                {token.marketCap ? `${formatCompactUsd(token.marketCap)} MC` : `Vol ${formatCompactUsd(token.volume24h)}`} · {inspectedAgent.detail}
              </div>
            </div>
          </div>

          <span className={`shrink-0 px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold tracking-wider ${coreTheme.pillCls}`}>
            {coreTheme.label}
          </span>
        </div>
      )}

      {/* Exact 5 Bottom Stage Tabs from Video */}
      <div className="grid grid-cols-5 gap-1.5 shrink-0">
        {agentOrder.map((id) => {
          const agent = token.agents[id];
          const pal = getAgentBadgePalette(id);
          const isSelected = selectedAgentId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSelectedAgentId(id)}
              className={`py-1 px-1 rounded-lg text-[9.5px] font-mono font-bold tracking-wider border transition-colors whitespace-nowrap truncate ${
                isSelected
                  ? pal.activeBg
                  : 'bg-[#F8F9FA] dark:bg-[#141824] border-[#ECEEF2] dark:border-[#1E2433] text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200'
              }`}
              title={`${agent.label}: ${agent.metric}`}
            >
              {NODE_COORDS[id].tabLabel}
            </button>
          );
        })}
      </div>
    </section>
  );
}
