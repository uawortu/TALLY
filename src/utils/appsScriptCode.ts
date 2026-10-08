export const SAMPLE_APPS_SCRIPT_CODE = `/**
 * TALLY ENGINE — GOOGLE APPS SCRIPT BACKEND
 * Paste this entire script into your Google Sheets Apps Script editor (Extensions > Apps Script).
 * 
 * Deployment / Update Instructions:
 * 1. Click "Deploy" > "Manage deployments".
 * 2. Click the edit pencil icon on your active deployment.
 * 3. Change "Version" to "New version".
 * 4. Ensure:
 *    - Execute as: "Me"
 *    - Who has access: "Anyone"
 * 5. Click "Deploy".
 */

var MONTH_NAMES = [
  "JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE",
  "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"
];

function padZero(num) {
  var s = String(num);
  return s.length < 2 ? "0" + s : s;
}

/**
 * Parses numeric currency strings like "₦30,000.00" or raw numbers into floats.
 */
function parseCurrencyNumber(val) {
  if (val === null || val === undefined || val === "") return 0;
  if (typeof val === "number") return isNaN(val) ? 0 : val;
  var s = String(val).replace(/[^\\d.-]/g, "").trim();
  if (!s) return 0;
  var n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

/**
 * Normalizes category names to standard keys.
 */
function normalizeCategoryKey(rawCat) {
  if (!rawCat) return "misc";
  var c = String(rawCat).trim().toLowerCase();
  if (c.indexOf("food") !== -1 || c.indexOf("eat") !== -1 || c.indexOf("grocer") !== -1) return "food";
  if (c.indexOf("airtime") !== -1 || c.indexOf("data") !== -1 || c.indexOf("recharge") !== -1) return "airtime";
  if (c.indexOf("transport") !== -1 || c.indexOf("uber") !== -1 || c.indexOf("keke") !== -1 || c.indexOf("bolt") !== -1 || c.indexOf("fuel") !== -1) return "transport";
  if (c.indexOf("electric") !== -1 || c.indexOf("nepa") !== -1 || c.indexOf("light") !== -1 || c.indexOf("meter") !== -1) return "electricity";
  if (c.indexOf("pos") !== -1 || c.indexOf("atm") !== -1 || c.indexOf("withdraw") !== -1) return "pos";
  return "misc";
}

/**
 * Case-Insensitive Sheet Lookup
 * Matches tabs like "September", "SEPTEMBER", "september", or "Sep".
 */
function findSheetCaseInsensitive(ss, targetName) {
  if (!targetName) return null;
  var target = String(targetName).trim().toUpperCase();
  var sheets = ss.getSheets();

  // 1. Exact match
  var exact = ss.getSheetByName(targetName);
  if (exact) return exact;

  // 2. Case-insensitive exact match
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getName().trim().toUpperCase() === target) {
      return sheets[i];
    }
  }

  // 3. Prefix match (e.g. "SEP" matching "SEPTEMBER" or vice versa)
  for (var j = 0; j < sheets.length; j++) {
    var sUpper = sheets[j].getName().trim().toUpperCase();
    if (sUpper.length >= 3 && target.length >= 3) {
      if (sUpper.indexOf(target.substring(0, 3)) === 0 || target.indexOf(sUpper.substring(0, 3)) === 0) {
        return sheets[j];
      }
    }
  }

  return null;
}

/**
 * Detects category column positions from Row 1 or Row 5.
 * Defaults match the standard Budget Template:
 * Col 1: Date/Day (A)
 * Col 2: Food (B)
 * Col 3: Airtime (C)
 * Col 4: Transportation (D)
 * Col 5: Miscellaneous (E)
 * Col 6: Electricity (F)
 * Col 7: POS (G)
 * Col 8: Total / H2 (H)
 * Col 9: Notes (I)
 */
function detectCategoryColumns(sheet) {
  var cols = {
    date: 1,
    food: 2,
    airtime: 3,
    transport: 4,
    misc: 5,
    electricity: 6,
    pos: 7,
    total: 8,
    notes: 9
  };

  var lastCol = sheet.getLastColumn() || 10;
  var checkRows = [1, 5, 4];

  for (var rIdx = 0; rIdx < checkRows.length; rIdx++) {
    var r = checkRows[rIdx];
    if (r > sheet.getLastRow()) continue;
    var rowVals = sheet.getRange(r, 1, 1, Math.min(20, lastCol)).getValues()[0];
    for (var c = 0; c < rowVals.length; c++) {
      var header = String(rowVals[c] || "").trim().toUpperCase();
      var colNum = c + 1; // 1-indexed for getRange
      if (header === "FOOD") cols.food = colNum;
      else if (header === "AIRTIME") cols.airtime = colNum;
      else if (header.indexOf("TRANSPORT") !== -1) cols.transport = colNum;
      else if (header.indexOf("MISC") !== -1) cols.misc = colNum;
      else if (header.indexOf("ELECTRIC") !== -1) cols.electricity = colNum;
      else if (header === "POS") cols.pos = colNum;
      else if (header.indexOf("TOTAL") !== -1 && colNum >= 8) cols.total = colNum;
      else if (header.indexOf("NOTE") !== -1) cols.notes = colNum;
      else if (header === "DATE" || header === "DAY") cols.date = colNum;
    }
  }

  return cols;
}

/**
 * Extracts month data directly from sheet:
 * - totalSpent directly from Cell H2
 * - spending breakdown directly from Row 2 actual spend
 * - target budget directly from Row 3
 * - daily transactions from rows 6..37
 */
function extractMonthData(sheet, cleanMonthName) {
  var catCols = detectCategoryColumns(sheet);

  // 1. DIRECTLY READ CELL H2 for total monthly spend
  var cellH2Val = sheet.getRange("H2").getValue();
  var totalSpent = parseCurrencyNumber(cellH2Val);

  // 2. DIRECTLY READ ROW 2 for category actual spend
  var breakdown = {
    food: parseCurrencyNumber(sheet.getRange(2, catCols.food).getValue()),
    airtime: parseCurrencyNumber(sheet.getRange(2, catCols.airtime).getValue()),
    transport: parseCurrencyNumber(sheet.getRange(2, catCols.transport).getValue()),
    misc: parseCurrencyNumber(sheet.getRange(2, catCols.misc).getValue()),
    electricity: parseCurrencyNumber(sheet.getRange(2, catCols.electricity).getValue()),
    pos: parseCurrencyNumber(sheet.getRange(2, catCols.pos).getValue())
  };

  // If H2 was empty or uncalculated formula, compute from Row 2 sum
  var sumRow2 = breakdown.food + breakdown.airtime + breakdown.transport + breakdown.misc + breakdown.electricity + breakdown.pos;
  if (totalSpent <= 0 && sumRow2 > 0) {
    totalSpent = sumRow2;
  }

  // 3. DIRECTLY READ ROW 3 for target budget
  var budgetObj = {
    food: parseCurrencyNumber(sheet.getRange(3, catCols.food).getValue()),
    airtime: parseCurrencyNumber(sheet.getRange(3, catCols.airtime).getValue()),
    transport: parseCurrencyNumber(sheet.getRange(3, catCols.transport).getValue()),
    misc: parseCurrencyNumber(sheet.getRange(3, catCols.misc).getValue()),
    electricity: parseCurrencyNumber(sheet.getRange(3, catCols.electricity).getValue()),
    pos: parseCurrencyNumber(sheet.getRange(3, catCols.pos).getValue()),
    total: parseCurrencyNumber(sheet.getRange(3, catCols.total).getValue())
  };
  if (budgetObj.total <= 0) {
    budgetObj.total = budgetObj.food + budgetObj.airtime + budgetObj.transport + budgetObj.misc + budgetObj.electricity + budgetObj.pos;
  }

  // 4. EXTRACT DAILY TRANSACTIONS (Rows 6 to 37)
  var transactions = extractDailyTransactions(sheet, cleanMonthName, catCols);

  for (var k in breakdown) {
    breakdown[k] = Number(breakdown[k].toFixed(2));
  }
  totalSpent = Number(totalSpent.toFixed(2));

  return {
    totalSpent: totalSpent,
    breakdown: breakdown,
    budget: budgetObj,
    transactions: transactions
  };
}

/**
 * Extracts daily transactions from daily rows.
 * Only includes actual recorded expenses and prevents future days from polluting recent feeds.
 */
function extractDailyTransactions(sheet, monthName, catCols) {
  var txs = [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 5) return txs;

  var currentYear = new Date().getFullYear();
  var monthIdx = MONTH_NAMES.indexOf(monthName);
  if (monthIdx === -1) monthIdx = new Date().getMonth();

  var todayDate = new Date().getDate();
  var isCurrentMonth = monthIdx === new Date().getMonth();

  var categories = ['food', 'airtime', 'transport', 'misc', 'electricity', 'pos'];
  var numCols = Math.max(10, sheet.getLastColumn() || 10);
  var allValues = sheet.getRange(1, 1, lastRow, numCols).getValues();

  // Scan starting from row 5 down to last row
  for (var r = 4; r < allValues.length; r++) {
    var row = allValues[r];
    var cell0 = row[catCols.date - 1]; // Date / Day cell
    if (cell0 === null || cell0 === undefined || cell0 === "") continue;

    var rowStr = row.map(function(c) { return String(c || ""); }).join(" ").toUpperCase();
    if (rowStr.indexOf("TOTAL") !== -1 && rowStr.indexOf("DAY") === -1) break;

    // Determine day number
    var dayNum = null;
    if (cell0 instanceof Date) {
      dayNum = cell0.getDate();
    } else if (typeof cell0 === "number") {
      dayNum = cell0;
    } else {
      var dMatch = String(cell0).match(/\\b(\\d{1,2})\\b/);
      if (dMatch) dayNum = parseInt(dMatch[1], 10);
    }

    if (!dayNum || isNaN(dayNum) || dayNum < 1 || dayNum > 31) continue;

    // Filter out future days in current month
    if (isCurrentMonth && dayNum > todayDate) continue;

    var isoDay = padZero(dayNum);
    var isoMonth = padZero(monthIdx + 1);
    var isoDate = currentYear + "-" + isoMonth + "-" + isoDay;

    // Timestamp setup
    var txTimestamp = new Date(currentYear, monthIdx, dayNum, 12, 0, 0).getTime();
    if (isCurrentMonth && dayNum === todayDate) {
      txTimestamp = Math.min(Date.now() - 60000, txTimestamp);
    }

    var dayNote = catCols.notes <= row.length ? String(row[catCols.notes - 1] || "").trim() : "";

    for (var ci = 0; ci < categories.length; ci++) {
      var catKey = categories[ci];
      var cCol = catCols[catKey];
      if (!cCol || cCol > row.length) continue;

      var cellVal = parseCurrencyNumber(row[cCol - 1]);
      if (cellVal > 0) {
        var roundedAmt = Number(cellVal.toFixed(2));
        txs.push({
          id: "tx_" + monthName.toLowerCase() + "_" + dayNum + "_" + catKey,
          day: String(dayNum),
          date: isoDate,
          category: catKey,
          amount: roundedAmt,
          note: dayNote,
          month: monthName,
          timestamp: txTimestamp
        });
      }
    }
  }

  return txs;
}

/**
 * GET Endpoint
 * - ?month=ALL -> Aggregates across all month sheets using Cell H2 and Row 2 of each
 * - ?month=OCTOBER -> Reads requested month sheet directly from H2 and Row 2
 * - Defaults to current month if no parameter given
 */
function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var currentMonthName = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "MMMM").toUpperCase();
    var paramMonth = (e && e.parameter && e.parameter.month) ? e.parameter.month.toString().trim().toUpperCase() : null;

    // Multi-month scan (?month=ALL)
    if (paramMonth === "ALL") {
      var allSheets = ss.getSheets();
      var allTransactions = [];
      var allTotal = 0;
      var allBreakdown = { food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0 };

      for (var s = 0; s < allSheets.length; s++) {
        var sh = allSheets[s];
        var shName = sh.getName().trim().toUpperCase();
        var matchingMonth = null;
        for (var m = 0; m < MONTH_NAMES.length; m++) {
          if (shName === MONTH_NAMES[m] || shName.indexOf(MONTH_NAMES[m].substring(0, 3)) === 0) {
            matchingMonth = MONTH_NAMES[m];
            break;
          }
        }
        if (matchingMonth) {
          var mData = extractMonthData(sh, matchingMonth);
          allTotal += mData.totalSpent;
          for (var bKey in mData.breakdown) {
            allBreakdown[bKey] = (allBreakdown[bKey] || 0) + mData.breakdown[bKey];
          }
          allTransactions = allTransactions.concat(mData.transactions);
        }
      }

      for (var aKey in allBreakdown) {
        allBreakdown[aKey] = Number(allBreakdown[aKey].toFixed(2));
      }

      return createJsonResponse({
        status: "success",
        activeMonth: "ALL",
        totalSpent: Number(allTotal.toFixed(2)),
        breakdown: allBreakdown,
        transactions: allTransactions
      });
    }

    var targetMonth = paramMonth || currentMonthName;
    var sheet = findSheetCaseInsensitive(ss, targetMonth);

    if (!sheet) {
      return createJsonResponse({
        status: "error",
        message: "Sheet tab '" + targetMonth + "' not found in spreadsheet."
      });
    }

    // Determine normalized month name
    var sheetActualName = sheet.getName().trim().toUpperCase();
    var cleanMonthName = targetMonth;
    for (var k = 0; k < MONTH_NAMES.length; k++) {
      if (sheetActualName === MONTH_NAMES[k] || sheetActualName.indexOf(MONTH_NAMES[k].substring(0, 3)) === 0) {
        cleanMonthName = MONTH_NAMES[k];
        break;
      }
    }

    var monthData = extractMonthData(sheet, cleanMonthName);

    return createJsonResponse({
      status: "success",
      activeMonth: cleanMonthName,
      totalSpent: monthData.totalSpent,
      breakdown: monthData.breakdown,
      budget: monthData.budget,
      transactions: monthData.transactions
    });

  } catch (err) {
    return createJsonResponse({
      status: "error",
      message: err.toString()
    });
  }
}

/**
 * POST Endpoint
 * Handles "add" and "delete" operations:
 * - Finds the day row in the monthly table
 * - Updates the specific category column (B=Food, C=Airtime, D=Transport, etc.)
 * - Appends note to the Notes column
 * - Calls SpreadsheetApp.flush() so row 2 and cell H2 recalculate immediately
 */
function doPost(e) {
  try {
    var contents = e.postData ? e.postData.contents : null;
    if (!contents) {
      return createJsonResponse({ status: "error", message: "No post data received" });
    }

    var data = JSON.parse(contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var currentMonthName = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "MMMM").toUpperCase();
    var targetMonth = (data.month || currentMonthName).toUpperCase();

    var sheet = findSheetCaseInsensitive(ss, targetMonth);
    if (!sheet) {
      sheet = ss.insertSheet(targetMonth);
      sheet.appendRow(["Date", "Category", "Amount", "Note"]);
      sheet.getRange(1, 1, 1, 4).setFontWeight("bold");
    }

    var targetDay = parseInt(data.day, 10);
    if (!targetDay && data.date && data.date.indexOf("-") !== -1) {
      targetDay = parseInt(data.date.split("-")[2], 10);
    }
    if (!targetDay) {
      targetDay = new Date().getDate();
    }

    var normCat = normalizeCategoryKey(data.category);
    var targetAmount = parseFloat(data.amount) || 0;
    var catCols = detectCategoryColumns(sheet);
    var catColNum = catCols[normCat] || catCols.misc || 2;

    // Check if this sheet is a Budget Template (has category headers in Row 1 or cell H2)
    var isBudgetTemplate = false;
    var row1Vals = sheet.getRange(1, 1, 1, Math.min(10, sheet.getLastColumn() || 10)).getValues()[0];
    var row1Str = row1Vals.map(function(c) { return String(c || "").trim().toUpperCase(); }).join(" ");
    if (row1Str.indexOf("FOOD") !== -1 || row1Str.indexOf("AIRTIME") !== -1 || sheet.getRange("H2").getValue() !== "") {
      isBudgetTemplate = true;
    }

    if (isBudgetTemplate) {
      var lastRow = Math.max(40, sheet.getLastRow());
      var allRows = sheet.getRange(1, 1, lastRow, Math.min(15, sheet.getLastColumn() || 10)).getValues();
      var targetRowIdx = -1;

      for (var r = 4; r < allRows.length; r++) {
        var row = allRows[r];
        for (var c = 0; c <= 1; c++) {
          var val = row[c];
          if (val === null || val === undefined || val === "") continue;

          var rDay = null;
          if (val instanceof Date) {
            rDay = val.getDate();
          } else if (typeof val === "number") {
            rDay = val;
          } else {
            var m = String(val).match(/\\b(\\d{1,2})\\b/);
            if (m) rDay = parseInt(m[1], 10);
          }

          if (rDay === targetDay) {
            targetRowIdx = r + 1; // 1-indexed row number
            break;
          }
        }
        if (targetRowIdx !== -1) break;
      }

      // If day row found in matrix table
      if (targetRowIdx !== -1) {
        var cell = sheet.getRange(targetRowIdx, catColNum);
        var oldVal = parseCurrencyNumber(cell.getValue());

        if (data.action === "delete") {
          var newVal = Math.max(0, Number((oldVal - targetAmount).toFixed(2)));
          if (newVal === 0) cell.setValue(""); else cell.setValue(newVal);
        } else {
          // Add expense
          var newVal = Number((oldVal + targetAmount).toFixed(2));
          cell.setValue(newVal);

          // Update notes column if provided
          if (data.note && catCols.notes) {
            var noteCell = sheet.getRange(targetRowIdx, catCols.notes);
            var curNote = String(noteCell.getValue() || "").trim();
            var newNote = curNote ? curNote + "; " + data.note : data.note;
            noteCell.setValue(newNote);
          }
        }

        SpreadsheetApp.flush();
        return createJsonResponse({
          status: "success",
          message: (data.action === "delete" ? "Deleted expense from" : "Logged ₦" + targetAmount + " to") + " Day " + targetDay + " (" + normCat + ")"
        });
      }
    }

    // Standard list handling (fallback or 4-column sheets)
    if (data.action === "delete") {
      var rows = sheet.getDataRange().getValues();
      var targetCatStr = String(data.category || "").trim().toLowerCase();
      var targetDayStr = String(targetDay);

      for (var r = rows.length - 1; r >= 1; r--) {
        var row = rows[r];
        var rowDay = String(row[0] instanceof Date ? row[0].getDate() : row[0]).trim();
        var rowCat = String(row[1] || "").trim().toLowerCase();
        var rowAmount = parseCurrencyNumber(row[2]);

        var amountMatch = Math.abs(rowAmount - targetAmount) < 0.01;
        var catMatch = rowCat === targetCatStr || normalizeCategoryKey(rowCat) === normCat;
        var dayMatch = !targetDayStr || rowDay === targetDayStr || parseInt(rowDay, 10) === targetDay;

        if (amountMatch && catMatch && dayMatch) {
          sheet.deleteRow(r + 1);
          SpreadsheetApp.flush();
          return createJsonResponse({ status: "success", message: "Deleted row from sheet" });
        }
      }
      return createJsonResponse({ status: "success", message: "Row not found or already deleted" });
    }

    // Standard append
    sheet.appendRow([targetDay, data.category || "misc", targetAmount, data.note || ""]);
    SpreadsheetApp.flush();
    return createJsonResponse({ status: "success", message: "Logged to Google Sheet successfully" });

  } catch (err) {
    return createJsonResponse({ status: "error", message: err.toString() });
  }
}

function doOptions(e) {
  return createJsonResponse({ status: "success" });
}

function createJsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
`;
