import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'smartdocs-verify-'));

const app = await createApp({
  dataDir: path.join(tmpRoot, 'data'),
  uploadDir: path.join(tmpRoot, 'uploads'),
});

const server = app.listen(0);
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const files = (await fs.readdir(SAMPLES_DIR)).sort();
const results = [];

for (const file of files) {
  const buf = await fs.readFile(path.join(SAMPLES_DIR, file));
  const mime = file.endsWith('.pdf') ? 'application/pdf' : 'image/png';
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: mime }), file);
  fd.append('actor', 'Verification Runner');

  const res = await fetch(`${baseUrl}/api/invoices/upload`, { method: 'POST', body: fd });
  const data = await res.json();
  results.push({
    file,
    status: res.status,
    engine: data.extractionEngine,
    ocrConfidence: data.ocrConfidence,
    verdict: data.verdict,
    riskScore: data.validation?.riskScore,
    summary: data.validation?.summary,
    extracted: data.extractedData,
    checks: data.validation?.checks?.map((c) => `${c.status.toUpperCase()}: ${c.title} (${c.detail})`),
  });
}

console.log(JSON.stringify(results, null, 2));

server.close();
app.locals.store.close();
await fs.rm(tmpRoot, { recursive: true, force: true });

