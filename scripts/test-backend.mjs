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

/**
 * Sheets hands back the computed value for a formula cell. The fake keeps the
 * formula text (tests assert on it), so evaluate simple arithmetic on read.
 */
function evaluateCell(value) {
  if (typeof value !== 'string' || !/^\s*=/.test(value)) return value;
  const body = value.replace(/^\s*=/, '').trim();
  if (!/^[0-9+\-*/().\s]+$/.test(body)) return value;
  try {
    const result = Function(`"use strict";return (${body})`)();
    return Number.isFinite(result) ? result : value;
  } catch (err) {
    return value;
  }
}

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

  getNote() {
    return this.sheet.getNote(this.row, this.col);
  }

  setNote(text) {
    this.sheet.setNote(this.row, this.col, text);
    return this;
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) row.push(evaluateCell(this.sheet.getCell(this.row + r, this.col + c)));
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

  clearNote() {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this.sheet.setNote(this.row + r, this.col + c, '');
    }
    return this;
  }

  getMergedRanges() { return []; }
  breakApart() { return this; }

  copyTo() { return this; }
}

class FakeProtection {
  constructor(sheet) {
    this.sheet = sheet;
    this.description = '';
    this.warningOnly = false;
    this.editors = ['owner@example.com'];
    this.domainEdit = false;
  }

  getDescription() { return this.description; }
  setDescription(text) { this.description = String(text); return this; }
  isWarningOnly() { return this.warningOnly; }

  setWarningOnly(flag) {
    this.warningOnly = !!flag;
    if (this.warningOnly) this.editors = [];
    return this;
  }

  canDomainEdit() { return false; }
  setDomainEdit(flag) { this.domainEdit = !!flag; return this; }
  getEditors() { return this.editors.slice(); }

  removeEditors(list) {
    this.editors = this.editors.filter((email) => !list.includes(email));
    return this;
  }

