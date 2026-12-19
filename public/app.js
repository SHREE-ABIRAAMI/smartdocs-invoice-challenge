const state = {
  invoices: [],
  stats: null,
  selectedId: null,
  filter: 'all',
  search: '',
  health: null,
};

const els = {
  engineStatusBadge: document.getElementById('engineStatusBadge'),
  aiSettingsBtn: document.getElementById('aiSettingsBtn'),
  aiSettingsPanel: document.getElementById('aiSettingsPanel'),
  geminiKeyInput: document.getElementById('geminiKeyInput'),
  openaiKeyInput: document.getElementById('openaiKeyInput'),
  saveKeysBtn: document.getElementById('saveKeysBtn'),
  clearKeysBtn: document.getElementById('clearKeysBtn'),
  statTotal: document.getElementById('statTotal'),
  statSafe: document.getElementById('statSafe'),
  statReview: document.getElementById('statReview'),
  statBlocked: document.getElementById('statBlocked'),
  statApproved: document.getElementById('statApproved'),
  uploadForm: document.getElementById('uploadForm'),
  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  selectedFileName: document.getElementById('selectedFileName'),
  clerkNameInput: document.getElementById('clerkNameInput'),
  uploadBtn: document.getElementById('uploadBtn'),
  uploadFeedback: document.getElementById('uploadFeedback'),
  searchInput: document.getElementById('searchInput'),
  invoiceList: document.getElementById('invoiceList'),
  emptyDetail: document.getElementById('emptyDetail'),
  detailContent: document.getElementById('detailContent'),
  verdictBanner: document.getElementById('verdictBanner'),
  verdictBadge: document.getElementById('verdictBadge'),
  decisionBadge: document.getElementById('decisionBadge'),
  engineMeta: document.getElementById('engineMeta'),
  verdictSummary: document.getElementById('verdictSummary'),
  riskScore: document.getElementById('riskScore'),
  duplicateAlert: document.getElementById('duplicateAlert'),
  checksList: document.getElementById('checksList'),
  showPreviewBtn: document.getElementById('showPreviewBtn'),
  showRawTextBtn: document.getElementById('showRawTextBtn'),
  previewContainer: document.getElementById('previewContainer'),
  rawTextContainer: document.getElementById('rawTextContainer'),
  verifyForm: document.getElementById('verifyForm'),
  fVendorName: document.getElementById('fVendorName'),
  fInvoiceNumber: document.getElementById('fInvoiceNumber'),
  fPoNumber: document.getElementById('fPoNumber'),
  fCurrency: document.getElementById('fCurrency'),
  fInvoiceDate: document.getElementById('fInvoiceDate'),
  fDueDate: document.getElementById('fDueDate'),
  fSubtotal: document.getElementById('fSubtotal'),
  fTaxAmount: document.getElementById('fTaxAmount'),
  fTotalAmount: document.getElementById('fTotalAmount'),
  lineItemsBody: document.getElementById('lineItemsBody'),
  liveLineSum: document.getElementById('liveLineSum'),
  addLineItemBtn: document.getElementById('addLineItemBtn'),
  decisionNotes: document.getElementById('decisionNotes'),
  overrideRow: document.getElementById('overrideRow'),
  overrideBlockedCheck: document.getElementById('overrideBlockedCheck'),
  approveBtn: document.getElementById('approveBtn'),
  flagBtn: document.getElementById('flagBtn'),
  rejectBtn: document.getElementById('rejectBtn'),
  deleteBtn: document.getElementById('deleteBtn'),
  decisionFeedback: document.getElementById('decisionFeedback'),
  auditList: document.getElementById('auditList'),
};

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(amount, currency = 'GBP') {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—';
  const sym = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '£';
  return `${sym}${amount.toFixed(2)}`;
}

function verdictLabel(verdict) {
  if (verdict === 'SAFE_TO_APPROVE') return 'SAFE TO APPROVE';
  if (verdict === 'NEEDS_REVIEW') return 'NEEDS HUMAN LOOK';
  return 'BLOCKED / HOLD';
}

function verdictPillClass(verdict) {
  if (verdict === 'SAFE_TO_APPROVE') return 'pill-good';
  if (verdict === 'NEEDS_REVIEW') return 'pill-warn';
  return 'pill-bad';
}

function decisionPillClass(status) {
  if (status === 'approved') return 'pill-good';
  if (status === 'flagged') return 'pill-warn';
  if (status === 'rejected') return 'pill-bad';
  return 'pill-neutral';
}

function showFeedback(el, message, type = 'info') {
  el.textContent = message;
  el.className = `feedback ${type}`;
}

