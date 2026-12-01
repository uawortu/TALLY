/**
 * TALLY — Google Apps Script backend
 *
 * Design rules:
 *  - TallyLog is the single source of truth for transactions (one row per purchase).
 *  - The monthly tab is a human-facing mirror, updated inside the same lock.
 *  - Every write happens under LockService; every POST returns the fresh month snapshot.
 *  - Month keys are YYYY-MM. Tab names carry the year ("NOVEMBER 2026") and are
 *    matched on the full name, never on a three-letter prefix.
 *  - Finished months are locked with sheet protection (see lockPastMonths). The
 *    script runs as the owner, so it can still write the mirror; only humans are
 *    stopped. The ledger is never protected.
 *  - No appendRow fallback: if a row/column cannot be found, return an error.
 *
 * Setup: Extensions > Apps Script > paste this file > Deploy > New deployment >
 * Web app > Execute as: Me > Who has access: Anyone. Then run backfillLedger()
 * once from the editor to import the existing monthly tabs, and run
 * lockPastMonths() once to close every finished month and install the daily
 * 01:00 lock trigger.
 */

var LEDGER_SHEET_NAME = 'TallyLog';
var LEDGER_HEADERS = ['id', 'month', 'date', 'day', 'category', 'amount', 'note', 'created_at', 'deleted', 'receipt'];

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
  } else {
    // Older ledgers predate the receipt column.
    var header = sheet.getRange(1, 1, 1, LEDGER_HEADERS.length).getValues()[0];
    if (header[LEDGER_HEADERS.length - 1] !== 'receipt') {
      sheet.getRange(1, LEDGER_HEADERS.length).setValue('receipt').setFontWeight('bold');
    }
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
      deleted: row[8] === true || headerText(row[8]) === 'TRUE',
      receipt: String(row[9] || '')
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
      false,
      entry.receipt || ''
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

  var clearTo = Math.max(totalRow + 2, 42);
  sheet.getRange(1, 1, clearTo, 10).clearContent();
  try { sheet.getRange(1, 1, clearTo, 10).clearNote(); } catch (e) { /* older API */ }
  try {
    sheet.getRange(1, 1, clearTo, 10).getMergedRanges().forEach(function (range) {
      if (range.getRow() > totalRow) range.breakApart();
    });
  } catch (e) { /* formatting only */ }

  // A 31-day month needs one more day row than the 30-day TEMPLATE block.
  if (days > 30) {
    try { sheet.getRange(36, 1, 1, 10).copyTo(sheet.getRange(37, 1, 1, 10), { formatOnly: true }); } catch (e) {}
  }

  sheet.getRange(1, 1)
    .setValue(new Date(parsed.year, parsed.monthIndex, 1))
    .setNumberFormat('mmmm yyyy')
    .setFontWeight('bold')
    .setFontSize(14);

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
    sheet.getRange(row, 1).setValue(new Date(parsed.year, parsed.monthIndex, d + 1)).setNumberFormat('dddd d');
    sheet.getRange(row, 8).setValue('=SUM(B' + row + ':G' + row + ')');
  }
  sheet.getRange(first, 2, days, 7).setNumberFormat('[$₦]#,##0.00');

  sheet.getRange(totalRow, 1).setValue('TOTAL').setFontWeight('bold');
  sheet.getRange(totalRow, 8).setValue('=SUM(H' + first + ':H' + last + ')').setNumberFormat('[$₦]#,##0.00');
  sheet.getRange(totalRow, 9).setValue('=SUM(I' + first + ':I' + last + ')').setNumberFormat('[$₦]#,##0.00');
  styleMonthTab(sheet);
  return sheet;
}

/**
 * Makes a month tab look like Tally: dark header band, frozen header, naira
 * formats, right-aligned amounts, a soft zebra and a tinted TOTAL row.
 * Formatting only — no values are read or written here.
 */
function trySetNumberFormat(range, format, sheetName) {
  try {
    range.setNumberFormat(format);
  } catch (err) {
    Logger.log('style ' + sheetName + ': number format skipped - ' + err.message);
  }
}

function styleMonthTab(sheet) {
  if (!sheet || typeof sheet.setFrozenRows !== 'function' || typeof sheet.setColumnWidth !== 'function') return;
  var layout = detectLayout(sheet);
  if (!layout) return;

  var lastCol = Math.max(sheet.getLastColumn(), 10);
  var first = layout.headerRow + 1;
  var last = layout.totalRow > first ? layout.totalRow - 1 : first + 30;

  sheet.getRange(1, 1).setFontSize(16).setFontWeight('bold').setFontColor('#0E1521');

  sheet
    .getRange(layout.headerRow, 1, 1, lastCol)
    .setBackground('#0E1521')
    .setFontColor('#E9EEF7')
    .setFontWeight('bold')
    .setFontSize(9)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(layout.headerRow, 28);

  sheet
    .getRange(first, 1, last - first + 1, lastCol)
    .setFontSize(10)
    .setVerticalAlignment('middle')
    .setFontColor('#1F2937');
  sheet.getRange(first, 1, last - first + 1, 1).setHorizontalAlignment('left');
  sheet.getRange(first, 2, last - first + 1, 7).setHorizontalAlignment('right');
  // A "typed column" (a Sheets table column) can refuse a number format. A
  // format is cosmetic, so skip it instead of aborting the whole tab.
  trySetNumberFormat(sheet.getRange(first, 2, last - first + 1, 6), '"₦"#,##0', sheet.getName());
  trySetNumberFormat(sheet.getRange(first, 8, last - first + 1, 1), '"₦"#,##0', sheet.getName());
  sheet.getRange(first, 8, last - first + 1, 1).setFontWeight('bold');

  for (var r = first; r <= last; r++) {
    sheet.getRange(r, 1, 1, lastCol).setBackground((r - first) % 2 === 0 ? '#FFFFFF' : '#F8FAFC');
  }

  sheet
    .getRange(layout.totalRow, 1, 1, lastCol)
    .setBackground('#ECFDF5')
    .setFontWeight('bold')
    .setFontColor('#065F46');
  trySetNumberFormat(sheet.getRange(layout.totalRow, 8, 1, 1), '"₦"#,##0', sheet.getName());

  try { sheet.setFrozenRows(layout.headerRow); } catch (freezeErr) {
    Logger.log('style ' + sheet.getName() + ': freeze skipped - ' + freezeErr.message);
  }
  sheet.setColumnWidth(1, 112);
  for (var c = 2; c <= 7; c++) sheet.setColumnWidth(c, 96);
  sheet.setColumnWidth(8, 112);
  sheet.setColumnWidth(9, 96);
  sheet.setColumnWidth(10, 220);
}

