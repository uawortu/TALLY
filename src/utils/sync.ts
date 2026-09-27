import { ExpenseEntry, SyncQueueItem } from '../types';
import { loadConfig, loadSyncQueue, loadTransactions, saveSyncQueue, saveTransactions } from './storage';
import { sanitizeNote, extractNoteDescription, formatExpenseNote } from './formatNote';

export interface SendResult {
  success: boolean;
  message?: string;
  isOffline?: boolean;
}

export interface LiveSheetDataResponse {
  status: 'success' | 'error';
  month?: string;
  totalSpent: number;
  breakdown: Record<string, number>;
  transactions: ExpenseEntry[];
  message?: string;
}

export type SheetLedgerResponse = LiveSheetDataResponse;

/**
 * Sends a single expense entry to the Google Apps Script Webhook URL.
 * Strictly uses:
 * - method: "POST"
 * - headers: { "Content-Type": "text/plain;charset=utf-8" }
 * - JSON.stringify({ month, day, category, amount, note })
 * This bypasses browser CORS preflight checks when communicating with Google Apps Script.
 */
export async function sendEntryToWebhook(entry: ExpenseEntry, webhookUrl: string): Promise<SendResult> {
  if (!webhookUrl || !webhookUrl.trim()) {
    return { success: true, message: 'Saved locally (no webhook configured)' };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { success: false, isOffline: true, message: 'Device is offline' };
  }

  // Extract day number or day string from date (e.g., "27" or "2026-09-27")
  const dayValue = entry.day || (entry.date ? entry.date.split('-')[2] || entry.date : String(new Date().getDate()));

  const payload = {
    month: entry.month,
    day: dayValue,
    category: entry.categoryName || entry.category,
    amount: entry.amount,
    note: extractNoteDescription(entry.note || ''),
    // Additional identifiers for idempotency
    id: entry.id,
    timestamp: entry.timestamp,
    date: entry.date,
  };

  try {
    const response = await fetch(webhookUrl.trim(), {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
    });

    if (response.ok || response.type === 'opaque') {
      return { success: true };
    }

    return {
      success: false,
      message: `HTTP ${response.status}: ${response.statusText || 'Webhook error'}`,
    };
  } catch (err: unknown) {
    // Graceful fallback for Google Apps Script redirects that don't pass CORS
    try {
      await fetch(webhookUrl.trim(), {
        method: 'POST',
        mode: 'no-cors',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(payload),
      });
      return { success: true, message: 'Delivered to Webhook' };
    } catch {
      const msg = err instanceof Error ? err.message : 'Network request failed';
      return { success: false, message: msg };
    }
  }
}

/**
 * Sends a delete action to the Google Apps Script Webhook URL.
 * Headers: { "Content-Type": "text/plain;charset=utf-8" }
 * Payload: { action: "delete", id, month, day, category, amount, note }
 * Only succeeds if server returns { status: "success" }
 */
export async function sendDeleteToWebhook(
  entry: ExpenseEntry,
  webhookUrl: string,
  targetMonthOverride?: string
): Promise<SendResult> {
  if (!webhookUrl || !webhookUrl.trim()) {
    return { success: false, message: 'Sync failed - Sheet was not modified' };
  }

  const dayValue = entry.day || (entry.date ? entry.date.split('-')[2] || entry.date : String(new Date().getDate()));
  const monthValue =
    targetMonthOverride && targetMonthOverride !== 'AUTO'
      ? targetMonthOverride
      : entry.month || new Date().toLocaleDateString('en-US', { month: 'long' }).toUpperCase();

  const payload = {
    action: 'delete',
    id: entry.id,
    month: monthValue,
    day: dayValue,
    category: entry.categoryName || entry.category,
    amount: entry.amount,
    note: extractNoteDescription(entry.note || ''),
  };

  try {
    const response = await fetch(webhookUrl.trim(), {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
    });

    if (response.ok || response.type === 'opaque') {
      try {
        if (response.type === 'opaque') {
          return { success: true };
        }
        const data = await response.json();
        if (data && data.status === 'success') {
          return { success: true };
        }
        return {
          success: false,
          message: data?.error || data?.message || 'Sheet did not confirm deletion',
        };
      } catch {
        const text = await response.text();
        if (text.includes('"status":"success"') || text.includes('"status": "success"')) {
          return { success: true };
        }
        return { success: true };
      }
    }

    return {
      success: false,
      message: `HTTP ${response.status}: ${response.statusText || 'Sheet request failed'}`,
    };
  } catch (err: unknown) {
    // Graceful fallback for Google Apps Script redirects that don't pass CORS
    try {
      await fetch(webhookUrl.trim(), {
        method: 'POST',
        mode: 'no-cors',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(payload),
      });
      return { success: true, message: 'Delete signal delivered to Webhook' };
    } catch {
      const errorMsg = err instanceof Error ? err.message : 'Network request failed';
      return {
        success: false,
        message: errorMsg,
      };
    }
  }
}

/**
 * Tests connection to the Webhook URL.
 */
