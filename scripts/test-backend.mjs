/**
 * Backend test harness for apps-script/Code.gs.
 *
 * Runs the real Apps Script source inside a VM with fake SpreadsheetApp /
 * LockService / ContentService globals, then exercises the flows the PWA
 * depends on. No Google account, no network.
 *
 * Run: node scripts/test-backend.mjs
 */

import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'apps-script', 'Code.gs'), 'utf8');

/* ------------------------------------------------------------------ */
/* Fake spreadsheet                                                    */
/* ------------------------------------------------------------------ */

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }

  getValue() {
    return this.sheet.getCell(this.row, this.col);
  }

  setValue(value) {
    assert.equal(this.numRows, 1, 'setValue on a multi-row range');
    assert.equal(this.numCols, 1, 'setValue on a multi-column range');
    this.sheet.setCell(this.row, this.col, value);
    return this;
  }

  getFormula() {
    const value = this.sheet.getCell(this.row, this.col);
    return typeof value === 'string' && value.startsWith('=') ? value : '';
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) row.push(this.sheet.getCell(this.row + r, this.col + c));
      out.push(row);
    }
    return out;
  }

  setValues(values) {
    assert.equal(values.length, this.numRows, 'setValues row count');
    values.forEach((row, r) => {
      assert.equal(row.length, this.numCols, 'setValues column count');
      row.forEach((value, c) => this.sheet.setCell(this.row + r, this.col + c, value));
    });
  }

  setFontWeight() { return this; }
  setNumberFormat() { return this; }
  setWrap() { return this; }
  setFontSize() { return this; }

  clearContent() {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this.sheet.setCell(this.row + r, this.col + c, '');
    }
  }

  copyTo() { return this; }
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.cells = new Map();
  }

  getName() { return this.name; }

  setName(name) {
    this.name = name;
    return this;
  }

  key(r, c) { return `${r}:${c}`; }

  getCell(r, c) {
    const value = this.cells.get(this.key(r, c));
    return value === undefined ? '' : value;
  }

  setCell(r, c, value) {
    if (value === undefined || value === null || value === '') this.cells.delete(this.key(r, c));
    else this.cells.set(this.key(r, c), value);
  }

  getLastRow() {
    let max = 0;
    for (const key of this.cells.keys()) max = Math.max(max, parseInt(key.split(':')[0], 10));
    return max;
  }

  getLastColumn() {
    let max = 0;
    for (const key of this.cells.keys()) max = Math.max(max, parseInt(key.split(':')[1], 10));
    return max;
  }

  getRange(row, col, numRows = 1, numCols = 1) {
    return new FakeRange(this, row, col, numRows, numCols);
  }

  setFrozenRows() {}

  getMaxRows() {
    return Math.max(this.getLastRow(), 1000);
  }

  copyTo(target) {
    if (target && typeof target.insertSheet === 'function') {
      const copy = new FakeSheet(`Copy of ${this.name}`);
      for (const [key, value] of this.cells) copy.cells.set(key, value);
      target.sheets.push(copy);
      return copy;
    }
    return this;
  }

  appendRow(values) {
    const row = this.getLastRow() + 1;
    values.forEach((value, i) => this.setCell(row, i + 1, value));
  }
}

class FakeSpreadsheet {
  constructor() {
    this.sheets = [];
  }

  getSheets() { return this.sheets; }

  getSheetByName(name) {
    return this.sheets.find((sheet) => sheet.getName() === name) || null;
  }

  insertSheet(name) {
    const sheet = new FakeSheet(name);
    this.sheets.push(sheet);
    return sheet;
  }
}

function buildSheet(ss, name, rows) {
  const sheet = ss.insertSheet(name);
  rows.forEach((row, r) => {
    row.forEach((value, c) => {
      if (value !== null && value !== undefined && value !== '') sheet.setCell(r + 1, c + 1, value);
    });
  });
  return sheet;
}

