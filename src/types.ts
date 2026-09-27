export type CategoryId = 'food' | 'airtime' | 'transport' | 'misc' | 'electricity' | 'pos';

export type ThemeAccentId = 'emerald' | 'violet' | 'cyan' | 'amber' | 'rose' | 'slate';

export interface ThemeAccentConfig {
  id: ThemeAccentId;
  name: string;
  hex: string;
  hoverHex: string;
  bgRgba: string;
  borderRgba: string;
  ringRgba: string;
}

export interface CategoryDef {
  id: CategoryId;
  name: string;
  emoji: string;
  color: string;
  bgColor: string;
  borderColor: string;
  keywords: string[];
}

export interface ExpenseEntry {
  id: string;
  amount: number;
  rawExpression?: string;
  category: CategoryId;
  categoryName: string;
  note: string;
  date: string; // ISO date string YYYY-MM-DD
  day?: string | number; // e.g. "27" or "2026-09-27"
  timestamp: number;
  month: string; // e.g. "SEPTEMBER", "OCTOBER"
  synced: boolean;
  syncError?: string;
}

export interface SyncQueueItem {
  id: string;
  entry: ExpenseEntry;
  retryCount: number;
  lastAttempt?: number;
  error?: string;
}

export interface AppConfig {
  webhookUrl: string;
  sheetUrl: string;
  targetMonth: string; // "AUTO" or specific month name like "SEPTEMBER"
  soundEnabled: boolean;
  hapticEnabled: boolean;
  themeAccent: ThemeAccentId;
  customEmojis?: Partial<Record<CategoryId, string>>;
}

export interface ParsedSplitItem {
  amount: number;
  category: CategoryId;
  note: string;
}

export interface SheetTotals {
  month: string;
  totalSpent: number;
  breakdown: Record<string, number>;
  lastSynced?: number;
}

