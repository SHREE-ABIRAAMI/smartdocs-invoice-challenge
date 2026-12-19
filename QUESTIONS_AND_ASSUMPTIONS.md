# Questions & Assumptions — City Council Accounts Payable

Because the city council is a real customer with procurement, audit, and payment controls, these are the discovery questions I would ask before putting this tool into production — along with the pragmatic assumptions made to deliver a working v1 now.

---

## Questions I Would Ask the Council

### 1. Duplicate Payment & Credit Note Rules
1. **What defines a duplicate in your ERP?** Is an invoice uniquely identified by `(Supplier ID, Invoice Number)`, or can the same supplier reuse invoice numbers across financial years?
2. **How are amended invoices and credit notes handled?** If a supplier sends a corrected invoice with the same invoice number, should it be blocked or linked as a replacement? How should negative totals (credit notes) be routed?
3. **Historical ledger window:** When we launch, can we import the last 12–24 months of paid invoice numbers/vendors so duplicates against *past* payments are caught immediately?

### 2. Procurement & Approval Controls
4. **Purchase Order (PO) policy:** Are PO numbers mandatory on *all* supplier invoices, or are certain categories (utilities, statutory fees, low-value petty spend under e.g. £100) exempt ("No-PO" invoices)?
5. **Approval thresholds & separation of duties:** Who is allowed to approve invoices above £5,000 or override a `BLOCKED` warning? Can the same clerk who uploads an invoice also approve it?
6. **Three-way matching:** Should the tool eventually cross-check extracted line items and totals against an open PO and Goods Receipt Note (GRN) in your finance system, or is CSV/JSON export for import sufficient for Phase 1?

### 3. Tax, Currency & Supplier Fraud
7. **VAT & rounding rules:** Should VAT rates be strictly validated (e.g., 20% UK standard / 5% reduced / 0% exempt), or can a single invoice mix zero-rated and standard-rated line items?
8. **Bank detail change alerts:** Do suppliers change bank details on invoice PDFs? Should the tool flag when a supplier's sort code/account number differs from their master vendor record (a common fraud vector)?
9. **Multi-currency invoices:** Are all payments in GBP, or do you pay EUR/USD suppliers?

### 4. Privacy, Security & Operations
10. **Data residency & AI policy:** Are supplier invoices allowed to be sent to external cloud LLM APIs (Gemini/OpenAI), or do council data-protection rules require UK/EU-hosted models or strictly on-premise OCR?
11. **Volume & SLA:** "Hundreds per week" implies ~50–150/day. Do clerks upload single PDFs interactively, or do you also need bulk ZIP/email-inbox ingestion (`invoices@council.gov.uk`)?
12. **Retention & audit:** How long must original invoice files and clerk audit logs be retained for statutory audit (typically 6–7 years in UK local government)?

---

## Assumptions Made for This Implementation

Where answers were not yet available, I made the following explicit assumptions and documented them in the UI/code:

1. **UK Local Council Context (`GBP` & `DD/MM/YYYY`)**: Assumed `GBP (£)` as the default currency when no symbol is present, and UK `DD/MM/YYYY` ordering for ambiguous numeric dates like `05/12/2026` on GBP invoices.
2. **Duplicate Scope**: Assumed `(normalized vendor name + normalized invoice number)` should be unique across non-rejected invoices. Legal suffix differences (`Ltd` vs `Limited`) and punctuation/spacing (`INV-2026-1042` vs `INV 2026 1042`) are normalized so rescans and re-submissions are caught.
3. **PO Number as a Soft Warning (`NEEDS_REVIEW`)**: Missing a PO number flags the invoice for a human look rather than hard-blocking it, assuming some council invoices (utilities/emergency repairs) arrive without a prior PO.
4. **Arithmetic Tolerance (`±0.02`)**: Allowed a 2-pence rounding tolerance across `qty × unitPrice`, line-item sums, and `subtotal + tax = total` to avoid false positives from line-level penny rounding.
5. **Single-Invoice Interactive Upload + Payment-System Export**: Built an interactive web upload workbench with persistent ledger and CSV/JSON export, while keeping extraction modular so batch/email ingestion or ERP API push can be added later.
6. **Zero-Key Operability + Optional Cloud AI**: Assumed reviewers and offline environments may run the app without external LLM credentials, so local PDF + Tesseract OCR works out of the box while optional Gemini/OpenAI Vision handles messy scans when configured.
7. **Auditability Over Silent Auto-Correction**: Assumed clerks must always see what the AI/OCR extracted vs what they edited, and cannot approve a `BLOCKED` invoice without fixing the issue or entering an explicit override justification.

