import React from 'react';
import { WifiOff, RefreshCw, AlertCircle } from 'lucide-react';

interface Props {
  isOnline: boolean;
  error: string | null;
  warning: string | null;
  isLoading: boolean;
  isSyncing: boolean;
  pendingCount: number;
  onSyncNow: () => void;
  onRetry: () => void;
}

export const OfflineBanner: React.FC<Props> = ({
  isOnline,
  error,
  warning,
  isLoading,
  isSyncing,
  pendingCount,
  onSyncNow,
  onRetry,
}) => {
  if (isOnline && !error && !warning && !isLoading && pendingCount === 0) return null;

  const tone = !isOnline
    ? 'bg-amber-500/15 border-amber-500/30 text-amber-200'
    : error
    ? 'bg-rose-500/15 border-rose-500/30 text-rose-200'
    : pendingCount > 0 || warning
    ? 'bg-amber-500/10 border-amber-500/25 text-amber-200'
    : 'bg-slate-800/60 border-slate-700 text-slate-300';

  return (
    <div className="w-full max-w-md mx-auto px-4 py-2">
      <div className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[11px] font-medium border shadow-lg backdrop-blur-md ${tone}`}>
        <div className="flex items-center gap-2 min-w-0">
          {!isOnline ? (
            <>
              <WifiOff className="w-4 h-4 shrink-0" />
              <span className="truncate">
                Offline{pendingCount > 0 ? ` — ${pendingCount} waiting to send` : ' — logging keeps working, sending resumes online'}
              </span>
            </>
          ) : error ? (
            <>
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="truncate">{error}</span>
            </>
          ) : pendingCount > 0 ? (
            <>
              <RefreshCw className={`w-4 h-4 shrink-0 ${isSyncing ? 'animate-spin' : 'animate-pulse'}`} />
              <span className="truncate">{pendingCount} offline entr{pendingCount === 1 ? 'y' : 'ies'} waiting to send</span>
            </>
          ) : warning ? (
            <>
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="truncate">{warning}</span>
            </>
          ) : (
            <>
              <RefreshCw className={`w-4 h-4 shrink-0 ${isSyncing ? 'animate-spin' : 'animate-pulse'}`} />
              <span className="truncate">{isSyncing ? 'Syncing with the sheet…' : 'Loading the sheet…'}</span>
            </>
          )}
        </div>

        {(pendingCount > 0 || error) && (
          <button
            type="button"
            onClick={pendingCount > 0 ? onSyncNow : onRetry}
            disabled={isSyncing || !isOnline}
            className="flex items-center gap-1 bg-slate-800/90 hover:bg-slate-700 active:scale-95 text-slate-100 px-2 py-1 rounded-md text-[11px] font-semibold transition border border-slate-700 disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{pendingCount > 0 ? 'Send' : 'Retry'}</span>
          </button>
        )}
      </div>
    </div>
  );
};
