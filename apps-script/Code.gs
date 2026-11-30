/**
 * TALLY — Google Apps Script backend
 *
 * Design rules:
 *  - TallyLog is the single source of truth for transactions (one row per purchase).
 *  - The monthly tab is a human-facing mirror, updated inside the same lock.
 *  - Every write happens under LockService; every POST returns the fresh month snapshot.
 *  - Month keys are YYYY-MM. Tab names carry the year ("NOVEMBER 2026") and are
 *    matched on the full name, never on a three-letter prefix.
 *  - No appendRow fallback: if a row/column cannot be found, return an error.
 *
 * Setup: Extensions > Apps Script > paste this file > Deploy > New deployment >
 * Web app > Execute as: Me > Who has access: Anyone. Then run backfillLedger()
 * once from the editor to import the existing monthly tabs.
 */

var LEDGER_SHEET_NAME = 'TallyLog';
var LEDGER_HEADERS = ['id', 'month', 'date', 'day', 'category', 'amount', 'note', 'created_at', 'deleted'];

var MONTH_NAMES = [
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'
];

var CATEGORY_KEYS = ['food', 'airtime', 'transport', 'misc', 'electricity', 'pos'];
var CATEGORY_LABELS = {
  food: 'Food',
  airtime: 'Airtime',
  transport: 'Transportation',
  misc: 'Miscellaneous',
  electricity: 'Electricity',
  pos: 'POS'
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function jsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function pad2(n) {
  var s = String(n);
  return s.length < 2 ? '0' + s : s;
}

function parseCurrencyNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  var s = String(val).replace(/[^\d.-]/g, '').trim();
  if (!s) return 0;
  var n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function round2(n) {
  return Number((Number(n) || 0).toFixed(2));
}

/** Realm-safe Date check (instanceof fails across VM/iframe boundaries). */
function isDateValue(value) {
  return value !== null && typeof value === 'object' && typeof value.getTime === 'function';
}

function normalizeCategoryKey(raw) {
  if (!raw) return 'misc';
  var c = String(raw).trim().toLowerCase();
  if (c.indexOf('food') !== -1 || c.indexOf('eat') !== -1 || c.indexOf('grocer') !== -1) return 'food';
  if (c.indexOf('airtime') !== -1 || c.indexOf('data') !== -1 || c.indexOf('recharge') !== -1) return 'airtime';
  if (c.indexOf('transport') !== -1 || c.indexOf('uber') !== -1 || c.indexOf('keke') !== -1 ||
      c.indexOf('bolt') !== -1 || c.indexOf('fuel') !== -1) return 'transport';
  if (c.indexOf('electric') !== -1 || c.indexOf('nepa') !== -1 || c.indexOf('light') !== -1 ||
      c.indexOf('meter') !== -1) return 'electricity';
  if (c.indexOf('pos') !== -1 || c.indexOf('atm') !== -1 || c.indexOf('withdraw') !== -1) return 'pos';
  return 'misc';
}

function categoryLabel(key) {
  return CATEGORY_LABELS[key] || 'Miscellaneous';
}

function emptyBreakdown() {
  return { food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0 };
}

/* ------------------------------------------------------------------ */
/* Month keys                                                          */
/* ------------------------------------------------------------------ */

function monthKey(year, monthIndex) {
  return String(year) + '-' + pad2(monthIndex + 1);
}

function monthLabel(key) {
  var parts = String(key).split('-');
  var idx = parseInt(parts[1], 10) - 1;
  if (idx < 0 || idx > 11) return String(key);
  return MONTH_NAMES[idx] + ' ' + parts[0];
}

/** Accepts 2026-11, NOVEMBER 2026, NOV 2026, NOVEMBER. Returns null when unparseable. */
function parseMonthParam(raw) {
  if (!raw) return null;
  var s = String(raw).trim().toUpperCase().replace(/\s+/g, ' ');

  var iso = s.match(/^(\d{4})-(\d{1,2})$/);
  if (iso) {
    var m = parseInt(iso[2], 10);
    if (m < 1 || m > 12) return null;
    return { key: iso[1] + '-' + pad2(m), year: parseInt(iso[1], 10), monthIndex: m - 1 };
  }

  var named = s.match(/^([A-Z]+)\s+(\d{4})$/);
  if (named) {
    var idx = MONTH_NAMES.indexOf(named[1]);
    if (idx === -1) {
      for (var i = 0; i < MONTH_NAMES.length; i++) {
        if (MONTH_NAMES[i].indexOf(named[1].substring(0, 3)) === 0) { idx = i; break; }
      }
    }
    if (idx === -1) return null;
    return { key: named[2] + '-' + pad2(idx + 1), year: parseInt(named[2], 10), monthIndex: idx };
  }

  var bare = s.match(/^([A-Z]{3,9})$/);
  if (bare) {
    var bi = MONTH_NAMES.indexOf(bare[1]);
    if (bi === -1) {
      for (var j = 0; j < MONTH_NAMES.length; j++) {
        if (MONTH_NAMES[j].indexOf(bare[1].substring(0, 3)) === 0) { bi = j; break; }
      }
    }
    if (bi === -1) return null;
    return { key: null, year: null, monthIndex: bi };
  }

  return null;
}

/** Resolves a bare month name to a real tab: current year first, else the latest year present. */
function resolveMonthParam(ss, parsed) {
  if (!parsed) return null;
  if (parsed.key) return parsed.key;
  var now = new Date();
  var thisYearKey = monthKey(now.getFullYear(), parsed.monthIndex);
  if (findMonthSheet(ss, thisYearKey)) return thisYearKey;

  var best = null;
  ss.getSheets().forEach(function (sheet) {
    var parsedName = monthKeyFromTabName(sheet.getName());
    if (parsedName && parsedName.monthIndex === parsed.monthIndex) {
      if (!best || parsedName.year > best.year) best = parsedName;
    }
  });
  return best ? monthKey(best.year, best.monthIndex) : thisYearKey;
}

function monthKeyFromTabName(name) {
  var s = String(name || '').trim().toUpperCase().replace(/\s+/g, ' ');
  var m = s.match(/^([A-Z]+)\s+(\d{4})$/);
  if (!m) return null;
  var idx = MONTH_NAMES.indexOf(m[1]);
  if (idx === -1) {
    for (var i = 0; i < MONTH_NAMES.length; i++) {
      if (MONTH_NAMES[i].indexOf(m[1].substring(0, 3)) === 0) { idx = i; break; }
    }
  }
  if (idx === -1) return null;
  return { year: parseInt(m[2], 10), monthIndex: idx, key: m[2] + '-' + pad2(idx + 1) };
}

function findMonthSheet(ss, key) {
  var target = parseMonthParam(key);
  if (!target) return null;
  var wantedYear = target.year;
  var wantedIdx = target.monthIndex;
  if (wantedYear === null) return null;

  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var parsed = monthKeyFromTabName(sheets[i].getName());
    if (parsed && parsed.year === wantedYear && parsed.monthIndex === wantedIdx) {
      return sheets[i];
    }
  }
  return null;
}

