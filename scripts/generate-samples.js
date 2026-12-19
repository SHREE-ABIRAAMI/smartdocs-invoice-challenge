import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import PDFDocument from 'pdfkit';
import { PNG } from 'pngjs';

const execFileAsync = promisify(execFile);
const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

function writePdf(filename, drawFn) {
  return new Promise((resolve, reject) => {
    const outPath = path.join(SAMPLES_DIR, filename);
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', async () => {
      await fs.writeFile(outPath, Buffer.concat(chunks));
      resolve(outPath);
    });
    doc.on('error', reject);
    drawFn(doc);
    doc.end();
  });
}

function addScanNoiseAndSkew(pngBuffer, { noiseLevel = 0.03, shiftRows = true } = {}) {
  const png = PNG.sync.read(pngBuffer);
  const { width, height, data } = png;
  const out = Buffer.alloc(data.length, 255);

  // Deterministic pseudo-random generator for reproducible messy scans
  let seed = 4219;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < height; y++) {
    const xShift = shiftRows ? Math.round(Math.sin((y / height) * Math.PI) * 3 - (y / height) * 4) : 0;
    for (let x = 0; x < width; x++) {
      const srcX = x - xShift;
      const dstIdx = (y * width + x) * 4;
      let r = 248, g = 247, b = 243;
      if (srcX >= 0 && srcX < width) {
        const srcIdx = (y * width + srcX) * 4;
        r = data[srcIdx];
        g = data[srcIdx + 1];
        b = data[srcIdx + 2];
      }
      // Subtle paper grain + salt-and-pepper specks
      const grain = Math.round((rand() - 0.5) * 18);
      if (rand() < noiseLevel) {
        const speck = rand() < 0.5 ? 70 : 240;
        r = g = b = speck;
      } else {
        r = Math.max(0, Math.min(255, r + grain));
        g = Math.max(0, Math.min(255, g + grain));
        b = Math.max(0, Math.min(255, b + grain));
      }
      out[dstIdx] = r;
      out[dstIdx + 1] = g;
      out[dstIdx + 2] = b;
      out[dstIdx + 3] = 255;
    }
  }
  png.data = out;
  return PNG.sync.write(png);
}

async function pdfToNoisyPng(pdfPath, pngOutPath, opts) {
  const prefix = pdfPath.replace(/\.pdf$/, '-tmp');
  await execFileAsync('pdftoppm', ['-png', '-r', '160', '-singlefile', pdfPath, prefix]);
  const rawPng = await fs.readFile(`${prefix}.png`);
  const noisy = addScanNoiseAndSkew(rawPng, opts);
  await fs.writeFile(pngOutPath, noisy);
  await fs.unlink(`${prefix}.png`);
}

await fs.mkdir(SAMPLES_DIR, { recursive: true });

// 1. Clean digital invoice (Expected: SAFE_TO_APPROVE)
await writePdf('01-clean-highway-maintenance.pdf', (doc) => {
  doc.font('Helvetica-Bold').fontSize(18).text('Northbridge Civil Works Ltd');
  doc.font('Helvetica').fontSize(10).text('44 Station Road, Northbridge, NB2 4QR | VAT Reg: GB 441 8821 09');
  doc.moveDown();
  doc.font('Helvetica-Bold').fontSize(14).text('TAX INVOICE');
  doc.font('Helvetica').fontSize(11);
  doc.text('Invoice Number: INV-2026-1042');
  doc.text('PO Number: PO-8841');
  doc.text('Invoice Date: 10/12/2026');
  doc.text('Due Date: 09/01/2027');
  doc.moveDown();
  doc.text('Bill To: City Council Accounts Payable');
  doc.moveDown();
  doc.font('Courier').fontSize(10);
  doc.text('Description                          Qty    Unit Price    Line Total');
  doc.text('---------------------------------------------------------------------');
  doc.text('Asphalt pothole repair mix (tonnes)   12       £115.00      £1,380.00');
  doc.text('Traffic cone & barrier hire (days)     8        £65.00        £520.00');
  doc.text('Crew call-out & surfacing labour       1       £450.00        £450.00');
  doc.moveDown();
  doc.font('Helvetica').fontSize(11);
  doc.text('Subtotal: £2,350.00');
  doc.text('VAT (20%): £470.00');
  doc.font('Helvetica-Bold').text('Grand Total: £2,820.00');
});

// 2. Duplicate invoice re-submitted with slight formatting variation (Expected: BLOCKED)
await writePdf('02-duplicate-highway-rescan.pdf', (doc) => {
  doc.font('Helvetica-Bold').fontSize(17).text('Northbridge Civil Works Limited');
  doc.font('Helvetica').fontSize(10).text('44 Station Road, Northbridge');
  doc.moveDown();
  doc.font('Helvetica-Bold').fontSize(13).text('INVOICE COPY');
  doc.font('Helvetica').fontSize(11);
  doc.text('Invoice No: INV 2026 1042');
  doc.text('Purchase Order: PO-8841');
  doc.text('Invoice Date: 10 Dec 2026');
  doc.text('Due Date: 09 Jan 2027');
  doc.moveDown();
  doc.font('Courier').fontSize(10);
  doc.text('Asphalt pothole repair mix (tonnes)   12       £115.00      £1,380.00');
  doc.text('Traffic cone & barrier hire (days)     8        £65.00        £520.00');
  doc.text('Crew call-out & surfacing labour       1       £450.00        £450.00');
  doc.moveDown();
  doc.font('Helvetica').fontSize(11);
  doc.text('Subtotal: £2,350.00');
  doc.text('VAT (20%): £470.00');
  doc.font('Helvetica-Bold').text('Total Due: £2,820.00');
});

