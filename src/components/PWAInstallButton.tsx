import React, { useState } from 'react';
import { Check, Copy, Download, ExternalLink, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  onNotify?: (message: string, tone: 'emerald' | 'rose' | 'info') => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ onNotify }) => {
  const { isInstallable, isInstalled, isIOS, isInIframe, swActive, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Automatically suppress install UI when running in standalone PWA mode
  if (isInstalled) {
    return null;
  }

  const handleInstallClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) {
        onNotify?.('ALPHA SWARM installed as an app', 'emerald');
      }
      return;
    }
    setShowGuide(true);
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedUrl(true);
      onNotify?.('App URL copied for browser installation', 'info');
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      onNotify?.('Copy unavailable — use address bar URL', 'info');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        title={isInstallable ? 'Install ALPHA SWARM as a native app' : 'Install as PWA App'}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold border transition-colors whitespace-nowrap shrink-0 ${
          isInstallable
            ? 'bg-[#D97757] text-white border-[#D97757] hover:bg-[#c86646] shadow-sm'
            : 'border-slate-200 dark:border-[#232A3C] bg-white dark:bg-[#141824] text-slate-700 dark:text-cyan-300 hover:bg-slate-50 dark:hover:bg-[#1A2030]'
        }`}
      >
        <Download className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">{isIOS ? 'Install iOS' : 'Install App'}</span>
        <span className="sm:hidden">App</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-[#232A3C] bg-white dark:bg-[#0F121A] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#D97757]/12 border border-[#D97757]/30 flex items-center justify-center shrink-0">
                  <Smartphone className="w-4 h-4 text-[#D97757]" />
                </div>
                <div>
                  <h3 id="pwa-install-title" className="text-sm font-bold text-slate-900 dark:text-white">
                    Install ALPHA SWARM App
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    Standalone desktop &amp; mobile PWA
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Close install guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-slate-200/80 dark:border-[#1E2433] bg-slate-50/70 dark:bg-[#141824] p-3.5 text-xs text-slate-700 dark:text-slate-300 space-y-2.5">
              {isIOS ? (
                <>
                  <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Share className="w-3.5 h-3.5 text-cyan-500" />
                    Install on iPhone / iPad (Safari)
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-[11.5px] leading-relaxed">
                    <li>
                      Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
                    </li>
                    <li>
                      Scroll down and tap <strong>Add to Home Screen</strong>.
                    </li>
                    <li>
                      Tap <strong>Add</strong> to launch ALPHA SWARM full-screen.
                    </li>
                  </ol>
                </>
              ) : isInIframe ? (
                <>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    Open top-level tab to install
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                    Browsers block app installation inside embedded previews. Open ALPHA SWARM in its own browser tab (or use the published URL), then click the install icon in the address bar or header.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href={window.location.origin}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D97757] text-white text-[11px] font-mono font-semibold hover:bg-[#c86646]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open App Tab
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#2A3248] bg-white dark:bg-[#0F121A] text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50"
                    >
                      {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedUrl ? 'Copied' : 'Copy URL'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    Browser Install Instructions
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-[11.5px] leading-relaxed">
                    <li>
                      Open your browser menu (or address bar <strong>Install</strong> icon).
                    </li>
                    <li>
                      Choose <strong>Install ALPHA SWARM</strong> or <strong>Add to Home Screen</strong>.
                    </li>
                  </ol>
                </>
              )}
            </div>

            <div className="mt-3 flex items-center justify-between text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
              <span>Manifest: Ready · Standalone</span>
              <span>Service Worker: {swActive ? 'Active' : 'Registered'}</span>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-4 w-full rounded-xl bg-slate-900 dark:bg-slate-100 py-2 text-xs font-mono font-semibold text-white dark:text-slate-900 hover:opacity-90 transition"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
};
