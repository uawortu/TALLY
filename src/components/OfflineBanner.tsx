import React, { useEffect, useState } from 'react';
import { WifiOff, RefreshCw } from 'lucide-react';

interface Props {
  pendingCount: number;
  onSyncNow?: () => void;
  isSyncing?: boolean;
}

export const OfflineBanner: React.FC<Props> = ({ pendingCount, onSyncNow, isSyncing }) => {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (isOnline && pendingCount === 0) return null;

  return (
    <div className="w-full max-w-md mx-auto px-4 py-2">
      <div className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium border shadow-lg backdrop-blur-md transition-all ${
        !isOnline
          ? 'bg-amber-500/15 border-amber-500/30 text-amber-200'
          : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
      }`}>
        <div className="flex items-center gap-2">
          {!isOnline ? (
            <>
              <WifiOff className="w-4 h-4 text-amber-400 shrink-0 animate-pulse" />
              <span>Offline mode • Entries saved locally</span>
            </>
          ) : (
            <>
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 animate-ping" />
              <span>Back online • {pendingCount} pending item{pendingCount > 1 ? 's' : ''}</span>
            </>
          )}
        </div>

        {pendingCount > 0 && onSyncNow && (
          <button
            onClick={onSyncNow}
            disabled={isSyncing || !isOnline}
            className="flex items-center gap-1 bg-slate-800/90 hover:bg-slate-700 active:scale-95 text-slate-100 px-2 py-1 rounded-md text-[11px] font-semibold transition border border-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin text-emerald-400' : ''}`} />
            <span>{isSyncing ? 'Syncing...' : 'Sync'}</span>
          </button>
        )}
      </div>
    </div>
  );
};
