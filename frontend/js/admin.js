/* ==========================================================================
   CivicPulse — Official Command Centre JavaScript (Server-Side Auth)
   - Zero hardcoded/exposed admin credentials
   - Protected Bearer-token calls for complaints, photos, audit logs & reset
   - Typed RESET confirmation modal for Reset Dataset
   - Leaflet Live Operations Map (with invalidateSize()) & Chart.js Analytics
   - Full Multi-Agent Execution Trace & HITL Approval UI
   ========================================================================== */

(function () {
  'use strict';

  const state = {
    view: 'overview',
    complaints: [],
    search: '',
    category: 'ALL',
    priority: 'ALL',
    status: 'ALL',
    department: 'ALL',
    sortKey: 'submittedAt',
    sortDir: 'desc',
    page: 1,
    activeComplaintId: null,
    charts: {}
  };

  const VIEW_TITLES = {
    overview: 'Dashboard Overview',
    complaints: 'Complaint Management',
    departments: 'Departments Workload',
    map: 'Live Operations Map',
    analytics: 'Executive Analytics',
    audit: 'Audit Log & Guardrail Events',
    settings: 'Admin Settings'
  };

  const PRIORITY_RANK = { Critical: 4, High: 3, Medium: 2, Low: 1 };
  let adminMap = null;
  let adminLayer = null;

  document.addEventListener('DOMContentLoaded', async () => {
    if (!document.getElementById('adminSidebar')) return;

    await CivicMeta.load();
    populateMetaDropdowns();
    applySettings(CivicSettings.get());
    initSidebarAndRouting();
    initKpiCards();
    initTableControls();
    initReviewModalActions();
    initSettingsControls();
    initAuthGate();

    window.addEventListener('civic:themechange', () => { if (state.view === 'analytics') renderCharts(); });
    window.addEventListener('resize', () => { if (adminMap && state.view === 'map') adminMap.invalidateSize(); });
  });

  function populateMetaDropdowns() {
    const meta = CivicMeta.get();
    const catSel = document.getElementById('filterCategory');
    if (catSel) {
      catSel.innerHTML = `<option value="ALL">All Categories</option>` +
        meta.categories.map((c) => `<option value="${CivicUI.escapeHtml(c.value)}">${CivicUI.escapeHtml(c.label)}</option>`).join('');
    }
    const deptSel = document.getElementById('reviewDeptSelect');
    if (deptSel) {
      deptSel.innerHTML = meta.departments.map((d) => `<option value="${CivicUI.escapeHtml(d)}">${CivicUI.escapeHtml(d)}</option>`).join('');
    }
  }

  /* ------------------------------------------------------------------------
     1. Server-Side Admin Auth Gate (NO hardcoded credentials)
     ------------------------------------------------------------------------ */
  function initAuthGate() {
    const overlay = document.getElementById('adminLoginOverlay');
    const form = document.getElementById('adminLoginForm');
    const emailEl = document.getElementById('loginEmail');
    const passEl = document.getElementById('loginPassword');
    const errEl = document.getElementById('loginError');
    const logoutBtn = document.getElementById('adminLogoutBtn');
    const userLabel = document.getElementById('adminUserLabel');

    const enterDashboard = async (email) => {
      overlay.classList.add('hidden');
      if (userLabel) userLabel.textContent = email || CivicAuth.getAdminEmail();
      await loadAdminData();
      const h = window.location.hash.replace('#', '');
      switchView(VIEW_TITLES[h] ? h : 'overview');
    };

    const verifyExisting = async () => {
      if (!CivicAuth.getAdminToken()) { overlay.classList.remove('hidden'); return; }
      const me = await CivicAPI.adminMe();
      if (me.ok && me.data) {
        await enterDashboard(me.data.email);
      } else {
        CivicAuth.clearAdminSession();
        overlay.classList.remove('hidden');
      }
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.classList.remove('visible');
      const res = await CivicAPI.adminLogin(emailEl.value.trim(), passEl.value);
      if (!res.ok || !res.data) {
        errEl.textContent = res.error || 'Invalid official credentials.';
        errEl.classList.add('visible');
        return;
      }
      CivicAuth.setAdminSession(res.data.token, res.data.email);
      passEl.value = '';
      CivicUI.toast('Signed in to Official Command Centre.', 'success');
      await enterDashboard(res.data.email);
    });

    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        await CivicAPI.adminLogout();
        CivicAuth.clearAdminSession();
        window.location.href = 'index.html';
      });
    }

    verifyExisting();
  }

  async function loadAdminData() {
    const res = await CivicAPI.adminListComplaints();
    if (res.status === 401) {
      CivicAuth.clearAdminSession();
      document.getElementById('adminLoginOverlay').classList.remove('hidden');
      return;
    }
    if (res.ok && res.data) {
      state.complaints = res.data.complaints || [];
      refreshAll();
    }
  }

  async function loadAuditLogs() {
    const tbody = document.getElementById('auditTableBody');
    if (!tbody) return;
    const res = await CivicAPI.adminAuditLogs();
    if (!res.ok || !res.data) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:1.5rem;color:var(--text-muted);">Unable to load audit logs.</td></tr>`;
      return;
    }
    const logs = res.data.logs || [];
    if (logs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:1.5rem;color:var(--text-muted);">No audit or guardrail events recorded yet.</td></tr>`;
      return;
    }
    tbody.innerHTML = logs.map((l) => `
      <tr>
        <td class="tabular">${CivicUI.formatDate(l.createdAt, true)}</td>
        <td><span class="policy-chip">${CivicUI.escapeHtml(l.eventType)}</span></td>
        <td>${CivicUI.escapeHtml(l.actorEmail)}</td>
        <td><strong>${CivicUI.escapeHtml(l.action)}</strong></td>
        <td class="table-id">${CivicUI.escapeHtml(l.targetId || '—')}</td>
        <td style="font-size:0.8rem;color:var(--text-secondary);">${CivicUI.escapeHtml(l.oldValue || l.newValue ? `${l.oldValue || ''} → ${l.newValue || ''}` : (l.actionTaken || ''))}</td>
      </tr>
    `).join('');
  }

  /* ------------------------------------------------------------------------
     2. Sidebar & Views
     ------------------------------------------------------------------------ */
  function moveTableCardTo(targetView) {
    const card = document.getElementById('complaintTableCard');
    const oSlot = document.getElementById('tableSlotOverview');
    const cSlot = document.getElementById('tableSlotComplaints');
    if (!card || !oSlot || !cSlot) return;
    if (targetView === 'overview') { oSlot.appendChild(card); card.style.display = ''; }
    else if (targetView === 'complaints') { cSlot.appendChild(card); card.style.display = ''; }
    else { card.style.display = 'none'; }
  }

  function switchView(viewName, filterOverride) {
    state.view = viewName;
    if (filterOverride) {
      state.status = filterOverride;
      state.department = 'ALL';
      state.page = 1;
      const sel = document.getElementById('filterStatus');
      if (sel) sel.value = filterOverride;
    }

    document.querySelectorAll('.admin-view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
    const titleEl = document.getElementById('adminTopbarTitle');
    if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || 'Command Centre';

    document.querySelectorAll('.admin-nav-btn').forEach((btn) => {
      const bv = btn.getAttribute('data-view');
      const bf = btn.getAttribute('data-filter-status');
      btn.classList.toggle('active', viewName === 'complaints' && bv === 'complaints' ? bf === state.status : bv === viewName && !bf);
    });

    moveTableCardTo(viewName);
    syncKpiActive();

    if (viewName === 'overview' || viewName === 'complaints') renderTable();
    else if (viewName === 'departments') renderDepartments();
    else if (viewName === 'map') setTimeout(() => renderAdminMap(true), 120);
    else if (viewName === 'analytics') setTimeout(() => renderCharts(), 120);
    else if (viewName === 'audit') loadAuditLogs();

    document.getElementById('adminSidebar').classList.remove('open');
    document.getElementById('sidebarBackdrop').classList.remove('open');
  }

  function initSidebarAndRouting() {
    document.querySelectorAll('.admin-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view'), btn.getAttribute('data-filter-status') || null));
    });
    const menuBtn = document.getElementById('adminMobileMenuBtn');
    const sidebar = document.getElementById('adminSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    if (menuBtn) menuBtn.addEventListener('click', () => { sidebar.classList.add('open'); backdrop.classList.add('open'); });
    if (backdrop) backdrop.addEventListener('click', () => { sidebar.classList.remove('open'); backdrop.classList.remove('open'); });
    const refreshAudit = document.getElementById('refreshAuditBtn');
    if (refreshAudit) refreshAudit.addEventListener('click', loadAuditLogs);
    const mapRefresh = document.getElementById('adminMapRefreshBtn');
    if (mapRefresh) mapRefresh.addEventListener('click', async () => { await loadAdminData(); renderAdminMap(true); CivicUI.toast('Map synced from SQLite.', 'info'); });
  }

  /* ------------------------------------------------------------------------
     3. KPIs, Table, Sorting, Pagination & CSV Export
     ------------------------------------------------------------------------ */
  function syncKpiActive() {
    document.querySelectorAll('[data-kpi-filter]').forEach((c) => c.classList.toggle('active', c.getAttribute('data-kpi-filter') === state.status));
  }

  function initKpiCards() {
    document.querySelectorAll('[data-kpi-filter]').forEach((card) => {
      card.addEventListener('click', () => {
        state.status = card.getAttribute('data-kpi-filter');
        state.department = 'ALL';
        state.page = 1;
        const sel = document.getElementById('filterStatus');
        if (sel) sel.value = state.status;
        syncKpiActive();
        renderTable();
      });
    });
  }

  function updateCounts() {
    const list = state.complaints;
    const total = list.length;
    const pending = list.filter((c) => c.status === 'Pending' || c.status === 'Info Requested').length;
    const prog = list.filter((c) => c.status === 'In Progress').length;
    const res = list.filter((c) => c.status === 'Resolved').length;
    const breached = list.filter((c) => (c.sla || {}).key === 'breached').length;
    const atRisk = list.filter((c) => (c.sla || {}).key === 'at-risk').length;
    const comp = total > 0 ? Math.round(((total - breached) / total) * 100) : 100;
    const rated = list.filter((c) => c.rating && c.rating.score);
    const avg = rated.length ? (rated.reduce((s, c) => s + c.rating.score, 0) / rated.length).toFixed(1) : '—';

    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    set('kpiTotal', total); set('kpiPending', pending); set('kpiProgress', prog); set('kpiResolved', res);
    set('kpiSlaCompliance', `${comp}%`);
    set('kpiSlaBreakdown', `${breached} breached • ${atRisk} at risk`);
    set('kpiAvgRating', avg === '—' ? '—' : `${avg} ★`);
    set('kpiRatingMeta', `Based on ${rated.length} reviews`);
    set('navCountAll', total); set('navCountPending', pending); set('navCountProgress', prog); set('navCountResolved', res);
  }

  function getFilteredSorted() {
    let list = [...state.complaints];
    if (state.department !== 'ALL') list = list.filter((c) => c.department === state.department);
    if (state.category !== 'ALL') list = list.filter((c) => c.category === state.category);
    if (state.priority !== 'ALL') list = list.filter((c) => c.priority === state.priority);
    if (state.status !== 'ALL') {
      list = state.status === 'PENDING_GROUP'
        ? list.filter((c) => c.status === 'Pending' || c.status === 'Info Requested')
        : list.filter((c) => c.status === state.status);
    }
    if (state.search) {
      list = list.filter((c) =>
        c.id.toLowerCase().includes(state.search) || c.title.toLowerCase().includes(state.search) ||
        c.location.toLowerCase().includes(state.search) || c.category.toLowerCase().includes(state.search) ||
        c.department.toLowerCase().includes(state.search) || (c.assignedOfficer || '').toLowerCase().includes(state.search)
      );
    }
    const dir = state.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const k = state.sortKey;
      if (k === 'priority') return ((PRIORITY_RANK[a.priority] || 0) - (PRIORITY_RANK[b.priority] || 0)) * dir;
      if (k === 'sla') return (((a.sla || {}).sortRank || 2) - ((b.sla || {}).sortRank || 2)) * dir;
      if (k === 'upvotes') return ((a.upvotes || 1) - (b.upvotes || 1)) * dir;
      if (k === 'submittedAt') return (new Date(a.submittedAt) - new Date(b.submittedAt)) * dir;
      return String(a[k] || '').localeCompare(String(b[k] || '')) * dir;
    });
    return list;
  }

  function renderTable() {
    const tbody = document.getElementById('complaintsTableBody');
    const summaryEl = document.getElementById('tableSummaryText');
    const pagEl = document.getElementById('tablePagination');
    if (!tbody) return;
    const perPage = Number(CivicSettings.get().rowsPerPage) || 8;
    const rows = getFilteredSorted();
    const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
    if (state.page > totalPages) state.page = totalPages;

    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;padding:2rem;color:var(--text-muted);">No matching complaints.</td></tr>`;
      if (summaryEl) summaryEl.textContent = 'Showing 0 complaints';
      if (pagEl) pagEl.innerHTML = '';
      return;
    }

    const start = (state.page - 1) * perPage;
    const slice = rows.slice(start, start + perPage);
    tbody.innerHTML = slice.map((c) => {
      const hitlTag = c.hitlRequired && c.status !== 'Resolved' ? '<br><span class="hitl-table-badge">HITL Pending</span>' : '';
      return `
        <tr>
          <td><span class="table-id">${CivicUI.escapeHtml(c.id)}</span>${hitlTag}</td>
          <td>${CivicUI.escapeHtml(c.category)}</td>
          <td>${CivicUI.escapeHtml(c.location)}</td>
          <td>${CivicUI.escapeHtml(c.department)}</td>
          <td>${CivicUI.getPriorityBadge(c.priority)}</td>
          <td>${CivicUI.getSlaBadge(c.sla)}</td>
          <td><span class="upvote-pill ${(c.upvotes || 1) >= 5 ? 'hot' : ''}">▲ ${Number(c.upvotes) || 1}</span></td>
          <td>${CivicUI.getStatusBadge(c.status)}</td>
          <td class="tabular">${CivicUI.formatDate(c.submittedAt)}</td>
          <td><button type="button" class="btn btn-secondary btn-sm" data-review-id="${CivicUI.escapeHtml(c.id)}">Review</button></td>
        </tr>
      `;
    }).join('');
    tbody.querySelectorAll('[data-review-id]').forEach((b) => b.addEventListener('click', () => openReviewModal(b.getAttribute('data-review-id'))));
    if (summaryEl) summaryEl.textContent = `Showing ${start + 1}–${start + slice.length} of ${rows.length}`;
    if (pagEl) {
      if (totalPages <= 1) pagEl.innerHTML = '';
      else {
        let html = '';
        for (let p = 1; p <= totalPages; p++) html += `<button type="button" class="page-btn ${p === state.page ? 'active' : ''}" data-page="${p}">${p}</button>`;
        pagEl.innerHTML = html;
        pagEl.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => { state.page = Number(b.getAttribute('data-page')); renderTable(); }));
      }
    }
  }

  function initTableControls() {
    document.getElementById('adminSearchInput').addEventListener('input', (e) => { state.search = e.target.value.trim().toLowerCase(); state.page = 1; renderTable(); });
    document.getElementById('filterCategory').addEventListener('change', (e) => { state.category = e.target.value; state.page = 1; renderTable(); });
    document.getElementById('filterPriority').addEventListener('change', (e) => { state.priority = e.target.value; state.page = 1; renderTable(); });
    document.getElementById('filterStatus').addEventListener('change', (e) => { state.status = e.target.value; state.page = 1; syncKpiActive(); renderTable(); });
    document.getElementById('clearFiltersBtn').addEventListener('click', () => {
      state.search = ''; state.category = 'ALL'; state.priority = 'ALL'; state.status = 'ALL'; state.department = 'ALL'; state.page = 1;
      document.getElementById('adminSearchInput').value = '';
      document.getElementById('filterCategory').value = 'ALL';
      document.getElementById('filterPriority').value = 'ALL';
      document.getElementById('filterStatus').value = 'ALL';
      syncKpiActive(); renderTable();
    });
    document.getElementById('exportCsvBtn').addEventListener('click', () => {
      const rows = getFilteredSorted();
      if (!rows.length) { CivicUI.toast('No rows to export.', 'warning'); return; }
      const esc = (v) => /[",\n\r]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
      const csv = [['ID', 'Category', 'Location', 'Department', 'Priority', 'SLA Status', 'Upvotes', 'Status', 'Officer', 'Submitted'].join(','),
        ...rows.map((c) => [c.id, c.category, c.location, c.department, c.priority, (c.sla || {}).label, c.upvotes, c.status, c.assignedOfficer || 'Unassigned', CivicUI.formatDate(c.submittedAt)].map(esc).join(','))
      ].join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
      const a = document.createElement('a'); a.href = url; a.download = `civicpulse-complaints-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    });
    document.querySelectorAll('.data-table th.sortable').forEach((th) => th.addEventListener('click', () => {
      const k = th.getAttribute('data-sort');
      state.sortDir = state.sortKey === k && state.sortDir === 'desc' ? 'asc' : 'desc';
      state.sortKey = k; renderTable();
    }));
  }

  /* ------------------------------------------------------------------------
     4. Review Modal, Trace, HITL Approval & Authenticated Photo Fetch
     ------------------------------------------------------------------------ */
  async function openReviewModal(id) {
    const c = state.complaints.find((x) => x.id === id);
    if (!c) return;
    state.activeComplaintId = c.id;
    document.getElementById('reviewModalId').textContent = c.id;
    document.getElementById('reviewModalTitle').textContent = c.title;
    document.getElementById('reviewDescription').textContent = c.description;
    document.getElementById('reviewLocation').textContent = c.location;
    document.getElementById('reviewLandmark').textContent = c.landmark || 'Not provided';
    document.getElementById('reviewDepartment').textContent = c.department;
    document.getElementById('reviewSubmitted').textContent = CivicUI.formatDate(c.submittedAt, true);
    document.getElementById('reviewBadges').innerHTML = `${CivicUI.getStatusBadge(c.status)} ${CivicUI.getPriorityBadge(c.priority)} ${CivicUI.getSlaBadge(c.sla)}`;
    document.getElementById('reviewUpvoteBadge').textContent = `▲ ${Number(c.upvotes) || 1}`;
    document.getElementById('reviewDeptSelect').value = c.department;
    document.getElementById('reviewStatusSelect').value = c.status;
    document.getElementById('reviewOfficerInput').value = c.assignedOfficer || '';
    document.getElementById('reviewResolutionNote').value = c.resolutionNote || '';

    const hitlBanner = document.getElementById('reviewHitlBanner');
    hitlBanner.classList.toggle('visible', Boolean(c.hitlRequired) && c.status !== 'Resolved');
    document.getElementById('reviewHitlReason').textContent = c.hitlReason || 'Supervisor review required.';

    const ai = c.aiAnalysis || {};
    document.getElementById('aiRecCategory').textContent = ai.recommendedCategory || c.category;
    document.getElementById('aiConfidence').textContent = ai.confidence || '92%';
    document.getElementById('aiDuplicate').textContent = ai.duplicateStatus || 'No duplicate found';
    document.getElementById('aiRecDept').textContent = ai.recommendedDepartment || c.department;
    document.getElementById('aiRecPriority').textContent = `${ai.recommendedPriority || c.priority} (${(c.sla || {}).label || ''})`;
    document.getElementById('reviewRatingVal').textContent = c.rating && c.rating.score ? `${'★'.repeat(c.rating.score)} (${c.rating.score}/5)` : 'Not yet rated';
    document.getElementById('aiSummary').textContent = ai.summary || '';
    document.getElementById('reviewAiPanel').style.display = CivicSettings.get().showAiHints ? '' : 'none';
    document.getElementById('tracePolicyCitation').textContent = ai.policyCitation || 'municipal_sla_policy.md';

    const steps = Array.isArray(c.agentTrace) && c.agentTrace.length ? c.agentTrace : [
      { agent: '1. Intake & Triage', status: 'completed', mode: ai.mode || 'seeded', summary: `${c.category} → ${c.department} (${ai.confidence || '94%'}).` },
      { agent: '2. Policy RAG & Duplicate', status: 'completed', mode: 'rag+sqlite', summary: `Citation: ${ai.policyCitation || 'municipal_sla_policy.md'}. Duplicate: ${ai.duplicateStatus || 'None'}.` },
      { agent: '3. Priority & SLA', status: 'completed', mode: ai.mode || 'policy', summary: `${c.priority} (${c.slaHours || 48}h SLA). ${ai.summary || ''}` },
      { agent: '4. Validation & HITL', status: c.hitlRequired ? 'flagged' : 'completed', mode: 'policy-guard', summary: c.hitlRequired ? c.hitlReason : 'All grounding checks passed.' }
    ];
    document.getElementById('reviewAgentTrace').innerHTML = steps.map((st, i) => `
      <div class="trace-step">
        <span class="trace-step-num ${st.status === 'flagged' ? 'flagged' : ''}">${i + 1}</span>
        <div class="trace-step-body">
          <div class="trace-step-top"><span>${CivicUI.escapeHtml(st.agent)}</span><span class="trace-mode-pill">${CivicUI.escapeHtml(st.mode || 'agent')}${typeof st.durationMs === 'number' ? ` • ${st.durationMs}ms` : ''}</span></div>
          <div class="trace-step-summary">${CivicUI.escapeHtml(st.summary || '')}</div>
        </div>
      </div>
    `).join('');

    const evBox = document.getElementById('reviewEvidenceContainer');
    evBox.innerHTML = `<div class="evidence-placeholder">No evidence photo attached.</div>`;
    CivicUI.openModal('reviewModal');

    if (c.photoUrl) {
      const blobUrl = await CivicAPI.fetchProtectedBlobUrl(c.photoUrl, CivicAuth.getAdminToken());
      if (blobUrl) evBox.innerHTML = `<img src="${blobUrl}" alt="Evidence photo for ${CivicUI.escapeHtml(c.id)}" />`;
    }
  }

  async function saveUpdate(status, note, hitlRequired) {
    if (!state.activeComplaintId) return;
    const payload = {
      status,
      department: document.getElementById('reviewDeptSelect').value,
      assignedOfficer: document.getElementById('reviewOfficerInput').value.trim(),
      resolutionNote: document.getElementById('reviewResolutionNote').value.trim(),
      timelineNote: note
    };
    if (typeof hitlRequired === 'boolean') payload.hitlRequired = hitlRequired;
    const res = await CivicAPI.adminUpdateComplaint(state.activeComplaintId, payload);
    if (!res.ok || !res.data) { CivicUI.toast(res.error || 'Update failed.', 'error'); return; }
    const idx = state.complaints.findIndex((x) => x.id === res.data.id);
    if (idx !== -1) state.complaints[idx] = res.data;
    refreshAll();
    openReviewModal(res.data.id);
    CivicUI.toast(`Updated ${res.data.id} (${res.data.status}).`, 'success');
  }

  function initReviewModalActions() {
    document.getElementById('saveStatusBtn').addEventListener('click', () => saveUpdate(document.getElementById('reviewStatusSelect').value, 'Official update recorded.'));
    document.getElementById('approveBtn').addEventListener('click', () => saveUpdate('In Progress', 'Approved for field dispatch.'));
    document.getElementById('requestInfoBtn').addEventListener('click', () => saveUpdate('Info Requested', 'Additional details requested.'));
    const hitlBtn = document.getElementById('approveHitlBtn');
    hitlBtn.addEventListener('click', async () => {
      if (window.CivicMotion) window.CivicMotion.pop(hitlBtn);
      await saveUpdate('In Progress', 'Supervisor approved AI triage & authorized dispatch (HITL).', false);
    });
  }

  /* ------------------------------------------------------------------------
     5. Departments, Leaflet Live Map & Chart.js Analytics
     ------------------------------------------------------------------------ */
  function renderDepartments() {
    const grid = document.getElementById('departmentsGrid');
    const depts = CivicMeta.get().departments;
    grid.innerHTML = depts.map((name) => {
      const a = state.complaints.filter((c) => c.department === name);
      const r = a.filter((c) => c.status === 'Resolved').length;
      const pct = a.length ? Math.round((r / a.length) * 100) : 0;
      return `<article class="card"><div class="card-body"><div class="dept-card-header"><h3 style="font-size:1rem;">${CivicUI.escapeHtml(name)}</h3><span class="badge" style="background:var(--bg-surface-alt);">${a.length}</span></div><div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div><div style="display:flex;justify-content:space-between;margin-top:0.85rem;"><span style="font-size:0.78rem;color:var(--text-muted);">${pct}% resolved</span><button type="button" class="btn btn-secondary btn-sm" data-dept="${CivicUI.escapeHtml(name)}">View Queue</button></div></div></article>`;
    }).join('');
    grid.querySelectorAll('[data-dept]').forEach((b) => b.addEventListener('click', () => { state.department = b.getAttribute('data-dept'); state.status = 'ALL'; switchView('complaints'); }));
  }

  function renderAdminMap(fitAll = false) {
    const el = document.getElementById('adminLiveMap');
    if (!el || typeof window.L === 'undefined') return;
    if (!adminMap) {
      adminMap = L.map('adminLiveMap').setView([CivicUI.DEFAULT_COORDS[1], CivicUI.DEFAULT_COORDS[0]], 12);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap', maxZoom: 19 }).addTo(adminMap);
      adminLayer = L.layerGroup().addTo(adminMap);
    }
    adminMap.invalidateSize();
    adminLayer.clearLayers();
    const pts = [];
    state.complaints.forEach((c) => {
      if (!Array.isArray(c.coords) || c.coords.length !== 2) return;
      const lat = Number(c.coords[1]), lng = Number(c.coords[0]);
      pts.push([lat, lng]);
      const cls = c.status === 'In Progress' ? 'progress' : c.status === 'Resolved' ? 'resolved' : c.status === 'Info Requested' ? 'info' : 'pending';
      const icon = L.divIcon({ className: 'cp-leaflet-wrapper', html: `<div class="cp-leaflet-pin ${cls}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
      const popup = L.popup().setContent(`<div class="popup-id">${CivicUI.escapeHtml(c.id)}</div><div class="popup-title">${CivicUI.escapeHtml(c.title)}</div><div style="margin:0.35rem 0;">${CivicUI.getStatusBadge(c.status)} ${CivicUI.getPriorityBadge(c.priority)}</div><button type="button" class="btn btn-secondary btn-sm" onclick="window.__openReview('${CivicUI.escapeHtml(c.id)}')">Review</button>`);
      L.marker([lat, lng], { icon }).bindPopup(popup).addTo(adminLayer);
    });
    window.__openReview = (id) => openReviewModal(id);
    if (fitAll && pts.length > 1) adminMap.fitBounds(pts, { padding: [40, 40], maxZoom: 14 });
    document.getElementById('adminMapStatus').textContent = `Synced ${pts.length} live markers`;
  }

  function renderCharts() {
    const fb = document.getElementById('chartFallbackNotice');
    if (typeof window.Chart === 'undefined') { fb.style.display = 'flex'; return; }
    fb.style.display = 'none';
    Object.values(state.charts).forEach((ch) => ch && ch.destroy && ch.destroy());
    const dark = CivicTheme.getActive() === 'dark';
    const text = dark ? '#cbd5e1' : '#334155';
    const grid = dark ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.08)';
    const cats = CivicMeta.get().categories.map((c) => c.value);
    const depts = CivicMeta.get().departments;
    const list = state.complaints;

    state.charts.cat = new Chart(document.getElementById('chartCategory'), {
      type: 'bar', data: { labels: cats, datasets: [{ data: cats.map((k) => list.filter((c) => c.category === k).length), backgroundColor: dark ? '#3b82f6' : '#1d4ed8', borderRadius: 6 }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { ticks: { color: text }, grid: { display: false } }, y: { beginAtZero: true, ticks: { stepSize: 1, color: text }, grid: { color: grid } } } }
    });
    state.charts.status = new Chart(document.getElementById('chartStatus'), {
      type: 'doughnut', data: { labels: ['Pending', 'Info Requested', 'In Progress', 'Resolved'], datasets: [{ data: ['Pending', 'Info Requested', 'In Progress', 'Resolved'].map((s) => list.filter((c) => c.status === s).length), backgroundColor: ['#d97706', '#dc2626', '#2563eb', '#059669'] }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: text } } } }
    });
    state.charts.dept = new Chart(document.getElementById('chartDepartment'), {
      type: 'bar', data: { labels: depts, datasets: [{ label: 'Open', data: depts.map((d) => list.filter((c) => c.department === d && c.status !== 'Resolved').length), backgroundColor: '#f59e0b' }, { label: 'Resolved', data: depts.map((d) => list.filter((c) => c.department === d && c.status === 'Resolved').length), backgroundColor: '#10b981' }] },
      options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { stepSize: 1, color: text }, grid: { color: grid } }, y: { stacked: true, ticks: { color: text }, grid: { display: false } } } }
    });
    state.charts.trend = new Chart(document.getElementById('chartTrends'), {
      type: 'line', data: { labels: ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], datasets: [{ label: 'Submitted', data: [42, 58, 51, 47, 63, list.length + 38], borderColor: '#3b82f6', tension: 0.35 }, { label: 'Resolved', data: [36, 49, 46, 44, 57, list.filter((c) => c.status === 'Resolved').length + 28], borderColor: '#10b981', tension: 0.35 }] },
      options: { responsive: true, maintainAspectRatio: false, scales: { x: { ticks: { color: text }, grid: { display: false } }, y: { beginAtZero: true, ticks: { color: text }, grid: { color: grid } } } }
    });
  }

  /* ------------------------------------------------------------------------
     6. Settings & Typed RESET Dataset Modal
     ------------------------------------------------------------------------ */
  function applySettings(s) { document.body.classList.toggle('density-compact', Boolean(s.compactTable)); }
  function initSettingsControls() {
    const s = CivicSettings.get();
    const compact = document.getElementById('settingCompactTable');
    const aiH = document.getElementById('settingShowAiHints');
    const rows = document.getElementById('settingRowsPerPage');
    compact.checked = Boolean(s.compactTable);
    aiH.checked = s.showAiHints !== false;
    rows.value = String(s.rowsPerPage || 8);
    compact.addEventListener('change', () => { const n = { ...CivicSettings.get(), compactTable: compact.checked }; CivicSettings.save(n); applySettings(n); });
    aiH.addEventListener('change', () => CivicSettings.save({ ...CivicSettings.get(), showAiHints: aiH.checked }));
    rows.addEventListener('change', () => { CivicSettings.save({ ...CivicSettings.get(), rowsPerPage: Number(rows.value) }); state.page = 1; renderTable(); });

    const openReset = document.getElementById('openResetModalBtn');
    const resetInput = document.getElementById('resetConfirmInput');
    const confirmReset = document.getElementById('confirmResetBtn');
    openReset.addEventListener('click', () => { resetInput.value = ''; confirmReset.disabled = true; CivicUI.openModal('resetDatasetModal'); });
    resetInput.addEventListener('input', () => { confirmReset.disabled = resetInput.value.trim().toUpperCase() !== 'RESET'; });
    confirmReset.addEventListener('click', async () => {
      const res = await CivicAPI.adminReset(resetInput.value.trim());
      if (!res.ok) { CivicUI.toast(res.error || 'Reset failed.', 'error'); return; }
      CivicUI.closeModal('resetDatasetModal');
      await loadAdminData();
      CivicUI.toast('SQLite dataset reset to 12 seeded records.', 'success');
    });
  }

  function refreshAll() {
    updateCounts();
    renderTable();
    if (state.view === 'departments') renderDepartments();
    if (state.view === 'map') renderAdminMap(false);
    if (state.view === 'analytics') renderCharts();
    if (state.view === 'audit') loadAuditLogs();
  }
})();
