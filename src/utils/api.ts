import { AllMonthsData, ExpenseEntry, MonthSnapshot, NewExpenseEntry } from '../types';
import { isValidMonthKey } from './dates';

export type ApiErrorKind = 'config' | 'offline' | 'network' | 'http' | 'parse' | 'backend';

export class ApiError extends Error {
  kind: ApiErrorKind;

  constructor(kind: ApiErrorKind, message: string) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
  }
}

const REQUEST_TIMEOUT_MS = 30000;

function endpoint(webhookUrl: string): string {
  const url = (webhookUrl || '').trim();
  if (!url) throw new ApiError('config', 'No Apps Script URL configured. Open Settings and paste the web deployment URL.');
  return url;
}

function isOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

async function request(url: string, init: RequestInit): Promise<any> {
  if (!isOnline()) {
    throw new ApiError('offline', 'You are offline. Nothing was sent to the sheet.');
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: 'follow',
      signal: controller ? controller.signal : undefined,
    });
  } catch (err) {
    if (controller && controller.signal.aborted) {
      throw new ApiError('network', 'The sheet took too long to respond. Nothing was confirmed — try again.');
    }
    throw new ApiError(
      'network',
      'Could not reach the sheet. Check your connection, then confirm the deployment is public ("Anyone").'
    );
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (response.type === 'opaque') {
    // A no-cors response: the request may or may not have run, and the body is unreadable.
    throw new ApiError('network', 'The browser blocked the response. Redeploy the Apps Script as a public web app.');
  }

  const text = await response.text();

  if (!response.ok) {
    throw new ApiError('http', `The sheet returned HTTP ${response.status}. ${text.slice(0, 120)}`.trim());
  }

  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(
      'parse',
      'The sheet replied with HTML instead of JSON. The deployment is probably not "Anyone" access, or you pasted the /dev URL instead of /exec.'
    );
  }

  if (!data || data.status !== 'success') {
    throw new ApiError('backend', (data && (data.message || data.error)) || 'The sheet rejected the request.');
  }

  return data;
}

function normaliseTransaction(raw: any, fallbackMonth: string): ExpenseEntry {
  const date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : '';
  const day = Number(raw.day) || (date ? Number(date.slice(8, 10)) : 0);
  return {
    id: String(raw.id || `${fallbackMonth}_${date}_${raw.category}_${raw.amount}`),
    amount: Number(raw.amount) || 0,
    category: raw.category || 'misc',
    categoryName: raw.categoryName || 'Miscellaneous',
    note: raw.note || '',
    date,
    day,
    month: raw.month || fallbackMonth,
    timestamp: Number(raw.timestamp) || 0,
    receiptUrl: typeof raw.receiptUrl === 'string' ? raw.receiptUrl : '',
  };
}

function normaliseSnapshot(raw: any, expectedMonth: string): MonthSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new ApiError('parse', 'The sheet response did not include a month snapshot.');
  }

  const month = raw.month || expectedMonth;
  const transactions: ExpenseEntry[] = Array.isArray(raw.transactions)
    ? raw.transactions.map((tx: any) => normaliseTransaction(tx, month))
    : [];

  const breakdown: Record<string, number> = {
    food: 0,
    airtime: 0,
    transport: 0,
    misc: 0,
    electricity: 0,
    pos: 0,
  };
  if (raw.breakdown && typeof raw.breakdown === 'object') {
    Object.keys(raw.breakdown).forEach((key) => {
      breakdown[key] = Number(raw.breakdown[key]) || 0;
    });
  }

  return {
    month,
    label: raw.label || month,
    totalSpent: Number(raw.totalSpent) || 0,
    breakdown,
    budget: raw.budget || null,
    transactions,
    fetchedAt: raw.fetchedAt || new Date().toISOString(),
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
  };
}

export async function fetchSnapshot(webhookUrl: string, monthKey: string): Promise<MonthSnapshot> {
  if (!isValidMonthKey(monthKey)) {
    throw new ApiError('config', `Invalid month "${monthKey}".`);
  }
  const url = endpoint(webhookUrl);
  const separator = url.includes('?') ? '&' : '?';
  const data = await request(`${url}${separator}month=${encodeURIComponent(monthKey)}`, { method: 'GET' });
  return normaliseSnapshot(data.snapshot, monthKey);
}

