import { createApp } from './app.js';

const app = await createApp();
const { port, geminiApiKey, openaiApiKey } = app.locals.config;

const server = app.listen(port, () => {
  const mode = geminiApiKey
    ? 'Gemini Vision + Local Fallback'
    : openaiApiKey
      ? 'OpenAI Vision + Local Fallback'
      : 'Local PDF + Tesseract OCR (no external API key set)';
  console.log(`SmartDocs Invoice Triage running at http://localhost:${port}`);
  console.log(`Extraction mode: ${mode}`);
});

function shutdown() {
  server.close(() => {
    app.locals.store.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

