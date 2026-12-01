import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Check, AlertCircle } from 'lucide-react';
import { AllMonthsData, AppConfig, ExpenseEntry, MonthSnapshot, PendingEntry, StatsCardLayoutItem } from './types';
import {
  activeMonthKey,
  addToOutbox,
  loadConfig,
  loadOutbox,
  removeFromOutbox,
  saveConfig,
} from './utils/storage';
import { currentMonthKey } from './utils/dates';
import {
  deleteEntry,
  describeError,
  fetchAllMonths,
  fetchSnapshot,
  reconcileMonth,
  sendEntries,
  setBudget,
  uploadReceipt,
} from './utils/api';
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
  const [outbox, setOutbox] = useState<PendingEntry[]>(loadOutbox);

  const requestIdRef = useRef(0);
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outboxRef = useRef<PendingEntry[]>(outbox);
  const flushingRef = useRef(false);

  outboxRef.current = outbox;

  const month = useMemo(() => activeMonthKey(config.targetMonth), [config.targetMonth]);

  const showToast = useCallback((message: string, type: ToastState['type'], duration = 2600) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, type });
    if (type !== 'loading') {
      toastTimerRef.current = setTimeout(() => setToast(null), duration);
    }
  }, []);

  useEffect(() => {
    applyThemeAccent(config.themeAccent, config.customAccent);
  }, [config.themeAccent, config.customAccent]);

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
        let snapshot: MonthSnapshot | null = null;
        let adopted = 0;
        if (options.refreshing) {
          // A refresh is also the two-way moment: anything typed into the tab
          // is adopted before the month is shown, and the response carries the
          // fresh snapshot so there is no second read.
          try {
            const merged = await reconcileMonth(config.webhookUrl, targetMonth);
            snapshot = merged.snapshot;
            adopted = merged.adopted.length;
          } catch (err) {
            // Older deployments do not know "reconcile" yet; a plain read still works.
            snapshot = null;
          }
        }
        if (!snapshot) snapshot = await fetchSnapshot(config.webhookUrl, targetMonth);
        if (requestId !== requestIdRef.current) return;
        setState({ status: 'ready', snapshot, error: null });
        if (adopted > 0) {
          showToast(`Adopted ${adopted} entr${adopted === 1 ? 'y' : 'ies'} typed in the sheet`, 'success');
        } else if (options.announce) {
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

  const handleSetMonthlyBudget = useCallback(
    async (split: Record<string, number>): Promise<{ ok: boolean; message?: string }> => {
      if (!config.webhookUrl.trim()) return { ok: false, message: 'Add your Apps Script URL first.' };
      if (!isOnline) return { ok: false, message: 'Setting a budget needs a connection.' };
      try {
        const total = Object.values(split).reduce((sum, value) => sum + (Number(value) || 0), 0);
        const result = await setBudget(config.webhookUrl, month, split);
        setState({ status: 'ready', snapshot: result.snapshot, error: null });
        setAllMonths(null);
        showToast(`Budget for ${result.snapshot.label} set to ₦${total.toLocaleString()}`, 'success');
        return { ok: true };
      } catch (err) {
        const message = describeError(err);
        showToast(message, 'error', 5000);
        return { ok: false, message };
      }
    },
    [config.webhookUrl, isOnline, month, showToast]
  );

  const handleReconcile = useCallback(async () => {
    if (!config.webhookUrl.trim()) {
      showToast('Add your Apps Script URL in Settings first.', 'error');
      return;
    }
    if (!isOnline) {
      showToast('Reconciling needs a connection.', 'error');
      return;
    }
    try {
      const result = await reconcileMonth(config.webhookUrl, month);
      setState({ status: 'ready', snapshot: result.snapshot, error: null });
      setAllMonths(null);
      if (result.adopted.length) {
        const total = result.adopted.reduce((sum, item) => sum + item.amount, 0);
        showToast(
          `Adopted ${result.adopted.length} entr${result.adopted.length === 1 ? 'y' : 'ies'} (₦${total.toLocaleString()})`,
          'success'
        );
      } else if (result.lower.length) {
        showToast(
          `${result.lower.length} cell${result.lower.length === 1 ? '' : 's'} lower than the ledger — check the tab`,
          'error',
          6000
        );
      } else {
        showToast('Already in sync', 'success');
      }
    } catch (err) {
      showToast(describeError(err), 'error', 5000);
    }
  }, [config.webhookUrl, isOnline, month, showToast]);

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

  const flushOutbox = useCallback(
    async (announce = false) => {
      if (flushingRef.current) return;
      const pending = outboxRef.current;
      if (!pending.length || !isOnline || !config.webhookUrl.trim()) return;

      flushingRef.current = true;
      const sentIds: string[] = [];
      let lastLabel = '';

      try {
        const groups = new Map<string, PendingEntry[]>();
        pending.forEach((entry) => {
          if (!groups.has(entry.month)) groups.set(entry.month, []);
          groups.get(entry.month)!.push(entry);
        });

        for (const [key, group] of groups) {
          const result = await sendEntries(config.webhookUrl, key, group);
          lastLabel = result.snapshot.label;
          group.forEach((entry) => {
            if (entry.id) sentIds.push(entry.id);
          });
          if (key === month) {
            setState({ status: 'ready', snapshot: result.snapshot, error: null });
          }
        }

        setAllMonths(null);
        if (announce && sentIds.length) {
          showToast(
            `Saved ${sentIds.length} entr${sentIds.length === 1 ? 'y' : 'ies'} to ${lastLabel}`,
            'success'
          );
        }
      } catch (err) {
        showToast(describeError(err), 'error', 5000);
      } finally {
        if (sentIds.length) {
          const rest = removeFromOutbox(sentIds);
          outboxRef.current = rest;
          setOutbox(rest);
        }
        flushingRef.current = false;
      }
    },
    [config.webhookUrl, isOnline, month, showToast]
  );

  const handleLogExpense = useCallback(
    async (entries: Parameters<typeof sendEntries>[2]): Promise<{ ok: boolean; message?: string; queued?: boolean }> => {
      if (!config.webhookUrl.trim()) {
        return { ok: false, message: 'Add your Apps Script URL in Settings first.' };
      }

      // A photo is the only part that needs the network before saving.
      const photoIndex = entries.findIndex((entry) => Boolean(entry.receiptBase64));
      let receiptUrl = '';
      if (photoIndex >= 0) {
        if (!isOnline) {
          return { ok: false, message: 'A receipt photo needs a connection. Remove the photo to log offline.' };
        }
        try {
          const upload = await uploadReceipt(
            config.webhookUrl,
            entries[photoIndex].receiptBase64 || '',
            config.receiptFolder
          );
          receiptUrl = upload.url;
        } catch (err) {
          triggerErrorHaptic(config.hapticEnabled);
          return { ok: false, message: describeError(err) };
        }
      }

      const payload = entries.map((entry, index) => {
        const { receiptBase64, ...rest } = entry;
        return { ...rest, receiptUrl: index === photoIndex ? receiptUrl : entry.receiptUrl || '' };
      });

      const entryMonth = payload[0]?.month || month;
      const total = payload.reduce((sum, entry) => sum + entry.amount, 0);

      // Queue first, return immediately. The form is usable again and the
      // flusher owns the sheet call, so a slow sheet never blocks the next log.
      const next = addToOutbox(payload);
      outboxRef.current = next;
      setOutbox(next);

      // If the purchase belongs to another month, follow it there.
      if (entryMonth !== month) {
        setConfig((prev) => ({ ...prev, targetMonth: entryMonth }));
      }

      if (!isOnline) {
        showToast(`Saved offline — ₦${total.toLocaleString()} will send when you reconnect`, 'success', 4000);
        return { ok: true, queued: true };
      }

      showToast(`Saving ₦${total.toLocaleString()} to the sheet…`, 'success', 1500);
      void flushOutbox(true);
      return { ok: true, queued: true };
    },
    [config.webhookUrl, config.receiptFolder, config.hapticEnabled, isOnline, month, showToast, flushOutbox]
  );

  // Retry anything still waiting: when the connection returns, and every 15s
  // while online so a one-off blip never leaves an entry stranded.
  useEffect(() => {
    if (!isOnline || !config.webhookUrl.trim()) return;
    if (outboxRef.current.length) flushOutbox(false);
    const timer = setInterval(() => {
      if (outboxRef.current.length) flushOutbox(false);
    }, 15000);
    return () => clearInterval(timer);
  }, [isOnline, config.webhookUrl, flushOutbox]);

  const handleDiscardPending = (id?: string) => {
    if (!id) return;
    setOutbox(removeFromOutbox([id]));
  };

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
        pendingCount={outbox.length}
        onSyncNow={flushOutbox}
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
            hapticEnabled={config.hapticEnabled}
            dailyBudget={config.dailyBudget}
            transactions={snapshot?.transactions || []}
          />
        )}

        {activeTab === 'stats' && (
          <StatsScreen
            snapshot={snapshot}
            status={state.status}
            error={state.error}
            activeMonth={month}
            targetMonth={config.targetMonth}
            allMonths={allMonths}
            allMonthsLoading={allMonthsLoading}
            onRequestAllMonths={handleRequestAllMonths}
            onRefreshWebhook={handleRefresh}
            onDeleteTransaction={executeDeleteTransaction}
            deletingId={deletingId}
            hapticEnabled={config.hapticEnabled}
            onSelectMonth={handleSelectMonth}
            onReconcile={handleReconcile}
            onRetryPending={() => flushOutbox(true)}
            pendingEntries={outbox.filter((entry) => entry.month === month)}
            onDiscardPending={handleDiscardPending}
          />
        )}

        {activeTab === 'config' && (
          <ConfigScreen
            config={config}
            onUpdateConfig={handleUpdateConfig}
            lastSynced={snapshot?.fetchedAt || null}
            snapshotError={state.error}
            monthCount={allMonths?.months.length ?? null}
            activeMonth={month}
            monthBudget={snapshot?.budget ?? null}
            onSetMonthlyBudget={handleSetMonthlyBudget}
          />
        )}
      </main>

      <BottomNav activeTab={activeTab} onChangeTab={setActiveTab} hapticEnabled={config.hapticEnabled} />
    </div>
  );
}
