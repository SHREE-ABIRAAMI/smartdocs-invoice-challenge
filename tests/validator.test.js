import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInvoiceNumber, normalizeVendor, verifyInvoice } from '../src/services/validator.js';

function cleanInvoice(overrides = {}) {
  return {
    vendorName: 'Northbridge Civil Works Ltd',
    invoiceNumber: 'INV-2026-1042',
    poNumber: 'PO-8841',
    invoiceDate: '2026-12-10',
    dueDate: '2027-01-09',
    currency: 'GBP',
    lineItems: [
      { description: 'Asphalt repair', quantity: 12, unitPrice: 115, lineTotal: 1380 },
      { description: 'Traffic cones', quantity: 8, unitPrice: 65, lineTotal: 520 },
    ],
    subtotal: 1900,
    taxAmount: 380,
    totalAmount: 2280,
    fieldConfidence: {
      vendorName: 'high',
      invoiceNumber: 'high',
      invoiceDate: 'high',
      totalAmount: 'high',
    },
    ...overrides,
  };
}

test('normalization handles legal suffixes and punctuation variants', () => {
  assert.equal(normalizeVendor('Northbridge Civil Works Limited'), normalizeVendor('Northbridge Civil Works Ltd.'));
  assert.equal(normalizeInvoiceNumber('INV-2026-1042'), normalizeInvoiceNumber('inv 2026/1042'));
});

test('clean invoice with PO and reconciling math returns SAFE_TO_APPROVE', () => {
  const result = verifyInvoice(cleanInvoice(), [], { todayIso: '2026-12-19', fileHash: 'hash-1' });
  assert.equal(result.verdict, 'SAFE_TO_APPROVE');
  assert.equal(result.counts.fail, 0);
  assert.equal(result.counts.warn, 0);
});

test('detects duplicate invoice across vendor legal suffix and invoice number spacing variations', () => {
  const existing = [
    {
      id: 'existing-1',
      fileHash: 'hash-1',
      decision: { status: 'approved' },
      createdAt: '2026-12-18T10:00:00Z',
      verifiedData: cleanInvoice(),
    },
  ];
  const candidate = cleanInvoice({
    vendorName: 'Northbridge Civil Works Limited',
    invoiceNumber: 'INV 2026 1042',
  });
  const result = verifyInvoice(candidate, existing, { todayIso: '2026-12-19', fileHash: 'hash-2' });
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(result.checks.some((c) => c.id === 'dup_exact_invoice' && c.status === 'fail'));
});

test('detects near-duplicate when invoice number and total match under altered vendor name', () => {
  const existing = [
    {
      id: 'existing-1',
      fileHash: 'hash-1',
      decision: { status: 'pending' },
      createdAt: '2026-12-18T10:00:00Z',
      verifiedData: cleanInvoice(),
    },
  ];
  const candidate = cleanInvoice({ vendorName: 'Northbridge Contracting' });
  const result = verifyInvoice(candidate, existing, { todayIso: '2026-12-19', fileHash: 'hash-2' });
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(result.checks.some((c) => c.id === 'dup_near_invoice' && c.status === 'fail'));
});

test('catches line-item arithmetic mismatch and grand total discrepancy', () => {
  const badMath = cleanInvoice({
    lineItems: [
      { description: 'Buffet platters', quantity: 12, unitPrice: 18.5, lineTotal: 240 }, // should be 222
    ],
    subtotal: 240,
    taxAmount: 48,
    totalAmount: 288,
  });
  const result = verifyInvoice(badMath, [], { todayIso: '2026-12-19' });
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(result.checks.some((c) => c.id === 'math_line_items' && c.status === 'fail'));
});

test('flags missing PO and missing line items as NEEDS_REVIEW', () => {
  const noPo = cleanInvoice({ poNumber: null, lineItems: [] });
  const result = verifyInvoice(noPo, [], { todayIso: '2026-12-19' });
  assert.equal(result.verdict, 'NEEDS_REVIEW');
  assert.ok(result.checks.some((c) => c.id === 'po_present' && c.status === 'warn'));
  assert.ok(result.checks.some((c) => c.id === 'line_items_present' && c.status === 'warn'));
});

test('blocks invoice when dueDate precedes invoiceDate', () => {
  const badDates = cleanInvoice({ invoiceDate: '2026-12-15', dueDate: '2026-11-01' });
  const result = verifyInvoice(badDates, [], { todayIso: '2026-12-19' });
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(result.checks.some((c) => c.id === 'due_date_order' && c.status === 'fail'));
});