function hideFeedback(el) {
  el.className = 'feedback hidden';
  el.textContent = '';
}

function updateEngineBadge() {
  const sessionGemini = sessionStorage.getItem('smartdocs_gemini_key') || '';
  const sessionOpenai = sessionStorage.getItem('smartdocs_openai_key') || '';
  if (sessionGemini || state.health?.aiProviders?.geminiConfigured) {
    els.engineStatusBadge.textContent = 'Engine: Gemini Vision + Local Guard';
    els.engineStatusBadge.className = 'pill pill-good';
  } else if (sessionOpenai || state.health?.aiProviders?.openaiConfigured) {
    els.engineStatusBadge.textContent = 'Engine: OpenAI Vision + Local Guard';
    els.engineStatusBadge.className = 'pill pill-good';
  } else {
    els.engineStatusBadge.textContent = 'Engine: Local PDF + Tesseract OCR';
    els.engineStatusBadge.className = 'pill pill-neutral';
  }
}

async function fetchHealth() {
  const res = await fetch('/api/health');
  state.health = await res.json();
  updateEngineBadge();
}

async function loadInvoices(selectId = null) {
  const res = await fetch('/api/invoices');
  const data = await res.json();
  state.invoices = data.invoices || [];
  state.stats = data.stats || {};
  renderStats();
  if (selectId) {
    state.selectedId = selectId;
  } else if (!state.selectedId || !state.invoices.some((i) => i.id === state.selectedId)) {
    state.selectedId = state.invoices[0]?.id || null;
  }
  renderQueue();
  if (state.selectedId) {
    await loadInvoiceDetail(state.selectedId);
  } else {
    els.emptyDetail.classList.remove('hidden');
    els.detailContent.classList.add('hidden');
  }
}

function renderStats() {
  const s = state.stats || {};
  els.statTotal.textContent = s.total ?? 0;
  els.statSafe.textContent = s.safe ?? 0;
  els.statReview.textContent = s.needsReview ?? 0;
  els.statBlocked.textContent = s.blocked ?? 0;
  els.statApproved.textContent = s.approved ?? 0;
}