function styleAllMonthTabs() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var count = 0;
  monthTabs(ss).forEach(function (tab) {
    styleMonthTab(tab.sheet);
    count++;
  });
  var template = ss.getSheetByName('TEMPLATE');
  if (template) styleMonthTab(template);
  var message = 'Styled ' + count + ' month tab(s)' + (template ? ' and TEMPLATE' : '') + '.';
  Logger.log(message);
  return message;
}

/** Returns the month tab, creating it from TEMPLATE (or the newest month tab). */
function ensureMonthTab(ss, key) {
  var existing = findMonthSheet(ss, key);
  if (existing) return existing;
  var parsed = parseMonthParam(key);
  if (!parsed || !parsed.key) return null;

  var pattern = ss.getSheetByName('TEMPLATE');
  if (!pattern) {
    var tabs = monthTabs(ss);
    if (tabs.length) pattern = tabs[tabs.length - 1].sheet;
  }

  var sheet = pattern ? pattern.copyTo(ss) : ss.insertSheet();
  sheet.setName(monthLabel(parsed.key));
  return populateMonthTab(ss, sheet, parsed.key);
}

/**
 * Rebuilds an existing month tab's dates, ranges and formulas without touching
 * its formatting, then replays the ledger into it so nothing logged through the
 * app is lost.
 */
function rebuildMonthTab(key) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = findMonthSheet(ss, key);
  if (!sheet) return 'No tab for ' + monthLabel(key);
  populateMonthTab(ss, sheet, key);
  var restored = replayLedgerIntoMonth(ss, key);
  SpreadsheetApp.flush();
  return 'Rebuilt ' + sheet.getName() + ' (' + daysInMonthFor(key) + ' days, ' + restored + ' ledger cell(s) restored)';
}

/**
 * Writes every ledger entry for one month back into its mirror cells: the
 * formula trail and the bullet notes. Used after a rebuild.
 */
function replayLedgerIntoMonth(ss, key) {
  var sheet = findMonthSheet(ss, key);
  if (!sheet) return 0;
  var layout = detectLayout(sheet);
  if (!layout) return 0;

  var ledger = readLedger(ss);
  var cells = {};
  ledger.forEach(function (entry) {
    if (entry.deleted || entry.month !== key) return;
    var mapKey = entry.day + ':' + entry.category;
    if (!cells[mapKey]) cells[mapKey] = { day: entry.day, category: entry.category, amounts: [], notes: [] };
    cells[mapKey].amounts.push(entry.amount);
    if (entry.note) cells[mapKey].notes.push(noteLine(entry.amount, entry.note));
    if (entry.receipt) cells[mapKey].notes.push('receipt: ' + entry.receipt);
  });

  var written = 0;
  Object.keys(cells).forEach(function (mapKey) {
    var cell = cells[mapKey];
    var row = findDayRow(sheet, layout, cell.day);
    var col = layout.cols[cell.category];
    if (!row || !col) return;
    var range = sheet.getRange(row, col);
    range.setValue('=' + cell.amounts.join('+'));
    if (cell.notes.length) range.setNote(cell.notes.join('\n'));
    written++;
  });
  return written;
}

function rebuildCurrentMonthTab() {
  var now = new Date();
  return rebuildMonthTab(monthKey(now.getFullYear(), now.getMonth()));
}

function daysInMonthFor(key) {
  var parsed = parseMonthParam(key);
  return new Date(parsed.year, parsed.monthIndex + 1, 0).getDate();
}

/** Creates a run of months starting at startKey (YYYY-MM). */
function createMonthsFrom(startKey, count) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var start = parseMonthParam(startKey);
  if (!start || !start.key) return 'Invalid start month: ' + startKey;

  var report = [];
  for (var i = 0; i < count; i++) {
    var date = new Date(start.year, start.monthIndex + i, 1);
    var key = monthKey(date.getFullYear(), date.getMonth());
    var sheet = ensureMonthTab(ss, key);
    report.push((sheet ? sheet.getName() : key) + (sheet ? ' ok' : ' failed'));
  }
  SpreadsheetApp.flush();
  Logger.log(report.join('\n'));
  return report.join('\n');
}

/** One-off: create January to June 2027. */
function createFirstHalf2027() {
  return createMonthsFrom('2027-01', 6);
}

