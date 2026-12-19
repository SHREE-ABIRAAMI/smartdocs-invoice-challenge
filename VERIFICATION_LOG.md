# Verification Log

This log records end-to-end verification of **6 realistic and messy test invoices** generated in `samples/` (`npm run generate-samples`) and processed sequentially through the live HTTP upload pipeline (`npm run verify-samples`) using the zero-key local extraction engine (`local-pdf-parser` + `local-ocr-tesseract`), alongside the automated `npm test` suite.

> **Why test without an external LLM key here?** Testing the baseline local PDF + Tesseract OCR engine exposes real extraction failure modes on noisy/degraded scans and verifies that the deterministic guardrails (`BLOCKED` / `NEEDS_REVIEW`) protect the clerk when extraction is imperfect.

---

## Summary Table

| # | Test File | Scenario / Messiness | Engine Used | Verdict | Risk Score | Key Findings |
|---|-----------|----------------------|-------------|---------|------------|--------------|
| 1 | `01-clean-highway-maintenance.pdf` | Clean digital PDF, 3 line items, PO, 20% VAT | `local-pdf-parser` | `SAFE_TO_APPROVE` | 0/100 | All fields extracted accurately; all 7 checks passed |
| 2 | `02-duplicate-highway-rescan.pdf` | **Duplicate**: Same invoice re-submitted as `"Limited"` + `"INV 2026 1042"` (different file hash) | `local-pdf-parser` | `BLOCKED` | 40/100 | Caught duplicate against #1 despite legal-suffix & spacing changes |
| 3 | `03-math-mismatch-catering.pdf` | **Arithmetic error**: Line 1 says `12 × £18.50 = £240.00` (should be `£222.00`) | `local-pdf-parser` | `BLOCKED` | 40/100 | Caught exact line-item discrepancy (`222.00` vs `240.00`) |
| 4 | `04-messy-scan-no-po.png` | **Noisy/skewed PNG scan**, missing PO, UK date `05/12/2026` | `local-ocr-tesseract` (68% conf) | `NEEDS_REVIEW` | 45/100 | Extracted header & totals, **missed line items**; flagged OCR 68% + missing PO |
| 5 | `05-inverted-dates-summary-only.pdf` | **Inverted dates** (`dueDate` 2026-11-01 < `invoiceDate` 2026-12-15), summary-only, no PO | `local-pdf-parser` | `BLOCKED` | 70/100 | Blocked inverted due date; warned on missing PO & line items |
| 6 | `06-degraded-scan-plumber.png` | **Heavily degraded low-contrast noisy PNG scan** | `local-ocr-tesseract` (24% conf) | `BLOCKED` | 100/100 | OCR corrupted vendor & missed Inv # / Date; safely held payment |

---

## Detailed Observations & What the Tool Got Wrong

### 1. `01-clean-highway-maintenance.pdf`
- **Extracted**: `Northbridge Civil Works Ltd`, `INV-2026-1042`, `PO-8841`, `2026-12-10`, `2027-01-09`, 3 line items (`£1,380.00 + £520.00 + £450.00 = £2,350.00`), VAT `£470.00`, Grand Total `£2,820.00`.
- **Verdict**: `SAFE_TO_APPROVE` (0/100).
- **Bug found & fixed during testing**:
  - Initially `pdf-parse` v1.1.1 threw `Illegal character: 41` on this `pdfkit` PDF, and the VAT regex failed to match `VAT (20%): £470.00` because `\b` followed `)` instead of `VAT`. Adding `pdftotext` fallback in `extractor.js` and fixing the `\b` placement in `parser.js` resolved both issues.
  - Initially `10/12/2026` emitted an ambiguous-date warning note even though the invoice is in `GBP`; scoping ambiguity warnings to non-GBP invoices prevented false `NEEDS_REVIEW` warnings on standard UK dates.

### 2. `02-duplicate-highway-rescan.pdf`
- **Scenario**: Simulates the exact council incident ("one invoice was paid twice"): same invoice resubmitted with `"Northbridge Civil Works Limited"` instead of `"Ltd"` and `"INV 2026 1042"` instead of `"INV-2026-1042"` in a freshly generated PDF (different SHA-256 hash).
- **Bug found & fixed during testing**:
  - First run truncated `INV 2026 1042` to `"INV"` because the invoice-number regex stopped at whitespace. Updating the identifier regex to permit internal spaces resolved it.
