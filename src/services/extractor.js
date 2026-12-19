import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { createWorker } from 'tesseract.js';
import { parseInvoiceText, parseMoney, round2 } from './parser.js';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
// Import internal implementation directly to avoid pdf-parse v1.1.1's index test harness
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const EXTRACTION_PROMPT = `You are an accounts-payable invoice extraction assistant for a city council.
Extract structured data from the provided invoice document. Return ONLY valid JSON matching this exact schema:
{
  "vendorName": string | null,
  "invoiceNumber": string | null,
  "poNumber": string | null,
  "invoiceDate": "YYYY-MM-DD" | null,
  "dueDate": "YYYY-MM-DD" | null,
  "currency": "GBP" | "USD" | "EUR" | string,
  "lineItems": [
    { "description": string, "quantity": number | null, "unitPrice": number | null, "lineTotal": number | null }
  ],
  "subtotal": number | null,
  "taxAmount": number | null,
  "totalAmount": number | null,
  "fieldConfidence": {
    "vendorName": "high" | "medium" | "low" | "missing",
    "invoiceNumber": "high" | "medium" | "low" | "missing",
    "poNumber": "high" | "medium" | "low" | "missing",
    "invoiceDate": "high" | "medium" | "low" | "missing",
    "dueDate": "high" | "medium" | "low" | "missing",
    "lineItems": "high" | "medium" | "low" | "missing",
    "subtotal": "high" | "medium" | "low" | "missing",
    "taxAmount": "high" | "medium" | "low" | "missing",
    "totalAmount": "high" | "medium" | "low" | "missing"
  },
  "parserNotes": string[]
}
Rules:
- Copy numbers exactly as written on the invoice; do NOT silently fix arithmetic errors.
- If a value is blurry, ambiguous, or missing, set confidence to "low" or "missing" and explain in parserNotes.
- Use ISO dates YYYY-MM-DD (assume DD/MM/YYYY for ambiguous numeric dates).`;

function sanitizeAiPayload(raw) {
  const numOrNull = (v) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? round2(v) : null;
    return parseMoney(String(v));
  };

  const lineItems = Array.isArray(raw?.lineItems)
    ? raw.lineItems
        .filter((item) => item && (item.description || item.lineTotal !== undefined))
        .map((item) => ({
          description: String(item.description || '').trim(),
          quantity: item.quantity === null || item.quantity === undefined ? null : Number(item.quantity),
          unitPrice: numOrNull(item.unitPrice),
          lineTotal: numOrNull(item.lineTotal),
        }))
    : [];

  return {
    vendorName: raw?.vendorName ? String(raw.vendorName).trim() : null,
    invoiceNumber: raw?.invoiceNumber ? String(raw.invoiceNumber).trim() : null,
    poNumber: raw?.poNumber ? String(raw.poNumber).trim() : null,
    invoiceDate: raw?.invoiceDate ? String(raw.invoiceDate).trim() : null,
    dueDate: raw?.dueDate ? String(raw.dueDate).trim() : null,
    currency: raw?.currency ? String(raw.currency).trim().toUpperCase() : 'GBP',
    lineItems,
    subtotal: numOrNull(raw?.subtotal),
    taxAmount: numOrNull(raw?.taxAmount),
    totalAmount: numOrNull(raw?.totalAmount),
    fieldConfidence: raw?.fieldConfidence && typeof raw.fieldConfidence === 'object' ? raw.fieldConfidence : {},
    parserNotes: Array.isArray(raw?.parserNotes) ? raw.parserNotes.map(String) : [],
  };
}

function parseJsonResponse(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonText = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(jsonText);
}

