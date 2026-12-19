import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { getConfig } from './config.js';
import { extractInvoice, sha256 } from './services/extractor.js';
import { parseMoney, round2 } from './services/parser.js';
import { InvoiceStore } from './services/store.js';
import { verifyInvoice } from './services/validator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const ALLOWED_MIME = new Map([
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
]);

function hasValidMagicBytes(buffer, mimeType) {
  if (!buffer || buffer.length < 4) return false;
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function sanitizeEditablePayload(body, existingVerified) {
  const numOrNull = (val) => {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') return Number.isFinite(val) ? round2(val) : null;
    return parseMoney(String(val));
  };

  const lineItems = Array.isArray(body?.lineItems)
    ? body.lineItems
        .filter((i) => i && (String(i.description || '').trim() || i.lineTotal !== null))
        .map((i) => ({
          description: String(i.description || '').trim(),
          quantity: i.quantity === '' || i.quantity === null || i.quantity === undefined ? null : Number(i.quantity),
          unitPrice: numOrNull(i.unitPrice),
          lineTotal: numOrNull(i.lineTotal),
        }))
    : existingVerified.lineItems || [];

  return {
    vendorName: body?.vendorName !== undefined ? (String(body.vendorName).trim() || null) : existingVerified.vendorName,
    invoiceNumber: body?.invoiceNumber !== undefined ? (String(body.invoiceNumber).trim() || null) : existingVerified.invoiceNumber,
    poNumber: body?.poNumber !== undefined ? (String(body.poNumber).trim() || null) : existingVerified.poNumber,
    invoiceDate: body?.invoiceDate !== undefined ? (String(body.invoiceDate).trim() || null) : existingVerified.invoiceDate,
    dueDate: body?.dueDate !== undefined ? (String(body.dueDate).trim() || null) : existingVerified.dueDate,
    currency: body?.currency ? String(body.currency).trim().toUpperCase() : existingVerified.currency || 'GBP',
    lineItems,
    subtotal: body?.subtotal !== undefined ? numOrNull(body.subtotal) : existingVerified.subtotal,
    taxAmount: body?.taxAmount !== undefined ? numOrNull(body.taxAmount) : existingVerified.taxAmount,
    totalAmount: body?.totalAmount !== undefined ? numOrNull(body.totalAmount) : existingVerified.totalAmount,
    // When a clerk explicitly edits fields, mark edited fields as high confidence unless left blank
    fieldConfidence: {
      ...(existingVerified.fieldConfidence || {}),
      vendorName: body?.vendorName ? 'high' : 'missing',
      invoiceNumber: body?.invoiceNumber ? 'high' : 'missing',
      invoiceDate: body?.invoiceDate ? 'high' : 'missing',
      totalAmount: body?.totalAmount !== null && body?.totalAmount !== '' && body?.totalAmount !== undefined ? 'high' : 'missing',
    },
    parserNotes: [],
  };
}

function escapeCsvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  // Prevent CSV formula injection in spreadsheet tools
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function createApp(customConfig = {}) {
  const config = { ...getConfig(), ...customConfig };
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(config.uploadDir, { recursive: true });

  const store = new InvoiceStore(config.dataDir);
  await store.init();

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxFileSizeBytes },
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      aiProviders: {
        geminiConfigured: Boolean(config.geminiApiKey),
        openaiConfigured: Boolean(config.openaiApiKey),
      },
    });
  });

  app.get('/api/invoices', (_req, res) => {
    const invoices = store.listInvoices();
    const stats = {
      total: invoices.length,
      safe: invoices.filter((i) => i.verdict === 'SAFE_TO_APPROVE').length,
      needsReview: invoices.filter((i) => i.verdict === 'NEEDS_REVIEW').length,
      blocked: invoices.filter((i) => i.verdict === 'BLOCKED').length,
      approved: invoices.filter((i) => i.decision.status === 'approved').length,
      pending: invoices.filter((i) => i.decision.status === 'pending').length,
      flagged: invoices.filter((i) => i.decision.status === 'flagged').length,
      rejected: invoices.filter((i) => i.decision.status === 'rejected').length,
    };
    res.json({ stats, invoices });
  });

  app.get('/api/invoices/export', (req, res) => {
    const format = String(req.query.format || 'json').toLowerCase();
    const scope = String(req.query.scope || 'approved').toLowerCase();
    let invoices = store.listInvoices();
    if (scope === 'approved') {
      invoices = invoices.filter((i) => i.decision.status === 'approved');
    }

    const rows = invoices.map((inv) => ({
      id: inv.id,
      decisionStatus: inv.decision.status,
      verdict: inv.verdict,
      vendorName: inv.verifiedData.vendorName || '',
      invoiceNumber: inv.verifiedData.invoiceNumber || '',
      poNumber: inv.verifiedData.poNumber || '',
      invoiceDate: inv.verifiedData.invoiceDate || '',
      dueDate: inv.verifiedData.dueDate || '',
      currency: inv.verifiedData.currency || 'GBP',
      subtotal: inv.verifiedData.subtotal ?? '',
      taxAmount: inv.verifiedData.taxAmount ?? '',
      totalAmount: inv.verifiedData.totalAmount ?? '',
      lineItemCount: Array.isArray(inv.verifiedData.lineItems) ? inv.verifiedData.lineItems.length : 0,
      decidedBy: inv.decision.decidedBy || '',
      decidedAt: inv.decision.decidedAt || '',
      sourceFile: inv.originalName,
    }));

    if (format === 'csv') {
      const headers = Object.keys(
        rows[0] || {
          id: '',
          decisionStatus: '',
          verdict: '',
          vendorName: '',
          invoiceNumber: '',
          poNumber: '',
          invoiceDate: '',
          dueDate: '',
          currency: '',
          subtotal: '',
          taxAmount: '',
          totalAmount: '',
          lineItemCount: '',
          decidedBy: '',
          decidedAt: '',
          sourceFile: '',
        }
      );
      const csvLines = [
        headers.join(','),
        ...rows.map((r) => headers.map((h) => escapeCsvCell(r[h])).join(',')),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="council-invoices-${scope}.csv"`);
      return res.send(csvLines.join('\r\n'));
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="council-invoices-${scope}.json"`);
    return res.send(JSON.stringify({ exportedAt: new Date().toISOString(), scope, count: rows.length, invoices: rows }, null, 2));
  });

  app.get('/api/invoices/:id', (req, res) => {
    const invoice = store.getInvoice(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    return res.json(invoice);
  });

  app.get('/api/invoices/:id/file', async (req, res) => {
    const invoice = store.getInvoice(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    try {
      const absPath = path.resolve(invoice.storedPath);
      const uploadRoot = path.resolve(config.uploadDir);
      if (!absPath.startsWith(uploadRoot + path.sep)) {
        return res.status(403).json({ error: 'Invalid file path' });
      }
      const data = await fs.readFile(absPath);
      res.setHeader('Content-Type', invoice.mimeType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(data);
    } catch {
      return res.status(404).json({ error: 'Stored invoice file missing' });
    }
  });

  app.post('/api/invoices/upload', upload.single('file'), async (req, res, next) => {
    try {
      const file = req.file;
      if (!file) {
        return res.status(400).json({ error: 'Please select a PDF or image invoice file to upload.' });
      }
      if (!ALLOWED_MIME.has(file.mimetype)) {
        return res.status(400).json({
          error: `Unsupported file type "${file.mimetype}". Allowed types: PDF, PNG, JPEG, WEBP.`,
        });
      }
      if (file.size === 0 || !hasValidMagicBytes(file.buffer, file.mimetype)) {
        return res.status(400).json({
          error: 'File appears empty, corrupted, or does not match its declared PDF/image format.',
        });
      }

      const id = crypto.randomUUID();
      const ext = ALLOWED_MIME.get(file.mimetype);
      const storedPath = path.join(config.uploadDir, `${id}${ext}`);
      await fs.writeFile(storedPath, file.buffer);

      const fileHash = sha256(file.buffer);
      const overrideKeys = {
        geminiApiKey: req.get('x-gemini-api-key') || '',
        openaiApiKey: req.get('x-openai-api-key') || '',
      };

      const extraction = await extractInvoice({
        buffer: file.buffer,
        mimeType: file.mimetype,
        config,
        overrideKeys,
      });

      const existing = store.listInvoices();
      const validation = verifyInvoice(extraction.extractedData, existing, {
        fileHash,
        currentId: id,
        extractionEngine: extraction.extractionEngine,
        ocrConfidence: extraction.ocrConfidence,
        parserNotes: extraction.extractedData.parserNotes,
      });

      const actor = String(req.body?.actor || 'Accounts Clerk').trim().slice(0, 60) || 'Accounts Clerk';
      const created = await store.createInvoice(
        {
          id,
          originalName: path.basename(file.originalname || `invoice${ext}`).slice(0, 140),
          mimeType: file.mimetype,
          fileSize: file.size,
          fileHash,
          storedPath,
          extractionEngine: extraction.extractionEngine,
          ocrConfidence: extraction.ocrConfidence,
          rawText: extraction.rawText,
          extractedData: extraction.extractedData,
          verifiedData: extraction.extractedData,
          validation,
        },
        actor
      );

      return res.status(201).json(created);
    } catch (err) {
      return next(err);
    }
  });

  app.put('/api/invoices/:id/verify', async (req, res, next) => {
    try {
      const existingInvoice = store.getInvoice(req.params.id);
      if (!existingInvoice) return res.status(404).json({ error: 'Invoice not found' });

      const updatedFields = sanitizeEditablePayload(req.body, existingInvoice.verifiedData);
      const allInvoices = store.listInvoices();
      const validation = verifyInvoice(updatedFields, allInvoices, {
        fileHash: existingInvoice.fileHash,
        currentId: existingInvoice.id,
        extractionEngine: existingInvoice.extractionEngine,
        ocrConfidence: null, // Clerk has manually reviewed & edited values
        parserNotes: [],
      });

      const actor = String(req.body?.actor || 'Accounts Clerk').trim().slice(0, 60) || 'Accounts Clerk';
      const updated = await store.updateVerification(existingInvoice.id, {
        verifiedData: updatedFields,
        validation,
        actor,
        detail: `Clerk updated & re-verified fields -> ${validation.verdict}`,
      });
      return res.json(updated);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/invoices/:id/decision', async (req, res, next) => {
    try {
      const invoice = store.getInvoice(req.params.id);
      if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

      const status = String(req.body?.status || '').toLowerCase();
      if (!['approved', 'flagged', 'rejected', 'pending'].includes(status)) {
        return res.status(400).json({ error: 'Decision status must be approved, flagged, rejected, or pending.' });
      }

      const notes = String(req.body?.notes || '').trim().slice(0, 500);
      const actor = String(req.body?.actor || 'Accounts Clerk').trim().slice(0, 60) || 'Accounts Clerk';
      const overrideBlocked = Boolean(req.body?.overrideBlocked);

      if (status === 'approved' && invoice.verdict === 'BLOCKED') {
        if (!overrideBlocked || notes.length < 5) {
          return res.status(409).json({
            error:
              'This invoice is BLOCKED due to failed checks (e.g., duplicate or math error). Fix the fields and re-verify first, or provide an explicit override reason (min 5 characters).',
          });
        }
      }

      const updated = await store.setDecision(invoice.id, { status, notes, actor });
      return res.json(updated);
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/invoices/:id', async (req, res, next) => {
    try {
      const invoice = store.getInvoice(req.params.id);
      if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
      try {
        await fs.unlink(invoice.storedPath);
      } catch {
        // Ignore missing file on disk
      }
      await store.deleteInvoice(invoice.id);
      return res.json({ deleted: true, id: invoice.id });
    } catch (err) {
      return next(err);
    }
  });

  app.use(express.static(PUBLIC_DIR));

  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `File exceeds maximum size limit of ${Math.round(config.maxFileSizeBytes / (1024 * 1024))} MB.`,
        });
      }
      return res.status(400).json({ error: err.message });
    }
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  });

  app.locals.store = store;
  app.locals.config = config;
  return app;
}