/** Rebuilds a run of months in place (keeps ledger entries, fixes structure). */
function repairMonthsFrom(startKey, count) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var start = parseMonthParam(startKey);
  if (!start || !start.key) return 'Invalid start month: ' + startKey;

  var report = [];
  for (var i = 0; i < count; i++) {
    var date = new Date(start.year, start.monthIndex + i, 1);
    var key = monthKey(date.getFullYear(), date.getMonth());
    var sheet = findMonthSheet(ss, key) || ensureMonthTab(ss, key);
    if (!sheet) { report.push(key + ' failed'); continue; }
    populateMonthTab(ss, sheet, key);
    var restored = replayLedgerIntoMonth(ss, key);
    report.push(sheet.getName() + ' ok (' + restored + ' cells)');
  }
  SpreadsheetApp.flush();
  Logger.log(report.join('\n'));
  return report.join('\n');
}

/** One-off: repair January to June 2027 after a generator fix. */
function repairFirstHalf2027() {
  return repairMonthsFrom('2027-01', 6);
}

/** Asks for a YYYY-MM month and rebuilds that tab's dates and formulas. */
function repairMonthTabPrompt() {
  var ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { ui = null; }

  // Running from the Apps Script editor has no UI; rebuild the current month
  // instead so the same button still does something useful.
  if (!ui || typeof ui.prompt !== 'function') {
    var fallback = rebuildCurrentMonthTab();
    Logger.log('No prompt available in this context. ' + fallback);
    return fallback;
  }

  var answer = ui.prompt(
    'Rebuild a month tab',
    'Type the month as YYYY-MM (for example 2026-12):',
    ui.ButtonSet.OK_CANCEL
  );
  if (answer.getSelectedButton() !== ui.Button.OK) return 'Cancelled';
  return rebuildMonthTab(answer.getResponseText().trim());
}

/** Creates the next six months, so a new month is never a surprise. */
function createMonthsAhead() {
  var now = new Date();
  var next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return createMonthsFrom(monthKey(next.getFullYear(), next.getMonth()), 6);
}

/**
 * Builds the TEMPLATE tab: a 31-day skeleton with the same headers, formulas
 * and budget layout the app writes into real months. Tally copies this tab
 * when a new month is needed, then fills in the dates and budget.
 */