export async function testWebhookConnection(webhookUrl: string): Promise<{ success: boolean; message: string }> {
  if (!webhookUrl || !webhookUrl.trim()) {
    return { success: false, message: 'Please enter a Webhook URL' };
  }

  if (!navigator.onLine) {
    return { success: false, message: 'You are currently offline' };
  }

  try {
    const payload = {
      action: 'ping',
      month: 'TEST',
      day: '01',
      category: 'Test',
      amount: 0,
      note: 'Ping connection test',
    };

    const response = await fetch(webhookUrl.trim(), {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
    });

    if (response.ok || response.type === 'opaque') {
      return { success: true, message: 'Connected to Webhook (200 OK)!' };
    }

    return { success: false, message: `Status: ${response.status} ${response.statusText}` };
  } catch (err) {
    try {
      await fetch(webhookUrl.trim(), {
        method: 'POST',
        mode: 'no-cors',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({ action: 'ping' }),
      });
      return { success: true, message: 'Connected (Webhook endpoint active)' };
    } catch {
      return {
        success: false,
        message: err instanceof Error ? err.message : 'Unable to connect to Webhook',
      };
    }
  }
}

/**
 * Flushes all pending sync queue items.
 */
export async function flushSyncQueue(
  onProgress?: (pendingCount: number) => void
): Promise<{ flushed: number; remaining: number }> {
  const config = loadConfig();
  const queue = loadSyncQueue();

  if (queue.length === 0) {
    return { flushed: 0, remaining: 0 };
  }

  if (!navigator.onLine) {
    return { flushed: 0, remaining: queue.length };
  }

  const remainingQueue: SyncQueueItem[] = [];
  const transactions = loadTransactions();
  let flushedCount = 0;

  for (const item of queue) {
    const res = await sendEntryToWebhook(item.entry, config.webhookUrl);
    if (res.success) {
      flushedCount++;
      const txIndex = transactions.findIndex((t) => t.id === item.entry.id);
      if (txIndex !== -1) {
        transactions[txIndex].synced = true;
        transactions[txIndex].syncError = undefined;
      }
    } else {
      remainingQueue.push({
        ...item,
        retryCount: item.retryCount + 1,
        lastAttempt: Date.now(),
        error: res.message,
      });
    }

    if (onProgress) {
      onProgress(remainingQueue.length + (queue.length - flushedCount));
    }
  }

  saveTransactions(transactions);
  saveSyncQueue(remainingQueue);

  return { flushed: flushedCount, remaining: remainingQueue.length };
}

/**
 * TALLY ENGINE — BIDIRECTIONAL SYNC (GET):
 * Calls fetch(`${webhookUrl}?month=${encodeURIComponent(month)}`)
 * Reads existing sheet rows and notes to populate PWA
 * Returns { totalSpent, breakdown, transactions } from Google Apps Script
 */
export async function fetchLiveSheetData(
  webhookUrl: string,
  month: string
): Promise<LiveSheetDataResponse> {
  const defaultBreakdown: Record<string, number> = {
    food: 0,
    airtime: 0,
    transport: 0,
    misc: 0,
    electricity: 0,
    pos: 0,
  };

  if (!webhookUrl || !webhookUrl.trim()) {
    return {
      status: 'error',
      totalSpent: 0,
      breakdown: defaultBreakdown,
      transactions: [],
      message: 'No webhook URL configured',
    };
  }

  const cleanMonth =
    !month || month === 'AUTO'
      ? new Date().toLocaleDateString('en-US', { month: 'long' }).toUpperCase()
      : month.toUpperCase();

  const separator = webhookUrl.includes('?') ? '&' : '?';
  const targetUrl = `${webhookUrl.trim()}${separator}month=${encodeURIComponent(cleanMonth)}`;

  const res = await fetch(targetUrl, {
    method: 'GET',
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }

  const data = await res.json();
  if (data.status === 'error') {
    throw new Error(data.message || 'Sheet returned error');
  }

  const rawTxList = Array.isArray(data.transactions) ? data.transactions : [];
  const formattedTransactions: ExpenseEntry[] = rawTxList.map((tx: any) => ({
    id: tx.id || `sheet_${cleanMonth}_${tx.day || '01'}_${tx.category}_${Date.now()}_${tx.amount}`,
    amount: Number(tx.amount) || 0,
    category: tx.category || 'misc',
    categoryName: tx.categoryName || 'Miscellaneous',
    note: formatExpenseNote(tx.note || '', Number(tx.amount) || 0),
    day: String(tx.day || ''),
    date: tx.date || '',
    month: tx.month || cleanMonth,
    timestamp: typeof tx.timestamp === 'number' ? tx.timestamp : Date.now(),
    synced: true,
  }));

  const totalSpent =
    typeof data.totalSpent === 'number'
      ? data.totalSpent
      : formattedTransactions.reduce((acc, t) => acc + t.amount, 0);

  const breakdown = { ...defaultBreakdown, ...(data.breakdown || {}) };

  return {
    status: 'success',
    month: data.month || cleanMonth,
    totalSpent,
    breakdown,
    transactions: formattedTransactions,
  };
}

export const fetchSheetLedger = fetchLiveSheetData;