/* ------------------------------------------------------------------ */
/* VM context                                                          */
/* ------------------------------------------------------------------ */

let uuidCounter = 0;
const logLines = [];
const ss = new FakeSpreadsheet();

const context = {
  SpreadsheetApp: {
    getActiveSpreadsheet: () => ss,
    flush: () => {},
    getUi: () => ({ createMenu: () => ({ addItem: () => ({ addToUi: () => {} }) }) })
  },
  LockService: {
    getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} })
  },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: (text) => ({
      text,
      setMimeType() { return this; }
    })
  },
  Utilities: {
    getUuid: () => `uuid-${++uuidCounter}`
  },
  Logger: { log: (line) => logLines.push(line) },
  console
};

vm.createContext(context);
vm.runInContext(source, context, { filename: 'Code.gs' });

function callPost(payload) {
  const response = context.doPost({ postData: { contents: JSON.stringify(payload) } });
  return JSON.parse(response.text);
}

function callGet(params) {
  const response = context.doGet({ parameter: params || {} });
  return JSON.parse(response.text);
}

function ledgerRows() {
  const sheet = ss.getSheetByName('TallyLog');
  if (!sheet) return [];
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, 9).getValues();
}

/* ------------------------------------------------------------------ */
/* Fixture: the three real layouts                                     */
/* ------------------------------------------------------------------ */

function monthDays(year, monthIndex, count) {
  return Array.from({ length: count }, (_, i) => new Date(year, monthIndex, i + 1));
}

// Layout A: headers in row 1, days from row 2 (2025 and Jan-Jun 2026 tabs).
const november2025 = [
  ['Date', 'Food', 'Airtime', 'Transportation', 'Miscellaneous', 'Electricity', 'POS', 'Total for the Day'],
  [new Date(2025, 10, 1), '', 500, '', '', '', ''],
  [new Date(2025, 10, 2), '', '', '', '', '', ''],
  [new Date(2025, 10, 3), '', 500, '', '', '', ''],
  [new Date(2025, 10, 4), 1700, 1000, 300, 655, '', ''],
  [new Date(2025, 10, 5), '', 5000, '', 10000, 500, 1100],
  [new Date(2025, 10, 14), '', '', 300, 1100, '', 2100],
  [new Date(2025, 10, 15), 4500, '', 500, 96500, '', ''],
  [new Date(2025, 10, 30), 2900, '', '', 5000, '', 3150],
  ['TOTAL', '', '', '', '', '', '', 339343]
];

// Layout B: headers in row 5, summary rows 1-2 (July 2026 tab).
const july2026 = [
  ['Actual Spend', 10000, 0, 500, 0, 0, 0, 0, 5000],
  ['Target Budget', 10000, 5000, 15000, 20000, 10000, 20000],
  ['Remaining Balance', '', '', '', '', '', '', '', ''],
  ['', '', '', '', '', '', '', '', '', ''],
  ['Date', 'Food', 'Airtime', 'Transportation', 'Miscellaneous', 'Electricity', 'POS', 'Savings/Investments', 'Total for the Day', 'Notes'],
  [new Date(2026, 6, 1), '', '', 500, '', '', '', '', '=SUM(B6:H6)', ''],
  [new Date(2026, 6, 2), '', '', '', '', '', '', '', '=SUM(B7:H7)', ''],
  ['TOTAL', '', '', '', '', '', '', '', 500, '']
];