// 3. Arithmetic mismatch invoice (Expected: BLOCKED)
await writePdf('03-math-mismatch-catering.pdf', (doc) => {
  doc.font('Helvetica-Bold').fontSize(18).text('Civic Catering & Events Co');
  doc.font('Helvetica').fontSize(10).text('18 Market Lane, Town Centre');
  doc.moveDown();
  doc.font('Helvetica-Bold').fontSize(14).text('INVOICE');
  doc.font('Helvetica').fontSize(11);
  doc.text('Invoice Number: CCE-901');
  doc.text('PO Number: PO-8899');
  doc.text('Invoice Date: 2026-12-12');
  doc.text('Due Date: 2027-01-11');
  doc.moveDown();
  doc.font('Courier').fontSize(10);
  doc.text('Council committee buffet platters     12        £18.50        £240.00'); // 12*18.50 = 222.00!
  doc.text('Tea, coffee & urn service              4        £25.00        £100.00');
  doc.moveDown();
  doc.font('Helvetica').fontSize(11);
  doc.text('Subtotal: £340.00');
  doc.text('VAT (20%): £68.00');
  doc.font('Helvetica-Bold').text('Total Due: £408.00');
});

// 4. Messy scanned PNG missing PO and ambiguous date (Expected: NEEDS_REVIEW)
const tmpScan4 = await writePdf('_tmp_scan4.pdf', (doc) => {
  doc.font('Helvetica-Bold').fontSize(18).text('Greenway Parks & Grounds Ltd');
  doc.moveDown();
  doc.font('Helvetica').fontSize(12);
  doc.text('Invoice Number: GP-4410');
  doc.text('Invoice Date: 05/12/2026');
  doc.text('Due Date: 04/01/2027');
  doc.moveDown();
  doc.font('Courier').fontSize(11);
  doc.text('Winter shrub pruning (hours)    10    £35.00    £350.00');
  doc.text('Green waste disposal (loads)     2    £75.00    £150.00');
  doc.moveDown();
  doc.font('Helvetica').fontSize(12);
  doc.text('Subtotal: £500.00');
  doc.text('VAT (20%): £100.00');
  doc.font('Helvetica-Bold').text('Total Due: £600.00');
});
await pdfToNoisyPng(tmpScan4, path.join(SAMPLES_DIR, '04-messy-scan-no-po.png'), { noiseLevel: 0.012, shiftRows: true });
await fs.unlink(tmpScan4);

// 5. Inverted dates + missing line items + missing PO (Expected: BLOCKED)
await writePdf('05-inverted-dates-summary-only.pdf', (doc) => {
  doc.font('Helvetica-Bold').fontSize(18).text('Metro Waste Solutions');
  doc.moveDown();
  doc.font('Helvetica').fontSize(11);
  doc.text('Invoice Number: MWS-772');
  doc.text('Invoice Date: 2026-12-15');
  doc.text('Due Date: 2026-11-01');
  doc.moveDown();
  doc.text('Monthly commercial bin collection service across civic offices (summary charge).');
  doc.moveDown();
  doc.text('Subtotal: £950.00');
  doc.text('VAT (20%): £190.00');
  doc.font('Helvetica-Bold').text('Total Due: £1,140.00');
});

// 6. Degraded low-contrast noisy scan PNG (Expected: NEEDS_REVIEW or BLOCKED due to OCR noise/missing fields)
const tmpScan6 = await writePdf('_tmp_scan6.pdf', (doc) => {
  doc.fillColor('#444444').font('Helvetica-Bold').fontSize(16).text('Thames Valley Plumbing Services');
  doc.moveDown();
  doc.font('Helvetica').fontSize(11);
  doc.text('Inv #: TVP-308');
  doc.text('Date: 11/12/2026');
  doc.moveDown();
  doc.font('Courier').fontSize(10);
  doc.text('Emergency boiler valve callout    1    £185.00    £185.00');
  doc.text('Replacement pressure relief part  2     £42.50     £85.00');
  doc.moveDown();
  doc.font('Helvetica').fontSize(11);
  doc.text('Total Payable: £270.00');
});
await pdfToNoisyPng(tmpScan6, path.join(SAMPLES_DIR, '06-degraded-scan-plumber.png'), { noiseLevel: 0.045, shiftRows: true });
await fs.unlink(tmpScan6);

console.log('Generated 6 test invoices in', SAMPLES_DIR);

