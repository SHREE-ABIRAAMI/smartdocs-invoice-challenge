import fs from 'node:fs/promises';
import path from 'node:path';
import initSqlJs from 'sql.js';

export class InvoiceStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'invoices.sqlite');
    this.db = null;
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const SQL = await initSqlJs();
    try {
      const fileBytes = await fs.readFile(this.dbPath);
      this.db = new SQL.Database(fileBytes);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.db = new SQL.Database();
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        file_hash TEXT NOT NULL,
        stored_path TEXT NOT NULL,
        extraction_engine TEXT NOT NULL,
        ocr_confidence REAL,
        raw_text TEXT NOT NULL,
        extracted_json TEXT NOT NULL,
        verified_json TEXT NOT NULL,
        validation_json TEXT NOT NULL,
        verdict TEXT NOT NULL,
        decision_status TEXT NOT NULL DEFAULT 'pending',
        decision_notes TEXT NOT NULL DEFAULT '',
        decided_by TEXT NOT NULL DEFAULT '',
        decided_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id TEXT NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    await this.persist();
  }

  async persist() {
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    await fs.writeFile(tmpPath, Buffer.from(data));
    await fs.rename(tmpPath, this.dbPath);
  }

  _hydrateRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      originalName: row.original_name,
      mimeType: row.mime_type,
      fileSize: row.file_size,
      fileHash: row.file_hash,
      storedPath: row.stored_path,
      extractionEngine: row.extraction_engine,
      ocrConfidence: row.ocr_confidence,
      rawText: row.raw_text,
      extractedData: JSON.parse(row.extracted_json),
      verifiedData: JSON.parse(row.verified_json),
      validation: JSON.parse(row.validation_json),
      verdict: row.verdict,
      decision: {
        status: row.decision_status,
        notes: row.decision_notes,
        decidedBy: row.decided_by,
        decidedAt: row.decided_at,
      },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listInvoices() {
    const stmt = this.db.prepare('SELECT * FROM invoices ORDER BY created_at DESC');
    const rows = [];
    while (stmt.step()) {
      rows.push(this._hydrateRow(stmt.getAsObject()));
    }
    stmt.free();
    return rows;
  }

  getInvoice(id) {
    const stmt = this.db.prepare('SELECT * FROM invoices WHERE id = ?');
    stmt.bind([id]);
    const row = stmt.step() ? this._hydrateRow(stmt.getAsObject()) : null;
    stmt.free();
    if (!row) return null;
    row.auditEvents = this.listAuditEvents(id);
    return row;
  }

  listAuditEvents(invoiceId) {
    const stmt = this.db.prepare(
      'SELECT id, invoice_id, action, actor, detail, created_at FROM audit_events WHERE invoice_id = ? ORDER BY id DESC'
    );
    stmt.bind([invoiceId]);
    const events = [];
    while (stmt.step()) {
      const r = stmt.getAsObject();
      events.push({
        id: r.id,
        invoiceId: r.invoice_id,
        action: r.action,
        actor: r.actor,
        detail: r.detail,
        createdAt: r.created_at,
      });
    }
    stmt.free();
    return events;
  }

  async createInvoice(record, actor = 'Clerk') {
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO invoices (
        id, original_name, mime_type, file_size, file_hash, stored_path,
        extraction_engine, ocr_confidence, raw_text, extracted_json, verified_json,
        validation_json, verdict, decision_status, decision_notes, decided_by, decided_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.originalName,
        record.mimeType,
        record.fileSize,
        record.fileHash,
        record.storedPath,
        record.extractionEngine,
        record.ocrConfidence ?? null,
        record.rawText || '',
        JSON.stringify(record.extractedData),
        JSON.stringify(record.verifiedData),
        JSON.stringify(record.validation),
        record.validation.verdict,
        'pending',
        '',
        '',
        null,
        now,
        now,
      ]
    );
    this._insertAudit(record.id, 'uploaded', actor, `Uploaded ${record.originalName} (${record.extractionEngine}) -> ${record.validation.verdict}`, now);
    await this.persist();
    return this.getInvoice(record.id);
  }

  async updateVerification(id, { verifiedData, validation, actor = 'Clerk', action = 'reverified', detail = '' }) {
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE invoices
       SET verified_json = ?, validation_json = ?, verdict = ?, updated_at = ?
       WHERE id = ?`,
      [JSON.stringify(verifiedData), JSON.stringify(validation), validation.verdict, now, id]
    );
    this._insertAudit(id, action, actor, detail || `Re-verified fields -> ${validation.verdict}`, now);
    await this.persist();
    return this.getInvoice(id);
  }

  async setDecision(id, { status, notes = '', actor = 'Clerk' }) {
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE invoices
       SET decision_status = ?, decision_notes = ?, decided_by = ?, decided_at = ?, updated_at = ?
       WHERE id = ?`,
      [status, notes, actor, now, now, id]
    );
    this._insertAudit(id, status, actor, notes || `Marked invoice as ${status}`, now);
    await this.persist();
    return this.getInvoice(id);
  }

  async deleteInvoice(id) {
    this.db.run('DELETE FROM audit_events WHERE invoice_id = ?', [id]);
    this.db.run('DELETE FROM invoices WHERE id = ?', [id]);
    await this.persist();
  }

  _insertAudit(invoiceId, action, actor, detail, createdAt) {
    this.db.run(
      'INSERT INTO audit_events (invoice_id, action, actor, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      [invoiceId, action, actor, detail, createdAt]
    );
  }

  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}

