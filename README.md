# Council Invoice Triage — "The Invoice That Almost Got Paid"

A web tool for a city council accounts payable team that extracts structured data from supplier invoices (PDFs and scanned images), cross-checks arithmetic and business rules deterministically, blocks duplicate payment risks, and gives clerks a clear, auditable verdict on what is safe to approve versus what needs a human look.

---

## 1. Problem Statement

A city council's accounts team receives hundreds of supplier invoices per week as PDFs and scans. Currently, staff retype invoice data into the payment system manually, allowing transcription errors and duplicate payments (such as paying the same invoice twice) to slip through.

The goal is a focused web tool where a clerk uploads an invoice, inspects extracted fields (`vendor`, `invoice number`, `dates`, `PO number`, `line items`, `totals`), and immediately sees whether the invoice is **Safe to Approve**, **Needs a Human Look**, or must be **Blocked / Held**.

---

## 2. Solution Overview

The core design principle is **AI extracts, deterministic rules verify**:

- **Dual-Mode Document Extraction (`src/services/extractor.js`, `src/services/parser.js`)**:
  - **AI Vision Mode** (optional, via `GEMINI_API_KEY` or `OPENAI_API_KEY`, or session-only keys in the UI): Sends PDFs/images directly to a multimodal LLM for layout-aware JSON extraction.
  - **Zero-Key Local Fallback** (active out of the box): Extracts digital PDF text (`pdf-parse` + `pdftotext` fallback) and runs local OCR (`tesseract.js` + `pdftoppm` for scanned PDFs) followed by a deterministic invoice parser.
- **Deterministic Verification & Duplicate Guard (`src/services/validator.js`)**:
  - **Duplicate detection**: Checks exact file SHA-256 hash, normalized `vendor + invoice number` (ignoring legal suffixes like `Ltd`/`Limited` and punctuation/spacing like `INV-2026-1042` vs `INV 2026 1042`), and near-duplicates (`invoice number + total`, or `vendor + total + invoice date`).
  - **Arithmetic reconciliation**: Independently checks `quantity × unitPrice = lineTotal`, `sum(lineItems) = subtotal`, and `subtotal + tax = total` within `0.02` rounding tolerance.
  - **Date & council controls**: Flags inverted dates (`dueDate < invoiceDate`), future/stale invoice dates, missing required fields, missing Purchase Order (`PO`) numbers, and low OCR/extraction confidence.
- **Clerk Review Workbench (`public/`)**:
  - Side-by-side original document preview (inline PDF/image + raw extracted text toggle) and editable structured fields.
  - Clear triage banner (`SAFE TO APPROVE`, `NEEDS HUMAN LOOK`, `BLOCKED / HOLD`), itemized verification checklist, clickable duplicate comparison jump, live re-verification (`Save & Re-Verify`), payment decision guard (blocking accidental approval of `BLOCKED` invoices without an explicit override reason), audit trail, and CSV/JSON export.

---

## 3. Architecture

```text
Browser Clerk Workbench (public/index.html, app.js, styles.css)
        │  multipart upload / JSON edits / decisions / CSV & JSON export
        ▼
Express HTTP API (src/app.js, src/server.js)
  ├── POST /api/invoices/upload    ──► Magic-byte & MIME validation
  │                                 ──► Extraction (Gemini/OpenAI Vision OR PDF/Tesseract OCR)
  │                                 ──► Deterministic Verification & Duplicate Check
  ├── PUT  /api/invoices/:id/verify ──► Clerk edits -> Re-verify (preserves AI baseline)
  ├── POST /api/invoices/:id/decision ► Approve / Flag / Reject (blocks override w/o reason)
  └── GET  /api/invoices/export    ──► Payment-ready CSV (formula-safe) / JSON
        │
        ▼
SQLite Persistence via sql.js (src/services/store.js) + Uploaded File Store
```

---

## 4. Technology Stack

- **Runtime**: Node.js (`>=20.0.0`, ES Modules)
- **Web Server & Uploads**: Express `4.x`, Multer `2.x`
- **Extraction & OCR**: `pdf-parse`, `tesseract.js` (WASM OCR), optional `poppler-utils` (`pdftotext`, `pdftoppm`), optional Gemini / OpenAI REST APIs via native `fetch`
- **Database**: `sql.js` (pure WASM SQLite persisted atomically to `./data/invoices.sqlite`, zero native compiler dependency)
- **Frontend**: Vanilla HTML/CSS/JS (zero build step, zero external CDN assets)
- **Testing & Fixtures**: Node `node:test`, `pdfkit`, `pngjs`