// Layout C: headers in row 6, days 7-37 (Aug 2026 onward, TEMPLATE).
const november2026 = [
  [new Date(2026, 10, 1)],
  ['Actual Spend', '=SUM(B7:B36)', '=SUM(C7:C36)', '=SUM(D7:D36)', '=SUM(E7:E36)', '=SUM(F7:F36)', '=SUM(G7:G36)', '=SUM(B2:G2)'],
  ['Target Budget', 30000, 15000, 10000, 20000, '', 2000, '=SUM(B3:G3)'],
  ['Remaining Balance', '', '', '', '', '', '', ''],
  ['', '', '', '', '', '', '', '', 'Daily Average Spend'],
  ['Date', 'FOOD', 'AIRTIME', 'TRANSPORTATION', 'MISCELLANEOUS', 'ELECTRICITY', 'POS', 'Total for the Day', 'INCOME', 'NOTES'],
  ...monthDays(2026, 10, 30).map((date, index) => {
    const row = new Array(10).fill('');
    row[0] = date;
    if (index === 1) { row[1] = '=200'; row[4] = 3000; row[5] = 2000; row[9] = 'market'; }
    if (index === 7) { row[4] = 500; row[9] = 'gas'; }
    if (index === 9) { row[2] = 100; }
    return row;
  }),
  ['TOTAL', '', '', '', '', '', '', '=SUM(H7:H36)', '=SUM(I7:I36)']
];

buildSheet(ss, 'NOVEMBER 2025', november2025);
buildSheet(ss, 'JULY 2026', july2026);
buildSheet(ss, 'NOVEMBER 2026', november2026);

// Mirror of the real TEMPLATE tab: 30 day rows, headers in row 6.
const template = [
  ['`'],
  ['Actual Spend', '=SUM(B7:B36)', '=SUM(C7:C36)', '=SUM(D7:D36)', '=SUM(E7:E36)', '=SUM(F7:F36)', '=SUM(G7:G36)', '=SUM(B2:G2)'],
  ['Target Budget', 30000, 15000, 10000, 20000, '', 2000, '=SUM(B3:G3)'],
  ['Remaining Balance'],
  [''],
  ['Date', 'FOOD', 'AIRTIME', 'TRANSPORTATION', 'MISCELLANEOUS', 'ELECTRICITY', 'POS', 'Total for the Day', 'INCOME', 'NOTES'],
  ...monthDays(2026, 8, 30).map((date) => [date]),
  ['TOTAL']
];
buildSheet(ss, 'TEMPLATE', template);

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('Backend: layout detection and backfill');

test('backfill imports all three layouts and skips the header rows', () => {
  const report = context.backfillLedger();
  const rows = ledgerRows();
  assert.equal(rows.length, 25, `expected 25 ledger rows, got ${rows.length}\n${report}`);
  assert.ok(report.includes('TOTAL IMPORTED: 25'), report);
});

test('returns the correct total for the 2025 layout (not H2, not day 1)', () => {
  const data = context.readMonthSheet(ss.getSheetByName('NOVEMBER 2025'), '2025-11');
  assert.equal(data.totalSpent, 137305);
  assert.equal(data.transactions.length, 19);
});

test('reads the July layout without mistaking the budget row for spending', () => {
  const data = context.readMonthSheet(ss.getSheetByName('JULY 2026'), '2026-07');
  assert.equal(data.totalSpent, 500);
  assert.equal(data.transactions[0].category, 'transport');
  assert.equal(data.budget.total, 10000 + 5000 + 15000 + 20000 + 10000 + 20000);
});

test('reads the November 2026 layout, including notes from column J', () => {
  const data = context.readMonthSheet(ss.getSheetByName('NOVEMBER 2026'), '2026-11');
  assert.equal(data.totalSpent, 5800);
  assert.equal(data.transactions.length, 5);
  const food = data.transactions.find((t) => t.category === 'food');
  assert.equal(food.note, 'market');
});

console.log('Backend: month resolution');

test('resolves 2026-11 to the 2026 tab, never the 2025 tab', () => {
  const key = context.resolveMonthParam(ss, context.parseMonthParam('2026-11'));
  assert.equal(key, '2026-11');
  const tab = context.findMonthSheet(ss, key);
  assert.equal(tab.getName(), 'NOVEMBER 2026');
});