function createTemplateTab() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('TEMPLATE');
  if (!sheet) sheet = ss.insertSheet('TEMPLATE');

  var first = 7;
  var last = 37;
  var totalRow = 38;

  sheet.getRange(1, 1, 42, 10).clearContent();
  try { sheet.getRange(1, 1, 42, 10).clearNote(); } catch (e) { /* older API */ }

  sheet.getRange(1, 1)
    .setValue('TEMPLATE')
    .setNumberFormat('@')
    .setFontWeight('bold')
    .setFontSize(14);
  try {
    sheet.getRange(1, 1).setNote(
      'Pattern tab for new months.\n' +
      'Tally copies this tab, fills in the dates, budget and formulas, then renames it (for example DECEMBER 2026).\n' +
      'Do not log into this tab.'
    );
  } catch (e) { /* notes are optional */ }

  sheet.getRange(2, 1).setValue('Actual Spend');
  for (var c = 0; c < 6; c++) {
    var col = columnLetter(2 + c);
    sheet.getRange(2, 2 + c).setValue('=SUM(' + col + first + ':' + col + last + ')');
  }
  sheet.getRange(2, 8).setValue('=SUM(B2:G2)');

  sheet.getRange(3, 1).setValue('Target Budget');
  var budget = [30000, 15000, 10000, 20000, 0, 2000];
  for (c = 0; c < 6; c++) if (budget[c]) sheet.getRange(3, 2 + c).setValue(budget[c]);
  sheet.getRange(3, 8).setValue('=SUM(B3:G3)');

  sheet.getRange(4, 1).setValue('Remaining Balance');
  for (c = 0; c < 6; c++) {
    var letter = columnLetter(2 + c);
    sheet.getRange(4, 2 + c).setValue('=' + letter + '3-' + letter + '2');
  }
  sheet.getRange(4, 8).setValue('=H3-H2');

  sheet.getRange(2, 9).setValue('Net Savings');
  sheet.getRange(2, 10).setValue('=SUM(I7:I37)-H2');
  sheet.getRange(3, 9).setValue('Savings Goal');
  sheet.getRange(3, 10).setValue(20000);
  sheet.getRange(4, 9).setValue('Daily Average Spend');
  sheet.getRange(4, 10).setValue('=AVERAGEIF(H7:H37,">0")');
  sheet.getRange(5, 9).setValue('Projected Spend');
  sheet.getRange(5, 10).setValue('=J4*31');

  var headers = ['Date', 'FOOD', 'AIRTIME', 'TRANSPORTATION', 'MISCELLANEOUS', 'ELECTRICITY', 'POS', 'Total for the Day', 'INCOME', 'NOTES'];
  sheet.getRange(6, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(6, 1, 1, headers.length).setFontWeight('bold');

  for (var day = 1; day <= 31; day++) {
    var row = first + day - 1;
    sheet.getRange(row, 1).setValue(day).setNumberFormat('0');
    sheet.getRange(row, 8).setValue('=SUM(B' + row + ':G' + row + ')');
  }
  sheet.getRange(first, 2, 31, 7).setNumberFormat('[$₦]#,##0.00');

  sheet.getRange(totalRow, 1).setValue('TOTAL').setFontWeight('bold');
  sheet.getRange(totalRow, 8).setValue('=SUM(H7:H37)').setNumberFormat('[$₦]#,##0.00');
  sheet.getRange(totalRow, 9).setValue('=SUM(I7:I37)').setNumberFormat('[$₦]#,##0.00');

  SpreadsheetApp.flush();
  Logger.log('TEMPLATE ready');
  return 'TEMPLATE ready (31 day rows, TOTAL at row 38)';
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

  if (entry.note) {
    // A real cell note (right-click > Insert note), not text in a column.
    var line = noteLine(entry.amount, entry.note);
    var existingNote = '';
    try { existingNote = String(cell.getNote() || '').trim(); } catch (e) { existingNote = ''; }
    if (existingNote.indexOf(line) === -1) {
      cell.setNote(existingNote ? existingNote + '\n' + line : line);
    }
  }
  if (entry.receipt) {
    // The note is plain text, so the link is shown in full: copyable, and the
    // app turns it into a tappable "receipt" chip.
    var receiptLine = 'receipt: ' + entry.receipt;
    var noteNow = '';
    try { noteNow = String(cell.getNote() || '').trim(); } catch (e) { noteNow = ''; }
    if (noteNow.indexOf(receiptLine) === -1) {
      cell.setNote(noteNow ? noteNow + '\n' + receiptLine : receiptLine);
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

  var cell = sheet.getRange(row, col);
  cell.setValue(amounts.length ? '=' + amounts.join('+') : '');
  cell.setNote(notes.join('\n'));
  return 'ok';
}

/* ------------------------------------------------------------------ */
/* Reconcile: adopt money typed straight into a month tab              */
/* ------------------------------------------------------------------ */

function ledgerCellSums(ledger, key) {
  var sums = {};
  ledger.forEach(function (entry) {
    if (entry.deleted || entry.month !== key) return;
    var mapKey = entry.day + ':' + entry.category;
    sums[mapKey] = round2((sums[mapKey] || 0) + entry.amount);
  });
  return sums;
}

/**
 * Compares one month tab with the ledger.
 *  - cell higher than the ledger  -> that money was typed by hand; adopt it as
 *    a ledger row ("typed in the sheet") so it shows up in the app.
 *  - cell lower than the ledger   -> never auto-delete; report it for review.
 * Adoption is idempotent: the adopted row makes the cell match, so a second
 * run finds nothing to do.
 */
function reconcileMonth(ss, key, adopt) {
  var sheet = findMonthSheet(ss, key);
  if (!sheet) return { status: 'error', message: 'No tab for ' + monthLabel(key) };
  var parsedSheet = readMonthSheet(sheet, key);
  if (!parsedSheet) return { status: 'error', message: 'Could not read ' + sheet.getName() };

  var parsedKey = parseMonthParam(key);
  var ledger = readLedger(ss);
  var sums = ledgerCellSums(ledger, key);
  var cells = {};
  parsedSheet.transactions.forEach(function (tx) {
    var mapKey = tx.day + ':' + tx.category;
    cells[mapKey] = round2((cells[mapKey] || 0) + tx.amount);
  });

  var existingIds = {};
  ledger.forEach(function (entry) { existingIds[entry.id] = true; });

  var adopted = [];
  var lower = [];
  var additions = [];
  var allKeys = {};
  Object.keys(cells).forEach(function (k) { allKeys[k] = true; });
  Object.keys(sums).forEach(function (k) { allKeys[k] = true; });

  Object.keys(allKeys).forEach(function (mapKey) {
    var parts = mapKey.split(':');
    var day = parseInt(parts[0], 10);
    var category = parts[1];
    var cell = cells[mapKey] || 0;
    var book = sums[mapKey] || 0;
    var diff = round2(cell - book);

    if (diff > 0.01) {
      var id = 'manual_' + key + '_' + day + '_' + category + '_' + Math.round(diff * 100);
      adopted.push({ day: day, category: category, categoryName: categoryLabel(category), amount: diff });
      if (adopt && !existingIds[id]) {
        additions.push({
          id: id,
          month: key,
          date: isoDate(parsedKey.year, parsedKey.monthIndex, day),
          day: day,
          category: category,
          amount: diff,
          note: 'typed in the sheet',
          created_at: new Date().toISOString(),
          receipt: ''
        });
        existingIds[id] = true;
      }
    } else if (diff < -0.01) {
      lower.push({
        day: day,
        category: category,
        categoryName: categoryLabel(category),
        cell: cell,
        ledger: book,
        difference: round2(book - cell)
      });
    }
  });

  var rebuilt = 0;
  if (adopt && additions.length) {
    appendLedgerRows(ss, additions);
    SpreadsheetApp.flush();
    rebuilt = replayLedgerIntoMonth(ss, key);
    SpreadsheetApp.flush();
  }

  return {
    status: 'success',
    month: key,
    label: monthLabel(key),
    adopted: adopted,
    lower: lower,
    rebuilt: rebuilt,
    snapshot: buildSnapshot(ss, key)
  };
}

function handleReconcile(ss, data) {
  var parsed = parseMonthParam(data.month) || parseMonthParam(currentMonthKey());
  if (!parsed) return jsonResponse({ status: 'error', message: 'Invalid month' });
  return jsonResponse(reconcileMonth(ss, parsed.key, data.adopt !== false));
}

/** Menu entry: adopt anything typed into the current month tab. */
function reconcileCurrentMonth() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var report = reconcileMonth(ss, currentMonthKey(), true);
  if (report.status !== 'success') {
    Logger.log(report.message);
    return report.message;
  }
  var message = report.label + ': adopted ' + report.adopted.length + ' typed entr' +
    (report.adopted.length === 1 ? 'y' : 'ies') +
    (report.lower.length ? ', ' + report.lower.length + ' cell(s) lower than the ledger (review)' : '') +
    ', rebuilt ' + report.rebuilt + ' cell(s).';
  Logger.log(message);
  return message;
}

/* ------------------------------------------------------------------ */
/* Repair: misfiled months and duplicate backfill rows                 */
/* ------------------------------------------------------------------ */

/**
 * One-off repair, safe to run more than once.
 *  1. A row whose month disagrees with its date is moved to the date's month.
 *  2. A legacy_* row that equals the sum of the app rows in the same cell is
 *     a backfill duplicate and is soft-deleted.
 * Only the months that actually changed are rebuilt, from the ledger.
 */
function repairLedgerData() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ensureLedger(ss);
    var last = sheet.getLastRow();
    if (last < 2) return 'Empty ledger';
    var width = LEDGER_HEADERS.length;
    var values = sheet.getRange(2, 1, last - 1, width).getValues();

    var rows = values.map(function (row) {
      return {
        id: String(row[0]),
        month: monthCellToKey(row[1]),
        date: isDateValue(row[2])
          ? isoDate(row[2].getFullYear(), row[2].getMonth(), row[2].getDate())
          : String(row[2] || ''),
        day: parseInt(row[3], 10) || 0,
        category: normalizeCategoryKey(row[4]),
        amount: round2(parseCurrencyNumber(row[5])),
        deleted: row[8] === true || headerText(row[8]) === 'TRUE'
      };
    });

    var byCell = {};
    rows.forEach(function (r, i) {
      if (r.deleted) return;
      var mapKey = r.month + '|' + r.day + '|' + r.category;
      if (!byCell[mapKey]) byCell[mapKey] = [];
      byCell[mapKey].push(i);
    });

    var duplicates = {};
    Object.keys(byCell).forEach(function (mapKey) {
      var idxs = byCell[mapKey];
      var legacy = idxs.filter(function (i) { return rows[i].id.indexOf('legacy_') === 0; });
      var app = idxs.filter(function (i) { return rows[i].id.indexOf('legacy_') !== 0; });
      if (!legacy.length || !app.length) return;
      var appSum = round2(app.reduce(function (sum, i) { return sum + rows[i].amount; }, 0));
      legacy.forEach(function (i) {
        if (Math.abs(rows[i].amount - appSum) < 0.01) duplicates[i] = true;
      });
    });

    var changedMonths = {};
    var moved = 0;
    var removed = 0;

    rows.forEach(function (r, i) {
      if (r.deleted) return;
      if (duplicates[i]) {
        values[i][8] = true;
        changedMonths[r.month] = true;
        removed++;
        return;
      }
      var dateMonth = r.date.slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(dateMonth) && r.month !== dateMonth) {
        values[i][1] = dateMonth;
        changedMonths[r.month] = true;
        changedMonths[dateMonth] = true;
        moved++;
      }
    });

    if (removed || moved) {
      sheet.getRange(2, 2, values.length, 1).setNumberFormat('@');
      sheet.getRange(2, 1, values.length, width).setValues(values);
      SpreadsheetApp.flush();

      Object.keys(changedMonths).sort().forEach(function (key) {
        rebuildMonthTab(key);
      });
    }

    var report = 'Removed ' + removed + ' duplicate backfill row(s); moved ' + moved +
      ' row(s) to the month of their date.' +
      (Object.keys(changedMonths).length ? ' Rebuilt: ' + Object.keys(changedMonths).sort().map(monthLabel).join(', ') + '.' : ' Nothing else to rebuild.');
    Logger.log(report);
    return report;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Physically removes ledger rows from `fromRow` to the last row, after making a
 * backup tab. Destructive by design, so it lives in the editor/menu only — the
 * public web app has no action that can delete rows.
 */