- **Outcome**: `BLOCKED` (`FAIL: Duplicate invoice detected — Vendor "Northbridge Civil Works Limited" + Invoice "INV 2026 1042" already exists`).

### 3. `03-math-mismatch-catering.pdf`
- **Extracted**: `Civic Catering & Events Co`, `CCE-901`, `PO-8899`, Line 1 `12 × £18.50 = £240.00`, Line 2 `4 × £25.00 = £100.00`, Subtotal `£340.00`, VAT `£68.00`, Total `£408.00`.
- **Outcome**: `BLOCKED` (`FAIL: Line item calculation mismatch: Line 1 ("Council committee buffet platters"): 12 × 18.5 = 222.00, found 240.00`).
- **How checked**: Verified that even when `subtotal + tax = total` looks internally consistent (`340 + 68 = 408`), checking each line item independently catches the £18 overcharge.

### 4. `04-messy-scan-no-po.png` (Noisy Scan)
- **Extracted**: `Greenway Parks & Grounds Ltd`, `GP-4410`, `2026-12-05`, `2027-01-04`, Subtotal `£500.00`, VAT `£100.00`, Total `£600.00`.
- **What the tool got wrong (and caught during testing)**:
  1. **Earlier bug**: `P\.?\s*O\.?` without a leading word boundary matched `"disposal"` in `"Green waste disposal"` and extracted `poNumber: "sal"`! Fixed by requiring `\b` before `PO` and requiring a colon/hash or digit in the PO token.
  2. **Earlier bug**: OCR appended a trailing colon (`"05/12/2026 :"`), breaking date parsing. Fixed by trimming trailing punctuation in `parseInvoiceDate`.
  3. **Remaining limitation**: Because of scan noise/skew (OCR confidence 68%), Tesseract did not preserve column spacing on the two line-item rows, so `lineItems` extracted as `[]`.
- **Outcome**: `NEEDS_REVIEW` (45/100) — clearly warns the clerk: `No line items extracted`, `Missing Purchase Order (PO) number`, and `OCR confidence 68% — verify scanned text carefully`.

### 5. `05-inverted-dates-summary-only.pdf`
- **Extracted**: `Metro Waste Solutions`, `MWS-772`, `invoiceDate: 2026-12-15`, `dueDate: 2026-11-01`, `lineItems: []`, `subtotal: 950`, `taxAmount: 190`, `totalAmount: 1140`.
- **Outcome**: `BLOCKED` (70/100) — fails `Due date (2026-11-01) is earlier than invoice date (2026-12-15)` and warns on missing PO and missing line items.

### 6. `06-degraded-scan-plumber.png` (Heavily Degraded Scan)
- **What the tool got wrong**: At 24% OCR confidence on low-contrast gray text with 4.5% salt-and-pepper noise and row skew, Tesseract misread the vendor line as `"~~ Thames Valley Plumbing Services a sa"` and failed to extract `invoiceNumber` (`null`), `invoiceDate` (`null`), and `lineItems` (`[]`), recovering only `totalAmount: 270`.
- **Outcome**: `BLOCKED` (100/100) — fails `Missing required payment fields (Missing: invoiceNumber, invoiceDate)` and warns on `OCR confidence 24%` and unverified total.
- **Why this is the right behaviour**: Instead of guessing or auto-approving a garbage extraction, the tool holds payment and shows the raw image side-by-side so the clerk can either read & enter the fields manually (then `Save & Re-Verify`) or enable Vision AI (`GEMINI_API_KEY` / `OPENAI_API_KEY`) for noisy scans.

---

## Automated Test Suite (`npm test`)

All 12 unit and API integration tests in `tests/` (`parser.test.js`, `validator.test.js`, `api.test.js`) verify:
- Date parsing edge cases (ISO, UK, US overflow, named months, invalid `31/02/2026`)
- Money parsing (`£`, `$`, commas, parentheses negatives)
- Vendor legal-suffix normalization (`Ltd` vs `Limited`) and invoice-number punctuation normalization
- Exact file-hash duplicates, exact normalized duplicates, and near-duplicates
- Line-item math, subtotal, and grand-total reconciliation
- Inverted date rejection and missing PO warnings
- End-to-end HTTP upload, invalid/disguised PDF rejection (`400`), `409 Conflict` guard against approving `BLOCKED` invoices without override justification, clerk edit + re-verify preserving original `extractedData`, and CSV formula-injection neutralization (`'=...`).

