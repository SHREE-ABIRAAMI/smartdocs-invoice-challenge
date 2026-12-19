import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInvoiceDate, parseInvoiceText, parseMoney } from '../src/services/parser.js';

test('parseInvoiceDate handles ISO, UK, named-month, and rejects invalid dates', () => {
  assert.deepEqual(parseInvoiceDate('2026-12-14'), { iso: '2026-12-14', ambiguous: false });
  assert.deepEqual(parseInvoiceDate('14/12/2026'), { iso: '2026-12-14', ambiguous: false });
  assert.deepEqual(parseInvoiceDate('05/12/2026'), { iso: '2026-12-05', ambiguous: true });
  assert.deepEqual(parseInvoiceDate('12/20/2026'), { iso: '2026-12-20', ambiguous: false });
  assert.deepEqual(parseInvoiceDate('10 Dec 2026'), { iso: '2026-12-10', ambiguous: false });
  assert.deepEqual(parseInvoiceDate('December 14, 2026'), { iso: '2026-12-14', ambiguous: false });
  assert.deepEqual(parseInvoiceDate('31/02/2026'), { iso: null, ambiguous: false });
});

test('parseMoney handles currencies, commas, and parentheses negatives', () => {
  assert.equal(parseMoney('£1,250.00'), 1250);
  assert.equal(parseMoney('$42.50'), 42.5);
  assert.equal(parseMoney('(120.00)'), -120);
  assert.equal(parseMoney('not-a-number'), null);
});

test('parseInvoiceText extracts clean invoice fields and line items', () => {
  const sample = `
    Northbridge Civil Works Ltd
    44 Station Road, Northbridge
    TAX INVOICE
    Invoice Number: INV-2026-1042
    PO Number: PO-8841
    Invoice Date: 10/12/2026
    Due Date: 09/01/2027

    Asphalt pothole repair mix (tonnes)   12   £115.00   £1,380.00
    Traffic cone & barrier hire (days)     8    £65.00     £520.00

    Subtotal: £1,900.00
    VAT (20%): £380.00
    Grand Total: £2,280.00
  `;

  const parsed = parseInvoiceText(sample);
  assert.equal(parsed.vendorName, 'Northbridge Civil Works Ltd');
  assert.equal(parsed.invoiceNumber, 'INV-2026-1042');
  assert.equal(parsed.poNumber, 'PO-8841');
  assert.equal(parsed.invoiceDate, '2026-12-10');
  assert.equal(parsed.dueDate, '2027-01-09');
  assert.equal(parsed.currency, 'GBP');
  assert.equal(parsed.lineItems.length, 2);
  assert.equal(parsed.subtotal, 1900);
  assert.equal(parsed.taxAmount, 380);
  assert.equal(parsed.totalAmount, 2280);
});

test('parseInvoiceText flags low OCR confidence and unparseable dates', () => {
  const messy = `
    Supplier: Thames Plumbing
    Invoice No: TVP-308
    Invoice Date: 31/02/2026
    Total Payable: £270.00
  `;
  const parsed = parseInvoiceText(messy, { ocrConfidence: 62 });
  assert.equal(parsed.invoiceDate, null);
  assert.equal(parsed.fieldConfidence.vendorName, 'low');
  assert.ok(parsed.parserNotes.some((n) => n.includes('Could not parse invoice date')));
  assert.ok(parsed.parserNotes.some((n) => n.includes('Low OCR confidence')));
});