function purgeLedgerFromRow(fromRow) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ensureLedger(ss);
    var last = sheet.getLastRow();
    fromRow = parseInt(fromRow, 10);
    if (!fromRow || fromRow < 2 || fromRow > last) {
      return 'Nothing to purge. Give a row between 2 and ' + last + '.';
    }
    var count = last - fromRow + 1;

    var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
    var backup = sheet.copyTo(ss).setName('TallyLog_backup_' + stamp);

    var months = {};
    var values = sheet.getRange(fromRow, 1, count, LEDGER_HEADERS.length).getValues();
    values.forEach(function (row) {
      if (!row[0]) return;
      var key = monthCellToKey(row[1]) || String(row[2] || '').slice(0, 7);
      if (key) months[key] = true;
    });

    sheet.deleteRows(fromRow, count);
    SpreadsheetApp.flush();

    var rebuilt = [];
    Object.keys(months).sort().forEach(function (key) {
      if (findMonthSheet(ss, key)) rebuilt.push(rebuildMonthTab(key));
    });

    var report = 'Backed up to ' + backup.getName() + '. Deleted ' + count +
      ' ledger row(s) from row ' + fromRow + '. Rebuilt: ' +
      (rebuilt.length ? rebuilt.join('; ') : 'nothing') + '.';
    Logger.log(report);
    return report;
  } finally {
    lock.releaseLock();
  }
}

