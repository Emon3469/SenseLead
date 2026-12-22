/**
 * SenseLead (LeadForge AI) — lightweight RevOps SPA.
 * Zero build step required: open via any static server against the backend API.
 */
const state = {
  apiBase: localStorage.getItem('senselead_api') || 'http://localhost:4000/api',
  token: localStorage.getItem('senselead_token') || '',
  user: JSON.parse(localStorage.getItem('senselead_user') || 'null'),
  leads: [],
  selectedLeadId: null,
  lastAnalysisByLead: {},
  authMode: 'login',
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, isError = false) {
  const el = $('#global-toast');
  el.textContent = msg;
  el.style.borderColor = isError ? 'rgba(239,68,68,0.5)' : 'var(--border)';
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 3500);
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(`${state.apiBase}${path}`, { ...opts, headers });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

function categoryPill(category) {
  if (!category) return '<span class="pill neutral">Unscored</span>';
  const cls = category.toLowerCase();
  return `<span class="pill ${esc(cls)}">${esc(category)}</span>`;
}

function freshnessPill(freshness) {
  const f = freshness?.score?.freshness || 'unknown';
  if (f === 'fresh') return '<span class="pill ok">Fresh</span>';
  if (f === 'aging') return '<span class="pill warn">Aging</span>';
  if (f === 'stale') return '<span class="pill hot">Stale</span>';
  return '<span class="pill neutral">Unscored</span>';
}

function renderAuth() {
  const isAuthed = Boolean(state.token && state.user);
  $('#auth-view').classList.toggle('hidden', isAuthed);
  $('#app-view').classList.toggle('hidden', !isAuthed);
  if (isAuthed) {
    $('#user-badge').textContent = `${state.user.email} (${state.user.role})`;
    loadDashboard();
  }
}

async function loadDashboard() {
  try {
    const [statsRes, approvalsRes] = await Promise.all([
      api('/leads/stats'),
      api('/ai/approvals'),
    ]);
    const stats = statsRes.data;
    const pending = approvalsRes.meta?.count ?? 0;
    $('#stat-total').textContent = stats.total ?? 0;
    $('#stat-hot').textContent = stats.byCategory?.Hot ?? 0;
    $('#stat-warm').textContent = stats.byCategory?.Warm ?? 0;
    $('#stat-enriched').textContent = stats.enriched ?? 0;
    $('#stat-pending').textContent = pending;
    $('#approval-count').textContent = pending;
    await loadLeads();
  } catch (err) {
    if (err.status === 401) {
      logout();
      return;
    }
    toast(err.message, true);
  }
}

async function loadLeads() {
  const params = new URLSearchParams({ limit: '50' });
  const search = $('#search-input').value.trim();
  const status = $('#filter-status').value;
  const category = $('#filter-category').value;
  if (search) params.set('search', search);
  if (status) params.set('status', status);
  if (category) params.set('category', category);

  const res = await api(`/leads?${params.toString()}`);
  state.leads = res.data || [];
  renderLeadsTable();
  if (state.selectedLeadId) {
    const current = state.leads.find((l) => (l.id || l._id) === state.selectedLeadId);
    if (current) renderLeadDetail(current);
  }
}

function renderLeadsTable() {
  const tbody = $('#leads-tbody');
  if (!state.leads.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty">No leads match your filters. Click "+ New Lead" to add one.</td></tr>';
    return;
  }

  tbody.innerHTML = state.leads
    .map((lead) => {
      const id = lead.id || lead._id;
      const selected = id === state.selectedLeadId ? 'selected' : '';
      return `
        <tr class="${selected}" data-lead-id="${esc(id)}">
          <td>
            <strong>${esc(lead.name)}</strong><br/>
            <span class="muted">${esc(lead.company || '—')} · ${esc(lead.email)}</span>
          </td>
          <td><span class="pill neutral">${esc(lead.status)}</span></td>
          <td>
            ${categoryPill(lead.category)}
            ${lead.confidence != null ? `<span class="muted">${Math.round(lead.confidence * 100)}%</span>` : ''}
          </td>
          <td>${freshnessPill(lead.freshness)}</td>
          <td class="row-actions">
            <button type="button" class="btn primary sm" data-analyze="${esc(id)}">Analyze</button>
            <button type="button" class="btn ghost sm" data-edit="${esc(id)}">Edit</button>
            <button type="button" class="btn danger sm" data-delete="${esc(id)}">Delete</button>
          </td>
        </tr>
      `;
    })
    .join('');

  $$('#leads-tbody tr[data-lead-id]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const id = row.dataset.leadId;
      state.selectedLeadId = id;
      const lead = state.leads.find((l) => (l.id || l._id) === id);
      renderLeadsTable();
      if (lead) renderLeadDetail(lead);
    });
  });

  $$('[data-analyze]').forEach((btn) =>
    btn.addEventListener('click', () => analyzeLead(btn.dataset.analyze)),
  );
  $$('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openLeadModal(btn.dataset.edit)),
  );
  $$('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteLead(btn.dataset.delete)),
  );
}

