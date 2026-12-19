import { round2 } from './parser.js';

const LEGAL_SUFFIX_RE = /\b(limited|ltd|llc|inc|incorporated|plc|corp|corporation|co|company|llp)\b/g;

export function normalizeVendor(name) {
  if (!name || typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(LEGAL_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeInvoiceNumber(invNo) {
  if (!invNo || typeof invNo !== 'string') return '';
  return invNo.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function addDaysUtc(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isValidIso(iso) {
  if (!iso || typeof iso !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function findDuplicates(invoice, existingInvoices, fileHash, currentId) {
  const normVendor = normalizeVendor(invoice.vendorName);
  const normInvNo = normalizeInvoiceNumber(invoice.invoiceNumber);
  const total = typeof invoice.totalAmount === 'number' ? round2(invoice.totalAmount) : null;

  const fileMatches = [];
  const exactMatches = [];
  const nearMatches = [];

  for (const other of existingInvoices) {
    if (currentId && other.id === currentId) continue;
    const otherData = other.verifiedData || other.extractedData || {};
    const otherVendor = normalizeVendor(otherData.vendorName);
    const otherInvNo = normalizeInvoiceNumber(otherData.invoiceNumber);
    const otherTotal = typeof otherData.totalAmount === 'number' ? round2(otherData.totalAmount) : null;

    if (fileHash && other.fileHash === fileHash) {
      fileMatches.push({
        id: other.id,
        invoiceNumber: otherData.invoiceNumber,
        vendorName: otherData.vendorName,
        totalAmount: otherTotal,
        status: other.decision?.status || 'pending',
        uploadedAt: other.createdAt,
        reason: 'Identical file bytes (SHA-256 hash match)',
      });
      continue;
    }

    if (normVendor && normInvNo && otherVendor === normVendor && otherInvNo === normInvNo) {
      exactMatches.push({
        id: other.id,
        invoiceNumber: otherData.invoiceNumber,
        vendorName: otherData.vendorName,
        totalAmount: otherTotal,
        status: other.decision?.status || 'pending',
        uploadedAt: other.createdAt,
        reason: 'Same normalized vendor and invoice number',
      });
      continue;
    }

    const sameInvAndTotal =
      normInvNo &&
      otherInvNo === normInvNo &&
      total !== null &&
      otherTotal !== null &&
      Math.abs(total - otherTotal) <= 0.01;

    const sameVendorTotalDate =
      normVendor &&
      otherVendor === normVendor &&
      total !== null &&
      otherTotal !== null &&
      Math.abs(total - otherTotal) <= 0.01 &&
      invoice.invoiceDate &&
      otherData.invoiceDate === invoice.invoiceDate;

    if (sameInvAndTotal || sameVendorTotalDate) {
      nearMatches.push({
        id: other.id,
        invoiceNumber: otherData.invoiceNumber,
        vendorName: otherData.vendorName,
        totalAmount: otherTotal,
        status: other.decision?.status || 'pending',
        uploadedAt: other.createdAt,
        reason: sameInvAndTotal
          ? 'Same invoice number and total amount (vendor name variation)'
          : 'Same vendor, total amount, and invoice date',
      });
    }
  }

  return { fileMatches, exactMatches, nearMatches };
}

/**
 * Run deterministic business, arithmetic, and duplicate checks on extracted/edited invoice data.
 */
export function verifyInvoice(invoice, existingInvoices = [], context = {}) {
  const checks = [];
  const todayIso = context.todayIso || new Date().toISOString().slice(0, 10);
  const tolerance = 0.02;

  // 1. Duplicate checks
  const dups = findDuplicates(invoice, existingInvoices, context.fileHash, context.currentId);
  if (dups.fileMatches.length > 0) {
    const first = dups.fileMatches[0];
    checks.push({
      id: 'dup_file_hash',
      category: 'Duplicate Prevention',
      status: 'fail',
      title: 'Exact file already uploaded',
      detail: `Matches invoice ${first.invoiceNumber || first.id} from ${first.vendorName || 'unknown vendor'} (${first.status}).`,
      matches: dups.fileMatches,
    });
  } else if (dups.exactMatches.length > 0) {
    const first = dups.exactMatches[0];
    const alreadyRejected = dups.exactMatches.every((m) => m.status === 'rejected');
    checks.push({
      id: 'dup_exact_invoice',
      category: 'Duplicate Prevention',
      status: alreadyRejected ? 'warn' : 'fail',
      field: 'invoiceNumber',
      title: alreadyRejected ? 'Matches a previously rejected invoice' : 'Duplicate invoice detected',
      detail: `Vendor "${invoice.vendorName}" + Invoice "${invoice.invoiceNumber}" already exists (status: ${first.status}).`,
      matches: dups.exactMatches,
    });
  } else if (dups.nearMatches.length > 0) {
    const first = dups.nearMatches[0];
    checks.push({
      id: 'dup_near_invoice',
      category: 'Duplicate Prevention',
      status: 'fail',
      field: 'invoiceNumber',
      title: 'Potential duplicate payment risk',
      detail: `${first.reason} — matches ${first.vendorName || 'record'} (${first.invoiceNumber || first.id}, ${first.status}).`,
      matches: dups.nearMatches,
    });
  } else {
    checks.push({
      id: 'dup_none',
      category: 'Duplicate Prevention',
      status: 'pass',
      title: 'No duplicate invoice found',
      detail: 'Checked file hash, vendor + invoice number, and amount/date combinations against ledger.',
    });
  }

  // 2. Required fields
  const missingFields = [];
  if (!invoice.vendorName || !String(invoice.vendorName).trim()) missingFields.push('vendorName');
  if (!invoice.invoiceNumber || !String(invoice.invoiceNumber).trim()) missingFields.push('invoiceNumber');
  if (!invoice.invoiceDate) missingFields.push('invoiceDate');
  if (typeof invoice.totalAmount !== 'number' || !Number.isFinite(invoice.totalAmount)) {
    missingFields.push('totalAmount');
  }

  if (missingFields.length > 0) {
    checks.push({
      id: 'required_fields',
      category: 'Completeness',
      status: 'fail',
      title: 'Missing required payment fields',
      detail: `Missing: ${missingFields.join(', ')}.`,
    });
  } else {
    checks.push({
      id: 'required_fields',
      category: 'Completeness',
      status: 'pass',
      title: 'All required payment fields present',
      detail: 'Vendor, invoice number, invoice date, and total amount are populated.',
    });
  }

  // 3. Total sanity
  if (typeof invoice.totalAmount === 'number') {
    if (invoice.totalAmount <= 0) {
      checks.push({
        id: 'total_positive',
        category: 'Arithmetic',
        status: 'fail',
        field: 'totalAmount',
        title: 'Non-positive invoice total',
        detail: `Total amount is ${invoice.totalAmount}. Credit notes or zero-value invoices require manual handling.`,
      });
    }
  }

  // 4. Line item math
  const lineItems = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
  if (lineItems.length === 0) {
    checks.push({
      id: 'line_items_present',
      category: 'Completeness',
      status: 'warn',
      field: 'lineItems',
      title: 'No line items extracted',
      detail: 'Could not extract itemized lines. Verify charges manually against the document.',
    });
  } else {
    const lineMismatches = [];
    lineItems.forEach((item, idx) => {
      if (
        typeof item.quantity === 'number' &&
        typeof item.unitPrice === 'number' &&
        typeof item.lineTotal === 'number'
      ) {
        const expected = round2(item.quantity * item.unitPrice);
        const actual = round2(item.lineTotal);
        if (Math.abs(expected - actual) > tolerance) {
          lineMismatches.push(
            `Line ${idx + 1} ("${item.description || 'item'}"): ${item.quantity} × ${item.unitPrice} = ${expected.toFixed(2)}, found ${actual.toFixed(2)}`
          );
        }
      }
    });

    if (lineMismatches.length > 0) {
      checks.push({
        id: 'math_line_items',
        category: 'Arithmetic',
        status: 'fail',
        field: 'lineItems',
        title: 'Line item calculation mismatch',
        detail: lineMismatches.join('; '),
      });
    } else {
      checks.push({
        id: 'math_line_items',
        category: 'Arithmetic',
        status: 'pass',
        field: 'lineItems',
        title: 'Line item calculations verified',
        detail: `All ${lineItems.length} line item(s) match qty × unit price.`,
      });
    }
  }

  // 5. Subtotal & Grand Total reconciliation
  const lineSum =
    lineItems.length > 0 && lineItems.every((i) => typeof i.lineTotal === 'number')
      ? round2(lineItems.reduce((acc, i) => acc + i.lineTotal, 0))
      : null;

  if (lineSum !== null && typeof invoice.subtotal === 'number') {
    if (Math.abs(lineSum - round2(invoice.subtotal)) > tolerance) {
      checks.push({
        id: 'math_subtotal',
        category: 'Arithmetic',
        status: 'fail',
        field: 'subtotal',
        title: 'Line items do not sum to subtotal',
        detail: `Sum of line items is ${lineSum.toFixed(2)}, but subtotal is ${round2(invoice.subtotal).toFixed(2)}.`,
      });
    } else {
      checks.push({
        id: 'math_subtotal',
        category: 'Arithmetic',
        status: 'pass',
        field: 'subtotal',
        title: 'Line items match subtotal',
        detail: `Line items sum to ${lineSum.toFixed(2)}.`,
      });
    }
  }

  if (typeof invoice.totalAmount === 'number') {
    const baseNet = typeof invoice.subtotal === 'number' ? round2(invoice.subtotal) : lineSum;
    const tax = typeof invoice.taxAmount === 'number' ? round2(invoice.taxAmount) : 0;
    if (baseNet !== null) {
      const expectedTotal = round2(baseNet + tax);
      const actualTotal = round2(invoice.totalAmount);
      if (Math.abs(expectedTotal - actualTotal) > tolerance) {
        checks.push({
          id: 'math_grand_total',
          category: 'Arithmetic',
          status: 'fail',
          field: 'totalAmount',
          title: 'Subtotal + tax does not equal total',
          detail: `Expected ${baseNet.toFixed(2)} + ${tax.toFixed(2)} = ${expectedTotal.toFixed(2)}, but invoice total is ${actualTotal.toFixed(2)}.`,
        });
      } else {
        checks.push({
          id: 'math_grand_total',
          category: 'Arithmetic',
          status: 'pass',
          field: 'totalAmount',
          title: 'Invoice total reconciles',
          detail: `${baseNet.toFixed(2)} + ${tax.toFixed(2)} tax = ${actualTotal.toFixed(2)}.`,
        });
      }
    } else if (typeof invoice.subtotal !== 'number') {
      checks.push({
        id: 'math_grand_total',
        category: 'Arithmetic',
        status: 'warn',
        field: 'totalAmount',
        title: 'Total could not be cross-checked',
        detail: 'Neither subtotal nor full line items are available to independently verify the total.',
      });
    }
  }

  // 6. Date sanity
  if (invoice.invoiceDate) {
    if (!isValidIso(invoice.invoiceDate)) {
      checks.push({
        id: 'date_valid',
        category: 'Dates & Terms',
        status: 'fail',
        field: 'invoiceDate',
        title: 'Invalid invoice date',
        detail: `"${invoice.invoiceDate}" is not a valid calendar date.`,
      });
    } else {
      const maxFuture = addDaysUtc(todayIso, 7);
      const staleLimit = addDaysUtc(todayIso, -180);
      if (invoice.invoiceDate > maxFuture) {
        checks.push({
          id: 'date_future',
          category: 'Dates & Terms',
          status: 'fail',
          field: 'invoiceDate',
          title: 'Invoice date is in the future',
          detail: `Invoice date ${invoice.invoiceDate} is more than 7 days ahead of today (${todayIso}).`,
        });
      } else if (invoice.invoiceDate < staleLimit) {
        checks.push({
          id: 'date_stale',
          category: 'Dates & Terms',
          status: 'warn',
          field: 'invoiceDate',
          title: 'Invoice is older than 180 days',
          detail: `Invoice date ${invoice.invoiceDate} is over 6 months old — confirm it was not paid under an earlier system.`,
        });
      } else {
        checks.push({
          id: 'date_valid',
          category: 'Dates & Terms',
          status: 'pass',
          field: 'invoiceDate',
          title: 'Invoice date is valid',
          detail: `Dated ${invoice.invoiceDate}.`,
        });
      }
    }
  }

  if (invoice.dueDate) {
    if (!isValidIso(invoice.dueDate)) {
      checks.push({
        id: 'due_date_valid',
        category: 'Dates & Terms',
        status: 'fail',
        field: 'dueDate',
        title: 'Invalid due date',
        detail: `"${invoice.dueDate}" is not a valid calendar date.`,
      });
    } else if (invoice.invoiceDate && isValidIso(invoice.invoiceDate) && invoice.dueDate < invoice.invoiceDate) {
      checks.push({
        id: 'due_date_order',
        category: 'Dates & Terms',
        status: 'fail',
        field: 'dueDate',
        title: 'Due date precedes invoice date',
        detail: `Due date (${invoice.dueDate}) is earlier than invoice date (${invoice.invoiceDate}).`,
      });
    }
  } else {
    checks.push({
      id: 'due_date_missing',
      category: 'Dates & Terms',
      status: 'warn',
      field: 'dueDate',
      title: 'Due date not found',
      detail: 'No payment due date found; apply standard council payment terms if approved.',
    });
  }

  // 7. Purchase Order check
  if (!invoice.poNumber || !String(invoice.poNumber).trim()) {
    checks.push({
      id: 'po_present',
      category: 'Council Controls',
      status: 'warn',
      field: 'poNumber',
      title: 'Missing Purchase Order (PO) number',
      detail: 'No PO reference extracted — confirm budget holder approval before payment.',
    });
  } else {
    checks.push({
      id: 'po_present',
      category: 'Council Controls',
      status: 'pass',
      field: 'poNumber',
      title: 'PO reference present',
      detail: `PO ${invoice.poNumber} found.`,
    });
  }

  // 8. Confidence & extraction quality
  const conf = invoice.fieldConfidence || {};
  const lowCriticalFields = ['vendorName', 'invoiceNumber', 'invoiceDate', 'totalAmount'].filter(
    (k) => conf[k] === 'low'
  );
  const ocrLow = typeof context.ocrConfidence === 'number' && context.ocrConfidence < 75;
  const parserNotes = Array.isArray(context.parserNotes) ? context.parserNotes : [];

  if (lowCriticalFields.length > 0 || ocrLow || parserNotes.length > 0) {
    const reasons = [];
    if (lowCriticalFields.length > 0) reasons.push(`Low confidence on: ${lowCriticalFields.join(', ')}`);
    if (ocrLow) reasons.push(`OCR confidence ${Math.round(context.ocrConfidence)}%`);
    if (parserNotes.length > 0) reasons.push(...parserNotes);
    checks.push({
      id: 'extraction_quality',
      category: 'Extraction Quality',
      status: 'warn',
      title: 'Scan / extraction quality needs visual check',
      detail: reasons.join(' · '),
    });
  }

  // Compute verdict
  const failCount = checks.filter((c) => c.status === 'fail').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;

  let verdict = 'SAFE_TO_APPROVE';
  let summary = 'All automated checks passed. No duplicate or arithmetic issues found.';
  if (failCount > 0) {
    verdict = 'BLOCKED';
    const firstFail = checks.find((c) => c.status === 'fail');
    summary = `Hold payment: ${firstFail.title} (${failCount} failed check${failCount > 1 ? 's' : ''}).`;
  } else if (warnCount > 0) {
    verdict = 'NEEDS_REVIEW';
    summary = `Human look required: ${warnCount} warning${warnCount > 1 ? 's' : ''} flagged before approval.`;
  }

  const riskScore = Math.min(100, failCount * 40 + warnCount * 15);

  return {
    verdict,
    riskScore,
    summary,
    counts: {
      pass: checks.filter((c) => c.status === 'pass').length,
      warn: warnCount,
      fail: failCount,
    },
    duplicateMatches: [...dups.fileMatches, ...dups.exactMatches, ...dups.nearMatches],
    checks,
  };
}