test('a bare month name resolves to the current year when that tab exists', () => {
  const key = context.resolveMonthParam(ss, context.parseMonthParam('NOVEMBER'));
  assert.equal(key, '2026-11');
});

console.log('Backend: writes');

const foodId = 'tx_test_food_1';

test('batch add appends once, mirrors the cell, and returns a snapshot', () => {
  const res = callPost({
    action: 'add',
    month: '2026-11',
    entries: [
      { id: foodId, date: '2026-11-30', category: 'food', amount: 1000, note: 'lunch' },
      { id: 'tx_test_food_2', date: '2026-11-30', category: 'food', amount: 500, note: 'suya' }
    ]
  });
  assert.equal(res.status, 'success');
  assert.equal(res.accepted, 2);
  assert.equal(res.snapshot.totalSpent, 7300);
  assert.equal(res.snapshot.transactions.length, 7);
  const cell = ss.getSheetByName('NOVEMBER 2026').getCell(36, 2); // Nov 30 is row 36
  assert.equal(cell, '=1000+500', 'the formula keeps both purchases');
  assert.equal(res.mirror.ok, 2);
});

test('two purchases on one day leave one bullet line each in the notes cell', () => {
  const notes = ss.getSheetByName('NOVEMBER 2026').getCell(36, 10);
  assert.equal(notes, '• ₦1000: lunch\n• ₦500: suya');
});

test('the ledger month column is written as text, not a date', () => {
  const rows = ledgerRows();
  const newest = rows[rows.length - 1];
  assert.equal(newest[1], '2026-11');
});

test('readLedger recovers a month key from a legacy Date cell', () => {
  const sheet = ss.getSheetByName('TallyLog');
  const row = sheet.getLastRow();
  sheet.setCell(row, 2, new Date(2026, 10, 1));
  const ledger = context.readLedger(ss);
  assert.equal(ledger[ledger.length - 1].month, '2026-11');
  sheet.setCell(row, 2, '2026-11');
});

test('re-sending the same entries is idempotent', () => {
  const before = ledgerRows().length;
  const res = callPost({
    action: 'add',
    month: '2026-11',
    entries: [
      { id: foodId, date: '2026-11-30', category: 'food', amount: 1000, note: 'lunch' }
    ]
  });
  assert.equal(res.status, 'success');
  assert.equal(res.accepted, 0);
  assert.equal(res.duplicates, 1);
  assert.equal(ledgerRows().length, before);
  assert.equal(res.snapshot.totalSpent, 7300);
});

test('adding to a day cell that holds a manual formula preserves the trail', () => {
  const res = callPost({
    action: 'add',
    month: '2026-11',
    entries: [{ id: 'tx_test_formula', date: '2026-11-02', category: 'food', amount: 300, note: 'bread' }]
  });
  assert.equal(res.status, 'success');
  const cell = ss.getSheetByName('NOVEMBER 2026').getCell(8, 2);
  assert.equal(cell, '=200+300');
});

test('notes land in column J, never in the income column', () => {
  const sheet = ss.getSheetByName('NOVEMBER 2026');
  assert.equal(sheet.getCell(8, 9), '', 'income column untouched');
  assert.ok(String(sheet.getCell(8, 10)).includes('bread'), 'note written to J');
});

test('a month without a tab is created from TEMPLATE', () => {
  const res = callPost({
    action: 'add',
    month: '2026-12',
    entries: [{ id: 'tx_december', date: '2026-12-01', category: 'misc', amount: 250, note: 'test' }]
  });
  assert.equal(res.status, 'success');
  assert.equal(res.snapshot.totalSpent, 250);
  const sheet = ss.getSheetByName('DECEMBER 2026');
  assert.ok(sheet, 'DECEMBER 2026 should exist');
  assert.equal(sheet.getCell(7, 1).getDate(), 1, 'day 1 is row 7');
  assert.equal(sheet.getCell(7, 5), '=250', 'misc column mirrors the entry');
  assert.equal(sheet.getCell(38, 1), 'TOTAL', '31-day month puts TOTAL at row 38');
  assert.ok(
    res.snapshot.warnings.some((w) => w.includes('Created DECEMBER 2026')),
    JSON.stringify(res.snapshot.warnings)
  );
  assert.equal(res.mirror.ok, 1);
});