function purgeLedgerPrompt() {
  var ui = SpreadsheetApp.getUi();
  var response = ui.prompt(
    'Purge ledger rows',
    'Delete every TallyLog row from this row number to the end. A backup tab is created first.',
    ui.ButtonSet.OK_CANCEL
  );
  if (response.getSelectedButton() !== ui.Button.OK) return;
  var row = parseInt(String(response.getResponseText()).trim(), 10);
  if (!row || row < 2) {
    ui.alert('Enter a row number of 2 or more.');
    return;
  }
  ui.alert(purgeLedgerFromRow(row));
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
      receiptUrl: entry.receipt || '',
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
    if (action === 'upload') return handleUpload(data);
    if (action === 'reconcile') return handleReconcile(ss, data);
    if (action === 'setBudget') return handleSetBudget(ss, data);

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
  var date = raw.date ? String(raw.date).trim() : '';
  var dateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) throw new Error('Invalid date "' + date + '" for entry ' + (raw.id || ''));

  // The date decides the month. A stale "viewing" month from the client must
  // never file a December purchase under November again.
  var monthFromDate = date.slice(0, 7);
  var parsedMonth = parseMonthParam(monthFromDate) || parseMonthParam(raw.month) || parseMonthParam(fallbackMonth);
  if (!parsedMonth) throw new Error('Missing or invalid month for entry ' + (raw.id || ''));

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
    created_at: raw.created_at || new Date().toISOString(),
    receipt: String(raw.receiptUrl || raw.receipt || '').slice(0, 500)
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
    var result;
    try {
      result = mirrorAdd(ss, entry.month, entry);
    } catch (err) {
      // The ledger row is already saved; a mirror failure must never lose it.
      result = 'mirror-error';
      Logger.log('mirrorAdd failed for ' + entry.month + ': ' + (err && err.message ? err.message : err));
    }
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
    try {
      mirrorRecompute(ss, target.month, target.day, target.category, ledger);
    } catch (err) {
      Logger.log('mirrorRecompute failed for ' + target.month + ': ' + (err && err.message ? err.message : err));
    }
    SpreadsheetApp.flush();
  }

  return jsonResponse({ status: 'success', deleted: id, snapshot: buildSnapshot(ss, monthKey) });
}

/* ------------------------------------------------------------------ */
/* Receipts (Google Drive)                                             */
/* ------------------------------------------------------------------ */

function folderIdFrom(raw) {
  var value = String(raw || '').trim();
  var match = value.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{10,}$/.test(value)) return value;
  return '';
}

function resolveReceiptFolder(raw) {
  var id = folderIdFrom(raw);
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* fall through */ }
  }
  var existing = DriveApp.getFoldersByName('Tally Receipts');
  return existing.hasNext() ? existing.next() : DriveApp.createFolder('Tally Receipts');
}

/**
 * Saves one receipt image to Drive and returns a link the PWA can render.
 * The folder comes from Settings (a Drive folder link); without one it uses
 * (and creates) "Tally Receipts" in My Drive.
 */
function handleUpload(data) {
  var raw = String(data.base64 || '');
  if (!raw) return jsonResponse({ status: 'error', message: 'No image received' });

  var match = raw.match(/^data:([^;]+);base64,([\s\S]*)$/);
  var mime = match ? match[1] : (data.mimeType || 'image/jpeg');
  var payload = (match ? match[2] : raw).replace(/\s/g, '');

  if (payload.length > 12 * 1024 * 1024) {
    return jsonResponse({ status: 'error', message: 'Image is too large (max ~9 MB after encoding)' });
  }

  var bytes;
  try { bytes = Utilities.base64Decode(payload); }
  catch (err) { return jsonResponse({ status: 'error', message: 'The photo could not be decoded. Try taking it again.' }); }

  // A 0-byte file used to be created silently and the link never opened.
  if (!bytes || bytes.length < 1024) {
    return jsonResponse({ status: 'error', message: 'The photo arrived empty (' + (bytes ? bytes.length : 0) + ' bytes). Try taking it again.' });
  }

  var folder;
  try { folder = resolveReceiptFolder(data.folderId || data.folderUrl); }
  catch (err) { return jsonResponse({ status: 'error', message: 'Cannot open the receipt folder: ' + err }); }

  var name = String(data.filename || ('receipt-' + new Date().toISOString().replace(/[:.]/g, '-') + '.jpg'));
  var file;
  try {
    var blob = Utilities.newBlob(bytes, mime, name);
    file = folder.createFile(blob);
  } catch (err) {
    return jsonResponse({ status: 'error', message: 'Could not save the image: ' + err });
  }

  var fileId = file.getId();
  var size = 0;
  try { size = file.getSize(); } catch (e) { size = bytes.length; }
  if (!size) {
    try { file.setTrashed(true); } catch (e) { /* ignore */ }
    return jsonResponse({ status: 'error', message: 'Drive saved a 0-byte photo, so it was discarded. Try again.' });
  }

  var shared = true;
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); }
  catch (e) { shared = false; }

  return jsonResponse({
    status: 'success',
    id: fileId,
    name: file.getName(),
    folder: folder.getName(),
    size: size,
    shared: shared,
    // /view is the link a person can actually open; uc?export=view often fails.
    url: 'https://drive.google.com/file/d/' + fileId + '/view',
    thumbnail: 'https://drive.google.com/thumbnail?id=' + fileId + '&sz=w1000'
  });
}

/**
 * Sets a month's budget from one total. The six category targets keep their
 * current proportions (or the template's shape when the row is empty), so the
 * breakdown stays meaningful while the total is whatever the month allows.
 */
