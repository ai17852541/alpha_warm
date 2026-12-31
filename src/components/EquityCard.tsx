import {
  Area,
  AreaChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { SESSION_TRADE_TARGET, STARTING_EQUITY } from '../utils/swarmEngine';
import type { EquityPoint } from '../types/terminal';
import { formatSignedPct, formatSignedUsd } from '../utils/formatters';

interface EquityCardProps {
  equitySeries: EquityPoint[];
  totalEquity: number;
  realizedPnl: number;
  openPnl: number;
  totalTrades: number;
  wins: number;
  skippedCount: number;
  deployedPct: number;
  isDark: boolean;
}

export function EquityCard({
  equitySeries,
  totalEquity,
  realizedPnl,
  openPnl,
  totalTrades,
  wins,
  skippedCount,
  deployedPct,
  isDark,
}: EquityCardProps) {
  const netPnl = totalEquity - STARTING_EQUITY;
  const netPct = (netPnl / STARTING_EQUITY) * 100;
  const winRate = totalTrades > 0 ? Math.round((wins / totalTrades) * 100) : 0;
  const positive = netPnl >= 0;

  const strokeColor = positive ? '#10B981' : '#EF4444';
  const gridTextColor = isDark ? '#64748B' : '#A1A8B3';

  const vals = equitySeries.map((p) => p.equity);
  const minVal = Math.min(STARTING_EQUITY, ...vals);
  const maxVal = Math.max(STARTING_EQUITY, ...vals);
  const pad = Math.max(8, (maxVal - minVal) * 0.25);

  return (
    <section className="bg-white dark:bg-[#0F121A] rounded-[18px] border border-[#E6E8EC] dark:border-[#1E2433] p-4 grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      {/* Left: Smooth Equity AreaChart matching video */}
      <div className="lg:col-span-7 flex flex-col min-h-[212px]">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1.5">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Equity
            </h2>
            <span className="text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
              starts ${STARTING_EQUITY.toFixed(2)}
            </span>
          </div>
          <span
            className={`text-[12px] font-mono font-bold tabular-nums ${
              positive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatSignedUsd(netPnl)} · {formatSignedPct(netPct)}
          </span>
        </div>

        <div className="flex-1 w-full min-h-[176px]">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={equitySeries} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="equityAreaFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={strokeColor} stopOpacity={0.2} />
                  <stop offset="100%" stopColor={strokeColor} stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <XAxis
                dataKey="time"
                tick={{ fontSize: 10, fill: gridTextColor, fontFamily: 'JetBrains Mono, monospace' }}
                axisLine={false}
                tickLine={false}
                minTickGap={34}
              />
              <YAxis
                domain={[minVal - pad, maxVal + pad]}
                tick={{ fontSize: 10, fill: gridTextColor, fontFamily: 'JetBrains Mono, monospace' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v: number) => `$${v.toFixed(0)}`}
                width={52}
              />
              <ReferenceLine
                y={STARTING_EQUITY}
                stroke={isDark ? '#334155' : '#DDE1E6'}
                strokeDasharray="3 4"
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const point = payload[0].payload as EquityPoint;
                  const delta = point.equity - STARTING_EQUITY;
                  return (
                    <div className="rounded-xl border border-[#E6E8EC] dark:border-[#2A334B] bg-white/95 dark:bg-[#121622]/95 px-2.5 py-1.5 shadow-sm text-[11px] font-mono tabular-nums">
                      <div className="text-slate-400">{point.time}</div>
                      <div className="font-bold text-slate-900 dark:text-slate-100">
                        ${point.equity.toFixed(2)}
                      </div>
                      <div className={delta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                        {formatSignedUsd(delta)}
                      </div>
                      {point.label && (
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {point.label}
                        </div>
                      )}
                    </div>
                  );
                }}
              />
              <Area
                type="monotone"
                dataKey="equity"
                stroke={strokeColor}
                strokeWidth={2.2}
                fill="url(#equityAreaFill)"
                isAnimationActive={false}
                dot={(props: { cx?: number; cy?: number; payload?: EquityPoint; index?: number }) => {
                  const { cx, cy, payload, index } = props;
                  if (!payload?.tradeEvent || cx === undefined || cy === undefined) {
                    return <g key={`empty-dot-${index}`} />;
                  }
                  const dotStroke =
                    payload.tradeEvent === 'win'
                      ? '#10B981'
                      : payload.tradeEvent === 'loss'
                        ? '#EF4444'
                        : '#0EA5E9';
                  // Crisp white-centered circular markers matching video frame 00:09–00:27
                  return (
                    <circle
                      key={`trade-dot-${index}`}
                      cx={cx}
                      cy={cy}
                      r={4.2}
                      fill={isDark ? '#0F121A' : '#FFFFFF'}
                      stroke={dotStroke}
                      strokeWidth={2.1}
                    />
                  );
                }}
                activeDot={{ r: 4.5, strokeWidth: 0, fill: strokeColor }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Right: Exact 2×3 KPI Grid matching video (4 / 22 Trades, Win rate, Skipped, Deployed, Net P&L, Open P&L) */}
      <div className="lg:col-span-5 grid grid-cols-2 gap-x-6 gap-y-4 lg:border-l border-[#F0F2F5] dark:border-[#1E2433] lg:pl-6 content-center">
        <div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500">Trades</div>
          <div className="text-[22px] font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5 leading-tight">
            {totalTrades} <span className="text-[14px] font-medium text-slate-400">/ {SESSION_TRADE_TARGET}</span>
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500">Win rate</div>
          <div
            className={`text-[22px] font-mono font-bold tabular-nums mt-0.5 leading-tight ${
              totalTrades === 0
                ? 'text-slate-400 dark:text-slate-500'
                : winRate >= 50
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {totalTrades === 0 ? '—' : `${winRate}%`}
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500">Skipped</div>
          <div className="text-[20px] font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5 leading-tight">
            {skippedCount}
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500">Deployed</div>
          <div className="text-[20px] font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5 leading-tight">
            {deployedPct.toFixed(0)}%
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500">Realized P&amp;L</div>
          <div
            className={`text-[18px] font-mono font-bold tabular-nums mt-0.5 leading-tight ${
              realizedPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatSignedUsd(realizedPnl)}
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500">Open P&amp;L</div>
          <div
            className={`text-[18px] font-mono font-bold tabular-nums mt-0.5 leading-tight ${
              openPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatSignedUsd(openPnl)}
          </div>
        </div>
      </div>
    </section>
  );
}