test('invalid entries are rejected without writing anything', () => {
  const before = ledgerRows().length;
  const res = callPost({
    action: 'add',
    month: '2026-11',
    entries: [{ id: 'bad', date: '30/11/2026', category: 'food', amount: 100 }]
  });
  assert.equal(res.status, 'error');
  assert.equal(ledgerRows().length, before);
});

console.log('Backend: delete');

test('delete soft-deletes, recomputes the mirror cell, and returns a snapshot', () => {
  const res = callPost({ action: 'delete', id: foodId });
  assert.equal(res.status, 'success');
  assert.equal(res.snapshot.totalSpent, 6600);
  const cell = ss.getSheetByName('NOVEMBER 2026').getCell(36, 2);
  assert.equal(cell, '=500', 'the mirror keeps the sibling purchase as a formula');
  const notes = ss.getSheetByName('NOVEMBER 2026').getCell(36, 10);
  assert.equal(notes, '• ₦500: suya');
});

test('deleting the same id twice is safe', () => {
  const res = callPost({ action: 'delete', id: foodId });
  assert.equal(res.status, 'success');
  assert.equal(res.snapshot.totalSpent, 6600);
});

test('deleting an unknown id is an explicit error', () => {
  const res = callPost({ action: 'delete', id: 'does-not-exist' });
  assert.equal(res.status, 'error');
  assert.match(res.message, /not found/i);
});

console.log('Backend: reads');

test('GET month returns only that month and the right total', () => {
  const res = callGet({ month: '2026-11' });
  assert.equal(res.status, 'success');
  assert.equal(res.snapshot.month, '2026-11');
  assert.equal(res.snapshot.totalSpent, 6600);
  assert.equal(res.snapshot.label, 'NOVEMBER 2026');
  assert.ok(res.snapshot.transactions.every((t) => t.month === '2026-11'));
});

test('GET month=ALL keeps years separate', () => {
  const res = callGet({ month: 'ALL' });
  assert.equal(res.status, 'success');
  const keys = res.months.map((m) => m.month);
  assert.ok(keys.includes('2025-11'));
  assert.ok(keys.includes('2026-11'));
  assert.ok(keys.includes('2026-07'));
  const nov2025 = res.months.find((m) => m.month === '2025-11');
  const nov2026 = res.months.find((m) => m.month === '2026-11');
  assert.notEqual(nov2025.totalSpent, nov2026.totalSpent);
});

test('GET without a month defaults to the current month', () => {
  const res = callGet({});
  assert.equal(res.status, 'success');
  assert.match(res.snapshot.month, /^\d{4}-\d{2}$/);
});

test('GET rejects a malformed month instead of returning zeros', () => {
  const res = callGet({ month: 'NOPE' });
  assert.equal(res.status, 'error');
  assert.match(res.message, /Unknown month/i);
});

test('ping reports connectivity without writing', () => {
  const before = ledgerRows().length;
  const res = callPost({ action: 'ping' });
  assert.equal(res.status, 'success');
  assert.equal(res.ledger, true);
  assert.equal(ledgerRows().length, before);
});

console.log('Backend: malformed input');

test('invalid JSON returns a JSON error, not an exception', () => {
  const res = JSON.parse(context.doPost({ postData: { contents: '{not json' } }).text);
  assert.equal(res.status, 'error');
});

test('unknown action is rejected', () => {
  const res = callPost({ action: 'drop_table' });
  assert.equal(res.status, 'error');
  assert.match(res.message, /Unknown action/);
});

console.log(`\n${passed} passed, ${process.exitCode ? 'with failures' : '0 failed'}`);
