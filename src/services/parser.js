const MONTHS = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function toIsoDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parse common UK/US/ISO invoice date formats into YYYY-MM-DD.
 * Defaults ambiguous numeric dates (e.g. 04/05/2026) to DD/MM/YYYY for UK council context.
 */
export function parseInvoiceDate(raw) {
  if (!raw || typeof raw !== 'string') return { iso: null, ambiguous: false };
  const cleaned = raw
    .trim()
    .replace(/^[:\-.\s]+|[:.,;\s]+$/g, '')
    .replace(/(\d)(st|nd|rd|th)\b/gi, '$1');

  // ISO: YYYY-MM-DD or YYYY/MM/DD
  let m = cleaned.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    const [, y, mo, d] = m.map(Number);
    return isValidCalendarDate(y, mo, d) ? { iso: toIsoDate(y, mo, d), ambiguous: false } : { iso: null, ambiguous: false };
  }

  // Numeric: DD/MM/YYYY, DD-MM-YYYY, DD.MM.YY (or MM/DD/YYYY when second part > 12)
  m = cleaned.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    let y = Number(m[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;

    if (b <= 12 && a <= 31 && isValidCalendarDate(y, b, a)) {
      const ambiguous = a <= 12 && b <= 12 && a !== b;
      return { iso: toIsoDate(y, b, a), ambiguous };
    }
    if (a <= 12 && b <= 31 && isValidCalendarDate(y, a, b)) {
      return { iso: toIsoDate(y, a, b), ambiguous: false };
    }
    return { iso: null, ambiguous: false };
  }

  // Named month: 14 Dec 2026 or 14 December, 2026
  m = cleaned.match(/^(\d{1,2})[\s,-]+([A-Za-z]+)[\s,.-]+(\d{2,4})$/);
  if (m) {
    const day = Number(m[1]);
    const month = MONTHS[m[2].toLowerCase()];
    let year = Number(m[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (month && isValidCalendarDate(year, month, day)) {
      return { iso: toIsoDate(year, month, day), ambiguous: false };
    }
  }

  // Named month first: Dec 14, 2026
  m = cleaned.match(/^([A-Za-z]+)[\s.]+(\d{1,2})[\s,.-]+(\d{2,4})$/);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    let year = Number(m[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (month && isValidCalendarDate(year, month, day)) {
      return { iso: toIsoDate(year, month, day), ambiguous: false };
    }
  }

  return { iso: null, ambiguous: false };
}

/**
 * Parse a money string like "£1,250.00", "-$45.50", "(120.00)", "1 250.00" into a number.
 */
export function parseMoney(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? round2(raw) : null;
  if (!raw || typeof raw !== 'string') return null;
  let str = raw.trim();
  const isParenNegative = /^\(.*\)$/.test(str);
  str = str.replace(/[()£$€,\s]/g, '').replace(/^(GBP|USD|EUR)/i, '');
  if (!/^-?\d+(?:\.\d{1,4})?$/.test(str)) return null;
  const val = Number(str);
  if (!Number.isFinite(val)) return null;
  return round2(isParenNegative ? -Math.abs(val) : val);
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function detectCurrency(text) {
  if (/£|\bGBP\b/i.test(text)) return 'GBP';
  if (/€|\bEUR\b/i.test(text)) return 'EUR';
  if (/\$|\bUSD\b/i.test(text)) return 'USD';
  return 'GBP'; // Default assumed for UK city council
}

function extractVendorName(lines) {
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const m = line.match(/^(?:Supplier|Vendor|From|Issued\s*By|Billed\s*From)\s*[:\-]\s*(.+)$/i);
    if (m && m[1].trim().length >= 2) {
      return { value: m[1].trim(), confidence: 'high' };
    }
  }

  const ignorePattern = /^(?:tax\s+invoice|invoice|credit\s+note|statement|remittance|bill\s+to|invoice\s+to|deliver\s+to|ship\s+to|customer|council|page\s+\d|date\s*:|tel|phone|fax|email|web|www\.|http|vat\s*(?:reg|no)|company\s*reg)/i;
  for (const rawLine of lines.slice(0, 10)) {
    const clean = rawLine.trim().replace(/\s{2,}.*$/, '').trim();
    if (clean.length < 3 || clean.length > 80) continue;
    if (ignorePattern.test(clean)) continue;
    if (/^\d+$/.test(clean) || /^[\d\s\-/+().]+$/.test(clean)) continue;
    if (/^(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})$/.test(clean)) continue;
    if (/@/.test(clean)) continue;
    return { value: clean, confidence: 'medium' };
  }

  return { value: null, confidence: 'missing' };
}

function extractIdentifier(lines, regexes) {
  for (const line of lines) {
    for (const re of regexes) {
      const m = line.match(re);
      if (m && m[1]) {
        const candidate = m[1].trim().replace(/[.,;]+$/, '');
        if (!candidate || /^(none|n\/a|na|missing|tbd|-+)$/i.test(candidate)) {
          return null;
        }
        return candidate;
      }
    }
  }
  return null;
}

function extractLabeledDate(lines, labelRegex) {
  for (const line of lines) {
    const m = line.match(labelRegex);
    if (m && m[1]) {
      const rawDate = m[1].trim();
      const parsed = parseInvoiceDate(rawDate);
      return { raw: rawDate, ...parsed };
    }
  }
  return { raw: null, iso: null, ambiguous: false };
}

function extractSummaryAmount(lines, labelRegex) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(labelRegex);
    if (m && m[1]) {
      const val = parseMoney(m[1]);
      if (val !== null) return val;
    }
  }
  return null;
}