function monthTabs(ss) {
  var out = [];
  ss.getSheets().forEach(function (sheet) {
    var parsed = monthKeyFromTabName(sheet.getName());
    if (parsed) out.push({ sheet: sheet, key: parsed.key, year: parsed.year, monthIndex: parsed.monthIndex });
  });
  out.sort(function (a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : 0; });
  return out;
}

/* ------------------------------------------------------------------ */
/* Layout detection                                                    */
/* ------------------------------------------------------------------ */

function headerText(v) {
  return String(v === null || v === undefined ? '' : v).trim().toUpperCase();
}

function mapHeaderRow(rowValues) {
  var cols = {};
  for (var c = 0; c < rowValues.length; c++) {
    var h = headerText(rowValues[c]);
    if (!h) continue;
    var col = c + 1;
    if (!cols.date && (h === 'DATE' || h === 'DAY')) cols.date = col;
    else if (!cols.food && h.indexOf('FOOD') === 0) cols.food = col;
    else if (!cols.airtime && h.indexOf('AIRTIME') === 0) cols.airtime = col;
    else if (!cols.transport && h.indexOf('TRANSPORT') === 0) cols.transport = col;
    else if (!cols.misc && h.indexOf('MISC') === 0) cols.misc = col;
    else if (!cols.electricity && h.indexOf('ELECTRIC') === 0) cols.electricity = col;
    else if (!cols.pos && h === 'POS') cols.pos = col;
    else if (!cols.total && h.indexOf('TOTAL') !== -1 && h.indexOf('DAY') !== -1) cols.total = col;
    else if (!cols.income && h.indexOf('INCOME') === 0) cols.income = col;
    else if (!cols.notes && (h.indexOf('NOTE') === 0 || h.indexOf('COMMENT') === 0)) cols.notes = col;
  }
  return cols;
}

/**
 * Finds the header row by content, not by a fixed row number. The workbook has
 * three layouts: headers in row 1 (2025 and Jan-Jun 2026), row 5 (July 2026),
 * row 6 (August 2026 onward and TEMPLATE).
 */