async function renderLeadDetail(lead) {
  const id = lead.id || lead._id;
  const panel = $('#detail-panel');
  const analysis = state.lastAnalysisByLead[id];

  let timelineHtml = '<p class="muted">Loading timeline...</p>';
  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
      <div>
        <h3 style="margin:0;">${esc(lead.name)}</h3>
        <p class="muted" style="margin:2px 0 0;">${esc(lead.title || 'No title')} · ${esc(lead.company || 'No company')}</p>
      </div>
      ${categoryPill(lead.category)}
    </div>

    <div class="detail-section">
      <h4>Record &amp; Freshness</h4>
      <div class="kv">
        <span>Email</span><div>${esc(lead.email)}</div>
        <span>Phone</span><div>${esc(lead.phone || '—')}</div>
        <span>Status</span><div>${esc(lead.status)}</div>
        <span>Score Age</span><div>${esc(lead.freshness?.score?.ageDays ?? 0)} days (${esc(lead.freshness?.score?.freshness ?? 'unknown')})</div>
        <span>Decayed Score</span><div>${lead.freshness?.decayedScore != null ? lead.freshness.decayedScore : '—'}</div>
        <span>Message</span><div>${esc(lead.message || '—')}</div>
      </div>
    </div>

    <div class="detail-section row-actions">
      <button type="button" class="btn primary sm" id="detail-analyze">Run AI Analysis</button>
      <button type="button" class="btn ghost sm" data-status-next="Contacted">Mark Contacted</button>
      <button type="button" class="btn ghost sm" data-status-next="Qualified">Mark Qualified</button>
      <button type="button" class="btn ghost sm" data-status-next="Closed">Close</button>
    </div>

    ${
      analysis
        ? `
      <div class="detail-section">
        <h4>Latest AI Verdict (${esc(analysis.outcome)})</h4>
        <div class="kv">
          <span>Summary</span><div>${esc(analysis.summary || '—')}</div>
          <span>Next Action</span><div>${esc(analysis.nextAction || '—')}</div>
          <span>Policy</span><div><span class="pill ${analysis.policy?.decision === 'allow' ? 'ok' : analysis.policy?.decision === 'refuse' ? 'hot' : 'warn'}">${esc(analysis.policy?.decision || 'allow')}</span> ${esc(analysis.policy?.reason || '')}</div>
          <span>Data Quality</span><div>${esc(analysis.dataQuality?.coverage ?? 0)}% (${esc(analysis.dataQuality?.grade || '—')}) · Email: ${esc(analysis.dataQuality?.emailQuality?.kind || '—')}</div>
          <span>Evidence</span><div>Stated ${Math.round((analysis.evidence?.statedRatio || 0) * 100)}% / Enriched ${Math.round((analysis.evidence?.enrichedRatio || 0) * 100)}%</div>
        </div>
        ${
          analysis.guardrails?.violations?.length
            ? `<div class="alert error" style="margin-top:10px;">Guardrail flags: ${esc(analysis.guardrails.violations.join(', '))}</div>`
            : ''
        }
      </div>
    `
        : ''
    }

    <div class="detail-section">
      <h4>Activity Timeline</h4>
      <div id="detail-timeline">${timelineHtml}</div>
    </div>
  `;

  $('#detail-analyze')?.addEventListener('click', () => analyzeLead(id));
  $$('[data-status-next]').forEach((btn) =>
    btn.addEventListener('click', () => changeStatus(id, btn.dataset.statusNext)),
  );

  try {
    const t = await api(`/leads/${id}/timeline`);
    const items = t.data || [];
    const el = $('#detail-timeline');
    if (el) {
      el.innerHTML = items.length
        ? items
            .slice(0, 8)
            .map(
              (a) =>
                `<div style="margin-bottom:8px;"><strong>${esc(a.type)}</strong><br/><span class="muted">${esc(a.message)}</span></div>`,
            )
            .join('')
        : '<p class="muted">No activity recorded yet.</p>';
    }
  } catch (err) {
    const el = $('#detail-timeline');
    if (el) el.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

async function analyzeLead(id) {
  try {
    toast('Running guarded AI pipeline...');
    const res = await api(`/leads/${id}/analyze`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    state.lastAnalysisByLead[id] = res.data;
    state.selectedLeadId = id;
    toast(`Analysis ${res.data.outcome}${res.data.category ? ` → ${res.data.category}` : ''}`);
    await loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
}

async function changeStatus(id, status) {
  try {
    await api(`/leads/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    toast(`Status updated to ${status}`);
    await loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
}

