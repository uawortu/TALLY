import React from 'react';
import { ExternalLink } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';
import { TallyLogo } from './TallyLogo';

interface Props {
  sheetUrl?: string;
  isOnline: boolean;
}

export const TopHeader: React.FC<Props> = ({ sheetUrl, isOnline }) => {
  return (
    <header className="sticky top-0 z-30 bg-[#0b0f19]/90 backdrop-blur-md border-b border-slate-800/80 px-4 py-3">
      <div className="max-w-md mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div
            className="w-8 h-8 rounded-xl p-[1px] shadow-sm"
            style={{
              background: 'linear-gradient(135deg, rgba(0, 245, 155, 0.4), #06b6d4)',
              boxShadow: '0 0 12px rgba(0, 245, 155, 0.3)',
            }}
          >
            <div className="w-full h-full bg-[#0a0e17] rounded-[11px] flex items-center justify-center p-1.5">
              <TallyLogo className="w-full h-full" glow={true} />
            </div>
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <h1 className="text-sm font-bold tracking-tight text-white">Tally</h1>
              <span
                className={`w-2 h-2 rounded-full ${
                  isOnline ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                }`}
                title={isOnline ? 'Online' : 'Offline'}
              />
            </div>
            <p className="text-[10px] text-slate-400 font-mono tracking-tight">Sheets Speed Logger</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {sheetUrl && (
            <a
              href={sheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 transition border border-slate-700/60"
              title="Open Google Sheet"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          <PWAInstallButton variant="compact" />
        </div>
      </div>
    </header>
  );
};
