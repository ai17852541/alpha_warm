import { SlidersHorizontal, X } from 'lucide-react';

export interface StrategyConfig {
  autoTrade: boolean;
  speed: 1 | 2 | 4;
  sizePct: number;
  takeProfitPct: number;
  stopLossPct: number;
  minConfidence: number;
}

export const DEFAULT_STRATEGY: StrategyConfig = {
  autoTrade: true,
  speed: 1,
  sizePct: 22,
  takeProfitPct: 14.5,
  stopLossPct: 7.5,
  minConfidence: 75,
};

interface StrategyDrawerProps {
  open: boolean;
  onClose: () => void;
  config: StrategyConfig;
  onChange: (next: StrategyConfig) => void;
  onResetDefaults: () => void;
}

export function StrategyDrawer({
  open,
  onClose,
  config,
  onChange,
  onResetDefaults,
}: StrategyDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-end bg-black/25 dark:bg-black/55 backdrop-blur-[2px] p-3 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Swarm Strategy Settings"
    >
      <div
        className="w-full max-w-[340px] rounded-2xl bg-white dark:bg-[#0F121A] border border-slate-200 dark:border-[#1E2433] shadow-xl p-4 space-y-4 mt-12"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
            <h3 className="text-[13.5px] font-bold text-slate-900 dark:text-slate-100">
              Swarm strategy &amp; risk
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#192030] transition-colors"
            aria-label="Close strategy panel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Auto-trade switch */}
        <div className="flex items-center justify-between rounded-xl border border-slate-200/80 dark:border-[#1E2433] bg-slate-50/70 dark:bg-[#141824] px-3 py-2.5">
          <div>
            <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
              Auto-execute entries
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
              Open positions automatically on consensus
            </div>
          </div>
          <button
            type="button"
            onClick={() => onChange({ ...config, autoTrade: !config.autoTrade })}
            className={`px-2.5 py-1 rounded-lg text-[10.5px] font-mono font-bold transition-colors ${
              config.autoTrade
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
            }`}
          >
            {config.autoTrade ? 'AUTO' : 'MANUAL'}
          </button>
        </div>

        {/* Speed selector */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-medium text-slate-700 dark:text-slate-300">Simulation speed</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{config.speed}x</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-[#151A26]">
            {([1, 2, 4] as const).map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onChange({ ...config, speed: spd })}
                className={`py-1 rounded-lg text-[11px] font-mono font-semibold transition-colors ${
                  config.speed === spd
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#232B3F] dark:text-cyan-300'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>
        </div>

        {/* Sliders */}
        <div className="space-y-3.5 text-[11.5px]">
          <label className="block space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">Entry size (% of cash)</span>
              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {config.sizePct}%
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={45}
              step={1}
              value={config.sizePct}
              onChange={(e) => onChange({ ...config, sizePct: Number(e.target.value) })}
              className="w-full accent-cyan-600 dark:accent-cyan-400 cursor-pointer"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">Take-profit target</span>
              <span className="font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                +{config.takeProfitPct.toFixed(1)}%
              </span>
            </div>
            <input
              type="range"
              min={5}
              max={40}
              step={0.5}
              value={config.takeProfitPct}
              onChange={(e) => onChange({ ...config, takeProfitPct: Number(e.target.value) })}
              className="w-full accent-emerald-500 cursor-pointer"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">Stop-loss limit</span>
              <span className="font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                -{config.stopLossPct.toFixed(1)}%
              </span>
            </div>
            <input
              type="range"
              min={3}
              max={20}
              step={0.5}
              value={config.stopLossPct}
              onChange={(e) => onChange({ ...config, stopLossPct: Number(e.target.value) })}
              className="w-full accent-rose-500 cursor-pointer"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-700 dark:text-slate-300">Min AI confidence</span>
              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {config.minConfidence} / 100
              </span>
            </div>
            <input
              type="range"
              min={50}
              max={90}
              step={1}
              value={config.minConfidence}
              onChange={(e) => onChange({ ...config, minConfidence: Number(e.target.value) })}
              className="w-full accent-violet-500 cursor-pointer"
            />
          </label>
        </div>

        <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-[#1E2433]">
          <button
            type="button"
            onClick={onResetDefaults}
            className="text-[11px] font-mono text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
          >
            Reset defaults
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold bg-slate-900 text-white hover:bg-slate-800 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