async function deleteLead(id) {
  if (!confirm('Soft-delete this lead? Audit history is preserved.')) return;
  try {
    await api(`/leads/${id}`, { method: 'DELETE' });
    if (state.selectedLeadId === id) {
      state.selectedLeadId = null;
      $('#detail-panel').innerHTML = '<p class="empty">Lead deleted.</p>';
    }
    toast('Lead soft-deleted');
    await loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
}

function openLeadModal(editId = null) {
  const modal = $('#lead-modal');
  $('#lead-form-error').classList.add('hidden');
  $('#lead-id').value = editId || '';
  if (editId) {
    const lead = state.leads.find((l) => (l.id || l._id) === editId);
    if (!lead) return;
    $('#modal-title').textContent = 'Edit Lead';
    $('#lead-name').value = lead.name || '';
    $('#lead-email').value = lead.email || '';
    $('#lead-company').value = lead.company || '';
    $('#lead-title').value = lead.title || '';
    $('#lead-phone').value = lead.phone || '';
    $('#lead-message').value = lead.message || '';
  } else {
    $('#modal-title').textContent = 'New Lead';
    $('#lead-form').reset();
  }
  modal.classList.remove('hidden');
}

async function loadApprovals() {
  const res = await api('/ai/approvals');
  const list = res.data || [];
  $('#approval-count').textContent = list.length;
  const container = $('#approvals-list');
  if (!list.length) {
    container.innerHTML = '<p class="empty">All caught up! No pending HITL approvals.</p>';
    return;
  }
  container.innerHTML = list
    .map(
      (item) => `
      <div class="approval-item stack">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${esc(item.leadId?.name || 'Lead')} (${esc(item.leadId?.email || '')})</strong>
          ${categoryPill(item.category)}
        </div>
        <p class="muted" style="margin:0;">${esc(item.approvalReason || 'Requires human confirmation.')}</p>
        <div class="row-actions">
          <button type="button" class="btn ok sm" data-decide="approve" data-aid="${esc(item._id)}">Approve</button>
          <button type="button" class="btn primary sm" data-decide="edit:Warm" data-aid="${esc(item._id)}">Override → Warm</button>
          <button type="button" class="btn primary sm" data-decide="edit:Hot" data-aid="${esc(item._id)}">Override → Hot</button>
          <button type="button" class="btn danger sm" data-decide="deny" data-aid="${esc(item._id)}">Deny</button>
        </div>
      </div>
    `,
    )
    .join('');

  $$('[data-decide]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const aid = btn.dataset.aid;
      const spec = btn.dataset.decide;
      const payload =
        spec.startsWith('edit:')
          ? { action: 'edit', finalCategory: spec.split(':')[1], note: 'Reviewed in SenseLead UI' }
          : { action: spec, note: 'Reviewed in SenseLead UI' };
      try {
        await api(`/ai/analyses/${aid}/decision`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast(`Decision recorded: ${payload.action}`);
        await loadApprovals();
        await loadDashboard();
      } catch (err) {
        toast(err.message, true);
      }
    }),
  );
}

