# Tally

A single-user expense logger that keeps your Google Sheet as the only source of truth.

Log an amount and a note; Tally appends it to a ledger tab in your spreadsheet, updates the month
tab you already read, and returns the fresh numbers in the same response. Nothing is cached in the
browser except your settings.

## How it works

```
Log screen ──POST (one request, batch entries)──▶ Apps Script
                                                   │  LockService
                                                   ├─ append row(s) to TallyLog
                                                   ├─ update the month tab cell + note
                                                   ├─ SpreadsheetApp.flush()
                                                   └─ return the month snapshot
Stats screen ◀──────── snapshot in the response ───┘
```

- **One POST per log.** A split bill (`1200 shawarma, 300 keke`) is one request carrying several
  entries, not one request per item.
- **One GET per month** on load, on month change, and on retry. `?month=ALL` is only requested when
  you open the Quarter or Year chart.
- **Offline logging uses a small outbox.** Entries logged without a connection wait in
  `nairatrack_outbox` with their ids, show as "waiting to send", and go up as one batch when the
  connection returns. The ids make a retry harmless. Receipt photos need a connection, because the
  photo is uploaded before the entry is written.
- **No optimistic totals.** The app never shows a number the sheet did not confirm; offline entries
  are counted separately until they land.
- **Local storage holds settings and the outbox only** — webhook URL, sheet URL, month, theme,
  budget, layout, receipt folder, and unsent entries.

## The sheet

`TallyLog` (created on first save) is the transaction ledger:

| id | month | date | day | category | amount | note | created_at | deleted |
|----|-------|------|-----|----------|--------|------|------------|---------|

`month` is `YYYY-MM`. Deletes are soft (`deleted = TRUE`), so the row survives. `receipt` holds the
Drive link when a photo was attached.

Receipts go to the Drive folder set in Settings (paste the folder link), or to `Tally Receipts` in
My Drive when none is set. The file is shared view-only by link so the app can display it.

The monthly tab is still yours to read. Tally writes into it as a mirror, and it is layout-aware:

- headers in row 1 → 2025 tabs and Jan–Jun 2026
- headers in row 5 → July 2026
- headers in row 6 → Aug 2026 onward and `TEMPLATE`

It finds the header row by content, maps columns by header text, and computes totals from the day
cells — never from `H2`, which means different things in the different layouts. If a day cell holds
a running formula such as `=200`, the app appends (`=200+500`) instead of flattening it.

Tab names must be `MONTH YYYY` (`NOVEMBER 2026`). The app matches the full name, so it can never
write November 2026 into November 2025.

## First-time setup

1. Open the sheet → **Extensions → Apps Script**.
2. Replace the contents with [`apps-script/Code.gs`](apps-script/Code.gs).
3. **Deploy → New deployment → Web app**, *Execute as: Me*, *Who has access: Anyone*. Copy the
   `/exec` URL (not `/dev`).
4. In the Apps Script editor, run `backfillLedger` once. It imports every existing month tab into
   `TallyLog`. Safe to re-run — ids are deterministic.
5. Paste the URL into Tally → Config → Test Connection. It should report the number of month tabs
   and that the ledger is ready.

## Deploy the PWA

Cloudflare Pages or Vercel, build command `npm run build`, output `dist`. No server, no API keys,
no environment variables.

## Tests

```bash
npm test              # both suites
npm run test:backend  # runs the real Code.gs in a VM with a fake spreadsheet
npm run test:api      # runs the client transport against a local HTTP server
npm run lint          # tsc --noEmit
npm run build
```

The backend suite covers all three tab layouts, month/year resolution, batch insert, retry
idempotency, formula-preserving mirroring with cell notes, soft delete, receipt uploads, month-tab
generation and repair, and explicit errors. The transport suite proves one request per log, redirect
following, the outbox payload shape, and that a dropped connection no longer triggers a `no-cors`
retry or a fake success.

## Scope

Single user, Naira, six fixed categories. No AI parsing (the parser is regex plus a safe arithmetic
evaluator), no multi-user auth. Receipts are stored in Drive; offline entries queue locally and
replay as a batch.
