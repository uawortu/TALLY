export type CategoryId = 'food' | 'airtime' | 'transport' | 'misc' | 'electricity' | 'pos';

export type ThemeAccentId = 'emerald' | 'violet' | 'cyan' | 'amber' | 'rose' | 'slate' | 'custom';

export interface ThemeAccentConfig {
  id: ThemeAccentId;
  name: string;
  hex: string;
  hoverHex: string;
  bgRgba: string;
  borderRgba: string;
  ringRgba: string;
  /** Page background for this theme. */
  bg: string;
  /** Card / panel surface. */
  panel: string;
  /** Accent tuned for text on the dark background. */
  accentText: string;
  /** Ink used on top of the accent fill. */
  accentInk: string;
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

/** A transaction as it comes back from the sheet. */
export interface ExpenseEntry {
  id: string;
  amount: number;
  category: CategoryId;
  categoryName: string;
  note: string;
  date: string; // YYYY-MM-DD
  day: number;
  month: string; // YYYY-MM
  timestamp: number;
  receiptUrl?: string;
}

/** A transaction as the log screen produces it, before the server assigns an id. */
export interface NewExpenseEntry {
  id?: string;
  amount: number;
  rawExpression?: string;
  category: CategoryId;
  categoryName: string;
  note: string;
  date: string; // YYYY-MM-DD
  day: number;
  month: string; // YYYY-MM
  receiptBase64?: string;
  receiptUrl?: string;
}

/** An entry waiting in the local outbox for a connection. */
export interface PendingEntry extends NewExpenseEntry {
  queuedAt: number;
}

export interface ParsedSplitItem {
  amount: number;
  category: CategoryId;
  note: string;
}

export interface SheetBudget {
  total: number;
  food?: number;
  airtime?: number;
  transport?: number;
  misc?: number;
  electricity?: number;
  pos?: number;
}

export interface MonthSnapshot {
  month: string; // YYYY-MM
  label: string; // NOVEMBER 2026
  totalSpent: number;
  breakdown: Record<string, number>;
  budget?: SheetBudget | null;
  transactions: ExpenseEntry[];
  fetchedAt: string;
  warnings: string[];
}

export interface MonthSummary {
  month: string;
  label: string;
  totalSpent: number;
  breakdown: Record<string, number>;
}

export interface AllMonthsData {
  months: MonthSummary[];
  transactions: ExpenseEntry[];
  fetchedAt: number;
}

export type StatsCardId = 'totalSpend' | 'scoreChart' | 'categoryBreakdown' | 'recentFeed';

export interface StatsCardLayoutItem {
  id: StatsCardId;
  visible: boolean;
}

export interface AppConfig {
  webhookUrl: string;
  sheetUrl: string;
  targetMonth: string; // 'AUTO' or 'YYYY-MM'
  soundEnabled: boolean;
  hapticEnabled: boolean;
  themeAccent: ThemeAccentId;
  /** Accent hex used when themeAccent is "custom". */
  customAccent?: string;
  customEmojis?: Partial<Record<CategoryId, string>>;
  dailyBudget?: number;
  statsLayout?: StatsCardLayoutItem[];
  receiptFolder?: string; // Drive folder link or id; empty = "Tally Receipts"
}
