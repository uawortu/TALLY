import React from 'react';
import { ExternalLink } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

interface Props {
  sheetUrl?: string;
  isOnline: boolean;
}

export const TopHeader: React.FC<Props> = ({ sheetUrl, isOnline }) => {
  return (
    <header className="sticky top-0 z-30 bg-[var(--app-bg)]/85 backdrop-blur-md px-5 pt-3 pb-2">
      <div className="max-w-md mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="display text-[16px] font-semibold tracking-tight text-[var(--ink)]">Tally</span>
          <span
            className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-[var(--accent-color)]' : 'bg-amber-400 animate-pulse'}`}
            title={isOnline ? 'Online' : 'Offline'}
          />
        </div>

        <div className="flex items-center gap-0.5">
          {sheetUrl && (
            <a
              href={sheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="p-2 text-[var(--faint)] hover:text-[var(--muted)] transition"
              title="Open Google Sheet"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
          )}
          <PWAInstallButton variant="compact" />
        </div>
      </div>
    </header>
  );
};
