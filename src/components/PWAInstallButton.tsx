import React, { useState } from 'react';
import { Download, Check, Share2, X, Smartphone } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface Props {
  variant?: 'compact' | 'full';
  className?: string;
}

export const PWAInstallButton: React.FC<Props> = ({ variant = 'compact', className = '' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    if (variant === 'full') {
      return (
        <div className={`flex items-center gap-2 rounded-xl bg-slate-800/80 border border-slate-700/60 p-3 text-xs text-emerald-400 ${className}`}>
          <Check className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>Running as installed Progressive Web App</span>
        </div>
      );
    }
    return null;
  }

  return (
    <>
      {isInstallable ? (
        <button
          onClick={install}
          type="button"
          className={
            variant === 'full'
              ? `w-full flex items-center justify-center gap-2.5 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-medium text-sm transition shadow-lg shadow-emerald-950/40 ${className}`
              : `flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 text-emerald-300 text-xs font-medium transition ${className}`
          }
        >
          <Download className="w-3.5 h-3.5" />
          <span>{variant === 'full' ? 'Install Tally on Homescreen' : 'Install PWA'}</span>
        </button>
      ) : isIOS ? (
        <button
          onClick={() => setShowIOSGuide(true)}
          type="button"
          className={
            variant === 'full'
              ? `w-full flex items-center justify-center gap-2.5 py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 active:scale-[0.98] text-slate-200 font-medium text-sm transition ${className}`
              : `flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-medium transition ${className}`
          }
        >
          <Share2 className="w-3.5 h-3.5 text-emerald-400" />
          <span>{variant === 'full' ? 'Install on iPhone / iPad' : 'Install (iOS)'}</span>
        </button>
      ) : variant === 'full' ? (
        <div className={`rounded-xl bg-slate-800/60 border border-slate-700/50 p-3 text-xs text-slate-400 flex items-center gap-2 ${className}`}>
          <Smartphone className="w-4 h-4 text-slate-400 shrink-0" />
          <span>To install, use browser menu and tap <strong>Add to Home screen</strong>.</span>
        </div>
      ) : null}

      {showIOSGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-sm rounded-2xl bg-slate-900 border border-slate-700/80 p-5 shadow-2xl relative text-left">
            <button
              onClick={() => setShowIOSGuide(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-slate-200 p-1 rounded-lg"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">Install on iOS</h3>
                <p className="text-xs text-slate-400">Add Tally to your Home Screen</p>
              </div>
            </div>

            <div className="space-y-3 my-4 text-xs text-slate-300">
              <div className="flex items-start gap-2.5 bg-slate-800/50 p-2.5 rounded-lg border border-slate-700/40">
                <span className="w-5 h-5 rounded-full bg-slate-700 text-white font-bold flex items-center justify-center shrink-0 text-[11px]">1</span>
                <p>Tap the <strong className="text-white">Share</strong> button <span className="inline-block px-1.5 py-0.5 rounded bg-slate-700 text-slate-200">⎙ / [↑]</span> at the bottom of Safari.</p>
              </div>
              <div className="flex items-start gap-2.5 bg-slate-800/50 p-2.5 rounded-lg border border-slate-700/40">
                <span className="w-5 h-5 rounded-full bg-slate-700 text-white font-bold flex items-center justify-center shrink-0 text-[11px]">2</span>
                <p>Scroll down the share sheet and tap <strong className="text-emerald-400">Add to Home Screen</strong>.</p>
              </div>
              <div className="flex items-start gap-2.5 bg-slate-800/50 p-2.5 rounded-lg border border-slate-700/40">
                <span className="w-5 h-5 rounded-full bg-slate-700 text-white font-bold flex items-center justify-center shrink-0 text-[11px]">3</span>
                <p>Tap <strong className="text-white">Add</strong> in top right. Enjoy standalone fullscreen speed logging!</p>
              </div>
            </div>

            <button
              onClick={() => setShowIOSGuide(false)}
              className="w-full rounded-xl bg-slate-800 hover:bg-slate-700 py-2.5 text-xs font-medium text-slate-200 transition"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
