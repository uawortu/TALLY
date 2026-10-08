import { AppConfig, ExpenseEntry, SyncQueueItem, SheetTotals } from '../types';
import { sanitizeNote } from './formatNote';

const CONFIG_KEY = 'nairatrack_config';
const TRANSACTIONS_KEY = 'nairatrack_transactions';
const QUEUE_KEY = 'nairatrack_sync_queue';
const SHEET_TOTALS_KEY = 'nairatrack_sheet_totals';

export const MONTH_NAMES = [
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'
];

export function getCurrentMonthName(): string {
  const now = new Date();
  return MONTH_NAMES[now.getMonth()];
}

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
  };
}

export function loadConfig(): AppConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return getDefaultConfig();
    return { ...getDefaultConfig(), ...JSON.parse(raw) };
  } catch {
    return getDefaultConfig();
  }
}

export function saveConfig(config: AppConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch (err) {
    console.error('Failed to save config to localStorage', err);
  }
}

export function loadTransactions(): ExpenseEntry[] {
  try {
    const raw = localStorage.getItem(TRANSACTIONS_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    // Clean existing fake or mock transactions containing "tx_seed"
    const cleaned = parsed.filter((t: ExpenseEntry) => {
      const isSeedId = typeof t.id === 'string' && t.id.includes('tx_seed');
      const isSeedNote =
        typeof t.note === 'string' &&
        (t.note.toLowerCase().includes('chicken republic') ||
          t.note.toLowerCase().includes('keke to ikeja') ||
          t.note.toLowerCase().includes('prepaid meter top-up'));
      return !isSeedId && !isSeedNote;
    });

    if (cleaned.length !== parsed.length) {
      saveTransactions(cleaned);
    }

    return cleaned;
  } catch {
    return [];
  }
}

export function saveTransactions(transactions: ExpenseEntry[]): void {
  try {
    localStorage.setItem(TRANSACTIONS_KEY, JSON.stringify(transactions));
  } catch (err) {
    console.error('Failed to save transactions to localStorage', err);
  }
}

export function loadSyncQueue(): SyncQueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed: SyncQueueItem[] = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const cleaned = parsed.filter(
      (item) => !item.id?.includes('tx_seed') && !item.entry?.id?.includes('tx_seed')
    );
    if (cleaned.length !== parsed.length) {
      saveSyncQueue(cleaned);
    }
    return cleaned;
  } catch {
    return [];
  }
}

export function saveSyncQueue(queue: SyncQueueItem[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.error('Failed to save queue to localStorage', err);
  }
}

/**
 * Generates and triggers download of a clean CSV file containing all logged transactions.
 * Columns: Date, Category, Amount (₦), Note, Timestamp
 */
export function exportTransactionsToCSV(transactions: ExpenseEntry[]): void {
  if (typeof window === 'undefined') return;

  const headers = ['Date', 'Category', 'Amount (₦)', 'Note', 'Timestamp'];

  const rows = transactions.map((t) => {
    const date = t.date || '';
    const category = t.categoryName || t.category;
    const amount = t.amount;
    // Escape quotes and commas in notes
    const cleanNote = sanitizeNote(t.note || '');
    const escapedNote = `"${cleanNote.replace(/"/g, '""')}"`;
    const timestamp = new Date(t.timestamp).toISOString();

    return [date, category, amount, escapedNote, timestamp].join(',');
  });

  const csvContent = [headers.join(','), ...rows].join('\r\n');
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.setAttribute('href', url);
  const nowStr = new Date().toISOString().split('T')[0];
  link.setAttribute('download', `tally-expenses-${nowStr}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function normalizeMonthName(rawMonth?: string | null): string {
  if (!rawMonth) return '';
  const clean = rawMonth.trim().toUpperCase();
  for (let i = 0; i < MONTH_NAMES.length; i++) {
    const m = MONTH_NAMES[i];
    if (clean === m || clean.startsWith(m.substring(0, 3)) || m.startsWith(clean.substring(0, 3))) {
      return m;
    }
  }
  return clean;
}

const SHEET_TOTALS_MAP_KEY = 'nairatrack_sheet_totals_map';

export function loadSheetTotalsMap(): Record<string, SheetTotals> {
  try {
    const raw = localStorage.getItem(SHEET_TOTALS_MAP_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function loadSheetTotals(month?: string): SheetTotals | null {
  try {
    const cleanMonth = !month || month === 'AUTO'
      ? getCurrentMonthName()
      : normalizeMonthName(month);

    const map = loadSheetTotalsMap();
    if (map[cleanMonth]) {
      return map[cleanMonth];
    }

    const raw = localStorage.getItem(SHEET_TOTALS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.month) return null;

    if (normalizeMonthName(parsed.month) === cleanMonth) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSheetTotals(totals: SheetTotals | null): void {
  try {
    if (!totals) {
      localStorage.removeItem(SHEET_TOTALS_KEY);
    } else {
      const cleanMonth = totals.month ? normalizeMonthName(totals.month) : getCurrentMonthName();
      const normalizedTotals: SheetTotals = { ...totals, month: cleanMonth };
      localStorage.setItem(SHEET_TOTALS_KEY, JSON.stringify(normalizedTotals));
      const map = loadSheetTotalsMap();
      map[cleanMonth] = normalizedTotals;
      localStorage.setItem(SHEET_TOTALS_MAP_KEY, JSON.stringify(map));
    }
  } catch (err) {
    console.error('Failed to save sheet totals', err);
  }
}