async function extractWithGemini({ buffer, mimeType, apiKey, model }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [
      {
        parts: [
          { text: EXTRACTION_PROMPT },
          {
            inline_data: {
              mime_type: mimeType,
              data: buffer.toString('base64'),
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
    },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  return sanitizeAiPayload(parseJsonResponse(text));
}

async function extractWithOpenAI({ buffer, mimeType, apiKey, model, textHint }) {
  const content = [{ type: 'text', text: EXTRACTION_PROMPT }];
  if (mimeType.startsWith('image/')) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${mimeType};base64,${buffer.toString('base64')}` },
    });
  } else if (textHint) {
    content.push({ type: 'text', text: `Document text:\n${textHint}` });
  } else {
    throw new Error('OpenAI Vision requires an image or extracted PDF text');
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content }],
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI API HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return sanitizeAiPayload(parseJsonResponse(text));
}

async function runOcrOnImageBuffer(buffer, dataDir) {
  const cacheDir = path.join(dataDir, 'tessdata');
  await fs.mkdir(cacheDir, { recursive: true });
  const worker = await createWorker('eng', 1, {
    cachePath: cacheDir,
    logger: () => {},
    errorHandler: () => {},
  });
  try {
    const result = await worker.recognize(buffer);
    return {
      text: result?.data?.text || '',
      confidence: typeof result?.data?.confidence === 'number' ? result.data.confidence : null,
    };
  } finally {
    await worker.terminate();
  }
}

async function renderPdfPagesToPng(pdfBuffer) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'smartdocs-pdf-'));
  try {
    const pdfPath = path.join(tmpDir, 'input.pdf');
    const outPrefix = path.join(tmpDir, 'page');
    await fs.writeFile(pdfPath, pdfBuffer);
    await execFileAsync('pdftoppm', ['-png', '-r', '200', '-f', '1', '-l', '3', pdfPath, outPrefix]);
    const files = (await fs.readdir(tmpDir))
      .filter((f) => f.startsWith('page') && f.endsWith('.png'))
      .sort();
    const buffers = [];
    for (const file of files) {
      buffers.push(await fs.readFile(path.join(tmpDir, file)));
    }
    return buffers;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function extractPdfTextWithPoppler(pdfBuffer) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'smartdocs-pdftext-'));
  try {
    const pdfPath = path.join(tmpDir, 'input.pdf');
    await fs.writeFile(pdfPath, pdfBuffer);
    const { stdout } = await execFileAsync('pdftotext', ['-layout', pdfPath, '-']);
    return (stdout || '').trim();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Extract structured invoice fields from an uploaded PDF or image buffer.
 * Uses Gemini / OpenAI if an API key is provided; otherwise falls back to local PDF + Tesseract OCR.
 */
export async function extractInvoice({ buffer, mimeType, config, overrideKeys = {} }) {
  const notes = [];
  let rawText = '';
  let ocrConfidence = null;
  let pdfTextAttempted = false;

  if (mimeType === 'application/pdf') {
    try {
      const parsedPdf = await pdfParse(buffer);
      rawText = (parsedPdf?.text || '').trim();
      pdfTextAttempted = true;
    } catch (err) {
      try {
        rawText = await extractPdfTextWithPoppler(buffer);
        pdfTextAttempted = true;
      } catch {
        notes.push(`PDF text reader error: ${err.message}`);
      }
    }
    if (rawText.length < 30) {
      try {
        const popplerText = await extractPdfTextWithPoppler(buffer);
        if (popplerText.length > rawText.length) rawText = popplerText;
      } catch {
        // pdftotext unavailable; scanned PDF OCR below will handle it if needed
      }
    }
  }

  const geminiKey = (overrideKeys.geminiApiKey || config.geminiApiKey || '').trim();
  const openaiKey = (overrideKeys.openaiApiKey || config.openaiApiKey || '').trim();

  // 1. Try Gemini multimodal directly on PDF or image
  if (geminiKey) {
    try {
      const extracted = await extractWithGemini({
        buffer,
        mimeType,
        apiKey: geminiKey,
        model: config.geminiModel,
      });
      return {
        extractionEngine: `gemini:${config.geminiModel}`,
        ocrConfidence: null,
        rawText: rawText || '[Processed via Gemini Vision]',
        extractedData: extracted,
      };
    } catch (err) {
      notes.push(`Gemini extraction failed (${err.message}); fell back to local parser`);
    }
  }

  // 2. Try OpenAI (image directly, or PDF text / rendered PDF image)
  if (openaiKey) {
    try {
      let imageBuffer = mimeType.startsWith('image/') ? buffer : null;
      let imageMime = mimeType;
      if (!imageBuffer && mimeType === 'application/pdf' && rawText.length < 40) {
        try {
          const pages = await renderPdfPagesToPng(buffer);
          if (pages.length > 0) {
            imageBuffer = pages[0];
            imageMime = 'image/png';
          }
        } catch {
          // pdftoppm unavailable; proceed with rawText if any
        }
      }
      const extracted = await extractWithOpenAI({
        buffer: imageBuffer || buffer,
        mimeType: imageBuffer ? imageMime : mimeType,
        apiKey: openaiKey,
        model: config.openaiModel,
        textHint: rawText,
      });
      return {
        extractionEngine: `openai:${config.openaiModel}`,
        ocrConfidence: null,
        rawText: rawText || '[Processed via OpenAI Vision]',
        extractedData: extracted,
      };
    } catch (err) {
      notes.push(`OpenAI extraction failed (${err.message}); fell back to local parser`);
    }
  }

  // 3. Local OCR fallback for images or scanned PDFs with minimal embedded text
  let engine = 'local-pdf-parser';
  if (mimeType.startsWith('image/')) {
    engine = 'local-ocr-tesseract';
    try {
      const ocr = await runOcrOnImageBuffer(buffer, config.dataDir);
      rawText = ocr.text;
      ocrConfidence = ocr.confidence;
    } catch (err) {
      notes.push(`Local OCR failed (${err.message})`);
    }
  } else if (mimeType === 'application/pdf' && rawText.length < 30) {
    engine = 'local-ocr-tesseract';
    try {
      const pageBuffers = await renderPdfPagesToPng(buffer);
      if (pageBuffers.length === 0) {
        notes.push('Scanned PDF produced no renderable pages');
      } else {
        const texts = [];
        const confs = [];
        for (const pageBuf of pageBuffers) {
          const ocr = await runOcrOnImageBuffer(pageBuf, config.dataDir);
          if (ocr.text) texts.push(ocr.text);
          if (typeof ocr.confidence === 'number') confs.push(ocr.confidence);
        }
        rawText = texts.join('\n');
        ocrConfidence = confs.length > 0 ? confs.reduce((a, b) => a + b, 0) / confs.length : null;
      }
    } catch (err) {
      if (pdfTextAttempted && rawText.length === 0) {
        notes.push(
          'Scanned PDF has no embedded text and local PDF-to-image rendering is unavailable. Configure GEMINI_API_KEY or install poppler-utils (pdftoppm).'
        );
      } else {
        notes.push(`Scanned PDF OCR failed (${err.message})`);
      }
    }
  }

  const parsed = parseInvoiceText(rawText, { ocrConfidence });
  parsed.parserNotes = [...notes, ...(parsed.parserNotes || [])];

  return {
    extractionEngine: engine,
    ocrConfidence,
    rawText,
    extractedData: parsed,
  };
}