function detectLayout(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 1) return null;
  var scanRows = Math.min(lastRow, 10);
  var scanCols = Math.min(Math.max(sheet.getLastColumn(), 9), 16);
  var values = sheet.getRange(1, 1, scanRows, scanCols).getValues();

  for (var r = 0; r < values.length; r++) {
    var cols = mapHeaderRow(values[r]);
    if (cols.date && cols.food) {
      return {
        headerRow: r + 1,
        cols: cols,
        totalRow: findTotalRow(sheet, r + 1, scanCols)
      };
    }
  }
  return null;
}

function findTotalRow(sheet, headerRow, scanCols) {
  var lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return headerRow + 32;
  var rows = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, 1).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (headerText(rows[i][0]) === 'TOTAL') return headerRow + 1 + i;
  }
  return headerRow + 32;
}

/** Reads one day number from a date/day cell. */
function parseDayCell(val) {
  if (val === null || val === undefined || val === '') return null;
  if (isDateValue(val)) return val.getDate();
  if (typeof val === 'number') {
    return val >= 1 && val <= 31 ? Math.floor(val) : null;
  }
  var m = String(val).match(/\b(\d{1,2})\b/);
  if (!m) return null;
  var n = parseInt(m[1], 10);
  return n >= 1 && n <= 31 ? n : null;
}

function isoDate(year, monthIndex, day) {
  return String(year) + '-' + pad2(monthIndex + 1) + '-' + pad2(day);
}

function noonTimestamp(year, monthIndex, day) {
  return new Date(year, monthIndex, day, 12, 0, 0).getTime();
}

/**
 * Reads a month tab into transactions. Totals are computed from the day cells,
 * never from H2, because H2 means different things in the three layouts.
 */
function readMonthSheet(sheet, key) {
  var layout = detectLayout(sheet);
  if (!layout) return null;

  var parsedKey = parseMonthParam(key);
  var year = parsedKey.year;
  var monthIndex = parsedKey.monthIndex;

  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), 9);
  var firstDataRow = layout.headerRow + 1;
  var lastDataRow = layout.totalRow > firstDataRow ? layout.totalRow - 1 : Math.min(lastRow, firstDataRow + 31);
  if (lastDataRow < firstDataRow) return null;

  var values = sheet.getRange(firstDataRow, 1, lastDataRow - firstDataRow + 1, lastCol).getValues();
  var transactions = [];
  var breakdown = emptyBreakdown();
  var seenDays = {};

  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    var day = parseDayCell(row[layout.cols.date - 1]);
    if (!day) continue;
    var note = layout.cols.notes && layout.cols.notes <= row.length
      ? String(row[layout.cols.notes - 1] === null || row[layout.cols.notes - 1] === undefined ? '' : row[layout.cols.notes - 1]).trim()
      : '';
    seenDays[day] = true;

    for (var ci = 0; ci < CATEGORY_KEYS.length; ci++) {
      var cat = CATEGORY_KEYS[ci];
      var col = layout.cols[cat];
      if (!col || col > row.length) continue;
      var amount = round2(parseCurrencyNumber(row[col - 1]));
      if (amount <= 0) continue;
      breakdown[cat] = round2(breakdown[cat] + amount);
      transactions.push({
        id: 'legacy_' + key + '_' + day + '_' + cat,
        month: key,
        date: isoDate(year, monthIndex, day),
        day: day,
        category: cat,
        categoryName: categoryLabel(cat),
        amount: amount,
        note: note,
        timestamp: noonTimestamp(year, monthIndex, day),
        legacy: true
      });
    }
  }

  var totalSpent = round2(CATEGORY_KEYS.reduce(function (sum, c) { return sum + breakdown[c]; }, 0));

  return {
    month: key,
    label: monthLabel(key),
    totalSpent: totalSpent,
    breakdown: breakdown,
    budget: readBudget(sheet, layout),
    transactions: transactions,
    dayCount: Object.keys(seenDays).length
  };
}

function readBudget(sheet, layout) {
  var budgetRow = layout.headerRow - 3;
  if (budgetRow < 1) return null;
  var label = headerText(sheet.getRange(budgetRow, 1).getValue());
  if (label.indexOf('BUDGET') === -1 && label.indexOf('TARGET') === -1) return null;

  var cells = sheet.getRange(budgetRow, 1, 1, Math.max(sheet.getLastColumn(), 9)).getValues()[0];
  var budget = {};
  var sum = 0;
  CATEGORY_KEYS.forEach(function (cat) {
    var col = layout.cols[cat];
    var amount = col ? round2(parseCurrencyNumber(cells[col - 1])) : 0;
    budget[cat] = amount;
    sum = round2(sum + amount);
  });
  budget.total = sum;
  return sum > 0 ? budget : null;
}