function handleSetBudget(ss, data) {
  var parsed = parseMonthParam(data.month);
  if (!parsed) return jsonResponse({ status: 'error', message: 'Invalid month' });
  var hasSplit = !!data.split && typeof data.split === 'object';
  var total = round2(parseCurrencyNumber(data.total));
  if (!hasSplit && (!(total > 0) || total > 100000000)) {
    return jsonResponse({ status: 'error', message: 'Give a budget between ₦1 and ₦100,000,000.' });
  }

  var sheet = findMonthSheet(ss, parsed.key);
  if (!sheet) return jsonResponse({ status: 'error', message: 'No tab for ' + monthLabel(parsed.key) });
  var layout = detectLayout(sheet);
  if (!layout) return jsonResponse({ status: 'error', message: 'Unrecognised layout in ' + sheet.getName() });

  var row = layout.headerRow - 3;
  if (row < 1) return jsonResponse({ status: 'error', message: 'No budget row above the header in ' + sheet.getName() });

  // An explicit split (six category amounts) wins over the one-total path.
  if (hasSplit) {
    var exact = CATEGORY_KEYS.map(function (cat) {
      return Math.max(0, round2(parseCurrencyNumber(data.split[cat])));
    });
    var exactTotal = round2(exact.reduce(function (a, b) { return a + b; }, 0));
    if (!(exactTotal > 0) || exactTotal > 100000000) {
      return jsonResponse({ status: 'error', message: 'Give a budget between ₦1 and ₦100,000,000 in total.' });
    }
    CATEGORY_KEYS.forEach(function (cat, index) {
      var col = layout.cols[cat];
      if (col) sheet.getRange(row, col).setValue(exact[index]);
    });
    var totalColumn = layout.cols.total || 8;
    trySetNumberFormat(sheet.getRange(row, totalColumn), '[$₦]#,##0', sheet.getName());
    sheet.getRange(row, totalColumn).setValue('=SUM(B' + row + ':G' + row + ')');
    SpreadsheetApp.flush();
    var exactSnapshot = buildSnapshot(ss, parsed.key);
    return jsonResponse({ status: 'success', month: parsed.key, budget: exactSnapshot.budget, snapshot: exactSnapshot });
  }

  var current = CATEGORY_KEYS.map(function (cat) {
    var col = layout.cols[cat];
    return col ? Math.max(0, round2(parseCurrencyNumber(sheet.getRange(row, col).getValue()))) : 0;
  });
  var sum = current.reduce(function (a, b) { return a + b; }, 0);
  var ratios = sum > 0 ? current.map(function (v) { return v / sum; }) : [0.35, 0.2, 0.13, 0.26, 0, 0.06];

  // Largest-remainder rounding: the shares always add up to the total and
  // re-setting the same total reproduces the same split.
  var exact = ratios.map(function (ratio) { return total * ratio; });
  var split = exact.map(function (value) { return Math.floor(value); });
  var remainder = Math.round(total - split.reduce(function (a, b) { return a + b; }, 0));
  var order = exact
    .map(function (value, index) { return { index: index, fraction: value - Math.floor(value) }; })
    .sort(function (a, b) { return b.fraction - a.fraction; });
  for (var k = 0; k < remainder; k++) split[order[k % order.length].index] += 1;

  CATEGORY_KEYS.forEach(function (cat, index) {
    var col = layout.cols[cat];
    if (col) sheet.getRange(row, col).setValue(split[index]);
  });

  var totalCol = layout.cols.total || 8;
  sheet
    .getRange(row, totalCol)
    .setValue('=SUM(B' + row + ':G' + row + ')')
    .setNumberFormat('[$₦]#,##0');
  SpreadsheetApp.flush();

  var snapshot = buildSnapshot(ss, parsed.key);
  return jsonResponse({ status: 'success', month: parsed.key, budget: snapshot.budget, snapshot: snapshot });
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
          amount: entry.amount, note: entry.note, receiptUrl: entry.receipt || '', timestamp: entry.timestamp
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
    var occupied = {};
    ledger.forEach(function (entry) {
      existing[entry.id] = true;
      // A cell that already has a live ledger row is represented. Importing the
      // cell again would duplicate it — this is what broke November.
      if (!entry.deleted) occupied[entry.month + '|' + entry.day + '|' + entry.category] = true;
    });

    var pending = [];
    var report = [];
    var skippedCells = 0;

    monthTabs(ss).forEach(function (tab) {
      var data = readMonthSheet(tab.sheet, tab.key);
      if (!data) { report.push(tab.sheet.getName() + ': layout not recognised'); return; }
      var added = 0;
      var skipped = 0;
      data.transactions.forEach(function (tx) {
        if (existing[tx.id]) return;
        var cellKey = tx.month + '|' + tx.day + '|' + tx.category;
        if (occupied[cellKey]) { skipped++; skippedCells++; return; }
        pending.push({
          id: tx.id, month: tx.month, date: tx.date, day: tx.day,
          category: tx.category, amount: tx.amount, note: tx.note,
          created_at: new Date().toISOString()
        });
        existing[tx.id] = true;
        occupied[cellKey] = true;
        added++;
      });
      report.push(tab.sheet.getName() + ': ' + added + ' row(s), total ' + data.totalSpent +
        (skipped ? ' (' + skipped + ' cell(s) already in the ledger)' : ''));
    });

    appendLedgerRows(ss, pending);
    SpreadsheetApp.flush();
    report.push('TOTAL IMPORTED: ' + pending.length + (skippedCells ? ', SKIPPED (already present): ' + skippedCells : ''));
    Logger.log(report.join('\n'));
    return report.join('\n');
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Closed-month locks                                                  */
/* ------------------------------------------------------------------ */

/**
 * Once a month is over its tab is frozen with sheet protection, so a stray
 * keystroke (or a copied cell) cannot rewrite history.
 *
 * This never blocks Tally itself: the web app is deployed "Execute as: Me",
 * so the script runs with the owner's rights and writes through protection.
 * Only interactive edits are stopped, and the ledger — the real source of
 * truth — is not touched at all.
 */
var CLOSED_MONTH_DESCRIPTION = 'Closed month - read only. Tally still logs here through the ledger.';
var LOCK_TRIGGER_HANDLER = 'lockPastMonths';
var SPREADSHEET_ID_PROPERTY = 'TALLY_SPREADSHEET_ID';

/**
 * The sheet to work on. A time-driven trigger has no "active" spreadsheet, so
 * the id is remembered in script properties on the first menu/editor run.
 */
function tallySpreadsheet() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  var props = null;
  try { props = PropertiesService.getScriptProperties(); } catch (e) { props = null; }
  if (ss) {
    if (props) {
      try { props.setProperty(SPREADSHEET_ID_PROPERTY, ss.getId()); } catch (e) { /* read-only props: ignore */ }
    }
    return ss;
  }
  var id = props ? props.getProperty(SPREADSHEET_ID_PROPERTY) : '';
  if (!id) throw new Error('No spreadsheet id stored yet — run lockPastMonths once from the sheet.');
  return SpreadsheetApp.openById(id);
}