function filteredInvoices() {
  const q = state.search.trim().toLowerCase();
  return state.invoices.filter((inv) => {
    if (state.filter === 'attention' && inv.verdict === 'SAFE_TO_APPROVE') return false;
    if (state.filter === 'safe' && inv.verdict !== 'SAFE_TO_APPROVE') return false;
    if (state.filter === 'approved' && inv.decision.status !== 'approved') return false;
    if (state.filter === 'rejected' && inv.decision.status !== 'rejected') return false;
    if (!q) return true;
    const d = inv.verifiedData || {};
    const hay = `${d.vendorName || ''} ${d.invoiceNumber || ''} ${d.poNumber || ''} ${inv.originalName}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderQueue() {
  const items = filteredInvoices();
  if (items.length === 0) {
    els.invoiceList.innerHTML = '<li class="empty-state">No invoices match the current filter.</li>';
    return;
  }

  els.invoiceList.innerHTML = items
    .map((inv) => {
      const d = inv.verifiedData || {};
      const active = inv.id === state.selectedId ? 'active' : '';
      return `
        <li class="invoice-item ${active}" data-id="${escapeHtml(inv.id)}">
          <div class="inv-row-top">
            <span class="inv-vendor">${escapeHtml(d.vendorName || inv.originalName)}</span>
            <strong>${escapeHtml(formatMoney(d.totalAmount, d.currency))}</strong>
          </div>
          <div class="inv-row-bottom">
            <span>${escapeHtml(d.invoiceNumber || 'No Inv #')} · ${escapeHtml(d.invoiceDate || 'No date')}</span>
            <span>
              <span class="pill ${verdictPillClass(inv.verdict)}">${escapeHtml(verdictLabel(inv.verdict))}</span>
              <span class="pill ${decisionPillClass(inv.decision.status)}">${escapeHtml(inv.decision.status.toUpperCase())}</span>
            </span>
          </div>
        </li>
      `;
    })
    .join('');

  els.invoiceList.querySelectorAll('.invoice-item').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedId = el.dataset.id;
      renderQueue();
      loadInvoiceDetail(state.selectedId);
    });
  });
}

function setConfTag(key, confMap) {
  const el = document.getElementById(`conf-${key}`);
  if (!el) return;
  const level = confMap?.[key] || 'missing';
  el.textContent = level;
  el.className = `conf-tag conf-${level}`;
}

function renderLineItems(items) {
  els.lineItemsBody.innerHTML = '';
  (items || []).forEach((item) => addLineItemRow(item));
  updateLiveLineSum();
}

function addLineItemRow(item = {}) {
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="li-desc" value="${escapeHtml(item.description || '')}" placeholder="Item description" /></td>
    <td><input type="number" step="0.01" class="num-input li-qty" value="${item.quantity ?? ''}" /></td>
    <td><input type="number" step="0.01" class="num-input li-price" value="${item.unitPrice ?? ''}" /></td>
    <td><input type="number" step="0.01" class="num-input li-total" value="${item.lineTotal ?? ''}" /></td>
    <td><button type="button" class="btn btn-ghost btn-xs li-remove" title="Remove row">×</button></td>
  `;
  tr.querySelector('.li-remove').addEventListener('click', () => {
    tr.remove();
    updateLiveLineSum();
  });
  tr.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', updateLiveLineSum));
  els.lineItemsBody.appendChild(tr);
}

function collectLineItems() {
  const rows = [];
  els.lineItemsBody.querySelectorAll('tr').forEach((tr) => {
    const description = tr.querySelector('.li-desc').value.trim();
    const qtyRaw = tr.querySelector('.li-qty').value;
    const priceRaw = tr.querySelector('.li-price').value;
    const totalRaw = tr.querySelector('.li-total').value;
    if (!description && !totalRaw) return;
    rows.push({
      description,
      quantity: qtyRaw === '' ? null : Number(qtyRaw),
      unitPrice: priceRaw === '' ? null : Number(priceRaw),
      lineTotal: totalRaw === '' ? null : Number(totalRaw),
    });
  });
  return rows;
}

function updateLiveLineSum() {
  const items = collectLineItems();
  const sum = items.reduce((acc, i) => acc + (Number.isFinite(i.lineTotal) ? i.lineTotal : 0), 0);
  els.liveLineSum.textContent = `Sum: ${sum.toFixed(2)}`;
}

async function loadInvoiceDetail(id) {
  hideFeedback(els.decisionFeedback);
  const res = await fetch(`/api/invoices/${encodeURIComponent(id)}`);
  if (!res.ok) return;
  const inv = await res.json();

  els.emptyDetail.classList.add('hidden');
  els.detailContent.classList.remove('hidden');

  els.verdictBanner.className = `verdict-banner ${inv.verdict}`;
  els.verdictBadge.textContent = verdictLabel(inv.verdict);
  els.decisionBadge.textContent = inv.decision.status.toUpperCase();
  els.decisionBadge.className = `pill ${decisionPillClass(inv.decision.status)}`;
  const ocrInfo = typeof inv.ocrConfidence === 'number' ? ` · OCR ${Math.round(inv.ocrConfidence)}%` : '';
  els.engineMeta.textContent = `${inv.extractionEngine}${ocrInfo}`;
  els.verdictSummary.textContent = inv.validation.summary;
  els.riskScore.textContent = `${inv.validation.riskScore}/100`;

  // Duplicate alert banner with jump-to-match button
  const dupMatches = inv.validation.duplicateMatches || [];
  if (dupMatches.length > 0) {
    const m = dupMatches[0];
    els.duplicateAlert.classList.remove('hidden');
    els.duplicateAlert.innerHTML = `
      <strong>Duplicate Alert:</strong> ${escapeHtml(m.reason)}.
      Existing record: <strong>${escapeHtml(m.vendorName || 'Unknown')}</strong> ·
      ${escapeHtml(m.invoiceNumber || m.id)} (${escapeHtml(m.status)}).
      <button type="button" class="btn btn-secondary btn-xs" id="jumpDupBtn">Inspect Matching Invoice</button>
    `;
    document.getElementById('jumpDupBtn')?.addEventListener('click', () => {
      state.selectedId = m.id;
      renderQueue();
      loadInvoiceDetail(m.id);
    });
  } else {
    els.duplicateAlert.classList.add('hidden');
    els.duplicateAlert.innerHTML = '';
  }

  // Checks list
  els.checksList.innerHTML = (inv.validation.checks || [])
    .map(
      (c) => `
      <li class="check-item ${escapeHtml(c.status)}">
        <div class="check-title">
          <span>${escapeHtml(c.title)}</span>
          <span>${escapeHtml(c.status.toUpperCase())}</span>
        </div>
        <div>${escapeHtml(c.detail)}</div>
      </li>
    `
    )
    .join('');

  // Preview & raw text
  const fileUrl = `/api/invoices/${encodeURIComponent(inv.id)}/file`;
  if (inv.mimeType === 'application/pdf') {
    els.previewContainer.innerHTML = `<iframe src="${fileUrl}" title="Invoice PDF preview"></iframe>`;
  } else {
    els.previewContainer.innerHTML = `<img src="${fileUrl}" alt="Invoice scan preview" />`;
  }
  els.rawTextContainer.textContent = inv.rawText || '[No raw text extracted]';
  els.showPreviewBtn.classList.add('active');
  els.showRawTextBtn.classList.remove('active');
  els.previewContainer.classList.remove('hidden');
  els.rawTextContainer.classList.add('hidden');

  // Form fields
  const d = inv.verifiedData || {};
  els.fVendorName.value = d.vendorName || '';
  els.fInvoiceNumber.value = d.invoiceNumber || '';
  els.fPoNumber.value = d.poNumber || '';
  els.fCurrency.value = ['GBP', 'USD', 'EUR'].includes(d.currency) ? d.currency : 'GBP';
  els.fInvoiceDate.value = d.invoiceDate || '';
  els.fDueDate.value = d.dueDate || '';
  els.fSubtotal.value = d.subtotal ?? '';
  els.fTaxAmount.value = d.taxAmount ?? '';
  els.fTotalAmount.value = d.totalAmount ?? '';

  ['vendorName', 'invoiceNumber', 'poNumber', 'invoiceDate', 'dueDate', 'subtotal', 'taxAmount', 'totalAmount', 'lineItems'].forEach((k) =>
    setConfTag(k, d.fieldConfidence)
  );
  renderLineItems(d.lineItems || []);

  // Decision controls
  els.decisionNotes.value = inv.decision.notes || '';
  els.overrideBlockedCheck.checked = false;
  if (inv.verdict === 'BLOCKED') {
    els.overrideRow.classList.remove('hidden');
  } else {
    els.overrideRow.classList.add('hidden');
  }

  // Audit events
  els.auditList.innerHTML = (inv.auditEvents || [])
    .map(
      (ev) => `
      <li>
        <strong>${escapeHtml(ev.action.toUpperCase())}</strong> by ${escapeHtml(ev.actor)} —
        ${escapeHtml(ev.detail)} <span class="muted">(${escapeHtml(new Date(ev.createdAt).toLocaleString())})</span>
      </li>
    `
    )
    .join('');
}

// Event bindings
els.aiSettingsBtn.addEventListener('click', () => {
  els.geminiKeyInput.value = sessionStorage.getItem('smartdocs_gemini_key') || '';
  els.openaiKeyInput.value = sessionStorage.getItem('smartdocs_openai_key') || '';
  els.aiSettingsPanel.classList.toggle('hidden');
});

els.saveKeysBtn.addEventListener('click', () => {
  const g = els.geminiKeyInput.value.trim();
  const o = els.openaiKeyInput.value.trim();
  if (g) sessionStorage.setItem('smartdocs_gemini_key', g);
  else sessionStorage.removeItem('smartdocs_gemini_key');
  if (o) sessionStorage.setItem('smartdocs_openai_key', o);
  else sessionStorage.removeItem('smartdocs_openai_key');
  updateEngineBadge();
  els.aiSettingsPanel.classList.add('hidden');
});

els.clearKeysBtn.addEventListener('click', () => {
  sessionStorage.removeItem('smartdocs_gemini_key');
  sessionStorage.removeItem('smartdocs_openai_key');
  els.geminiKeyInput.value = '';
  els.openaiKeyInput.value = '';
  updateEngineBadge();
});

els.fileInput.addEventListener('change', () => {
  const file = els.fileInput.files?.[0];
  els.selectedFileName.textContent = file
    ? `Selected: ${file.name} (${Math.round(file.size / 1024)} KB)`
    : 'Max 15 MB · Digital PDFs and scanned documents supported';
});

['dragenter', 'dragover'].forEach((evName) => {
  els.dropZone.addEventListener(evName, (e) => {
    e.preventDefault();
    els.dropZone.classList.add('dragover');
  });
});

['dragleave', 'drop'].forEach((evName) => {
  els.dropZone.addEventListener(evName, (e) => {
    e.preventDefault();
    els.dropZone.classList.remove('dragover');
  });
});

els.dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    els.fileInput.files = dt.files;
    els.fileInput.dispatchEvent(new Event('change'));
  }
});