/* ------------------------------------------------------------------ */
/* Ledger                                                              */
/* ------------------------------------------------------------------ */

function ensureLedger(ss) {
  var sheet = ss.getSheetByName(LEDGER_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(LEDGER_SHEET_NAME);
    sheet.getRange(1, 1, 1, LEDGER_HEADERS.length).setValues([LEDGER_HEADERS]);
    sheet.getRange(1, 1, 1, LEDGER_HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  // Sheets silently turns "2026-11" into a date. Force the month column to text
  // so month keys survive a round trip.
  var maxRows = Math.max(sheet.getMaxRows() - 1, 1);
  sheet.getRange(2, 2, maxRows, 1).setNumberFormat('@');
  return sheet;
}

function readLedger(ss) {
  var sheet = ss.getSheetByName(LEDGER_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, LEDGER_HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (!row[0]) continue;
    out.push({
      rowNumber: i + 2,
      id: String(row[0]),
      month: monthCellToKey(row[1]),
      date: isDateValue(row[2])
        ? isoDate(row[2].getFullYear(), row[2].getMonth(), row[2].getDate())
        : String(row[2] || ''),
      day: parseInt(row[3], 10) || 0,
      category: normalizeCategoryKey(row[4]),
      amount: round2(parseCurrencyNumber(row[5])),
      note: String(row[6] || ''),
      created_at: isDateValue(row[7]) ? row[7].toISOString() : String(row[7] || ''),
      deleted: row[8] === true || headerText(row[8]) === 'TRUE'
    });
  }
  return out;
}

function appendLedgerRows(ss, entries) {
  if (!entries.length) return;
  var sheet = ensureLedger(ss);
  var rows = entries.map(function (entry) {
    return [
      entry.id,
      entry.month,
      entry.date,
      entry.day,
      entry.category,
      entry.amount,
      entry.note || '',
      entry.created_at || new Date().toISOString(),
      false
    ];
  });
  var start = sheet.getLastRow() + 1;
  // Text format first, otherwise Sheets parses "2026-11" as 1 November.
  sheet.getRange(start, 2, rows.length, 1).setNumberFormat('@');
  sheet.getRange(start, 1, rows.length, LEDGER_HEADERS.length).setValues(rows);
}

/**
 * The ledger's month column must read as "2026-11". Older rows were written
 * before the column was text-formatted and came back as Date objects.
 */
function monthCellToKey(value) {
  if (isDateValue(value)) return monthKey(value.getFullYear(), value.getMonth());
  var parsed = parseMonthParam(value);
  if (parsed && parsed.key) return parsed.key;
  return String(value || '');
}

/** One-off tidy-up: rewrite every month cell as YYYY-MM text. */
function repairLedgerMonths() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ensureLedger(ss);
    var last = sheet.getLastRow();
    if (last < 2) return 'Empty ledger';
    var values = sheet.getRange(2, 1, last - 1, LEDGER_HEADERS.length).getValues();
    var rows = values.map(function (row) {
      row[1] = monthCellToKey(row[1]);
      return row;
    });
    sheet.getRange(2, 2, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, rows.length, LEDGER_HEADERS.length).setValues(rows);
    SpreadsheetApp.flush();
    return 'Rewrote ' + rows.length + ' month cells as text';
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Mirror (month tab stays a human view of the ledger)                 */
/* ------------------------------------------------------------------ */

function findDayRow(sheet, layout, day) {
  var first = layout.headerRow + 1;
  var last = layout.totalRow > first ? layout.totalRow - 1 : first + 31;
  var rows = sheet.getRange(first, layout.cols.date, last - first + 1, 1).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (parseDayCell(rows[i][0]) === day) return first + i;
  }
  return 0;
}

/** The note cell reads like a receipt: one bullet line per purchase. */
function noteLine(amount, note) {
  var value = round2(amount);
  var amountText = value % 1 === 0 ? String(value) : value.toFixed(2);
  return '• ₦' + amountText + (note ? ': ' + note : '');
}

function columnLetter(col) {
  return String.fromCharCode(64 + col);
}

function previousBudget(ss, key) {
  var previous = null;
  monthTabs(ss).forEach(function (tab) {
    if (tab.key < key) previous = tab;
  });
  if (!previous) return null;
  var layout = detectLayout(previous.sheet);
  if (!layout) return null;
  var budget = readBudget(previous.sheet, layout);
  if (!budget) return null;
  return [budget.food || 0, budget.airtime || 0, budget.transport || 0, budget.misc || 0, budget.electricity || 0, budget.pos || 0];
}

/** Copies TEMPLATE and fills in the dates, formulas and budget for one month. */
function populateMonthTab(ss, sheet, key) {
  var parsed = parseMonthParam(key);
  var days = new Date(parsed.year, parsed.monthIndex + 1, 0).getDate();
  var first = 7;
  var last = first + days - 1;
  var totalRow = last + 1;
  var budget = previousBudget(ss, key) || [30000, 15000, 10000, 20000, 0, 2000];

  sheet.getRange(1, 1, totalRow + 2, 10).clearContent();

  // A 31-day month needs one more day row than the 30-day TEMPLATE block.
  if (days > 30) {
    try { sheet.getRange(36, 1, 1, 10).copyTo(sheet.getRange(37, 1, 1, 10), { formatOnly: true }); } catch (e) {}
  }

  sheet.getRange(1, 1).setValue(MONTH_NAMES[parsed.monthIndex]).setNumberFormat('@').setFontWeight('bold').setFontSize(14);

  sheet.getRange(2, 1).setValue('Actual Spend');
  for (var c = 0; c < 6; c++) {
    var col = columnLetter(2 + c);
    sheet.getRange(2, 2 + c).setValue('=SUM(' + col + first + ':' + col + last + ')');
  }
  sheet.getRange(2, 8).setValue('=SUM(B2:G2)');

  sheet.getRange(3, 1).setValue('Target Budget');
  for (c = 0; c < 6; c++) {
    if (budget[c]) sheet.getRange(3, 2 + c).setValue(budget[c]);
  }
  sheet.getRange(3, 8).setValue('=SUM(B3:G3)');

  sheet.getRange(4, 1).setValue('Remaining Balance');
  for (c = 0; c < 6; c++) {
    var letter = columnLetter(2 + c);
    sheet.getRange(4, 2 + c).setValue('=' + letter + '3-' + letter + '2');
  }
  sheet.getRange(4, 8).setValue('=H3-H2');

  sheet.getRange(2, 9).setValue('Net Savings');
  sheet.getRange(2, 10).setValue('=SUM(I' + first + ':I' + last + ')-H2');
  sheet.getRange(3, 9).setValue('Savings Goal');
  sheet.getRange(3, 10).setValue(20000);
  sheet.getRange(4, 9).setValue('Daily Average Spend');
  sheet.getRange(4, 10).setValue('=AVERAGEIF(H' + first + ':H' + last + ',">0")');
  sheet.getRange(5, 9).setValue('Projected Spend');
  sheet.getRange(5, 10).setValue('=J4*' + days);

  var headers = ['Date', 'FOOD', 'AIRTIME', 'TRANSPORTATION', 'MISCELLANEOUS', 'ELECTRICITY', 'POS', 'Total for the Day', 'INCOME', 'NOTES'];
  sheet.getRange(6, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(6, 1, 1, headers.length).setFontWeight('bold');

  for (var d = 0; d < days; d++) {
    var row = first + d;
    sheet.getRange(row, 1).setValue(new Date(parsed.year, parsed.monthIndex, d + 1));
    sheet.getRange(row, 8).setValue('=SUM(B' + row + ':G' + row + ')');
  }

  sheet.getRange(totalRow, 1).setValue('TOTAL').setFontWeight('bold');
  sheet.getRange(totalRow, 8).setValue('=SUM(H' + first + ':H' + last + ')');
  sheet.getRange(totalRow, 9).setValue('=SUM(I' + first + ':I' + last + ')');
  return sheet;
}

/** Returns the month tab, creating it from TEMPLATE when it does not exist. */
function ensureMonthTab(ss, key) {
  var existing = findMonthSheet(ss, key);
  if (existing) return existing;
  var parsed = parseMonthParam(key);
  if (!parsed || !parsed.key) return null;

  var template = ss.getSheetByName('TEMPLATE');
  var sheet = template ? template.copyTo(ss) : ss.insertSheet();
  sheet.setName(monthLabel(parsed.key));
  return populateMonthTab(ss, sheet, parsed.key);
}

/** Menu helper: create next month's tab ahead of time. */
function createNextMonthTab() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var now = new Date();
  var next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  var key = monthKey(next.getFullYear(), next.getMonth());
  var sheet = ensureMonthTab(ss, key);
  var message = sheet ? 'Ready: ' + sheet.getName() : 'Could not create the tab';
  Logger.log(message);
  return message;
}

function mirrorAdd(ss, key, entry) {
  var sheet = ensureMonthTab(ss, key);
  if (!sheet) return 'no-month-tab';
  var layout = detectLayout(sheet);
  if (!layout) return 'unrecognised-layout';
  var row = findDayRow(sheet, layout, entry.day);
  if (!row) return 'no-day-row';
  var col = layout.cols[entry.category];
  if (!col) return 'no-category-column';

  var cell = sheet.getRange(row, col);
  var formula = '';
  try { formula = cell.getFormula(); } catch (e) { formula = ''; }

  // Always leave a trail: ="500+1000", not a flattened 1500.
  var body = '';
  if (formula && /^=[0-9+\-*/().\s]+$/.test(formula)) {
    body = formula.slice(1).trim();
  } else {
    var current = round2(parseCurrencyNumber(cell.getValue()));
    if (current > 0) body = String(current);
  }
  cell.setValue('=' + (body ? body + '+' : '') + round2(entry.amount));

  if (entry.note && layout.cols.notes) {
    var noteCell = sheet.getRange(row, layout.cols.notes);
    var currentNote = String(noteCell.getValue() || '').trim();
    var line = noteLine(entry.amount, entry.note);
    if (currentNote.indexOf(line) === -1) {
      noteCell.setValue(currentNote ? currentNote + '\n' + line : line);
      noteCell.setWrap(true);
    }
  }
  return 'ok';
}

/** After a delete, rebuild the cell and its notes from the ledger. */
function mirrorRecompute(ss, key, day, category, ledger) {
  var sheet = findMonthSheet(ss, key);
  if (!sheet) return 'no-month-tab';
  var layout = detectLayout(sheet);
  if (!layout) return 'unrecognised-layout';
  var row = findDayRow(sheet, layout, day);
  if (!row) return 'no-day-row';
  var col = layout.cols[category];
  if (!col) return 'no-category-column';

  var amounts = [];
  var notes = [];
  ledger.forEach(function (entry) {
    if (!entry.deleted && entry.month === key && entry.day === day && entry.category === category) {
      amounts.push(entry.amount);
      if (entry.note) notes.push(noteLine(entry.amount, entry.note));
    }
  });

  sheet.getRange(row, col).setValue(amounts.length ? '=' + amounts.join('+') : '');
  if (layout.cols.notes) {
    var noteCell = sheet.getRange(row, layout.cols.notes);
    noteCell.setValue(notes.join('\n'));
    noteCell.setWrap(true);
  }
  return 'ok';
}

/* ------------------------------------------------------------------ */
/* Snapshot                                                            */
/* ------------------------------------------------------------------ */

function buildSnapshot(ss, key) {
  var ledger = readLedger(ss);
  var warnings = [];
  var transactions = [];
  var breakdown = emptyBreakdown();

  ledger.forEach(function (entry) {
    if (entry.deleted || entry.month !== key) return;
    breakdown[entry.category] = round2(breakdown[entry.category] + entry.amount);
    transactions.push({
      id: entry.id,
      month: entry.month,
      date: entry.date,
      day: entry.day,
      category: entry.category,
      categoryName: categoryLabel(entry.category),
      amount: entry.amount,
      note: entry.note,
      timestamp: entry.timestamp || noonTimestamp(
        parseInt(String(entry.date).slice(0, 4), 10),
        parseInt(String(entry.date).slice(5, 7), 10) - 1,
        entry.day
      )
    });
  });

  transactions.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return String(b.timestamp).localeCompare(String(a.timestamp));
  });

  var totalSpent = round2(CATEGORY_KEYS.reduce(function (sum, c) { return sum + breakdown[c]; }, 0));

  var sheet = findMonthSheet(ss, key);
  var budget = null;
  if (sheet) {
    var layout = detectLayout(sheet);
    if (layout) {
      budget = readBudget(sheet, layout);
      var mirror = readMonthSheet(sheet, key);
      if (mirror && Math.abs(mirror.totalSpent - totalSpent) > 1) {
        warnings.push(
          'The ' + monthLabel(key) + ' tab shows ' + mirror.totalSpent.toFixed(2) +
          ' but the ledger shows ' + totalSpent.toFixed(2) +
          '. Someone edited the tab directly, or the ledger was not backfilled.'
        );
      }
    }
  } else {
    warnings.push('No tab named "' + monthLabel(key) + '" exists yet. The ledger was updated; create the tab from TEMPLATE to keep the sheet view current.');
  }

  return {
    month: key,
    label: monthLabel(key),
    totalSpent: totalSpent,
    breakdown: breakdown,
    budget: budget,
    transactions: transactions,
    fetchedAt: new Date().toISOString(),
    warnings: warnings
  };
}

