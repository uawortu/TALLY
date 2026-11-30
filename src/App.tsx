import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Check, AlertCircle } from 'lucide-react';
import { AllMonthsData, AppConfig, ExpenseEntry, MonthSnapshot, StatsCardLayoutItem } from './types';
import { activeMonthKey, loadConfig, saveConfig } from './utils/storage';
import { currentMonthKey } from './utils/dates';
import { deleteEntry, describeError, fetchAllMonths, fetchSnapshot, sendEntries } from './utils/api';
import { applyThemeAccent } from './utils/theme';
import { triggerLightHaptic, triggerErrorHaptic, triggerDoublePulseHaptic } from './utils/haptics';
import { TopHeader } from './components/TopHeader';
import { BottomNav, TabType } from './components/BottomNav';
import { OfflineBanner } from './components/OfflineBanner';
import { LogScreen } from './components/LogScreen';
import { StatsScreen } from './components/StatsScreen';
import { ConfigScreen } from './components/ConfigScreen';

interface ToastState {
  message: string;
  type: 'loading' | 'success' | 'error';
}

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface SnapshotState {
  status: LoadStatus;
  snapshot: MonthSnapshot | null;
  error: string | null;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabType>('log');
  const [config, setConfig] = useState<AppConfig>(loadConfig);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [state, setState] = useState<SnapshotState>({ status: 'idle', snapshot: null, error: null });
  const [allMonths, setAllMonths] = useState<AllMonthsData | null>(null);
  const [allMonthsLoading, setAllMonthsLoading] = useState(false);

  const requestIdRef = useRef(0);
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const month = useMemo(() => activeMonthKey(config.targetMonth), [config.targetMonth]);

  const showToast = useCallback((message: string, type: ToastState['type'], duration = 2600) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, type });
    if (type !== 'loading') {
      toastTimerRef.current = setTimeout(() => setToast(null), duration);
    }
  }, []);

  useEffect(() => {
    applyThemeAccent(config.themeAccent);
  }, [config.themeAccent]);

  useEffect(() => {
    saveConfig(config);
  }, [config]);

  const loadMonth = useCallback(
    async (targetMonth: string, options: { announce?: boolean; refreshing?: boolean } = {}) => {
      const requestId = ++requestIdRef.current;

      if (!config.webhookUrl.trim()) {
        setState({ status: 'idle', snapshot: null, error: null });
        return;
      }
      if (!isOnline) {
        setState((prev) => ({
          status: prev.snapshot ? 'ready' : 'error',
          snapshot: prev.snapshot,
          error: prev.snapshot ? prev.error : 'Offline. Connect to load the sheet.',
        }));
        return;
      }

      if (options.refreshing) setIsSyncing(true);
      setState((prev) => ({
        status: prev.snapshot ? prev.status : 'loading',
        snapshot: prev.snapshot,
        error: null,
      }));

      try {
        const snapshot = await fetchSnapshot(config.webhookUrl, targetMonth);
        if (requestId !== requestIdRef.current) return;
        setState({ status: 'ready', snapshot, error: null });
        if (options.announce) {
          triggerLightHaptic(config.hapticEnabled);
          showToast(`Synced ${snapshot.label}`, 'success');
        }
      } catch (err) {
        if (requestId !== requestIdRef.current) return;
        const message = describeError(err);
        setState({ status: 'error', snapshot: null, error: message });
        if (options.announce) {
          triggerErrorHaptic(config.hapticEnabled);
          showToast(message, 'error', 5000);
        }
      } finally {
        if (requestId === requestIdRef.current) setIsSyncing(false);
      }
    },
    [config.webhookUrl, config.hapticEnabled, isOnline, showToast]
  );

  // One fetch per month: on mount, on month change, and when the connection returns.
  useEffect(() => {
    loadMonth(month, { announce: false });
  }, [month, config.webhookUrl, isOnline, loadMonth]);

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

  const handleLogExpense = useCallback(
    async (entries: Parameters<typeof sendEntries>[2]): Promise<{ ok: boolean; message?: string }> => {
      if (!config.webhookUrl.trim()) {
        return { ok: false, message: 'Add your Apps Script URL in Settings first.' };
      }
      if (!isOnline) {
        return { ok: false, message: 'You are offline. The sheet is the only copy, so logging is paused.' };
      }

      const entryMonth = entries[0]?.month || month;

      try {
        const result = await sendEntries(config.webhookUrl, entryMonth, entries);
        setState({ status: 'ready', snapshot: result.snapshot, error: null });
        setAllMonths(null);
        const total = entries.reduce((sum, entry) => sum + entry.amount, 0);
        showToast(`Logged ₦${total.toLocaleString()} to ${result.snapshot.label}`, 'success');
        return { ok: true };
      } catch (err) {
        const message = describeError(err);
        triggerErrorHaptic(config.hapticEnabled);
        showToast(message, 'error', 6000);
        return { ok: false, message };
      }
    },
    [config.webhookUrl, config.hapticEnabled, isOnline, month, showToast]
  );

  const executeDeleteTransaction = useCallback(
    async (entry: ExpenseEntry) => {
      if (deletingId) return;
      if (!config.webhookUrl.trim()) {
        showToast('Add your Apps Script URL in Settings first.', 'error');
        return;
      }
      setDeletingId(entry.id);
      try {
        const snapshot = await deleteEntry(config.webhookUrl, entry.id);
        setState({ status: 'ready', snapshot, error: null });
        setAllMonths(null);
        triggerDoublePulseHaptic(config.hapticEnabled);
        showToast('Removed from the sheet', 'success', 1800);
      } catch (err) {
        triggerErrorHaptic(config.hapticEnabled);
        showToast(describeError(err), 'error', 5000);
      } finally {
        setDeletingId(null);
      }
    },
    [config.webhookUrl, config.hapticEnabled, deletingId, showToast]
  );

  const handleRefresh = useCallback(async () => {
    triggerLightHaptic(config.hapticEnabled);
    if (!config.webhookUrl.trim()) {
      showToast('Add your Apps Script URL in Settings first.', 'error');
      return;
    }
    await loadMonth(month, { announce: true, refreshing: true });
  }, [config.hapticEnabled, config.webhookUrl, loadMonth, month, showToast]);

  const handleRequestAllMonths = useCallback(async () => {
    if (!config.webhookUrl.trim() || allMonthsLoading) return;
    setAllMonthsLoading(true);
    try {
      const data = await fetchAllMonths(config.webhookUrl);
      setAllMonths(data);
    } catch (err) {
      showToast(describeError(err), 'error', 4000);
    } finally {
      setAllMonthsLoading(false);
    }
  }, [allMonthsLoading, config.webhookUrl, showToast]);

  const handleSelectMonth = (nextMonth: string) => {
    setAllMonths(null);
    setConfig((prev) => ({ ...prev, targetMonth: nextMonth }));
  };

  const handleUpdateConfig = (updated: Partial<AppConfig>) => {
    if (updated.targetMonth && updated.targetMonth !== config.targetMonth) {
      setAllMonths(null);
    }
    setConfig((prev) => ({ ...prev, ...updated }));
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, time: Date.now() };
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - touchStartRef.current.x;
    const deltaY = touch.clientY - touchStartRef.current.y;
    const elapsed = Date.now() - touchStartRef.current.time;
    touchStartRef.current = null;

    if (elapsed > 650 || Math.abs(deltaX) < 45 || Math.abs(deltaX) < Math.abs(deltaY) * 1.3) return;

    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.closest('input') ||
        target.closest('select'))
    ) {
      return;
    }

    const tabOrder: TabType[] = ['log', 'stats', 'config'];
    const currentIndex = tabOrder.indexOf(activeTab);
    if (deltaX < 0 && currentIndex < tabOrder.length - 1) {
      triggerLightHaptic(config.hapticEnabled);
      setActiveTab(tabOrder[currentIndex + 1]);
    } else if (deltaX > 0 && currentIndex > 0) {
      triggerLightHaptic(config.hapticEnabled);
      setActiveTab(tabOrder[currentIndex - 1]);
    }
  };

  const snapshot = state.snapshot;

  return (
    <div className="min-h-screen bg-[#0b0f19] text-slate-100 flex flex-col font-sans selection:bg-emerald-500/30">
      <TopHeader sheetUrl={config.sheetUrl} isOnline={isOnline} />

      <OfflineBanner
        isOnline={isOnline}
        error={state.error}
        warning={snapshot?.warnings?.[0] || null}
        isLoading={state.status === 'loading' && !snapshot}
        isSyncing={isSyncing}
        onRetry={handleRefresh}
      />

      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-2 duration-200 pointer-events-none px-4 max-w-sm w-full">
          <div
            className={`flex items-center justify-between gap-2.5 px-4 py-2.5 rounded-2xl border shadow-2xl text-xs font-semibold backdrop-blur-md ${
              toast.type === 'error'
                ? 'bg-rose-950/95 border-rose-500/80 text-rose-200 shadow-rose-950/60 ring-2 ring-rose-500/30'
                : toast.type === 'loading'
                ? 'bg-slate-900/95 border-slate-700 text-white'
                : 'bg-emerald-950/95 border-emerald-500/80 text-emerald-200 shadow-emerald-950/60'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {toast.type === 'loading' ? (
                <RefreshCw className="w-4 h-4 animate-spin shrink-0" style={{ color: 'var(--accent-color)' }} />
              ) : toast.type === 'error' ? (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              ) : (
                <Check className="w-4 h-4 text-emerald-400 stroke-[3] shrink-0" />
              )}
              <span className="truncate">{toast.message}</span>
            </div>
            {toast.type === 'error' && (
              <span className="text-[10px] bg-rose-900/80 text-rose-300 px-1.5 py-0.5 rounded uppercase font-mono tracking-wider shrink-0">
                Alert
              </span>
            )}
          </div>
        </div>
      )}

      <main
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        className="flex-1 w-full max-w-md mx-auto relative pt-1 touch-pan-y"
      >
        {activeTab === 'log' && (
          <LogScreen
            onLogExpense={handleLogExpense}
            targetMonth={config.targetMonth}
            soundEnabled={config.soundEnabled}
            hapticEnabled={config.hapticEnabled}
            dailyBudget={config.dailyBudget}
            transactions={snapshot?.transactions || []}
            isOnline={isOnline}
          />
        )}

        {activeTab === 'stats' && (
          <StatsScreen
            snapshot={snapshot}
            status={state.status}
            error={state.error}
            activeMonth={month}
            targetMonth={config.targetMonth}
            sheetUrl={config.sheetUrl}
            allMonths={allMonths}
            allMonthsLoading={allMonthsLoading}
            onRequestAllMonths={handleRequestAllMonths}
            onRefreshWebhook={handleRefresh}
            onDeleteTransaction={executeDeleteTransaction}
            deletingId={deletingId}
            hapticEnabled={config.hapticEnabled}
            onSelectMonth={handleSelectMonth}
            layout={config.statsLayout}
            onLayoutChange={(statsLayout: StatsCardLayoutItem[]) => handleUpdateConfig({ statsLayout })}
          />
        )}

        {activeTab === 'config' && (
          <ConfigScreen
            config={config}
            onUpdateConfig={handleUpdateConfig}
            lastSynced={snapshot?.fetchedAt || null}
            snapshotError={state.error}
            monthCount={allMonths?.months.length ?? null}
          />
        )}
      </main>

      <BottomNav activeTab={activeTab} onChangeTab={setActiveTab} hapticEnabled={config.hapticEnabled} />
    </div>
  );
}
