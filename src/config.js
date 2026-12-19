import fs from 'node:fs';
import path from 'node:path';

/**
 * Load key=value pairs from a local .env file without overwriting existing env vars.
 * Avoids extra dependencies and keeps secret handling explicit.
 */
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadDotEnv(path.resolve(process.cwd(), '.env'));

export function getConfig() {
  const maxMb = Number(process.env.MAX_FILE_SIZE_MB || 15);
  return {
    port: Number(process.env.PORT || 3000),
    dataDir: path.resolve(process.cwd(), process.env.DATA_DIR || './data'),
    uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR || './uploads'),
    maxFileSizeBytes: (Number.isFinite(maxMb) && maxMb > 0 ? maxMb : 15) * 1024 * 1024,
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
    openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
    openaiModel: (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
  };
}