/* ------------------------------------------------------------------ */
/* POST                                                                */
/* ------------------------------------------------------------------ */

function doPost(e) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    locked = lock.tryLock(30000);
    if (!locked) {
      return jsonResponse({ status: 'error', message: 'The sheet is busy. Try again in a moment.' });
    }

    var contents = e && e.postData ? e.postData.contents : null;
    if (!contents) return jsonResponse({ status: 'error', message: 'No post data received' });

    var data;
    try { data = JSON.parse(contents); }
    catch (parseErr) { return jsonResponse({ status: 'error', message: 'Invalid JSON body' }); }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var action = data.action || 'add';

    if (action === 'ping') {
      var tabs = monthTabs(ss).length;
      return jsonResponse({ status: 'success', message: 'Connected', monthTabs: tabs, ledger: !!ss.getSheetByName(LEDGER_SHEET_NAME) });
    }
    if (action === 'add') return handleAdd(ss, data);
    if (action === 'delete') return handleDelete(ss, data);

    return jsonResponse({ status: 'error', message: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse({ status: 'error', message: String(err && err.message ? err.message : err) });
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (releaseErr) { /* nothing else to do */ }
    }
  }
}

function cleanEntry(raw, fallbackMonth) {
  var parsedMonth = parseMonthParam(raw.month) || parseMonthParam(fallbackMonth);
  if (!parsedMonth) throw new Error('Missing or invalid month for entry ' + (raw.id || ''));

  var date = raw.date ? String(raw.date).trim() : '';
  var dateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) throw new Error('Invalid date "' + date + '" for entry ' + (raw.id || ''));

  var day = parseInt(date.slice(8, 10), 10);
  var amount = round2(parseCurrencyNumber(raw.amount));
  if (!(amount > 0)) throw new Error('Amount must be greater than zero for entry ' + (raw.id || ''));

  var category = normalizeCategoryKey(raw.category);

  return {
    id: String(raw.id || '').trim(),
    month: parsedMonth.key,
    date: date,
    day: day,
    category: category,
    amount: amount,
    note: String(raw.note || '').slice(0, 500),
    created_at: raw.created_at || new Date().toISOString()
  };
}

