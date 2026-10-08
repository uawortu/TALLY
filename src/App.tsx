import React, { useState, useEffect, useCallback, useRef } from 'react';
import { RefreshCw, Check, AlertCircle } from 'lucide-react';
import { AppConfig, ExpenseEntry, SyncQueueItem, SheetTotals } from './types';
import {
  loadConfig,
  saveConfig,
  loadTransactions,
  saveTransactions,
  loadSyncQueue,
  saveSyncQueue,
  loadSheetTotals,
  saveSheetTotals,
  getCurrentMonthName,
  normalizeMonthName,
} from './utils/storage';
import {
  sendEntryToWebhook,
  sendDeleteToWebhook,
  flushSyncQueue,
  fetchLiveSheetData,
  fetchMultiMonthSheetData,
} from './utils/sync';
import { applyThemeAccent } from './utils/theme';
import { triggerLightHaptic, triggerErrorHaptic, triggerDoublePulseHaptic } from './utils/haptics';
import { formatExpenseNote } from './utils/formatNote';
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

export default function App() {
  const [activeTab, setActiveTab] = useState<TabType>('log');
  const [config, setConfig] = useState<AppConfig>(loadConfig);
  const [transactions, setTransactions] = useState<ExpenseEntry[]>(loadTransactions);
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>(loadSyncQueue);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [sheetTotals, setSheetTotals] = useState<SheetTotals | null>(loadSheetTotals);

  // Swipe gesture detection ref
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  // Apply theme accent on initial load and when setting changes
  useEffect(() => {
    applyThemeAccent(config.themeAccent);
  }, [config.themeAccent]);

  // Sync state to localStorage whenever changed
  useEffect(() => {
    saveConfig(config);
  }, [config]);

  useEffect(() => {
    saveTransactions(transactions);
  }, [transactions]);

  useEffect(() => {
    saveSyncQueue(syncQueue);
  }, [syncQueue]);

  // Fetch month data (and multi-month ledger) from Google Sheets
  const fetchMonthData = useCallback(
    async (targetMonthToFetch: string, showToastNotice = false) => {
      if (!config.webhookUrl.trim() || !navigator.onLine) return;

      const cleanMonth =
        !targetMonthToFetch || targetMonthToFetch === 'AUTO'
          ? getCurrentMonthName()
          : normalizeMonthName(targetMonthToFetch);

      if (showToastNotice) {
        setToast({
          message: `Syncing ${cleanMonth} from Google Sheets...`,
          type: 'loading',
        });
      }

      try {
        const res = await fetchMultiMonthSheetData(config.webhookUrl, cleanMonth);
        if (res.status === 'success') {
          const resMonth = normalizeMonthName(res.month || cleanMonth);

          // 1. Update sheetTotals for this target month
          const totals: SheetTotals = {
            month: resMonth,
            totalSpent: res.totalSpent,
            breakdown: res.breakdown,
            lastSynced: Date.now(),
            budget: res.budget,
          };
          setSheetTotals(totals);
          saveSheetTotals(totals);

          // 2. Authoritative sync of transactions
          setTransactions((prev) => {
            const pendingQueueIds = new Set(loadSyncQueue().map((q) => q.entry.id));
            // Keep unsynced/offline items
            const pendingLocal = prev.filter(
              (t) => t.synced === false || pendingQueueIds.has(t.id)
            );
            // Keep other months' transactions if we didn't fetch all months
            const otherMonths = cleanMonth === 'ALL'
              ? []
              : prev.filter((t) => {
                  const m = normalizeMonthName(t.month);
                  return m && m !== resMonth;
                });

            const txMap = new Map<string, ExpenseEntry>();
            // Add sheet transactions
            (res.transactions || []).forEach((tx) => txMap.set(tx.id, tx));
            // Add other months
            otherMonths.forEach((tx) => {
              if (!txMap.has(tx.id)) txMap.set(tx.id, tx);
            });
            // Add pending local (takes priority until synced)
            pendingLocal.forEach((tx) => {
              txMap.set(tx.id, tx);
            });

            const merged = Array.from(txMap.values());
            saveTransactions(merged);
            return merged;
          });

          if (showToastNotice) {
            triggerLightHaptic(config.hapticEnabled);
            setToast({
              message: `Synced with Google Sheets (${cleanMonth})`,
              type: 'success',
            });
            setTimeout(() => setToast(null), 2000);
          }
        }
      } catch (err) {
        console.warn('Sheet sync notice:', err);
        if (showToastNotice) {
          triggerErrorHaptic(config.hapticEnabled);
          const errMsg = err instanceof Error ? err.message : 'Sync failed';
          setToast({
            message: `Sync failed: ${errMsg}`,
            type: 'error',
          });
          setTimeout(() => setToast(null), 3000);
        }
      }
    },
    [config.webhookUrl, config.hapticEnabled]
  );

  // Initial mount: load active month data
  useEffect(() => {
    if (config.webhookUrl.trim() && (typeof navigator !== 'undefined' ? navigator.onLine : true)) {
      fetchMonthData(config.targetMonth, false);
    }
  }, []); // Run once on initial mount

  // Watch for targetMonth or webhookUrl changes and auto-fetch
  const prevTargetMonthRef = useRef(config.targetMonth);
  useEffect(() => {
    if (prevTargetMonthRef.current !== config.targetMonth) {
      prevTargetMonthRef.current = config.targetMonth;
      // Load cached totals if available immediately
      const cached = loadSheetTotals(config.targetMonth);
      if (cached) {
        setSheetTotals(cached);
      }
      fetchMonthData(config.targetMonth, true);
    }
  }, [config.targetMonth, fetchMonthData]);

  // Flush sync queue automatically when online
  const handleFlushQueue = useCallback(async () => {
    if (isSyncing || syncQueue.length === 0 || !navigator.onLine) return;

    setIsSyncing(true);
    try {
      await flushSyncQueue(() => {
        setSyncQueue(loadSyncQueue());
      });
      setSyncQueue(loadSyncQueue());
      setTransactions(loadTransactions());
    } catch (err) {
      console.error('Queue flush failed', err);
    } finally {
      setIsSyncing(false);
    }
  }, [isSyncing, syncQueue.length]);

  // Listen for online / offline events
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      // Auto flush pending items to Webhook via POST when reconnected
      handleFlushQueue();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [handleFlushQueue]);

  // Log single or batch expenses (ZERO-DELAY OPTIMISTIC)
  const handleLogExpense = (
    entriesData: Omit<ExpenseEntry, 'id' | 'timestamp' | 'synced'>[]
  ): void => {
    const baseNow = Date.now();
    const newEntries: ExpenseEntry[] = entriesData.map((data, i) => {
      const entryId = i === 0 ? String(baseNow) : String(baseNow + i);
      return {
        ...data,
        id: entryId,
        note: formatExpenseNote(data.note, data.amount),
        timestamp: baseNow + i,
        synced: false,
      };
    });

    // 1. Immediately update local transactions in state and localStorage
    setTransactions((prev) => {
      const updated = [...newEntries, ...prev];
      saveTransactions(updated);
      return updated;
    });

    // 2. Immediately update sheetTotals optimistically in state and localStorage
    setSheetTotals((prev) => {
      if (!prev) return null;
      const addedTotal = newEntries.reduce((sum, e) => sum + e.amount, 0);
      const updatedBreakdown = { ...prev.breakdown };
      newEntries.forEach((e) => {
        const catKey = e.category;
        updatedBreakdown[catKey] = (updatedBreakdown[catKey] || 0) + e.amount;
      });
      const updated: SheetTotals = {
        ...prev,
        totalSpent: prev.totalSpent + addedTotal,
        breakdown: updatedBreakdown,
      };
      saveSheetTotals(updated);
      return updated;
    });

    // 3. Silently deliver to webhook in background without blocking UI
    if (config.webhookUrl.trim() && isOnline) {
      newEntries.forEach(async (entry) => {
        try {
          const res = await sendEntryToWebhook(entry, config.webhookUrl);
          if (res.success) {
            setTransactions((prev) => {
              const updated = prev.map((t) =>
                t.id === entry.id ? { ...t, synced: true, syncError: undefined } : t
              );
              saveTransactions(updated);
              return updated;
            });
          } else {
            setTransactions((prev) => {
              const updated = prev.map((t) =>
                t.id === entry.id ? { ...t, synced: false, syncError: res.message } : t
              );
              saveTransactions(updated);
              return updated;
            });
            setSyncQueue((prev) => {
              const qItem: SyncQueueItem = {
                id: `q_${entry.id}`,
                entry: { ...entry, synced: false, syncError: res.message },
                retryCount: 1,
                lastAttempt: Date.now(),
                error: res.message,
              };
              const updated = [...prev, qItem];
              saveSyncQueue(updated);
              return updated;
            });
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Send failed';
          setTransactions((prev) => {
            const updated = prev.map((t) =>
              t.id === entry.id ? { ...t, synced: false, syncError: errMsg } : t
            );
            saveTransactions(updated);
            return updated;
          });
          setSyncQueue((prev) => {
            const qItem: SyncQueueItem = {
              id: `q_${entry.id}`,
              entry: { ...entry, synced: false, syncError: errMsg },
              retryCount: 1,
              lastAttempt: Date.now(),
              error: errMsg,
            };
            const updated = [...prev, qItem];
            saveSyncQueue(updated);
            return updated;
          });
        }
      });
    } else if (config.webhookUrl.trim() && !isOnline) {
      // Offline queue
      const offlineQueueItems: SyncQueueItem[] = newEntries.map((e) => ({
        id: `q_${e.id}`,
        entry: e,
        retryCount: 0,
        error: 'Logged while offline',
      }));
      setSyncQueue((prev) => {
        const updated = [...prev, ...offlineQueueItems];
        saveSyncQueue(updated);
        return updated;
      });
    }
  };

  const executeDeleteTransaction = async (entry: ExpenseEntry) => {
    if (deletingId) return;
    setDeletingId(entry.id);

    // Show brief toast: "Removing from sheet..."
    setToast({
      message: 'Removing from sheet...',
      type: 'loading',
    });

    try {
      // Send POST request with action: "delete"
      const res = await sendDeleteToWebhook(entry, config.webhookUrl, config.targetMonth);

      if (res.success) {
        // Remove the transaction from the list and update local totals
        setTransactions((prev) => prev.filter((t) => t.id !== entry.id));
        setSyncQueue((prev) => prev.filter((q) => q.entry.id !== entry.id));

        // Optimistically update sheetTotals
        setSheetTotals((prev) => {
          if (!prev) return null;
          const catKey = entry.category;
          const updatedBreakdown = {
            ...prev.breakdown,
            [catKey]: Math.max(0, (prev.breakdown[catKey] || 0) - entry.amount),
          };
          const updated: SheetTotals = {
            ...prev,
            totalSpent: Math.max(0, prev.totalSpent - entry.amount),
            breakdown: updatedBreakdown,
          };
          saveSheetTotals(updated);
          return updated;
        });

        // Trigger double haptic pulse (navigator.vibrate([30, 40, 30]))
        triggerDoublePulseHaptic(config.hapticEnabled);

        setToast({
          message: 'Removed from sheet',
          type: 'success',
        });

        setTimeout(() => {
          setToast(null);
        }, 1500);
      } else {
        // If sheet responds with error: alert the user "Delete failed: " + error.message, keeping the item intact
        triggerErrorHaptic(config.hapticEnabled);
        setToast({
          message: `Delete failed: ${res.message || 'Sheet was not modified'}`,
          type: 'error',
        });
        setTimeout(() => {
          setToast(null);
        }, 4000);
      }
    } catch (err: unknown) {
      triggerErrorHaptic(config.hapticEnabled);
      const errMsg = err instanceof Error ? err.message : 'Network error';
      setToast({
        message: `Delete failed: ${errMsg}`,
        type: 'error',
      });
      setTimeout(() => {
        setToast(null);
      }, 4000);
    } finally {
      setDeletingId(null);
    }
  };

  const handleRefreshWebhook = async () => {
    if (syncQueue.length > 0) {
      await handleFlushQueue();
    }

    if (!config.webhookUrl.trim()) {
      setTransactions(loadTransactions());
      setSyncQueue(loadSyncQueue());
      setToast({
        message: 'No Webhook URL configured in Settings',
        type: 'error',
      });
      setTimeout(() => setToast(null), 2500);
      return;
    }

    if (!isOnline) {
      setTransactions(loadTransactions());
      setSyncQueue(loadSyncQueue());
      setToast({
        message: 'Offline — showing local records',
        type: 'error',
      });
      setTimeout(() => setToast(null), 2500);
      return;
    }

    await fetchMonthData(config.targetMonth, true);
  };

  const handleSelectTargetMonth = (newMonth: string) => {
    prevTargetMonthRef.current = newMonth;
    setConfig((prev) => ({ ...prev, targetMonth: newMonth }));
    const cached = loadSheetTotals(newMonth);
    setSheetTotals(cached || null);
    fetchMonthData(newMonth, true);
  };

  const handleUpdateConfig = (updated: Partial<AppConfig>) => {
    if (updated.targetMonth && updated.targetMonth !== config.targetMonth) {
      prevTargetMonthRef.current = updated.targetMonth;
      const cached = loadSheetTotals(updated.targetMonth);
      setSheetTotals(cached || null);
      fetchMonthData(updated.targetMonth, true);
    }
    setConfig((prev) => ({ ...prev, ...updated }));
  };

  const handleClearQueue = () => {
    setSyncQueue([]);
  };

  // Touch swipe gesture handlers:
  // Swiping left moves: Log -> Stats -> Config.
  // Swiping right moves: Config -> Stats -> Log.
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        time: Date.now(),
      };
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - touchStartRef.current.x;
    const deltaY = touch.clientY - touchStartRef.current.y;
    const elapsed = Date.now() - touchStartRef.current.time;
    touchStartRef.current = null;

    // Minimum swipe threshold 45px, horizontal dominance ratio > 1.3, duration < 650ms
    if (elapsed > 650 || Math.abs(deltaX) < 45 || Math.abs(deltaX) < Math.abs(deltaY) * 1.3) {
      return;
    }

    // Ignore gestures that began on inputs, textareas, selects, or interactive sliders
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

    if (deltaX < 0) {
      // Swipe left: Log -> Stats -> Config
      if (currentIndex < tabOrder.length - 1) {
        triggerLightHaptic(config.hapticEnabled);
        setActiveTab(tabOrder[currentIndex + 1]);
      }
    } else if (deltaX > 0) {
      // Swipe right: Config -> Stats -> Log
      if (currentIndex > 0) {
        triggerLightHaptic(config.hapticEnabled);
        setActiveTab(tabOrder[currentIndex - 1]);
      }
    }
  };

  return (
    <div className="min-h-screen bg-[#0b0f19] text-slate-100 flex flex-col font-sans selection:bg-emerald-500/30">
      {/* Top Header */}
      <TopHeader sheetUrl={config.sheetUrl} isOnline={isOnline} />

      {/* Offline / Pending Banner */}
      <OfflineBanner
        pendingCount={syncQueue.length}
        onSyncNow={handleFlushQueue}
        isSyncing={isSyncing}
      />

      {/* Floating Toast / Alert Notification */}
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

      {/* Main Tab View Container with Touch Swiping */}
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
            transactions={transactions}
          />
        )}

        {activeTab === 'stats' && (
          <StatsScreen
            transactions={transactions}
            targetMonth={config.targetMonth}
            sheetUrl={config.sheetUrl}
            onRefreshWebhook={handleRefreshWebhook}
            onDeleteTransaction={executeDeleteTransaction}
            deletingId={deletingId}
            hapticEnabled={config.hapticEnabled}
            sheetTotals={sheetTotals}
            onSelectMonth={handleSelectTargetMonth}
          />
        )}

        {activeTab === 'config' && (
          <ConfigScreen
            config={config}
            onUpdateConfig={handleUpdateConfig}
            syncQueue={syncQueue}
            onManualFlushQueue={handleFlushQueue}
            onClearQueue={handleClearQueue}
            isSyncing={isSyncing}
          />
        )}
      </main>

      {/* Bottom Sticky Mobile Navigation: [⚡ Log], [📊 Stats], [⚙ Config] */}
      <BottomNav
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        pendingCount={syncQueue.length}
        hapticEnabled={config.hapticEnabled}
      />
    </div>
  );
}