els.uploadForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback(els.uploadFeedback);
  const file = els.fileInput.files?.[0];
  if (!file) {
    showFeedback(els.uploadFeedback, 'Please select a PDF or image invoice first.', 'error');
    return;
  }

  const fd = new FormData();
  fd.append('file', file);
  fd.append('actor', els.clerkNameInput.value.trim() || 'Accounts Clerk');

  const headers = {};
  const gKey = sessionStorage.getItem('smartdocs_gemini_key');
  const oKey = sessionStorage.getItem('smartdocs_openai_key');
  if (gKey) headers['x-gemini-api-key'] = gKey;
  if (oKey) headers['x-openai-api-key'] = oKey;

  els.uploadBtn.disabled = true;
  els.uploadBtn.textContent = 'Extracting & Verifying…';
  showFeedback(els.uploadFeedback, 'Running document extraction, OCR, and verification checks…', 'info');

  try {
    const res = await fetch('/api/invoices/upload', { method: 'POST', headers, body: fd });
    const data = await res.json();
    if (!res.ok) {
      showFeedback(els.uploadFeedback, data.error || 'Upload failed.', 'error');
      return;
    }
    showFeedback(
      els.uploadFeedback,
      `Processed "${data.originalName}" -> ${verdictLabel(data.verdict)}`,
      data.verdict === 'SAFE_TO_APPROVE' ? 'success' : 'info'
    );
    els.fileInput.value = '';
    els.selectedFileName.textContent = 'Max 15 MB · Digital PDFs and scanned documents supported';
    await loadInvoices(data.id);
  } catch (err) {
    showFeedback(els.uploadFeedback, `Network error: ${err.message}`, 'error');
  } finally {
    els.uploadBtn.disabled = false;
    els.uploadBtn.textContent = 'Extract & Verify Invoice';
  }
});