function handleAdd(ss, data) {
  var rawEntries = Array.isArray(data.entries) ? data.entries : [data];
  var fallbackMonth = data.month;
  var entries = [];
  var rejected = [];

  rawEntries.forEach(function (raw) {
    try {
      var entry = cleanEntry(raw, fallbackMonth);
      if (!entry.id) entry.id = 'tx_' + Utilities.getUuid();
      entries.push(entry);
    } catch (err) {
      rejected.push(String(err.message || err));
    }
  });

  if (!entries.length) {
    return jsonResponse({ status: 'error', message: rejected.join('; ') || 'No valid entries' });
  }

  var ledger = readLedger(ss);
  var existing = {};
  ledger.forEach(function (entry) { existing[entry.id] = true; });

  var fresh = entries.filter(function (entry) { return !existing[entry.id]; });
  appendLedgerRows(ss, fresh);

  // A log into a brand-new month creates the tab from TEMPLATE instead of
  // falling back to appendRow (which the reader would never see).
  var createdMonths = [];
  fresh.forEach(function (entry) {
    if (!findMonthSheet(ss, entry.month)) {
      ensureMonthTab(ss, entry.month);
      if (createdMonths.indexOf(entry.month) === -1) createdMonths.push(entry.month);
    }
  });

  var mirrorResults = {};
  fresh.forEach(function (entry) {
    var result = mirrorAdd(ss, entry.month, entry);
    mirrorResults[result] = (mirrorResults[result] || 0) + 1;
  });

  SpreadsheetApp.flush();

  var primaryMonth = entries[0].month;
  var snapshot = buildSnapshot(ss, primaryMonth);

  if (createdMonths.length) {
    snapshot.warnings.push(
      'Created ' + createdMonths.map(monthLabel).join(', ') + ' from TEMPLATE for this entry.'
    );
  }

  return jsonResponse({
    status: 'success',
    accepted: fresh.length,
    duplicates: entries.length - fresh.length,
    rejected: rejected,
    mirror: mirrorResults,
    snapshot: snapshot
  });
}