function extractLineItems(lines) {
  const items = [];
  const skipLineRe = /\b(?:sub\s*-?\s*total|net\s+total|goods\s+total|vat\b|tax\b|sales\s+tax|grand\s+total|total\s+due|amount\s+due|balance\s+due|invoice\s+total|^total\b|invoice\s+no|invoice\s+number|invoice\s+date|due\s+date|po\s+number|purchase\s+order|sort\s+code|account\s+no|iban|bic|swift|page\s+\d|remit\s+to|payment\s+terms)\b/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || skipLineRe.test(line)) continue;
    // Skip header lines
    if (/\bdescription\b.*\b(qty|quantity)\b/i.test(line)) continue;
    if (/^[-=_*.\s]{4,}$/.test(line)) continue;

    // Pattern 1: "Desc  |  Qty  |  UnitPrice  |  LineTotal" or whitespace-separated 3 trailing numbers
    let m = line.match(
      /^(.+?)\s{2,}(\d+(?:\.\d+)?)\s+(?:x\s+)?([£$€]?-?\d[\d,]*\.\d{2})\s+([£$€]?-?\d[\d,]*\.\d{2})$/i
    );
    if (!m && line.includes('|')) {
      const parts = line.split('|').map((p) => p.trim()).filter(Boolean);
      if (parts.length === 4) {
        const qty = Number(parts[1]);
        const unitPrice = parseMoney(parts[2]);
        const lineTotal = parseMoney(parts[3]);
        if (Number.isFinite(qty) && unitPrice !== null && lineTotal !== null) {
          items.push({
            description: parts[0],
            quantity: qty,
            unitPrice,
            lineTotal,
          });
          continue;
        }
      }
    }
    if (m) {
      const description = m[1].replace(/\|/g, '').trim();
      const quantity = Number(m[2]);
      const unitPrice = parseMoney(m[3]);
      const lineTotal = parseMoney(m[4]);
      if (description.length >= 2 && Number.isFinite(quantity) && unitPrice !== null && lineTotal !== null) {
        items.push({ description, quantity, unitPrice, lineTotal });
        continue;
      }
    }

    // Pattern 2: "Desc  Qty x £UnitPrice  £LineTotal"
    m = line.match(
      /^(.+?)\s+(\d+(?:\.\d+)?)\s*[x×*]\s*([£$€]?-?\d[\d,]*\.\d{2})\s+([£$€]?-?\d[\d,]*\.\d{2})$/i
    );
    if (m) {
      const description = m[1].trim();
      const quantity = Number(m[2]);
      const unitPrice = parseMoney(m[3]);
      const lineTotal = parseMoney(m[4]);
      if (description.length >= 2 && Number.isFinite(quantity) && unitPrice !== null && lineTotal !== null) {
        items.push({ description, quantity, unitPrice, lineTotal });
        continue;
      }
    }

    // Pattern 3: "Desc  Qty  @  £UnitPrice  =  £LineTotal" or single-space 3 numbers where price/total have currency or 2 decimals
    m = line.match(
      /^([A-Za-z][A-Za-z0-9\s(),/&'"+.-]{2,}?)\s+(\d+(?:\.\d+)?)\s+([£$€]\s*-?\d[\d,]*\.\d{2})\s+([£$€]\s*-?\d[\d,]*\.\d{2})$/
    );
    if (m) {
      const description = m[1].trim();
      const quantity = Number(m[2]);
      const unitPrice = parseMoney(m[3]);
      const lineTotal = parseMoney(m[4]);
      if (Number.isFinite(quantity) && unitPrice !== null && lineTotal !== null) {
        items.push({ description, quantity, unitPrice, lineTotal });
        continue;
      }
    }

    // Pattern 4: Two-column line "Description    £120.00" (only when clearly separated and starts with text)
    m = line.match(/^([A-Za-z][A-Za-z0-9\s(),/&'"+.-]{3,}?)\s{2,}([£$€]\s*-?\d[\d,]*\.\d{2})$/);
    if (m) {
      const description = m[1].trim();
      const amount = parseMoney(m[2]);
      if (amount !== null) {
        items.push({
          description,
          quantity: 1,
          unitPrice: amount,
          lineTotal: amount,
        });
      }
    }
  }

  return items;
}

/**
 * Deterministically parse raw PDF/OCR text into structured invoice fields.
 */
export function parseInvoiceText(rawText, options = {}) {
  const text = (rawText || '').replace(/\r/g, '');
  const lines = text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  const parserNotes = [];
  const ocrConfidence = typeof options.ocrConfidence === 'number' ? options.ocrConfidence : null;

  const vendor = extractVendorName(lines);

  const invoiceNumber = extractIdentifier(lines, [
    /\b(?:Invoice\s*(?:Number|No\.?|#|Ref(?:erence)?)|Inv\s*(?:No\.?|#))\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-/ ]{1,30}[A-Z0-9])/i,
    /\bRef(?:erence)?\s*[:#]\s*([A-Z0-9][A-Z0-9\-/]{2,30})/i,
  ]);

  const poNumber = extractIdentifier(lines, [
    /\b(?:Purchase\s*Order(?:\s*(?:No\.?|Number|#))?|P\.?\s*O\.?\s*(?:No\.?|Number|#|Ref)?)\s*[:#\-]\s*([A-Z0-9][A-Z0-9\-/]{1,30})/i,
    /\b(?:Purchase\s*Order(?:\s*(?:No\.?|Number|#))?|P\.?\s*O\.?\s*(?:No\.?|Number|#))\s+([A-Z0-9\-/]*\d[A-Z0-9\-/]{1,28})/i,
  ]);

  const invDate = extractLabeledDate(lines, /\b(?:Invoice\s*Date|Date\s*Issued|Issue\s*Date|Date)\s*[:\-]\s*(.+?)(?:\s{2,}|$)/i);
  const dueDate = extractLabeledDate(lines, /\b(?:Due\s*Date|Payment\s*Due(?:\s*By)?|Pay\s*By)\s*[:\-]\s*(.+?)(?:\s{2,}|$)/i);

  const currency = detectCurrency(text);

  if (invDate.raw && !invDate.iso) {
    parserNotes.push(`Could not parse invoice date "${invDate.raw}"`);
  } else if (invDate.ambiguous && currency !== 'GBP') {
    parserNotes.push(`Invoice date "${invDate.raw}" interpreted as DD/MM/YYYY (${invDate.iso})`);
  }
  if (dueDate.raw && !dueDate.iso) {
    parserNotes.push(`Could not parse due date "${dueDate.raw}"`);
  }

  const lineItems = extractLineItems(lines);

  const subtotal = extractSummaryAmount(
    lines,
    /\b(?:Sub\s*-?\s*total|Net\s*Total|Goods\s*Total|Total\s*Excl\.?\s*(?:VAT|Tax))\b\s*[:\-]?\s*([£$€]?\s*-?\d[\d,]*\.\d{2})/i
  );

  const taxAmount = extractSummaryAmount(
    lines,
    /\b(?:VAT|Tax|Sales\s*Tax|GST)\b(?:\s*\(\s*\d+(?:\.\d+)?%\s*\)|\s*@?\s*\d+(?:\.\d+)?%)?\s*[:\-]?\s*([£$€]?\s*-?\d[\d,]*\.\d{2})/i
  );

  const totalAmount =
    extractSummaryAmount(
      lines,
      /\b(?:Grand\s*Total|Total\s*Due|Amount\s*Due|Balance\s*Due|Invoice\s*Total|Total\s*Payable)\b\s*[:\-]?\s*([£$€]?\s*-?\d[\d,]*\.\d{2})/i
    ) ??
    extractSummaryAmount(
      lines,
      /^\s*Total\b\s*[:\-]?\s*([£$€]?\s*-?\d[\d,]*\.\d{2})/i
    );

  if (ocrConfidence !== null && ocrConfidence < 75) {
    parserNotes.push(`Low OCR confidence (${Math.round(ocrConfidence)}%) — verify scanned text carefully`);
  }
  if (lines.length < 3) {
    parserNotes.push('Very little readable text was extracted from this document');
  }

  const lowOcr = ocrConfidence !== null && ocrConfidence < 75;
  const scoreField = (val, base = 'high') => {
    if (val === null || val === undefined || val === '') return 'missing';
    return lowOcr ? 'low' : base;
  };

  return {
    vendorName: vendor.value,
    invoiceNumber,
    poNumber,
    invoiceDate: invDate.iso,
    dueDate: dueDate.iso,
    currency,
    lineItems,
    subtotal,
    taxAmount,
    totalAmount,
    fieldConfidence: {
      vendorName: vendor.value ? (lowOcr ? 'low' : vendor.confidence) : 'missing',
      invoiceNumber: scoreField(invoiceNumber),
      poNumber: scoreField(poNumber, 'medium'),
      invoiceDate: scoreField(invDate.iso, invDate.ambiguous ? 'medium' : 'high'),
      dueDate: scoreField(dueDate.iso, dueDate.ambiguous ? 'medium' : 'high'),
      lineItems: lineItems.length > 0 ? (lowOcr ? 'low' : 'medium') : 'missing',
      subtotal: scoreField(subtotal),
      taxAmount: scoreField(taxAmount),
      totalAmount: scoreField(totalAmount),
    },
    parserNotes,
  };
}
