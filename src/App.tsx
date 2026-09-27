import React, { useState, useEffect, useCallback } from 'react';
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
} from './utils/storage';
import { sendEntryToWebhook, sendDeleteToWebhook, flushSyncQueue, fetchLiveSheetData } from './utils/sync';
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

  // On initial mount, if config.webhookUrl exists, call fetchLiveSheetData and update transactions and sheetTotals
  useEffect(() => {
    if (config.webhookUrl.trim() && (typeof navigator !== 'undefined' ? navigator.onLine : true)) {
      fetchLiveSheetData(config.webhookUrl, config.targetMonth)
        .then((res) => {
          if (res.status === 'success') {
            if (res.transactions) {
              setTransactions(res.transactions);
              saveTransactions(res.transactions);
            }
            const totals: SheetTotals = {
              month: res.month || config.targetMonth,
              totalSpent: res.totalSpent,
              breakdown: res.breakdown,
              lastSynced: Date.now(),
            };
            setSheetTotals(totals);
            saveSheetTotals(totals);
          }
        })
        .catch((err) => {
          console.warn('Initial mount sheet fetch notice:', err);
        });
    }
  }, []); // Run once on initial mount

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

  // Log single or batch expenses
  const handleLogExpense = async (
    entriesData: Omit<ExpenseEntry, 'id' | 'timestamp' | 'synced'>[]
  ): Promise<void> => {
    const newEntries: ExpenseEntry[] = [];
    const newQueueItems: SyncQueueItem[] = [];

    const baseNow = Date.now();

    for (let i = 0; i < entriesData.length; i++) {
      const data = entriesData[i];
      // Rule 1: Generate immutable unique ID: id: String(Date.now())
      const entryId = i === 0 ? String(baseNow) : String(baseNow + i);
      const newEntry: ExpenseEntry = {
        ...data,
        id: entryId,
        note: formatExpenseNote(data.note, data.amount),
        timestamp: baseNow + i,
        synced: false,
      };

      // Try sending to webhook immediately if online and configured
      if (isOnline && config.webhookUrl.trim()) {
        try {
          const res = await sendEntryToWebhook(newEntry, config.webhookUrl);
          if (res.success) {
            newEntry.synced = true;
          } else {
            newEntry.synced = false;
            newEntry.syncError = res.message;
            newQueueItems.push({
              id: `q_${entryId}`,
              entry: newEntry,
              retryCount: 1,
              lastAttempt: Date.now(),
              error: res.message,
            });
          }
        } catch (err) {
          newEntry.synced = false;
          newQueueItems.push({
            id: `q_${entryId}`,
            entry: newEntry,
            retryCount: 1,
            lastAttempt: Date.now(),
            error: err instanceof Error ? err.message : 'Send failed',
          });
        }
      } else {
        // Offline or no webhook configured
        newEntry.synced = !config.webhookUrl.trim();
        if (config.webhookUrl.trim() && !isOnline) {
          newQueueItems.push({
            id: `q_${entryId}`,
            entry: newEntry,
            retryCount: 0,
            error: 'Logged while offline',
          });
        }
      }

      newEntries.push(newEntry);
    }

    setTransactions((prev) => [...newEntries, ...prev]);

    // Optimistically update sheetTotals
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

    if (newQueueItems.length > 0) {
      setSyncQueue((prev) => [...prev, ...newQueueItems]);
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

    try {
      const res = await fetchLiveSheetData(config.webhookUrl, config.targetMonth);
      if (res.status === 'success') {
        setTransactions(res.transactions);
        saveTransactions(res.transactions);
        const totals: SheetTotals = {
          month: res.month || config.targetMonth,
          totalSpent: res.totalSpent,
          breakdown: res.breakdown,
          lastSynced: Date.now(),
        };
        setSheetTotals(totals);
        saveSheetTotals(totals);
        setSyncQueue(loadSyncQueue());
        triggerLightHaptic(config.hapticEnabled);
        setToast({
          message: 'Synced with Google Sheets',
          type: 'success',
        });
        setTimeout(() => setToast(null), 2500);
      } else {
        throw new Error(res.message || 'Unable to sync with sheet');
      }
    } catch (err) {
      triggerErrorHaptic(config.hapticEnabled);
      const errMsg = err instanceof Error ? err.message : 'Sync failed';
      setToast({
        message: `Sync failed: ${errMsg}`,
        type: 'error',
      });
      setTimeout(() => setToast(null), 3000);
    }
  };

  const handleUpdateConfig = (updated: Partial<AppConfig>) => {
    setConfig((prev) => ({ ...prev, ...updated }));
  };

  const handleClearQueue = () => {
    setSyncQueue([]);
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

      {/* Main Tab View Container */}
      <main className="flex-1 w-full max-w-md mx-auto relative pt-1">
        {activeTab === 'log' && (
          <LogScreen
            onLogExpense={handleLogExpense}
            targetMonth={config.targetMonth}
            soundEnabled={config.soundEnabled}
            hapticEnabled={config.hapticEnabled}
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