function currentMonthKey() {
  var now = new Date();
  return monthKey(now.getFullYear(), now.getMonth());
}

function sheetProtection(sheet) {
  var existing = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  return existing.length ? existing[0] : sheet.protect();
}

/** True when the tab already has a real (not warning-only) sheet protection. */
function isMonthLocked(sheet) {
  var existing = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  for (var i = 0; i < existing.length; i++) {
    try { if (!existing[i].isWarningOnly()) return true; } catch (e) { return true; }
  }
  return false;
}

/** Locks one tab: no editors but the owner, no warning-only escape hatch. */
function lockTab(sheet) {
  var protection = sheetProtection(sheet);
  protection.setDescription(CLOSED_MONTH_DESCRIPTION);
  protection.setWarningOnly(false);
  try {
    if (protection.canDomainEdit && protection.canDomainEdit()) protection.setDomainEdit(false);
  } catch (e) { /* consumer account: no domain */ }
  try {
    var editors = protection.getEditors();
    if (editors && editors.length) protection.removeEditors(editors);
  } catch (e) { /* only reachable for the owner anyway */ }
  return protection;
}

function monthLockTriggerExists() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === LOCK_TRIGGER_HANDLER) return true;
  }
  return false;
}

/** Daily 01:00 check in the spreadsheet's own timezone. Safe to call repeatedly. */
function ensureMonthLockTrigger() {
  if (typeof ScriptApp === 'undefined') return false;
  if (monthLockTriggerExists()) return false;
  var timezone = 'Africa/Lagos';
  try { timezone = tallySpreadsheet().getSpreadsheetTimeZone() || timezone; } catch (e) { /* keep default */ }
  ScriptApp.newTrigger(LOCK_TRIGGER_HANDLER)
    .timeBased()
    .inTimezone(timezone)
    .atHour(1)
    .everyDays(1)
    .create();
  return true;
}

/**
 * Locks every month tab before the current one. Idempotent: re-running only
 * tops up tabs that appeared later. The current and future tabs stay open.
 */
function lockPastMonths() {
  var ss = tallySpreadsheet();
  var current = currentMonthKey();
  var locked = [];
  var already = [];
  var open = [];
  var failed = [];

  monthTabs(ss).forEach(function (tab) {
    var name = tab.sheet.getName();
    if (tab.key >= current) { open.push(name); return; }
    var wasLocked = false;
    try { wasLocked = isMonthLocked(tab.sheet); } catch (e) { wasLocked = false; }
    try {
      lockTab(tab.sheet);
      if (wasLocked) already.push(name); else locked.push(name);
    } catch (err) {
      failed.push(name + ' (' + (err && err.message ? err.message : err) + ')');
    }
  });

  try { ensureMonthLockTrigger(); } catch (e) { /* trigger is a convenience, not a requirement */ }

  var lines = ['Open month: ' + monthLabel(current)];
  if (locked.length) lines.push('Locked now (' + locked.length + '): ' + locked.join(', '));
  if (already.length) lines.push('Already locked: ' + already.length + ' tab(s)');
  if (failed.length) lines.push('FAILED: ' + failed.join(', '));
  if (open.length) lines.push('Left editable: ' + open.join(', '));
  var message = lines.join('\n');
  Logger.log(message);
  return message;
}

/** Menu helper: unlock the tab you are looking at (mis-typed the past?). */
function unlockThisMonthTab() {
  var sheet = tallySpreadsheet().getActiveSheet();
  if (!monthKeyFromTabName(sheet.getName())) {
    var notMonth = 'Not a month tab: ' + sheet.getName();
    Logger.log(notMonth);
    return notMonth;
  }
  var protections = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  protections.forEach(function (protection) { protection.remove(); });
  var message = 'Unlocked ' + sheet.getName() + ' (' + protections.length + ' protection(s) removed)';
  Logger.log(message);
  return message;
}

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Tally')
      .addItem('Backfill ledger from month tabs', 'backfillLedger')
      .addItem('Repair ledger month column', 'repairLedgerMonths')
      .addItem('Repair ledger (duplicates + misfiled dates)', 'repairLedgerData')
      .addItem('Reconcile this month (adopt typed entries)', 'reconcileCurrentMonth')
      .addItem('Purge ledger rows from…', 'purgeLedgerPrompt')
      .addItem('Style month tabs', 'styleAllMonthTabs')
      .addItem("Rebuild this month's tab", 'rebuildCurrentMonthTab')
      .addItem("Rebuild a month's tab…", 'repairMonthTabPrompt')
      .addItem("Create next month's tab", 'createNextMonthTab')
      .addItem('Create next 6 months', 'createMonthsAhead')
      .addItem('Create Jan–Jun 2027', 'createFirstHalf2027')
      .addItem('Repair Jan–Jun 2027', 'repairFirstHalf2027')
      .addItem('Create TEMPLATE tab', 'createTemplateTab')
      .addSeparator()
      .addItem('Lock past months', 'lockPastMonths')
      .addItem('Unlock this month', 'unlockThisMonthTab')
      .addToUi();
  } catch (err) { /* no UI context (triggers) */ }
}