---

## 5. Setup & Installation

### Prerequisites
- **Node.js 20+** and **npm**
- Optional (recommended for scanned PDFs when running without an AI Vision API key): `poppler-utils` (`pdftotext`, `pdftoppm`)

### Install
```bash
git clone <your-repo-url>
cd SmartDocs
npm install
cp .env.example .env   # optional: add GEMINI_API_KEY or OPENAI_API_KEY
```

---

## 6. How to Run

Start the web server:
```bash
npm start
```
Then open `http://localhost:3000`.

### Optional: AI Vision Configuration
- **Without API keys**: The app runs immediately using local PDF parsing + Tesseract OCR. Note that the first image OCR run downloads `eng.traineddata.gz` into `./data/tessdata/`.
- **With Gemini or OpenAI**: Set `GEMINI_API_KEY` or `OPENAI_API_KEY` in `.env`, or click **AI Key Settings** in the top bar to supply a session-only key in the browser.

### Free Hosting Deployment
The repository includes a `Dockerfile` (with `poppler-utils` preinstalled) and runs on any free Node/Docker tier (Render, Railway, Fly.io):
1. Connect the GitHub repository as a Web Service (Docker runtime or Node 20 runtime).
2. Set `PORT=3000` (or platform-injected `PORT`) and optionally `GEMINI_API_KEY`.
3. Note: Free tiers with ephemeral disks reset `./data` and `./uploads` on container restart; attach a small persistent volume or external object/DB storage for production council use.

---

## 7. How to Test & Reproduce Samples

Run the automated unit and API integration tests:
```bash
npm test
```

Regenerate the 6 realistic & messy test invoices in `samples/` and run them through the full upload pipeline:
```bash
npm run generate-samples
npm run verify-samples
```

---

## 8. Key Design Decisions & Trade-offs

1. **Deterministic verification separated from AI extraction**: LLMs and OCR can misread digits or hallucinate consistent totals. Every arithmetic check, date check, and duplicate check runs deterministically in `validator.js` against raw extracted numbers.
2. **Preserving original extracted data vs clerk edits**: `extracted_json` is immutable after upload; clerk corrections are saved in `verified_json` with audit events so reviewers can track extraction accuracy over time.
3. **Pure-JS/WASM SQLite (`sql.js`) + vanilla frontend**: Eliminates C++ build toolchains (`node-gyp`) and frontend bundlers so the app installs and boots reliably across environments.
4. **Hard guard on `BLOCKED` approvals**: Clerks cannot accidentally approve a duplicate or math-failing invoice unless they fix the underlying fields and re-verify, or explicitly check the override confirmation and write a ≥5-character justification.

---

## 9. Known Limitations

- **Degraded scans in zero-key OCR mode**: As shown in `VERIFICATION_LOG.md` (`06-degraded-scan-plumber.png`), heavily noisy or skewed scans yield low Tesseract OCR accuracy (~24%) and miss line tables; configuring `GEMINI_API_KEY` or `OPENAI_API_KEY` is recommended for poor-quality scans.
- **No live ERP/PO master lookup**: PO numbers are validated for presence and format, not checked against an external council purchase-order database or supplier bank-detail registry.
- **Single-tenant SQLite storage**: Appropriate for an early prototype/pilot; multi-clerk concurrent high-volume council usage should migrate `store.js` to PostgreSQL + S3/blob storage.
- **No user authentication**: Clerk identity is a simple name input for the audit log; production deployment requires council SSO/RBAC.

---

## 10. Related Challenge Deliverables

- [QUESTIONS_AND_ASSUMPTIONS.md](./QUESTIONS_AND_ASSUMPTIONS.md) — Discovery questions for the council and assumptions made
- [VERIFICATION_LOG.md](./VERIFICATION_LOG.md) — Test results across 6 sample invoices (including messy & duplicate cases)
- [AI_USAGE.md](./AI_USAGE.md) — Transparent log of AI tool usage and manual verification