function handleDelete(ss, data) {
  var id = String(data.id || '').trim();
  if (!id) return jsonResponse({ status: 'error', message: 'Missing id' });

  var ledger = readLedger(ss);
  var target = null;
  ledger.forEach(function (entry) { if (entry.id === id) target = entry; });

  if (!target) return jsonResponse({ status: 'error', message: 'Entry not found in the ledger. Refresh and try again.' });

  var monthKey = target.month;

  if (!target.deleted) {
    var sheet = ensureLedger(ss);
    sheet.getRange(target.rowNumber, LEDGER_HEADERS.indexOf('deleted') + 1).setValue(true);
    ledger.forEach(function (entry) { if (entry.id === id) entry.deleted = true; });
    mirrorRecompute(ss, target.month, target.day, target.category, ledger);
    SpreadsheetApp.flush();
  }

  return jsonResponse({ status: 'success', deleted: id, snapshot: buildSnapshot(ss, monthKey) });
}

/* ------------------------------------------------------------------ */
/* GET                                                                 */
/* ------------------------------------------------------------------ */

function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var rawMonth = e && e.parameter ? e.parameter.month : null;

    if (rawMonth && String(rawMonth).trim().toUpperCase() === 'ALL') {
      var ledger = readLedger(ss);
      var months = {};
      var transactions = [];

      ledger.forEach(function (entry) {
        if (entry.deleted) return;
        if (!months[entry.month]) {
          months[entry.month] = { month: entry.month, label: monthLabel(entry.month), totalSpent: 0, breakdown: emptyBreakdown() };
        }
        months[entry.month].totalSpent = round2(months[entry.month].totalSpent + entry.amount);
        months[entry.month].breakdown[entry.category] = round2(months[entry.month].breakdown[entry.category] + entry.amount);
        transactions.push({
          id: entry.id, month: entry.month, date: entry.date, day: entry.day,
          category: entry.category, categoryName: categoryLabel(entry.category),
          amount: entry.amount, note: entry.note, timestamp: entry.timestamp
        });
      });

      var list = Object.keys(months).sort().map(function (k) { return months[k]; });
      transactions.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });

      return jsonResponse({ status: 'success', months: list, transactions: transactions.slice(0, 3000) });
    }

    var parsed = rawMonth
      ? parseMonthParam(rawMonth)
      : { key: monthKey(new Date().getFullYear(), new Date().getMonth()), year: new Date().getFullYear(), monthIndex: new Date().getMonth() };
    if (!parsed) return jsonResponse({ status: 'error', message: 'Unknown month parameter: ' + rawMonth });
    var key = resolveMonthParam(ss, parsed);
    if (!key) return jsonResponse({ status: 'error', message: 'Unknown month parameter: ' + rawMonth });

    return jsonResponse({ status: 'success', snapshot: buildSnapshot(ss, key) });
  } catch (err) {
    return jsonResponse({ status: 'error', message: String(err && err.message ? err.message : err) });
  }
}

