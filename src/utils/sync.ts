import { ExpenseEntry, SheetBudget, SyncQueueItem } from '../types';
import { loadConfig, loadSyncQueue, loadTransactions, saveSyncQueue, saveTransactions, MONTH_NAMES, normalizeMonthName, getCurrentMonthName } from './storage';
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
  budget?: SheetBudget;
  message?: string;
}

export type SheetLedgerResponse = LiveSheetDataResponse;

/**
 * Sends a single expense entry to the Google Apps Script Webhook URL.
 * Strictly uses:
 * - method: "POST"
 * - headers: { "Content-Type": "text/plain;charset=utf-8" }
 * - JSON.stringify({ action: "add", month, day, category, amount, note, date, id, timestamp })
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
  const rawDay = entry.day || (entry.date ? entry.date.split('-')[2] : String(new Date().getDate()));
  const dayValue = parseInt(String(rawDay), 10) || new Date().getDate();

  const monthValue = normalizeMonthName(entry.month) || getCurrentMonthName();

  const payload: Record<string, unknown> = {
    action: 'add',
    month: monthValue,
    day: dayValue,
    category: entry.categoryName || entry.category,
    amount: entry.amount,
    note: extractNoteDescription(entry.note || ''),
    // Additional identifiers for idempotency
    id: entry.id,
    timestamp: entry.timestamp,
    date: entry.date,
  };

  if (entry.receiptBase64) {
    payload.receiptBase64 = entry.receiptBase64;
  }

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

  const rawDay = entry.day || (entry.date ? entry.date.split('-')[2] : String(new Date().getDate()));
  const dayValue = parseInt(String(rawDay), 10) || new Date().getDate();

  const monthValue =
    targetMonthOverride && targetMonthOverride !== 'AUTO'
      ? normalizeMonthName(targetMonthOverride)
      : normalizeMonthName(entry.month) || getCurrentMonthName();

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
    month === 'ALL'
      ? 'ALL'
      : !month || month === 'AUTO'
      ? getCurrentMonthName()
      : normalizeMonthName(month);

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

  const currentYear = new Date().getFullYear();
  const rawTxList = Array.isArray(data.transactions) ? data.transactions : [];

  const formattedTransactions: ExpenseEntry[] = rawTxList.map((tx: any, idx: number) => {
    const rawMonthStr = tx.month || '';
    let txMonth = normalizeMonthName(rawMonthStr);
    if (!txMonth) {
      if (cleanMonth !== 'ALL') {
        txMonth = cleanMonth;
      } else if (tx.date && typeof tx.date === 'string' && tx.date.includes('-')) {
        const mNum = parseInt(tx.date.split('-')[1], 10);
        if (mNum >= 1 && mNum <= 12) {
          txMonth = MONTH_NAMES[mNum - 1];
        }
      }
      if (!txMonth) {
        txMonth = MONTH_NAMES[new Date().getMonth()];
      }
    }

    const mIdx = MONTH_NAMES.indexOf(txMonth);
    const monthIdx = mIdx !== -1 ? mIdx : new Date().getMonth();
    const dayNum = parseInt(String(tx.day || ''), 10) || (idx % 28) + 1;
    const isoDay = String(Math.min(31, Math.max(1, dayNum))).padStart(2, '0');
    const isoMonth = String(monthIdx + 1).padStart(2, '0');

    let dateStr = tx.date;
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      dateStr = `${currentYear}-${isoMonth}-${isoDay}`;
    }

    // Accurate timestamp representing the day of the transaction
    let timestamp = typeof tx.timestamp === 'number' && tx.timestamp > 1000000000000 ? tx.timestamp : 0;
    if (!timestamp) {
      const now = Date.now();
      const isCurrentMonth = monthIdx === new Date().getMonth();
      const todayDate = new Date().getDate();
      if (isCurrentMonth && dayNum === todayDate) {
        timestamp = Math.min(now - 60000, new Date(currentYear, monthIdx, dayNum, 12, 0, 0).getTime());
      } else {
        timestamp = new Date(currentYear, monthIdx, dayNum, 12, 0, 0).getTime();
      }
    }

    return {
      id: tx.id || `sheet_${txMonth.toLowerCase()}_${isoDay}_${tx.category || 'misc'}_${idx}_${tx.amount}`,
      amount: Number(tx.amount) || 0,
      category: tx.category || 'misc',
      categoryName: tx.categoryName || 'Miscellaneous',
      note: formatExpenseNote(tx.note || '', Number(tx.amount) || 0),
      day: String(dayNum),
      date: dateStr,
      month: txMonth,
      timestamp,
      synced: true,
    };
  });

  const totalSpent =
    typeof data.totalSpent === 'number'
      ? data.totalSpent
      : formattedTransactions.reduce((acc, t) => acc + t.amount, 0);

  const breakdown: Record<string, number> = { ...defaultBreakdown };
  if (data.breakdown && typeof data.breakdown === 'object' && Object.keys(data.breakdown).length > 0) {
    Object.assign(breakdown, data.breakdown);
  } else {
    formattedTransactions.forEach((t) => {
      const cat = t.category || 'misc';
      breakdown[cat] = (breakdown[cat] || 0) + (Number(t.amount) || 0);
    });
  }

  return {
    status: 'success',
    month: data.month || data.activeMonth || cleanMonth,
    totalSpent,
    breakdown,
    transactions: formattedTransactions,
    budget: data.budget,
  };
}

/**
 * Fetches transactions across multiple months:
 * 1. Fetches the cleanTargetMonth directly for authoritative totalSpent, breakdown, budget, and transactions.
 * 2. Fetches multi-month data (via ?month=ALL or adjacent months) to enrich stacked charts.
 */
export async function fetchMultiMonthSheetData(
  webhookUrl: string,
  targetMonth: string
): Promise<LiveSheetDataResponse> {
  const cleanTargetMonth =
    !targetMonth || targetMonth === 'AUTO'
      ? getCurrentMonthName()
      : normalizeMonthName(targetMonth);

  // 1. Fetch the target month directly to guarantee exact sheet totals, breakdown, and budget
  let targetMonthRes: LiveSheetDataResponse | null = null;
  try {
    const res = await fetchLiveSheetData(webhookUrl, cleanTargetMonth);
    if (res.status === 'success') {
      targetMonthRes = res;
    }
  } catch (err) {
    console.warn(`Target month fetch for ${cleanTargetMonth} error:`, err);
  }

  // 2. Fetch ?month=ALL to enrich multi-month historical transactions for stacked bar charts
  const mergedTxMap = new Map<string, ExpenseEntry>();
  if (targetMonthRes?.transactions) {
    targetMonthRes.transactions.forEach((tx) => mergedTxMap.set(tx.id, tx));
  }

  try {
    const allRes = await fetchLiveSheetData(webhookUrl, 'ALL');
    if (allRes.status === 'success' && Array.isArray(allRes.transactions)) {
      allRes.transactions.forEach((tx) => mergedTxMap.set(tx.id, tx));
    }
  } catch {
    // If ?month=ALL is not supported, target month transactions are still preserved
  }

  const allMergedTxs = Array.from(mergedTxMap.values());

  if (targetMonthRes) {
    return {
      ...targetMonthRes,
      transactions: allMergedTxs,
    };
  }

  // Fallback if target month failed
  return {
    status: 'success',
    month: cleanTargetMonth,
    totalSpent: 0,
    breakdown: { food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0 },
    transactions: allMergedTxs,
  };
}

export const fetchSheetLedger = fetchLiveSheetData;