document.querySelectorAll('.filter-tabs .tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-tabs .tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.filter = btn.dataset.filter;
    renderQueue();
  });
});

els.searchInput.addEventListener('input', () => {
  state.search = els.searchInput.value;
  renderQueue();
});

els.showPreviewBtn.addEventListener('click', () => {
  els.showPreviewBtn.classList.add('active');
  els.showRawTextBtn.classList.remove('active');
  els.previewContainer.classList.remove('hidden');
  els.rawTextContainer.classList.add('hidden');
});

els.showRawTextBtn.addEventListener('click', () => {
  els.showRawTextBtn.classList.add('active');
  els.showPreviewBtn.classList.remove('active');
  els.rawTextContainer.classList.remove('hidden');
  els.previewContainer.classList.add('hidden');
});

els.addLineItemBtn.addEventListener('click', () => addLineItemRow({}));

els.verifyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  hideFeedback(els.decisionFeedback);

  const payload = {
    vendorName: els.fVendorName.value,
    invoiceNumber: els.fInvoiceNumber.value,
    poNumber: els.fPoNumber.value,
    currency: els.fCurrency.value,
    invoiceDate: els.fInvoiceDate.value,
    dueDate: els.fDueDate.value,
    subtotal: els.fSubtotal.value === '' ? null : Number(els.fSubtotal.value),
    taxAmount: els.fTaxAmount.value === '' ? null : Number(els.fTaxAmount.value),
    totalAmount: els.fTotalAmount.value === '' ? null : Number(els.fTotalAmount.value),
    lineItems: collectLineItems(),
    actor: els.clerkNameInput.value.trim() || 'Accounts Clerk',
  };

  const res = await fetch(`/api/invoices/${encodeURIComponent(state.selectedId)}/verify`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    showFeedback(els.decisionFeedback, data.error || 'Could not re-verify.', 'error');
    return;
  }
  showFeedback(els.decisionFeedback, `Re-verified -> ${verdictLabel(data.verdict)}`, 'info');
  await loadInvoices(data.id);
});

async function submitDecision(status) {
  if (!state.selectedId) return;
  hideFeedback(els.decisionFeedback);
  const res = await fetch(`/api/invoices/${encodeURIComponent(state.selectedId)}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status,
      notes: els.decisionNotes.value,
      actor: els.clerkNameInput.value.trim() || 'Accounts Clerk',
      overrideBlocked: els.overrideBlockedCheck.checked,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    showFeedback(els.decisionFeedback, data.error || 'Decision failed.', 'error');
    return;
  }
  showFeedback(els.decisionFeedback, `Invoice marked as ${status.toUpperCase()}.`, 'success');
  await loadInvoices(data.id);
}

els.approveBtn.addEventListener('click', () => submitDecision('approved'));
els.flagBtn.addEventListener('click', () => submitDecision('flagged'));
els.rejectBtn.addEventListener('click', () => submitDecision('rejected'));

els.deleteBtn.addEventListener('click', async () => {
  if (!state.selectedId) return;
  const res = await fetch(`/api/invoices/${encodeURIComponent(state.selectedId)}`, { method: 'DELETE' });
  if (res.ok) {
    state.selectedId = null;
    await loadInvoices();
  }
});

await fetchHealth();
await loadInvoices();