async function loadCalibration() {
  const res = await api('/ai/calibration');
  const report = res.data;
  $('#calibration-body').innerHTML = `
    <div class="kv">
      <span>Sample Size</span><div><strong>${esc(report.sampleSize)}</strong> (${report.reliable ? 'Reliable' : 'Needs more samples'})</div>
      <span>Agreement Rate</span><div>${Math.round((report.agreementRate || 0) * 100)}%</div>
      <span>Override Rate</span><div>${Math.round((report.overrideRate || 0) * 100)}%</div>
      <span>Breakdown</span><div>Approved: ${esc(report.breakdown?.approved ?? 0)} · Edited: ${esc(report.breakdown?.edited ?? 0)} · Denied: ${esc(report.breakdown?.denied ?? 0)}</div>
      <span>Over-called</span><div>${esc((report.overCalled || []).join(', ') || 'None')}</div>
      <span>Under-called</span><div>${esc((report.underCalled || []).join(', ') || 'None')}</div>
      <span>Summary</span><div>${esc(report.explanation || '')}</div>
    </div>
  `;
}

function logout() {
  state.token = '';
  state.user = null;
  localStorage.removeItem('senselead_token');
  localStorage.removeItem('senselead_user');
  renderAuth();
}

// Event bindings
$$('[data-auth-tab]').forEach((tab) =>
  tab.addEventListener('click', () => {
    state.authMode = tab.dataset.authTab;
    $$('[data-auth-tab]').forEach((t) => t.classList.toggle('active', t === tab));
    $('#auth-name-group').classList.toggle('hidden', state.authMode === 'login');
    $('#auth-submit').textContent = state.authMode === 'login' ? 'Sign In' : 'Create Account';
  }),
);

$('#fill-agent').addEventListener('click', () => {
  $('#auth-email').value = 'agent@leadforge.dev';
  $('#auth-password').value = 'Agent@12345';
});
$('#fill-admin').addEventListener('click', () => {
  $('#auth-email').value = 'admin@leadforge.dev';
  $('#auth-password').value = 'Admin@12345';
});

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#auth-error').classList.add('hidden');
  state.apiBase = $('#api-base-url').value.trim().replace(/\/+$/, '');
  localStorage.setItem('senselead_api', state.apiBase);

  const payload = {
    email: $('#auth-email').value.trim(),
    password: $('#auth-password').value,
  };
  if (state.authMode === 'register') payload.name = $('#auth-name').value.trim();

  try {
    const res = await api(`/auth/${state.authMode}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.token = res.data.accessToken;
    state.user = res.data.user;
    localStorage.setItem('senselead_token', state.token);
    localStorage.setItem('senselead_user', JSON.stringify(state.user));
    renderAuth();
  } catch (err) {
    $('#auth-error').textContent = err.message;
    $('#auth-error').classList.remove('hidden');
  }
});

$('#logout-btn').addEventListener('click', logout);
$('#refresh-btn').addEventListener('click', loadDashboard);
$('#new-lead-btn').addEventListener('click', () => openLeadModal(null));
$('#search-input').addEventListener('input', () => {
  clearTimeout(loadLeads._t);
  loadLeads._t = setTimeout(loadLeads, 250);
});
$('#filter-status').addEventListener('change', loadLeads);
$('#filter-category').addEventListener('change', loadLeads);

$$('[data-close-modal]').forEach((el) =>
  el.addEventListener('click', () => $('#lead-modal').classList.add('hidden')),
);

$('#lead-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#lead-id').value;
  const payload = {
    name: $('#lead-name').value.trim(),
    email: $('#lead-email').value.trim(),
    company: $('#lead-company').value.trim() || undefined,
    title: $('#lead-title').value.trim() || undefined,
    phone: $('#lead-phone').value.trim() || undefined,
    message: $('#lead-message').value.trim() || undefined,
  };
  try {
    if (id) {
      await api(`/leads/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      toast('Lead updated');
    } else {
      await api('/leads', { method: 'POST', body: JSON.stringify(payload) });
      toast('Lead created');
    }
    $('#lead-modal').classList.add('hidden');
    await loadDashboard();
  } catch (err) {
    $('#lead-form-error').textContent = err.message;
    $('#lead-form-error').classList.remove('hidden');
  }
});

$$('.nav-btn').forEach((btn) =>
  btn.addEventListener('click', async () => {
    const view = btn.dataset.view;
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
    $$('.panel-view').forEach((v) => v.classList.add('hidden'));
    $(`#view-${view}`).classList.remove('hidden');
    if (view === 'approvals') await loadApprovals();
    if (view === 'calibration') await loadCalibration();
  }),
);

// Boot
$('#api-base-url').value = state.apiBase;
renderAuth();
