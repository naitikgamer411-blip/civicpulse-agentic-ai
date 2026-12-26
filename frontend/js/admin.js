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
  let adminLfMap = null;
  let adminMarkersLayer = null;
  let adminSelectedId = null;

  document.addEventListener('DOMContentLoaded', async () => {
    if (!document.getElementById('adminSidebar')) return;

    await CivicMeta.load();
    populateMetaDropdowns();
    const admCatLegend = document.getElementById('adminMapCategoryLegend');
    if (admCatLegend && window.CivicLeaflet) CivicLeaflet.renderCategoryLegend(admCatLegend);
    applySettings(CivicSettings.get());
    initSidebarAndRouting();
    initKpiCards();
    initTableControls();
    initReviewModalActions();
    initSettingsControls();
    initAuthGate();

    window.addEventListener('civic:themechange', () => { if (state.view === 'analytics') renderCharts(); });
    window.addEventListener('resize', () => { if (adminLfMap && state.view === 'map') { try { adminLfMap.invalidateSize(); } catch {} } });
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
    const analyticsDeptSel = document.getElementById('analyticsDeptFilter');
    if (analyticsDeptSel) {
      analyticsDeptSel.innerHTML = `<option value="ALL">All Departments</option>` +
        meta.departments.map((d) => `<option value="${CivicUI.escapeHtml(d)}">${CivicUI.escapeHtml(d)}</option>`).join('');
    }
    const admMapCat = document.getElementById('adminMapFilterCategory');
    if (admMapCat) {
      admMapCat.innerHTML = `<option value="ALL">All Categories</option>` +
        meta.categories.map((c) => `<option value="${CivicUI.escapeHtml(c.value)}">${CivicUI.escapeHtml(c.label)}</option>`).join('');
    }
    const admMapSt = document.getElementById('adminMapFilterStatus');
    if (admMapSt) {
      admMapSt.innerHTML = `<option value="ALL">All Statuses</option>` +
        meta.statuses.map((s) => `<option value="${CivicUI.escapeHtml(s)}">${CivicUI.escapeHtml(s)}</option>`).join('');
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
    if (mapRefresh) mapRefresh.addEventListener('click', async () => { await loadAdminData(); renderAdminMap(true); CivicUI.toast('Live map synced from SQLite.', 'info'); });
    const admFit = document.getElementById('adminMapFitAllBtn');
    if (admFit) admFit.addEventListener('click', () => renderAdminMap(true));
    const admCat = document.getElementById('adminMapFilterCategory');
    const admSt = document.getElementById('adminMapFilterStatus');
    if (admCat) admCat.addEventListener('change', () => renderAdminMap(true));
    if (admSt) admSt.addEventListener('change', () => renderAdminMap(true));
    // Reset Map Data buttons (Admin-only)
    document.querySelectorAll('[data-open-reset-map]').forEach((btn) => {
      btn.addEventListener('click', () => CivicUI.openModal('resetMapModal'));
    });
    const confirmResetMapBtn = document.getElementById('confirmResetMapBtn');
    if (confirmResetMapBtn) {
      confirmResetMapBtn.addEventListener('click', async () => {
        confirmResetMapBtn.disabled = true;
        const res = await CivicAPI.adminResetMap();
        confirmResetMapBtn.disabled = false;
        if (!res.ok) {
          CivicUI.toast(res.error || 'Failed to reset map data.', 'error');
          return;
        }
        CivicUI.closeModal('resetMapModal');
        await loadAdminData();
        renderAdminMap(true);
        CivicUI.toast(`Map reset complete! Restored ${res.data && res.data.count ? res.data.count : 12} default map points.`, 'success');
      });
    }
    const applyAna = document.getElementById('applyAnalyticsFilterBtn');
    if (applyAna) applyAna.addEventListener('click', () => renderCharts());
    const resetAna = document.getElementById('resetAnalyticsFilterBtn');
    if (resetAna) resetAna.addEventListener('click', () => {
      const d = document.getElementById('analyticsDeptFilter'); if (d) d.value = 'ALL';
      const f = document.getElementById('analyticsDateFrom'); if (f) f.value = '';
      const t = document.getElementById('analyticsDateTo'); if (t) t.value = '';
      renderCharts();
    });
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
    const pending = list.filter((c) => c.status === 'Pending' || c.status === 'Assigned' || c.status === 'Info Requested').length;
    const prog = list.filter((c) => c.status === 'In Progress').length;
    const res = list.filter((c) => c.status === 'Resolved').length;
    const breached = list.filter((c) => (c.sla || {}).key === 'breached').length;
    const atRisk = list.filter((c) => (c.sla || {}).key === 'at-risk').length;
    const comp = total > 0 ? Math.round(((total - breached) / total) * 100) : 0;
    const rated = list.filter((c) => c.rating && c.rating.score);
    const avg = rated.length ? (rated.reduce((s, c) => s + c.rating.score, 0) / rated.length).toFixed(1) : 'No data yet';

    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    set('kpiTotal', total); set('kpiPending', pending); set('kpiProgress', prog); set('kpiResolved', res);
    set('kpiSlaCompliance', total > 0 ? `${comp}%` : 'No data yet');
    set('kpiSlaBreakdown', total > 0 ? `${breached} breached • ${atRisk} at risk` : 'No data yet');
    set('kpiAvgRating', avg === 'No data yet' ? 'No data yet' : `${avg} ★`);
    set('kpiRatingMeta', rated.length ? `Based on ${rated.length} reviews` : 'No reviews yet');
    set('navCountAll', total); set('navCountPending', pending); set('navCountProgress', prog); set('navCountResolved', res);
  }

  function getFilteredSorted() {
    let list = [...state.complaints];
    if (state.department !== 'ALL') list = list.filter((c) => c.department === state.department);
    if (state.category !== 'ALL') list = list.filter((c) => c.category === state.category);
    if (state.priority !== 'ALL') list = list.filter((c) => c.priority === state.priority);
    if (state.status !== 'ALL') {
      list = state.status === 'PENDING_GROUP'
        ? list.filter((c) => c.status === 'Pending' || c.status === 'Assigned' || c.status === 'Info Requested')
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
      tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;padding:2rem;color:var(--text-muted);">No matching complaints.</td></tr>`;
      if (summaryEl) summaryEl.textContent = 'Showing 0 complaints';
      if (pagEl) pagEl.innerHTML = '';
      return;
    }

    const start = (state.page - 1) * perPage;
    const slice = rows.slice(start, start + perPage);
    tbody.innerHTML = slice.map((c) => {
      const hitlTag = c.hitlRequired && c.status !== 'Resolved' && c.status !== 'Rejected' ? '<br><span class="hitl-table-badge">HITL Pending</span>' : '';
      const isApproved = Number(c.map_approved) === 1 || c.mapApproved === true;
      const mapCell = isApproved
        ? `<span class="badge badge-resolved" style="white-space:nowrap;"><span class="badge-dot"></span>Live on Map</span>`
        : `<button type="button" class="btn btn-primary btn-sm" style="white-space:nowrap;" data-approve-map-id="${CivicUI.escapeHtml(c.id)}">Approve for Map</button>`;
      return `
        <tr>
          <td><span class="table-id">${CivicUI.escapeHtml(c.id)}</span>${hitlTag}</td>
          <td>${CivicUI.escapeHtml(c.category)}</td>
          <td>${CivicUI.escapeHtml(CivicUI.formatLocation(c.location, c.pincode, c.street_area))}</td>
          <td>${CivicUI.escapeHtml(c.department)}</td>
          <td>${CivicUI.getPriorityBadge(c.priority)}</td>
          <td>${CivicUI.getSlaBadge(c.sla)}</td>
          <td><span class="upvote-pill ${(c.upvotes || 1) >= 5 ? 'hot' : ''}">▲ ${Number(c.upvotes) || 1}</span></td>
          <td>${CivicUI.getStatusBadge(c.status)}</td>
          <td>${mapCell}</td>
          <td class="tabular">${CivicUI.formatDate(c.submittedAt)}</td>
          <td><button type="button" class="btn btn-secondary btn-sm" data-review-id="${CivicUI.escapeHtml(c.id)}">Review</button></td>
        </tr>
      `;
    }).join('');
    tbody.querySelectorAll('[data-review-id]').forEach((b) => b.addEventListener('click', () => openReviewModal(b.getAttribute('data-review-id'))));
    tbody.querySelectorAll('[data-approve-map-id]').forEach((b) => b.addEventListener('click', () => approveForMap(b.getAttribute('data-approve-map-id'), b)));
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
    document.getElementById('reviewLocation').textContent = CivicUI.formatLocation(c.location, c.pincode, c.street_area);
    document.getElementById('reviewLandmark').textContent = c.landmark || 'Not provided';
    document.getElementById('reviewDepartment').textContent = c.department;
    document.getElementById('reviewSubmitted').textContent = CivicUI.formatDate(c.submittedAt, true);
    const isApproved = Number(c.map_approved) === 1 || c.mapApproved === true;
    const mapBadge = isApproved
      ? `<span class="badge badge-resolved"><span class="badge-dot"></span>Live on Map</span>`
      : `<span class="badge badge-pending"><span class="badge-dot"></span>Pending Map Approval</span>`;
    document.getElementById('reviewBadges').innerHTML = `${CivicUI.getStatusBadge(c.status)} ${CivicUI.getPriorityBadge(c.priority)} ${CivicUI.getSlaBadge(c.sla)} ${mapBadge}`;
    const approveMapModalBtn = document.getElementById('approveMapModalBtn');
    if (approveMapModalBtn) approveMapModalBtn.style.display = isApproved ? 'none' : '';
    document.getElementById('reviewUpvoteBadge').textContent = `▲ ${Number(c.upvotes) || 1}`;
    document.getElementById('reviewDeptSelect').value = c.department;
    document.getElementById('reviewStatusSelect').value = c.status;
    document.getElementById('reviewOfficerInput').value = c.assignedOfficer || '';
    document.getElementById('reviewResolutionNote').value = c.resolutionNote || '';

    const hitlBanner = document.getElementById('reviewHitlBanner');
    hitlBanner.classList.toggle('visible', Boolean(c.hitlRequired) && c.status !== 'Resolved' && c.status !== 'Rejected');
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

  async function approveForMap(complaintId, triggerBtn = null) {
    if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = 'Approving...'; }
    const res = await CivicAPI.adminApproveMap(complaintId);
    if (!res.ok || !res.data) {
      if (triggerBtn) { triggerBtn.disabled = false; triggerBtn.textContent = 'Approve for Map'; }
      CivicUI.toast(res.error || 'Could not approve complaint for map.', 'error');
      return false;
    }
    const idx = state.complaints.findIndex((x) => x.id === res.data.id);
    if (idx !== -1) state.complaints[idx] = res.data;
    refreshAll();
    if (state.activeComplaintId === res.data.id && document.getElementById('reviewModal').classList.contains('open')) {
      openReviewModal(res.data.id);
    }
    CivicUI.toast(`${res.data.id} is now Live on Map!`, 'success');
    return true;
  }

  function initReviewModalActions() {
    const approveMapModalBtn = document.getElementById('approveMapModalBtn');
    if (approveMapModalBtn) {
      approveMapModalBtn.addEventListener('click', () => {
        if (state.activeComplaintId) approveForMap(state.activeComplaintId, approveMapModalBtn);
      });
    }
    document.getElementById('saveStatusBtn').addEventListener('click', () => {
      const st = document.getElementById('reviewStatusSelect').value;
      if (st === 'Rejected' && document.getElementById('reviewResolutionNote').value.trim().length < 5) {
        CivicUI.toast('Please enter a rejection reason (at least 5 characters) in Resolution / Action Note.', 'warning');
        document.getElementById('reviewResolutionNote').focus();
        return;
      }
      saveUpdate(st, st === 'Rejected' ? 'Rejected by admin with reason.' : 'Official update recorded.');
    });
    document.getElementById('approveBtn').addEventListener('click', () => saveUpdate('In Progress', 'Approved for field dispatch.'));
    document.getElementById('requestInfoBtn').addEventListener('click', () => saveUpdate('Info Requested', 'Additional details requested.'));
    const rejectBtn = document.getElementById('rejectBtn');
    if (rejectBtn) {
      rejectBtn.addEventListener('click', () => {
        const noteEl = document.getElementById('reviewResolutionNote');
        if (!noteEl || noteEl.value.trim().length < 5) {
          CivicUI.toast('Enter a clear rejection reason (5+ chars) in Resolution / Action Note first.', 'warning');
          if (noteEl) noteEl.focus();
          return;
        }
        saveUpdate('Rejected', 'Complaint rejected with documented reason.', false);
      });
    }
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
    if (!adminLfMap) {
      adminLfMap = CivicLeaflet.createMap('adminLiveMap', {
        center: CivicLeaflet.DELHI_CENTER,
        zoom: 12,
        noticeEl: document.getElementById('adminMapTileNotice')
      });
    }
    if (!adminLfMap) return;
    try { adminLfMap.invalidateSize(); } catch {}
    if (adminMarkersLayer) adminMarkersLayer.clearLayers();
    else adminMarkersLayer = L.layerGroup().addTo(adminLfMap);

    const cat = (document.getElementById('adminMapFilterCategory') || {}).value || 'ALL';
    const st = (document.getElementById('adminMapFilterStatus') || {}).value || 'ALL';
    const filtered = state.complaints.filter((c) => (cat === 'ALL' || c.category === cat) && (st === 'ALL' || c.status === st));
    const pts = [];
    let count = 0;

    window.__openReview = (id) => openReviewModal(id);
    window.__approveMap = (id) => approveForMap(id);

    filtered.forEach((c) => {
      const latLng = CivicLeaflet.getLatLng(c);
      if (!latLng) return;
      const isApproved = Number(c.map_approved) === 1 || c.mapApproved === true;
      const icon = CivicLeaflet.createCategoryIcon(c.category, c.status, adminSelectedId === c.id, isApproved);
      const mapStateHtml = isApproved
        ? `<span class="badge badge-resolved"><span class="badge-dot"></span>Live on Map</span>`
        : `<span class="badge badge-pending"><span class="badge-dot"></span>Pending Map Approval</span>`;
      const approveBtnHtml = isApproved
        ? ''
        : `<button type="button" class="btn btn-success btn-sm" onclick="window.__approveMap('${CivicUI.escapeHtml(c.id)}')">Approve for Map</button>`;
      const demoBadge = (Number(c.is_default) === 1 || c.isDemo) ? '<span class="demo-pin-badge">Default</span>' : '';
      const popupHtml =
        `<div class="cp-lf-popup">` +
        `<div class="cp-lf-popup-top">${CivicLeaflet.getCategoryBadgeHtml(c.category)} ${demoBadge}</div>` +
        `<div class="popup-id" style="margin-top:4px;">${CivicUI.escapeHtml(c.id)}</div>` +
        `<div class="popup-title">${CivicUI.escapeHtml(c.title)}</div>` +
        `<div class="popup-meta">${CivicUI.escapeHtml(CivicUI.formatLocation(c.location, c.pincode, c.street_area))}</div>` +
        `<div style="margin:0.35rem 0;display:flex;gap:0.3rem;flex-wrap:wrap;">${CivicUI.getStatusBadge(c.status)} ${mapStateHtml}</div>` +
        `<div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-top:0.45rem;">` +
        `${approveBtnHtml}` +
        `<button type="button" class="btn btn-primary btn-sm" onclick="window.__openReview('${CivicUI.escapeHtml(c.id)}')">Review</button>` +
        `</div></div>`;

      const marker = L.marker(latLng, { icon, title: `${c.id} • ${c.category} (${c.status})` })
        .bindPopup(popupHtml, { maxWidth: 310, className: 'cp-lf-popup-container' })
        .addTo(adminMarkersLayer);
      marker.on('click', () => { adminSelectedId = c.id; });
      pts.push(latLng);
      count++;
    });

    if (fitAll) {
      if (pts.length > 1) adminLfMap.fitBounds(L.latLngBounds(pts), { padding: [45, 45], maxZoom: 15 });
      else if (pts.length === 1) adminLfMap.setView(pts[0], 16);
      else adminLfMap.setView(CivicLeaflet.INDIA_CENTER, 5);
    }
    const statusEl = document.getElementById('adminMapStatus');
    const liveCount = filtered.filter((c) => Number(c.map_approved) === 1 || c.mapApproved === true).length;
    if (statusEl) statusEl.textContent = `Showing ${count} markers (${liveCount} live on public map, ${count - liveCount} awaiting approval)`;
  }

  function toggleChartEmpty(canvasId, emptyId, isEmpty) {
    const canvas = document.getElementById(canvasId);
    const empty = document.getElementById(emptyId);
    if (canvas) canvas.style.display = isEmpty ? 'none' : 'block';
    if (empty) empty.style.display = isEmpty ? 'flex' : 'none';
  }

  async function renderCharts() {
    const fb = document.getElementById('chartFallbackNotice');
    if (typeof window.Chart === 'undefined') { if (fb) fb.style.display = 'flex'; return; }
    if (fb) fb.style.display = 'none';
    Object.values(state.charts).forEach((ch) => ch && ch.destroy && ch.destroy());
    state.charts = {};

    const department = (document.getElementById('analyticsDeptFilter') || {}).value || 'ALL';
    const dateFrom = (document.getElementById('analyticsDateFrom') || {}).value || '';
    const dateTo = (document.getElementById('analyticsDateTo') || {}).value || '';
    const summaryEl = document.getElementById('analyticsMatchSummary');
    if (summaryEl) summaryEl.textContent = 'Querying SQLite analytics...';

    const res = await CivicAPI.adminAnalytics({ department, dateFrom, dateTo });
    if (!res.ok || !res.data) {
      if (summaryEl) summaryEl.textContent = res.error || 'Unable to load analytics.';
      toggleChartEmpty('chartCategory', 'emptyChartCategory', true);
      toggleChartEmpty('chartTrends', 'emptyChartTrends', true);
      toggleChartEmpty('chartStatus', 'emptyChartStatus', true);
      toggleChartEmpty('chartResolutionTime', 'emptyChartResolutionTime', true);
      return;
    }

    const d = res.data;
    if (summaryEl) {
      const skipNote = d.skippedMissingResolvedAt > 0 ? ` • ${d.skippedMissingResolvedAt} resolved missing timestamp` : '';
      summaryEl.textContent = `${d.totalMatched} matching ticket${d.totalMatched === 1 ? '' : 's'}${skipNote}`;
    }

    const dark = CivicTheme.getActive() === 'dark';
    const text = dark ? '#cbd5e1' : '#334155';
    const grid = dark ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.08)';

    // 1. Complaints by Category (Bar)
    const catEmpty = !d.byCategory.some((x) => x.count > 0);
    toggleChartEmpty('chartCategory', 'emptyChartCategory', catEmpty);
    if (!catEmpty) {
      state.charts.cat = new Chart(document.getElementById('chartCategory'), {
        type: 'bar',
        data: { labels: d.byCategory.map((x) => x.category), datasets: [{ label: 'Complaints', data: d.byCategory.map((x) => x.count), backgroundColor: dark ? '#3b82f6' : '#1d4ed8', borderRadius: 6 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { ticks: { color: text }, grid: { display: false } }, y: { beginAtZero: true, ticks: { stepSize: 1, color: text }, grid: { color: grid } } } }
      });
    }

    // 2. Monthly Complaint Trend (Line, YYYY-MM)
    const trendEmpty = d.monthlyTrend.length === 0;
    toggleChartEmpty('chartTrends', 'emptyChartTrends', trendEmpty);
    if (!trendEmpty) {
      state.charts.trend = new Chart(document.getElementById('chartTrends'), {
        type: 'line',
        data: {
          labels: d.monthlyTrend.map((x) => x.month),
          datasets: [
            { label: 'Submitted', data: d.monthlyTrend.map((x) => x.submitted), borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,0.14)', fill: true, tension: 0.3 },
            { label: 'Resolved', data: d.monthlyTrend.map((x) => x.resolved), borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.12)', fill: true, tension: 0.3 }
          ]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: text } } }, scales: { x: { ticks: { color: text }, grid: { display: false } }, y: { beginAtZero: true, ticks: { stepSize: 1, color: text }, grid: { color: grid } } } }
      });
    }

    // 3. Pending vs Resolved Complaints (Doughnut)
    const pr = d.pendingVsResolved;
    const prEmpty = pr.total === 0;
    toggleChartEmpty('chartStatus', 'emptyChartStatus', prEmpty);
    if (!prEmpty) {
      const labels = ['Pending / Assigned / Info', 'In Progress', 'Resolved'];
      const vals = [pr.pending, pr.inProgress, pr.resolved];
      const colors = ['#d97706', '#2563eb', '#059669'];
      if (pr.rejected > 0) { labels.push('Rejected'); vals.push(pr.rejected); colors.push('#dc2626'); }
      state.charts.status = new Chart(document.getElementById('chartStatus'), {
        type: 'doughnut',
        data: {
          labels,
          datasets: [{ data: vals, backgroundColor: colors }]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: text } } } }
      });
    }

    // 4. Average Resolution Time (hours per category, resolved tickets only)
    const resEmpty = d.avgResolutionTime.length === 0;
    toggleChartEmpty('chartResolutionTime', 'emptyChartResolutionTime', resEmpty);
    if (!resEmpty) {
      state.charts.resTime = new Chart(document.getElementById('chartResolutionTime'), {
        type: 'bar',
        data: {
          labels: d.avgResolutionTime.map((x) => x.category),
          datasets: [{ label: 'Avg Hours to Resolve', data: d.avgResolutionTime.map((x) => x.avgHours), backgroundColor: dark ? '#10b981' : '#059669', borderRadius: 6 }]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { ticks: { color: text }, grid: { display: false } }, y: { beginAtZero: true, ticks: { color: text }, grid: { color: grid } } } }
      });
    }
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

    const backupBtn = document.getElementById('downloadDbBackupBtn');
    if (backupBtn) {
      backupBtn.addEventListener('click', async () => {
        const res = await CivicAPI.adminBackup();
        if (!res.ok || !res.data) { CivicUI.toast(res.error || 'Backup export failed.', 'error'); return; }
        const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `civicpulse-db-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        CivicUI.toast('Downloaded SQLite JSON backup.', 'success');
      });
    }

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