export async function fetchAllMonths(webhookUrl: string): Promise<AllMonthsData> {
  const url = endpoint(webhookUrl);
  const separator = url.includes('?') ? '&' : '?';
  const data = await request(`${url}${separator}month=ALL`, { method: 'GET' });

  return {
    months: Array.isArray(data.months)
      ? data.months.map((month: any) => ({
          month: month.month,
          label: month.label || month.month,
          totalSpent: Number(month.totalSpent) || 0,
          breakdown: month.breakdown || {},
        }))
      : [],
    transactions: Array.isArray(data.transactions)
      ? data.transactions.map((tx: any) => normaliseTransaction(tx, tx.month))
      : [],
    fetchedAt: Date.now(),
  };
}

export interface SendResult {
  snapshot: MonthSnapshot;
  accepted: number;
  duplicates: number;
  rejected: string[];
  mirror: Record<string, number>;
}

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function sendEntries(
  webhookUrl: string,
  monthKey: string,
  entries: NewExpenseEntry[]
): Promise<SendResult> {
  const url = endpoint(webhookUrl);
  if (!entries.length) throw new ApiError('config', 'Nothing to send.');

  const payload = {
    action: 'add',
    month: monthKey,
    entries: entries.map((entry) => ({
      id: entry.id || newId(),
      date: entry.date,
      category: entry.category,
      amount: entry.amount,
      note: entry.note,
      month: entry.month,
      receiptUrl: entry.receiptUrl || ''
    })),
  };

  const data = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });

  return {
    snapshot: normaliseSnapshot(data.snapshot, monthKey),
    accepted: Number(data.accepted) || 0,
    duplicates: Number(data.duplicates) || 0,
    rejected: Array.isArray(data.rejected) ? data.rejected : [],
    mirror: data.mirror || {},
  };
}

export async function deleteEntry(webhookUrl: string, id: string): Promise<MonthSnapshot> {
  const url = endpoint(webhookUrl);
  const data = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'delete', id }),
  });
  return normaliseSnapshot(data.snapshot, data.snapshot?.month || '');
}

export async function ping(webhookUrl: string): Promise<{ monthTabs: number; ledger: boolean }> {
  const url = endpoint(webhookUrl);
  const data = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'ping' }),
  });
  return { monthTabs: Number(data.monthTabs) || 0, ledger: Boolean(data.ledger) };
}

export interface ReconcileResult {
  snapshot: MonthSnapshot;
  adopted: Array<{ day: number; category: string; amount: number }>;
  lower: Array<{ day: number; category: string; difference: number }>;
}

/**
 * Asks the sheet to adopt anything typed straight into the month tab and
 * returns the updated snapshot in the same response (no follow-up GET).
 */
export async function reconcileMonth(webhookUrl: string, monthKey: string): Promise<ReconcileResult> {
  const url = endpoint(webhookUrl);
  const data = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'reconcile', month: monthKey, adopt: true }),
  });
  if (!data.snapshot) throw new ApiError('parse', 'The sheet did not return the month after reconciling.');
  return {
    snapshot: data.snapshot as MonthSnapshot,
    adopted: Array.isArray(data.adopted) ? data.adopted : [],
    lower: Array.isArray(data.lower) ? data.lower : [],
  };
}

export interface BudgetResult {
  snapshot: MonthSnapshot;
  budget: MonthSnapshot['budget'];
}

/** Sets a month's total budget; the backend keeps the category proportions. */
export async function setBudget(
  webhookUrl: string,
  monthKey: string,
  split: Record<string, number>
): Promise<BudgetResult> {
  const url = endpoint(webhookUrl);
  const data = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'setBudget', month: monthKey, split }),
  });
  if (!data.snapshot) throw new ApiError('parse', 'The sheet did not return the month after setting the budget.');
  return { snapshot: data.snapshot as MonthSnapshot, budget: data.snapshot.budget };
}

export interface UploadResult {
  url: string;
  viewUrl: string;
  id: string;
  name: string;
  folder: string;
}

/** Sends one compressed photo to Apps Script, which stores it in Drive. */
export async function uploadReceipt(
  webhookUrl: string,
  base64: string,
  folder: string | undefined,
  filename?: string
): Promise<UploadResult> {
  const url = endpoint(webhookUrl);
  const data = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'upload',
      base64,
      folderUrl: folder || '',
      filename: filename || `receipt-${Date.now()}.jpg`,
    }),
  });

  if (!data.url) throw new ApiError('parse', 'The sheet saved the photo but returned no link.');
  return {
    url: String(data.url),
    viewUrl: String(data.viewUrl || data.url),
    id: String(data.id || ''),
    name: String(data.name || filename || 'receipt'),
    folder: String(data.folder || 'Drive'),
  };
}

export function describeError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