  remove() {
    this.removed = true;
    const index = this.sheet.protections.indexOf(this);
    if (index !== -1) this.sheet.protections.splice(index, 1);
  }
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.cells = new Map();
    this.notes = new Map();
    this.protections = [];
  }

  getName() { return this.name; }

  setName(name) {
    this.name = name;
    return this;
  }

  getProtections() { return this.protections.slice(); }

  protect() {
    const protection = new FakeProtection(this);
    this.protections.push(protection);
    return protection;
  }

  getNote(r, c) {
    return this.notes.get(`${r}:${c}`) || '';
  }

  setNote(r, c, text) {
    if (!text) this.notes.delete(`${r}:${c}`);
    else this.notes.set(`${r}:${c}`, text);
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
      for (const [key, value] of this.notes) copy.notes.set(key, value);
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
    this.activeSheet = null;
  }

  getSheets() { return this.sheets; }

  getActiveSheet() { return this.activeSheet || this.sheets[0]; }

  getSheetByName(name) {
    return this.sheets.find((sheet) => sheet.getName() === name) || null;
  }

  getSpreadsheetTimeZone() { return 'Africa/Lagos'; }

  getId() { return 'tally-test-sheet'; }

  insertSheet(name) {
    const sheet = new FakeSheet(name);
    this.sheets.push(sheet);
    if (!this.activeSheet) this.activeSheet = sheet;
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
const driveFiles = [];

const receiptFolder = {
  name: 'Tally Receipts',
  getName() { return this.name; },
  createFile(blob) {
    const file = {
      id: `file-${driveFiles.length + 1}`,
      name: blob.name,
      bytes: blob.bytes,
      mimeType: blob.mimeType,
      shared: '',
      getId() { return this.id; },
      getName() { return this.name; },
      setSharing(access) { this.shared = access; return this; }
    };
    driveFiles.push(file);
    return file;
  }
};

const scriptTriggers = [];
const lastMenu = { current: null };
const scriptProperties = new Map();

const context = {
  SpreadsheetApp: {
    ProtectionType: { RANGE: 'RANGE', SHEET: 'SHEET' },
    getActiveSpreadsheet: () => ss,
    openById: (id) => (id === ss.getId() ? ss : null),
    flush: () => {},
    getUi: () => ({
      createMenu: (title) => {
        const menu = {
          title,
          items: [],
          addItem(caption, handler) { this.items.push({ caption, handler }); return this; },
          addSeparator() { this.items.push({ separator: true }); return this; },
          addToUi() { this.rendered = true; return this; }
        };
        lastMenu.current = menu;
        return menu;
      }
    })
  },
  ScriptApp: {
    getProjectTriggers: () => scriptTriggers,
    newTrigger: (handler) => {
      const builder = {
        timeBased() { return builder; },
        inTimezone() { return builder; },
        atHour() { return builder; },
        everyDays() { return builder; },
        create() {
          const trigger = { getHandlerFunction: () => handler };
          scriptTriggers.push(trigger);
          return trigger;
        }
      };
      return builder;
    }
  },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => (scriptProperties.has(key) ? scriptProperties.get(key) : null),
      setProperty: (key, value) => { scriptProperties.set(key, String(value)); },
      deleteProperty: (key) => { scriptProperties.delete(key); }
    })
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
    getUuid: () => `uuid-${++uuidCounter}`,
    base64Decode: (text) => Buffer.from(text, 'base64'),
    newBlob: (bytes, mimeType, name) => ({ bytes, mimeType, name })
  },
  DriveApp: {
    Access: { ANYONE_WITH_LINK: 'anyone_with_link' },
    Permission: { VIEW: 'view' },
    getFolderById: () => receiptFolder,
    getFoldersByName: () => ({ hasNext: () => true, next: () => receiptFolder }),
    createFolder: () => receiptFolder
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
  return sheet.getRange(2, 1, last - 1, 10).getValues();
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

test('two purchases on one day leave one bullet line each in the cell note', () => {
  const sheet = ss.getSheetByName('NOVEMBER 2026');
  assert.equal(sheet.getNote(36, 2), '• ₦1000: lunch\n• ₦500: suya');
  assert.equal(sheet.getCell(36, 10), '', 'the NOTES column is not used');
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

test('notes are attached to the cell, never written into the income column', () => {
  const sheet = ss.getSheetByName('NOVEMBER 2026');
  assert.equal(sheet.getCell(8, 9), '', 'income column untouched');
  assert.ok(String(sheet.getNote(8, 2)).includes('bread'), 'note attached to B8');
  assert.equal(sheet.getCell(8, 10), 'market', 'NOTES column left as it was');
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
  const note = ss.getSheetByName('NOVEMBER 2026').getNote(36, 2);
  assert.equal(note, '• ₦500: suya');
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

test('rebuilding a month keeps the ledger entries in the cells', () => {
  const message = context.rebuildMonthTab('2026-11');
  assert.match(message, /ledger cell\(s\) restored/);
  const sheet = ss.getSheetByName('NOVEMBER 2026');
  assert.equal(sheet.getCell(36, 2), '=500', 'day 30 food rebuilt from the ledger');
  assert.equal(sheet.getNote(36, 2), '• ₦500: suya');
  assert.equal(context.buildSnapshot(ss, '2026-11').totalSpent, 6600);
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

console.log('Backend: receipts');

test('an upload saves the image to Drive and returns a renderable link', () => {
  const res = callPost({
    action: 'upload',
    base64: 'data:image/jpeg;base64,' + Buffer.alloc(2048, 7).toString('base64'),
    folderUrl: 'https://drive.google.com/drive/folders/abcdefghijklmnop',
    filename: 'lunch.jpg'
  });
  assert.equal(res.status, 'success');
  assert.equal(res.folder, 'Tally Receipts');
  assert.equal(res.url, 'https://drive.google.com/file/d/file-1/view');
  assert.equal(res.size, 2048);
  assert.equal(res.shared, true);
  assert.equal(driveFiles.length, 1);
  assert.equal(driveFiles[0].name, 'lunch.jpg');
  assert.equal(driveFiles[0].shared, 'anyone_with_link');
});

test('an upload rejects an empty photo instead of creating a 0-byte file', () => {
  const res = callPost({
    action: 'upload',
    base64: 'data:image/jpeg;base64,' + Buffer.from('tiny').toString('base64')
  });
  assert.equal(res.status, 'error');
  assert.match(res.message, /empty/i);
});

test('an entry keeps its receipt link through the ledger', () => {
  const upload = callPost({
    action: 'upload',
    base64: 'data:image/jpeg;base64,' + Buffer.alloc(2048, 9).toString('base64')
  });
  const res = callPost({
    action: 'add',
    month: '2027-03',
    entries: [{ id: 'tx_receipt', date: '2027-03-05', category: 'misc', amount: 50, note: 'with photo', receiptUrl: upload.url }]
  });
  const tx = res.snapshot.transactions.find((t) => t.id === 'tx_receipt');
  assert.ok(tx, 'entry returned');
  assert.equal(tx.receiptUrl, upload.url);
});

console.log('Backend: month tabs');

test('rebuildMonthTab fixes a tab cloned from the previous month', () => {
  const clone = ss.getSheetByName('NOVEMBER 2026').copyTo(ss);
  clone.setName('JANUARY 2027');
  assert.equal(clone.getCell(7, 1).getMonth(), 10, 'starts as a November copy');

  const message = context.rebuildMonthTab('2027-01');
  assert.match(message, /JANUARY 2027/);
  assert.equal(clone.getCell(7, 1).getMonth(), 0, 'day 1 is January');
  assert.equal(clone.getCell(7, 1).getDate(), 1);
  assert.equal(clone.getCell(38, 1), 'TOTAL', '31-day month');
  assert.equal(clone.getCell(2, 2), '=SUM(B7:B37)', 'food range includes day 31');
  assert.equal(clone.getCell(2, 10), '=SUM(I7:I37)-H2');
  assert.equal(clone.getCell(37, 8), '=SUM(B37:G37)', 'last day has a total formula');
});

test('a 28-day month has exactly one TOTAL row', () => {
  context.createMonthsFrom('2027-02', 1);
  const february = ss.getSheetByName('FEBRUARY 2027');
  assert.ok(february, 'FEBRUARY 2027 created');
  assert.equal(february.getCell(35, 1), 'TOTAL', 'TOTAL at row 35');
  assert.equal(february.getCell(38, 1), '', 'no leftover TOTAL at row 38');
  assert.equal(february.getCell(34, 1).getDate(), 28, 'last day is the 28th');
});

test('createTemplateTab builds a 31-day pattern with no leftover rows', () => {
  const message = context.createTemplateTab();
  assert.match(message, /TEMPLATE ready/);
  const sheet = ss.getSheetByName('TEMPLATE');
  assert.equal(sheet.getCell(1, 1), 'TEMPLATE');
  assert.equal(sheet.getCell(6, 1), 'Date');
  assert.equal(sheet.getCell(6, 8), 'Total for the Day');
  assert.equal(sheet.getCell(2, 2), '=SUM(B7:B37)');
  assert.equal(sheet.getCell(37, 1), 31, 'day 31 present');
  assert.equal(sheet.getCell(38, 1), 'TOTAL');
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

console.log('Backend: closed-month locks');

const currentKey = context.currentMonthKey();
const monthTabKeys = context.monthTabs(ss).map((tab) => tab.key);
const pastKeys = monthTabKeys.filter((key) => key < currentKey);
const openKeys = monthTabKeys.filter((key) => key >= currentKey);

function protectionOf(name) {
  const protections = ss.getSheetByName(name).getProtections('SHEET');
  return protections[0] || null;
}

test('every finished month is locked, the current and future months are not', () => {
  assert.ok(pastKeys.length >= 2, `fixture should have past months, got ${pastKeys.join(',')}`);
  context.lockPastMonths();
  pastKeys.forEach((key) => {
    const tab = context.findMonthSheet(ss, key);
    const protection = protectionOf(tab.getName());
    assert.ok(protection, `${tab.getName()} should be protected`);
    assert.equal(protection.isWarningOnly(), false, `${tab.getName()} must be a hard lock`);
    assert.equal(protection.getEditors().length, 0, `${tab.getName()} should have no editors but the owner`);
    assert.match(protection.getDescription(), /Closed month/);
  });
  openKeys.forEach((key) => {
    const tab = context.findMonthSheet(ss, key);
    assert.equal(protectionOf(tab.getName()), null, `${tab.getName()} must stay editable`);
  });
});

test('the ledger and TEMPLATE are never protected', () => {
  assert.equal(protectionOf('TallyLog'), null);
  assert.equal(protectionOf('TEMPLATE'), null);
});

test('re-running the lock is idempotent and reports what was already closed', () => {
  const report = context.lockPastMonths();
  assert.match(report, new RegExp(`Open month: ${context.monthLabel(currentKey)}`));
  pastKeys.forEach((key) => {
    const tab = context.findMonthSheet(ss, key);
    assert.equal(tab.getProtections('SHEET').length, 1, `${tab.getName()} must keep one protection`);
  });
  assert.match(report, /Already locked/);
});

test('one daily trigger is installed, and only one', () => {
  context.ensureMonthLockTrigger();
  context.ensureMonthLockTrigger();
  const handlers = scriptTriggers.map((trigger) => trigger.getHandlerFunction());
  assert.deepEqual(handlers, ['lockPastMonths']);
});

test('a late entry into a locked month still reaches the ledger and the mirror', () => {
  const lockedKey = pastKeys[0];
  const tab = context.findMonthSheet(ss, lockedKey);
  const before = ledgerRows().length;
  const res = callPost({
    action: 'add',
    month: lockedKey,
    entries: [{ id: `tx_late_${lockedKey}`, date: `${lockedKey}-01`, category: 'food', amount: 111, note: 'late capture' }]
  });
  assert.equal(res.status, 'success');
  assert.equal(res.mirror.ok, 1, JSON.stringify(res.mirror));
  assert.equal(ledgerRows().length, before + 1);
  assert.ok(
    String(tab.getCell(2, 2)).includes('111'),
    `mirror cell should carry the amount, got ${tab.getCell(2, 2)}`
  );
});

test('the daily trigger still finds the sheet with no window open', () => {
  const open = context.SpreadsheetApp.getActiveSpreadsheet;
  context.SpreadsheetApp.getActiveSpreadsheet = () => null;
  try {
    const report = context.lockPastMonths();
    assert.match(report, /Open month/);
    assert.match(report, /Already locked/);
    assert.equal(scriptProperties.get('TALLY_SPREADSHEET_ID'), 'tally-test-sheet');
  } finally {
    context.SpreadsheetApp.getActiveSpreadsheet = open;
  }
});

test('the menu offers the lock and an escape hatch, and unlock really unlocks', () => {
  context.onOpen();
  const menu = lastMenu.current;
  const handlers = menu.items.filter((item) => item.handler).map((item) => item.handler);
  assert.ok(handlers.includes('lockPastMonths'), handlers.join(','));
  assert.ok(handlers.includes('unlockThisMonthTab'), handlers.join(','));

  const tab = context.findMonthSheet(ss, pastKeys[0]);
  ss.activeSheet = tab;
  const message = context.unlockThisMonthTab();
  assert.match(message, /Unlocked/);
  assert.equal(tab.getProtections('SHEET').length, 0);
});

console.log('Backend: month follows the date');

test('an entry dated December is filed in December even when the client says November', () => {
  const res = callPost({
    action: 'add',
    month: '2026-11',
    entries: [{ id: 'tx_dec_test', date: '2027-07-01', category: 'food', amount: 1000, note: 'cakes' }]
  });
  assert.equal(res.status, 'success');
  assert.equal(res.snapshot.month, '2027-07');
  assert.equal(res.snapshot.totalSpent, 1000);
  assert.ok(ss.getSheetByName('JULY 2027'), 'July tab was created');
});

console.log('Backend: reconcile adopts money typed into a tab');

buildSheet(ss, 'OCTOBER 2026', [
  [new Date(2026, 9, 1)],
  ['Actual Spend', '=SUM(B7:B37)'],
  ['Target Budget'],
  [''],
  [''],
  ['Date', 'FOOD', 'AIRTIME', 'TRANSPORTATION', 'MISCELLANEOUS', 'ELECTRICITY', 'POS', 'Total for the Day', 'INCOME', 'NOTES'],
  ...monthDays(2026, 9, 31).map((date) => [date]),
  ['TOTAL']
]);

test('a cell higher than the ledger is adopted as one entry', () => {
  callPost({
    action: 'add',
    month: '2026-10',
    entries: [{ id: 'tx_oct_food', date: '2026-10-03', category: 'food', amount: 500, note: 'bread' }]
  });
  // Someone types over the cell: 1500 instead of the mirrored 500.
  ss.getSheetByName('OCTOBER 2026').setCell(9, 2, 1500);

  const report = context.reconcileMonth(ss, '2026-10', true);
  assert.equal(report.status, 'success');
  assert.equal(report.adopted.length, 1);
  assert.equal(report.adopted[0].amount, 1000);
  assert.equal(report.snapshot.totalSpent, 1500);

  const adopted = ledgerRows().find((row) => String(row[0]).indexOf('manual_2026-10_3_food') === 0);
  assert.ok(adopted, 'the typed amount became a ledger row');
  assert.equal(adopted[6], 'typed in the sheet');
  assert.equal(ss.getSheetByName('OCTOBER 2026').getCell(9, 2), '=500+1000');
});

test('running reconcile again adopts nothing', () => {
  const report = context.reconcileMonth(ss, '2026-10', true);
  assert.equal(report.adopted.length, 0);
  assert.equal(report.snapshot.totalSpent, 1500);
});

test('a cell lower than the ledger is reported, never deleted', () => {
  ss.getSheetByName('OCTOBER 2026').setCell(9, 2, 200);
  const report = context.reconcileMonth(ss, '2026-10', true);
  assert.equal(report.adopted.length, 0);
  assert.equal(report.lower.length, 1);
  assert.equal(report.lower[0].difference, 1300);
  assert.equal(report.snapshot.totalSpent, 1500, 'the ledger still has both rows');
});

console.log('Backend: ledger repair');

test('repair removes a duplicate backfill row and moves a misfiled date', () => {
  buildSheet(ss, 'AUGUST 2026', [
    [new Date(2026, 7, 1)],
    ['Actual Spend'],
    ['Target Budget'],
    [''],
    [''],
    ['Date', 'FOOD', 'AIRTIME', 'TRANSPORTATION', 'MISCELLANEOUS', 'ELECTRICITY', 'POS', 'Total for the Day', 'INCOME', 'NOTES'],
    ...monthDays(2026, 7, 31).map((date) => [date]),
    ['TOTAL']
  ]);
  buildSheet(ss, 'SEPTEMBER 2026', [
    [new Date(2026, 8, 1)],
    ['Actual Spend'],
    ['Target Budget'],
    [''],
    [''],
    ['Date', 'FOOD', 'AIRTIME', 'TRANSPORTATION', 'MISCELLANEOUS', 'ELECTRICITY', 'POS', 'Total for the Day', 'INCOME', 'NOTES'],
    ...monthDays(2026, 8, 30).map((date) => [date]),
    ['TOTAL']
  ]);

  context.appendLedgerRows(ss, [
    { id: 'legacy_2026-08_5_food', month: '2026-08', date: '2026-08-05', day: 5, category: 'food', amount: 1500, note: 'bread; egg' },
    { id: 'tx_aug_1', month: '2026-08', date: '2026-08-05', day: 5, category: 'food', amount: 500, note: 'bread' },
    { id: 'tx_aug_2', month: '2026-08', date: '2026-08-05', day: 5, category: 'food', amount: 1000, note: 'egg' },
    { id: 'tx_misfiled', month: '2026-08', date: '2026-09-07', day: 7, category: 'misc', amount: 200, note: 'bolt' }
  ]);

  const report = context.repairLedgerData();
  assert.match(report, /Removed 1 duplicate/);
  assert.match(report, /moved 1 row/);

  const rows = ledgerRows();
  const legacy = rows.find((row) => row[0] === 'legacy_2026-08_5_food');
  assert.equal(legacy[8], true, 'the aggregate duplicate is soft-deleted');
  const moved = rows.find((row) => row[0] === 'tx_misfiled');
  assert.equal(moved[1], '2026-09');
});

console.log('Backend: monthly budget');

test('setting a budget scales the row and returns the new total', () => {
  const res = callPost({ action: 'setBudget', month: '2026-11', total: 60000 });
  assert.equal(res.status, 'success');
  assert.equal(res.budget.total, 60000);
  const sheet = ss.getSheetByName('NOVEMBER 2026');
  const cells = [2, 3, 4, 5, 6, 7].map((col) => Number(sheet.getCell(3, col)) || 0);
  assert.equal(cells.reduce((a, b) => a + b, 0), 60000, cells.join(','));
  assert.match(String(sheet.getCell(3, 8)), /^=SUM/);
});

test('a budget of zero is rejected instead of blanking the row', () => {
  const res = callPost({ action: 'setBudget', month: '2026-11', total: 0 });
  assert.equal(res.status, 'error');
  assert.match(res.message, /between/i);
});

test('setting the same total twice reproduces the same split', () => {
  const sheet = ss.getSheetByName('NOVEMBER 2026');
  const before = [2, 3, 4, 5, 6, 7].map((col) => Number(sheet.getCell(3, col)) || 0);
  callPost({ action: 'setBudget', month: '2026-11', total: 60000 });
  const after = [2, 3, 4, 5, 6, 7].map((col) => Number(sheet.getCell(3, col)) || 0);
  assert.deepEqual(after, before, `${before.join(',')} -> ${after.join(',')}`);
});

test('an explicit split writes all six category budgets', () => {
  const res = callPost({
    action: 'setBudget',
    month: '2026-11',
    split: { food: 25000, airtime: 12000, transport: 8000, misc: 15000, electricity: 3000, pos: 2000 },
  });
  assert.equal(res.status, 'success', res.message);
  assert.equal(res.budget.food, 25000);
  assert.equal(res.budget.electricity, 3000);
  assert.equal(res.budget.total, 65000);
});

console.log(`\n${passed} passed, ${process.exitCode ? 'with failures' : '0 failed'}`);
