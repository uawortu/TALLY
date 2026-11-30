/**
 * Client transport tests for src/utils/api.ts against a local HTTP server.
 * Proves the double-POST is gone, redirects are followed, and every failure
 * becomes an explicit, typed error instead of a fake success.
 *
 * Run: npx tsx scripts/test-api.mts
 */

import http from 'node:http';
import assert from 'node:assert/strict';
import { fetchSnapshot, sendEntries, deleteEntry, fetchAllMonths, uploadReceipt, ApiError } from '../src/utils/api.ts';

const snapshot = {
  month: '2026-11',
  label: 'NOVEMBER 2026',
  totalSpent: 5800,
  breakdown: { food: 200, airtime: 100, transport: 0, misc: 3500, electricity: 2000, pos: 0 },
  budget: { total: 77000 },
  transactions: [
    { id: 'a1', date: '2026-11-02', day: 2, category: 'food', amount: 200, note: 'market', month: '2026-11' },
  ],
  fetchedAt: '2026-11-30T10:00:00.000Z',
  warnings: [],
};

const requests: { url: string; method: string; contentType: string; body: string }[] = [];

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    requests.push({
      url: req.url || '',
      method: req.method || '',
      contentType: String(req.headers['content-type'] || ''),
      body,
    });

    const json = (payload: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (req.url?.startsWith('/redirect')) {
      res.writeHead(302, { location: '/ok' });
      res.end();
      return;
    }
    if (req.url?.startsWith('/ok')) {
      if (body) {
        const payload = JSON.parse(body);
        json({
          status: 'success',
          accepted: payload.entries?.length || 0,
          duplicates: 0,
          rejected: [],
          mirror: { ok: 1 },
          snapshot,
        });
      } else {
        json({ status: 'success', snapshot });
      }
      return;
    }
    if (req.url?.startsWith('/all')) {
      json({
        status: 'success',
        months: [{ month: '2026-11', label: 'NOVEMBER 2026', totalSpent: 5800, breakdown: snapshot.breakdown }],
        transactions: snapshot.transactions,
      });
      return;
    }
    if (req.url?.startsWith('/delete')) {
      json({ status: 'success', deleted: 'a1', snapshot });
      return;
    }
    if (req.url?.startsWith('/upload')) {
      const payload = JSON.parse(body || '{}');
      json({
        status: 'success',
        id: 'file-9',
        name: payload.filename || 'receipt.jpg',
        folder: 'Tally Receipts',
        url: 'https://drive.google.com/uc?export=view&id=file-9',
        viewUrl: 'https://drive.google.com/file/d/file-9/view',
      });
      return;
    }
    if (req.url?.startsWith('/backend-error')) {
      json({ status: 'error', message: 'Tab "NOVEMBER 2026" not found' });
      return;
    }
    if (req.url?.startsWith('/html')) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><body>Sign in</body></html>');
      return;
    }
    if (req.url?.startsWith('/500')) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Internal error');
      return;
    }
    if (req.url?.startsWith('/boom')) {
      req.socket.destroy();
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

// api.ts reads navigator.onLine when present; Node defines navigator without onLine.
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function expectApiError(fn: () => Promise<unknown>, kind: string, pattern?: RegExp) {
  try {
    await fn();
  } catch (err) {
    assert.ok(err instanceof ApiError, `expected ApiError, got ${String(err)}`);
    assert.equal((err as ApiError).kind, kind);
    if (pattern) assert.match((err as ApiError).message, pattern);
    return;
  }
  assert.fail('expected the call to throw');
}

console.log('Client transport');

await test('reads a month snapshot', async () => {
  const result = await fetchSnapshot(`${base}/ok`, '2026-11');
  assert.equal(result.month, '2026-11');
  assert.equal(result.totalSpent, 5800);
  assert.equal(result.transactions.length, 1);
});

await test('follows the Apps Script 302 and still parses JSON', async () => {
  const result = await fetchSnapshot(`${base}/redirect`, '2026-11');
  assert.equal(result.totalSpent, 5800);
});

await test('logs a batch as one text/plain POST with stable ids', async () => {
  const before = requests.filter((r) => r.url.startsWith('/ok')).length;
  const result = await sendEntries(`${base}/ok`, '2026-11', [
    { id: 'fixed-id', amount: 1000, category: 'food', categoryName: 'Food', note: 'lunch', date: '2026-11-30', day: 30, month: '2026-11', receiptUrl: 'https://drive.google.com/uc?export=view&id=file-1' },
    { id: 'fixed-id-2', amount: 500, category: 'food', categoryName: 'Food', note: 'suya', date: '2026-11-30', day: 30, month: '2026-11' },
  ]);

  const posts = requests.filter((r) => r.url.startsWith('/ok')).slice(before);
  assert.equal(posts.length, 1, 'exactly one request per log');
  const payload = JSON.parse(posts[0].body);
  assert.equal(payload.action, 'add');
  assert.equal(payload.month, '2026-11');
  assert.equal(payload.entries.length, 2);
  assert.equal(payload.entries[0].id, 'fixed-id');
  assert.equal(payload.entries[0].receiptUrl, 'https://drive.google.com/uc?export=view&id=file-1');
  assert.equal(payload.entries[1].receiptUrl, '');
  assert.match(posts[0].contentType, /text\/plain/);
  assert.equal(posts[0].method, 'POST');
  assert.equal(result.accepted, 2);
  assert.equal(result.snapshot.totalSpent, 5800);
});

await test('a dropped connection fails once — no no-cors retry, no fake success', async () => {
  const before = requests.filter((r) => r.url.startsWith('/boom')).length;
  await expectApiError(() => fetchSnapshot(`${base}/boom`, '2026-11'), 'network');
  const after = requests.filter((r) => r.url.startsWith('/boom')).length;
  assert.equal(after - before, 1, 'the request must not be retried');
});

await test('a backend error becomes an ApiError with the server message', async () => {
  await expectApiError(
    () => fetchSnapshot(`${base}/backend-error`, '2026-11'),
    'backend',
    /not found/i
  );
});

await test('an HTML reply is reported as a deployment problem, not empty data', async () => {
  await expectApiError(() => fetchSnapshot(`${base}/html`, '2026-11'), 'parse', /HTML/);
});

await test('HTTP 500 is surfaced with its status', async () => {
  await expectApiError(() => fetchSnapshot(`${base}/500`, '2026-11'), 'http', /HTTP 500/);
});

await test('deletes send the id and return the fresh snapshot', async () => {
  const snapshotResult = await deleteEntry(`${base}/delete`, 'a1');
  const post = [...requests].reverse().find((r) => r.url.startsWith('/delete'));
  assert.ok(post, 'delete request recorded');
  assert.equal(JSON.parse(post!.body).id, 'a1');
  assert.equal(snapshotResult.totalSpent, 5800);
});

await test('fetchAllMonths reads the ALL endpoint', async () => {
  const all = await fetchAllMonths(`${base}/all`);
  assert.equal(all.months.length, 1);
  assert.equal(all.months[0].month, '2026-11');
});

await test('a missing webhook URL is a config error before any request', async () => {
  await expectApiError(() => fetchSnapshot('', '2026-11'), 'config', /Apps Script URL/);
});

await test('a receipt upload posts the image and the chosen folder', async () => {
  const upload = await uploadReceipt(
    `${base}/upload`,
    'data:image/jpeg;base64,ZmFrZQ==',
    'https://drive.google.com/drive/folders/abc123456789',
    'lunch.jpg'
  );
  const post = [...requests].reverse().find((r) => r.url.startsWith('/upload'));
  assert.ok(post, 'upload request recorded');
  const payload = JSON.parse(post!.body);
  assert.equal(payload.action, 'upload');
  assert.equal(payload.folderUrl, 'https://drive.google.com/drive/folders/abc123456789');
  assert.equal(payload.filename, 'lunch.jpg');
  assert.match(upload.url, /uc\?export=view/);
  assert.equal(upload.folder, 'Tally Receipts');
});

server.close();
console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ', 0 failed'}`);
