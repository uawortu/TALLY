export const MONTH_NAMES = [
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'
];

export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Local calendar date, never UTC. */
export function isoOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function todayIso(): string {
  return isoOf(new Date());
}

export function yesterdayIso(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return isoOf(d);
}

/** Parses YYYY-MM-DD as local noon, avoiding the UTC shift of new Date(string). */
export function parseIsoDate(iso: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0);
  return isNaN(date.getTime()) ? null : date;
}

export function monthKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function currentMonthKey(): string {
  return monthKeyOf(new Date());
}

export function isValidMonthKey(key: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(key || '');
}

export function monthLabel(key: string): string {
  if (!isValidMonthKey(key)) return key;
  const [year, month] = key.split('-');
  return `${MONTH_NAMES[Number(month) - 1]} ${year}`;
}

export function shortMonthLabel(key: string): string {
  if (!isValidMonthKey(key)) return key;
  const [, month] = key.split('-');
  return `${MONTH_SHORT[Number(month) - 1]} ${key.slice(2, 4)}`;
}

export function addMonths(key: string, delta: number): string {
  const [year, month] = key.split('-').map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return monthKeyOf(date);
}

export function daysInMonth(key: string): number {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month, 0).getDate();
}

/** Newest first, ending with the current month. */
export function recentMonthKeys(count: number): string[] {
  const keys: string[] = [];
  let cursor = currentMonthKey();
  for (let i = 0; i < count; i++) {
    keys.push(cursor);
    cursor = addMonths(cursor, -1);
  }
  return keys;
}

/** 'NOVEMBER' / 'NOV 2026' / '2026-11' -> 'YYYY-MM' (current year when absent). */
export function coerceMonthKey(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const value = raw.trim().toUpperCase();
  if (isValidMonthKey(value)) return value;
  const yearMatch = value.match(/^([A-Z]+)\s+(\d{4})$/);
  const bare = value.match(/^([A-Z]+)$/);
  const name = yearMatch ? yearMatch[1] : bare ? bare[1] : null;
  if (!name) return null;
  const index = MONTH_NAMES.findIndex((m) => m === name || m.startsWith(name.slice(0, 3)));
  if (index === -1) return null;
  const year = yearMatch ? Number(yearMatch[2]) : new Date().getFullYear();
  return `${year}-${String(index + 1).padStart(2, '0')}`;
}
