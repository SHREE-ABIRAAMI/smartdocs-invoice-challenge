import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { createApp } from '../src/app.js';

function makePdfBuffer(lines) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    for (const line of lines) doc.text(line);
    doc.end();
  });
}

test('API end-to-end workflow: upload, duplicate block, edit/re-verify, decision guard, export', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'smartdocs-api-test-'));
  const app = await createApp({
    dataDir: path.join(tmpRoot, 'data'),
    uploadDir: path.join(tmpRoot, 'uploads'),
  });
  const server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    server.close();
    app.locals.store.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);

  // 2. Reject invalid upload (non-PDF disguised as PDF)
  const badFd = new FormData();
  badFd.append('file', new Blob([Buffer.from('not-a-pdf')], { type: 'application/pdf' }), 'fake.pdf');
  const badRes = await fetch(`${baseUrl}/api/invoices/upload`, { method: 'POST', body: badFd });
  assert.equal(badRes.status, 400);

  // 3. Upload clean digital PDF invoice
  const pdf1 = await makePdfBuffer([
    'Northbridge Civil Works Ltd',
    'Invoice Number: INV-2026-1042',
    'PO Number: PO-8841',
    'Invoice Date: 2026-12-10',
    'Due Date: 2027-01-09',
    'Road surfacing work   2   £500.00   £1,000.00',
    'Subtotal: £1,000.00',
    'VAT (20%): £200.00',
    'Grand Total: £1,200.00',
  ]);
  const fd1 = new FormData();
  fd1.append('file', new Blob([pdf1], { type: 'application/pdf' }), 'clean.pdf');
  const res1 = await fetch(`${baseUrl}/api/invoices/upload`, { method: 'POST', body: fd1 });
  assert.equal(res1.status, 201);
  const inv1 = await res1.json();
  assert.equal(inv1.verdict, 'SAFE_TO_APPROVE');
  assert.equal(inv1.verifiedData.totalAmount, 1200);

  // 4. Approve clean invoice
  const dec1 = await fetch(`${baseUrl}/api/invoices/${inv1.id}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'approved', notes: 'Matches PO-8841', actor: 'Jane Doe' }),
  });
  assert.equal(dec1.status, 200);

  // 5. Upload duplicate invoice with slightly changed PDF bytes & spacing
  const pdf2 = await makePdfBuffer([
    'Northbridge Civil Works Limited',
    'Invoice Number: INV 2026 1042',
    'PO Number: PO-8841',
    'Invoice Date: 2026-12-10',
    'Due Date: 2027-01-09',
    'Road surfacing work   2   £500.00   £1,000.00',
    'Subtotal: £1,000.00',
    'VAT (20%): £200.00',
    'Grand Total: £1,200.00',
  ]);
  const fd2 = new FormData();
  fd2.append('file', new Blob([pdf2], { type: 'application/pdf' }), 'duplicate.pdf');
  const res2 = await fetch(`${baseUrl}/api/invoices/upload`, { method: 'POST', body: fd2 });
  assert.equal(res2.status, 201);
  const inv2 = await res2.json();
  assert.equal(inv2.verdict, 'BLOCKED');

  // 6. Attempting to approve BLOCKED invoice without override must return 409
  const blockedApprove = await fetch(`${baseUrl}/api/invoices/${inv2.id}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'approved', notes: '' }),
  });
  assert.equal(blockedApprove.status, 409);

  // 7. Reject duplicate
  const rejectRes = await fetch(`${baseUrl}/api/invoices/${inv2.id}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'rejected', notes: 'Duplicate of INV-2026-1042' }),
  });
  assert.equal(rejectRes.status, 200);

  // 8. Upload invoice with math error, fix it via PUT /verify, verify transition to SAFE_TO_APPROVE
  const pdf3 = await makePdfBuffer([
    '=EvilSpreadsheetVendor Ltd',
    'Invoice Number: EV-100',
    'PO Number: PO-9001',
    'Invoice Date: 2026-12-11',
    'Due Date: 2027-01-10',
    'Consultation   2   £100.00   £250.00', // 2*100 != 250
    'Subtotal: £250.00',
    'VAT (20%): £50.00',
    'Grand Total: £300.00',
  ]);
  const fd3 = new FormData();
  fd3.append('file', new Blob([pdf3], { type: 'application/pdf' }), 'math-err.pdf');
  const res3 = await fetch(`${baseUrl}/api/invoices/upload`, { method: 'POST', body: fd3 });
  const inv3 = await res3.json();
  assert.equal(inv3.verdict, 'BLOCKED');

  const fixRes = await fetch(`${baseUrl}/api/invoices/${inv3.id}/verify`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...inv3.verifiedData,
      lineItems: [{ description: 'Consultation', quantity: 2, unitPrice: 100, lineTotal: 200 }],
      subtotal: 200,
      taxAmount: 40,
      totalAmount: 240,
    }),
  });
  assert.equal(fixRes.status, 200);
  const fixedInv3 = await fixRes.json();
  assert.equal(fixedInv3.verdict, 'SAFE_TO_APPROVE');
  assert.equal(fixedInv3.extractedData.totalAmount, 300); // Original AI/parser output preserved!
  assert.equal(fixedInv3.verifiedData.totalAmount, 240);

  // Approve fixed inv3 and check CSV export neutralizes leading '='
  await fetch(`${baseUrl}/api/invoices/${inv3.id}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'approved', notes: 'Corrected after checking PDF' }),
  });

  const csvRes = await fetch(`${baseUrl}/api/invoices/export?format=csv&scope=approved`);
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.ok(csvText.includes("'=EvilSpreadsheetVendor Ltd"));
  assert.ok(csvText.includes('Northbridge Civil Works Ltd'));
  assert.ok(!csvText.includes('INV 2026 1042')); // Rejected duplicate excluded from approved export

  // 9. File stream endpoint works
  const fileRes = await fetch(`${baseUrl}/api/invoices/${inv1.id}/file`);
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.headers.get('content-type'), 'application/pdf');
});