function doOptions() {
  return jsonResponse({ status: 'success' });
}

/* ------------------------------------------------------------------ */
/* One-time backfill                                                   */
/* ------------------------------------------------------------------ */

/**
 * Imports every month tab into TallyLog. Safe to re-run: ids are deterministic,
 * so existing rows are skipped.
 */
function backfillLedger() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureLedger(ss);

    var ledger = readLedger(ss);
    var existing = {};
    ledger.forEach(function (entry) { existing[entry.id] = true; });

    var pending = [];
    var report = [];

    monthTabs(ss).forEach(function (tab) {
      var data = readMonthSheet(tab.sheet, tab.key);
      if (!data) { report.push(tab.sheet.getName() + ': layout not recognised'); return; }
      var added = 0;
      data.transactions.forEach(function (tx) {
        if (existing[tx.id]) return;
        pending.push({
          id: tx.id, month: tx.month, date: tx.date, day: tx.day,
          category: tx.category, amount: tx.amount, note: tx.note,
          created_at: new Date().toISOString()
        });
        existing[tx.id] = true;
        added++;
      });
      report.push(tab.sheet.getName() + ': ' + added + ' row(s), total ' + data.totalSpent);
    });

    appendLedgerRows(ss, pending);
    SpreadsheetApp.flush();
    report.push('TOTAL IMPORTED: ' + pending.length);
    Logger.log(report.join('\n'));
    return report.join('\n');
  } finally {
    lock.releaseLock();
  }
}

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Tally')
      .addItem('Backfill ledger from month tabs', 'backfillLedger')
      .addItem('Repair ledger month column', 'repairLedgerMonths')
      .addItem("Create next month's tab", 'createNextMonthTab')
      .addToUi();
  } catch (err) { /* no UI context (triggers) */ }
}
