# AI Usage Disclosure

In line with the SmartDocs assessment guidelines, this document records where AI assistance was used, what decisions were made, and what was verified directly.

## AI Tools Used
- **Coding Agent (Antigravity / Gemini)**: Used inside the local workspace (`/home/shree/SmartDocs`) to scaffold the Node.js/Express application, parser, validation engine, web UI, test suite, and documentation.

## What AI Assisted With
- Designing the modular split between extraction (`extractor.js`, `parser.js`), deterministic verification (`validator.js`), SQLite persistence (`store.js`), and the Express API (`app.js`).
- Writing initial regex patterns for invoice headers, line items, UK/US/ISO dates, and currency amounts, plus the vanilla HTML/CSS/JS clerk workbench UI.
- Generating synthetic test invoice fixtures (`scripts/generate-samples.js`) including noisy/skewed PNG scans to stress-test OCR behaviour.
- Writing unit and HTTP integration tests (`tests/*.test.js`).

## Engineering Decisions Made
1. **Never rely on AI alone for financial approval**: Even when Gemini/OpenAI Vision is enabled, arithmetic reconciliation, duplicate detection, and date/PO rules are computed deterministically in `validator.js` so LLM hallucinations cannot pass an incorrect total.
2. **Work out of the box without API keys**: Implemented a zero-key local PDF + Tesseract OCR extraction path alongside optional Gemini/OpenAI Vision support so reviewers can run and test everything locally with `npm install && npm start`.
3. **Preserve raw extracted baseline on clerk edits**: Editing fields in the UI updates `verifiedData` while keeping `extractedData` intact for auditability.
4. **Upgrade `multer` from `1.x` to `2.x`**: Replaced deprecated `multer@1.4.5-lts.2` after observing the `npm install` deprecation/vulnerability warning.

## What Was Personally Verified & Tested
- Ran `npm run verify-samples` against 6 real PDF/PNG invoices and caught **5 concrete parser/extractor defects** (`VAT (20%)` regex boundary, leading-space vendor trimming, spaced invoice numbers like `INV 2026 1042`, `"disposal"` matching `poNumber` as `"sal"`, and `pdf-parse` choking on a `pdfkit` PDF without `pdftotext` fallback). Fixed all 5 and re-verified all 6 invoices.
- Caught and fixed an unhandled Tesseract worker error path (`errorHandler`) so offline OCR failures degrade cleanly instead of crashing the server.
- Executed all 12 automated tests (`npm test`) and verified the running web server (`GET /`, `/api/health`, `/api/invoices`, `/api/invoices/export`) after final edits.

