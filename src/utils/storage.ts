import { AppConfig, ExpenseEntry, NewExpenseEntry, PendingEntry, StatsCardLayoutItem } from '../types';
import { coerceMonthKey, currentMonthKey, isValidMonthKey } from './dates';
import { sanitizeNote } from './formatNote';

const CONFIG_KEY = 'nairatrack_config';
const LEGACY_LAYOUT_KEY = 'nairatrack_stats_layout';
const LEGACY_TRANSACTIONS_KEY = 'nairatrack_transactions';
const LEGACY_BACKUP_KEY = 'nairatrack_legacy_transactions';
const LEGACY_DROP_KEYS = [
  'nairatrack_sync_queue',
  'nairatrack_sheet_totals',
  'nairatrack_sheet_totals_map',
];

export function getDefaultConfig(): AppConfig {
  return {
    webhookUrl: '',
    sheetUrl: '',
    targetMonth: 'AUTO',
    soundEnabled: true,
    hapticEnabled: true,
    themeAccent: 'emerald',
    customEmojis: {},
    dailyBudget: 0,
    statsLayout: undefined,
  };
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * One-time tidy-up after the old five-store design. Transactions and the queue
 * are archived under a single backup key (the sheet is now the source of truth),
 * and the obsolete totals caches are dropped.
 */
function migrateLegacyStorage(): void {
  try {
    const legacyTransactions = localStorage.getItem(LEGACY_TRANSACTIONS_KEY);
    if (legacyTransactions && !localStorage.getItem(LEGACY_BACKUP_KEY)) {
      localStorage.setItem(LEGACY_BACKUP_KEY, legacyTransactions);
    }
    localStorage.removeItem(LEGACY_TRANSACTIONS_KEY);
    LEGACY_DROP_KEYS.forEach((key) => localStorage.removeItem(key));
  } catch (err) {
    console.warn('Could not archive legacy local data', err);
  }
}

export function loadConfig(): AppConfig {
  migrateLegacyStorage();

  const defaults = getDefaultConfig();
  const stored = readJson(CONFIG_KEY) as Partial<AppConfig> | null;
  const config: AppConfig = { ...defaults, ...(stored || {}) };

  // Month names ("SEPTEMBER") become year-month keys ("2026-09"); anything
  // unrecognisable falls back to AUTO rather than silently showing the wrong tab.
  if (config.targetMonth !== 'AUTO') {
    const coerced = coerceMonthKey(config.targetMonth);
    config.targetMonth = coerced && isValidMonthKey(coerced) ? coerced : 'AUTO';
  }

  // The dashboard layout used to live in its own key.
  if (!config.statsLayout) {
    const legacyLayout = readJson(LEGACY_LAYOUT_KEY) as StatsCardLayoutItem[] | null;
    if (Array.isArray(legacyLayout) && legacyLayout.length > 0) {
      config.statsLayout = legacyLayout;
    }
    localStorage.removeItem(LEGACY_LAYOUT_KEY);
  }

  return config;
}

export function saveConfig(config: AppConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch (err) {
    console.error('Failed to save config', err);
  }
}

export function activeMonthKey(targetMonth: string): string {
  if (targetMonth && targetMonth !== 'AUTO' && isValidMonthKey(targetMonth)) return targetMonth;
  return currentMonthKey();
}

/* ------------------------------------------------------------------ */
/* Offline outbox                                                      */
/* ------------------------------------------------------------------ */

const OUTBOX_KEY = 'nairatrack_outbox';
const OUTBOX_LIMIT = 200;

export function loadOutbox(): PendingEntry[] {
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry) => entry && entry.id && entry.amount > 0 && entry.date && entry.month);
  } catch {
    return [];
  }
}

export function saveOutbox(entries: PendingEntry[]): void {
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(entries.slice(-OUTBOX_LIMIT)));
  } catch (err) {
    console.error('Could not save the offline outbox', err);
  }
}

/** Adds entries, keeping one row per id so a retry cannot duplicate. */
export function addToOutbox(entries: NewExpenseEntry[]): PendingEntry[] {
  const current = loadOutbox();
  const byId = new Map(current.map((entry) => [entry.id, entry]));
  entries.forEach((entry) => {
    const id = entry.id || `offline_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    byId.set(id, { ...entry, id, queuedAt: Date.now() });
  });
  const merged = Array.from(byId.values()).sort((a, b) => a.queuedAt - b.queuedAt);
  saveOutbox(merged);
  return merged;
}

export function removeFromOutbox(ids: string[]): PendingEntry[] {
  const drop = new Set(ids);
  const remaining = loadOutbox().filter((entry) => !drop.has(entry.id || ''));
  saveOutbox(remaining);
  return remaining;
}

/**
 * Downloads the ledger as CSV. Uses ISO dates so the file sorts correctly.
 */
export function exportTransactionsToCSV(transactions: ExpenseEntry[]): void {
  if (typeof window === 'undefined') return;

  const headers = ['Date', 'Month', 'Category', 'Amount (NGN)', 'Note', 'Id'];
  const rows = transactions.map((t) => {
    const category = t.categoryName || t.category;
    const amount = t.amount;
    const cleanNote = sanitizeNote(t.note || '');
    const escapedNote = `"${cleanNote.replace(/"/g, '""')}"`;
    return [t.date, t.month, category, amount, escapedNote, t.id].join(',');
  });

  const csvContent = [headers.join(','), ...rows].join('\r\n');
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `tally-expenses-${currentMonthKey()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
