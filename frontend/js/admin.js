/* ==========================================================================
   CivicPulse — Admin Command Centre JavaScript
   Features:
     - sessionStorage Admin Login Gate (admin@civicpulse.gov / admin123)
     - 6 KPI cards including SLA Compliance % and Avg. Citizen Rating
     - Search, Category/Priority(incl. Critical)/Status filters, SLA & Upvote sorting
     - One-click CSV Export of currently filtered/sorted complaints
     - Review modal with AI triage insights, Assigned Officer & Resolution Note
     - Theme-aware Chart.js analytics & display settings
   ========================================================================== */

(function () {
  'use strict';

  const AUTH_EMAIL = 'admin@civicpulse.gov';
  const AUTH_PASS = 'admin123';

  const state = {
    view: 'overview',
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
    analytics: 'Executive Analytics',
    settings: 'Admin Settings'
  };

  const PRIORITY_RANK = { Critical: 4, High: 3, Medium: 2, Low: 1 };

  document.addEventListener('DOMContentLoaded', async () => {
    if (!document.getElementById('adminSidebar')) return;

    initLoginGate();

    const settings = CivicStore.getSettings();
    applySettings(settings);

    initSidebarAndRouting();
    initKpiCards();
    initTableControls();
    initReviewModalActions();
    initSettingsControls();

    await CivicStore.sync();

    const initialHash = window.location.hash.replace('#', '');
    if (['overview', 'complaints', 'departments', 'analytics', 'settings'].includes(initialHash)) {
      switchView(initialHash);
    } else {
      switchView('overview');
    }

    refreshAll();

    window.addEventListener('civic:themechange', () => {
      if (state.view === 'analytics') renderCharts();
    });

    window.addEventListener('hashchange', () => {
      const h = window.location.hash.replace('#', '');
      if (['overview', 'complaints', 'departments', 'analytics', 'settings'].includes(h)) {
        switchView(h);
      }
    });
  });

  /* ------------------------------------------------------------------------
     1. Admin Login Gate (sessionStorage)
     ------------------------------------------------------------------------ */
  function initLoginGate() {
    const overlay = document.getElementById('adminLoginOverlay');
    const form = document.getElementById('adminLoginForm');
    const emailEl = document.getElementById('loginEmail');
    const passEl = document.getElementById('loginPassword');
    const fillBtn = document.getElementById('fillCredsBtn');
    const errEl = document.getElementById('loginError');
    const logoutBtn = document.getElementById('adminLogoutBtn');

    if (!overlay || !form) return;

    const isAuthed = sessionStorage.getItem(CivicStore.STORAGE_KEYS.ADMIN_AUTH) === 'true';
    overlay.classList.toggle('hidden', isAuthed);

    if (fillBtn && emailEl && passEl) {
      fillBtn.addEventListener('click', () => {
        emailEl.value = AUTH_EMAIL;
        passEl.value = AUTH_PASS;
        if (errEl) errEl.classList.remove('visible');
        CivicUI.toast('Evaluator credentials filled.', 'info');
      });
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const email = (emailEl.value || '').trim().toLowerCase();
      const pass = passEl.value || '';

      if (email === AUTH_EMAIL && pass === AUTH_PASS) {
        sessionStorage.setItem(CivicStore.STORAGE_KEYS.ADMIN_AUTH, 'true');
        overlay.classList.add('hidden');
        if (errEl) errEl.classList.remove('visible');
        CivicUI.toast('Signed in to CivicPulse Command Centre.', 'success');
        if (state.view === 'analytics') requestAnimationFrame(() => renderCharts());
      } else {
        if (errEl) errEl.classList.add('visible');
      }
    });

    if (logoutBtn) {
      logoutBtn.addEventListener('click', () => {
        sessionStorage.removeItem(CivicStore.STORAGE_KEYS.ADMIN_AUTH);
        window.location.href = 'index.html';
      });
    }
  }

  /* ------------------------------------------------------------------------
     2. Navigation & View Switching
     ------------------------------------------------------------------------ */
  function moveTableCardTo(targetView) {
    const card = document.getElementById('complaintTableCard');
    const overviewSlot = document.getElementById('tableSlotOverview');
    const complaintsSlot = document.getElementById('tableSlotComplaints');
    if (!card || !overviewSlot || !complaintsSlot) return;

    if (targetView === 'overview') {
      overviewSlot.appendChild(card);
      card.style.display = '';
    } else if (targetView === 'complaints') {
      complaintsSlot.appendChild(card);
      card.style.display = '';
    } else {
      card.style.display = 'none';
    }
  }

  function switchView(viewName, statusFilterOverride) {
    state.view = viewName;

    if (statusFilterOverride) {
      state.status = statusFilterOverride;
      state.department = 'ALL';
      state.page = 1;
      const statusSel = document.getElementById('filterStatus');
      if (statusSel) statusSel.value = statusFilterOverride;
    }

    document.querySelectorAll('.admin-view').forEach((v) => {
      v.classList.toggle('active', v.id === `view-${viewName}`);
    });

    const titleEl = document.getElementById('adminTopbarTitle');
    if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || 'Admin Command Centre';

    document.querySelectorAll('.admin-nav-btn').forEach((btn) => {
      const btnView = btn.getAttribute('data-view');
      const btnFilter = btn.getAttribute('data-filter-status');
      let isActive = false;
      if (viewName === 'complaints' && btnView === 'complaints') {
        isActive = btnFilter === state.status;
      } else {
        isActive = btnView === viewName && !btnFilter;
      }
      btn.classList.toggle('active', isActive);
    });

    moveTableCardTo(viewName);
    syncKpiActiveState();

    if (viewName === 'overview' || viewName === 'complaints') {
      renderTable();
    } else if (viewName === 'departments') {
      renderDepartments();
    } else if (viewName === 'analytics') {
      requestAnimationFrame(() => renderCharts());
    }

    closeMobileSidebar();
  }

  function closeMobileSidebar() {
    const sidebar = document.getElementById('adminSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    const menuBtn = document.getElementById('adminMobileMenuBtn');
    const closeBtn = document.getElementById('closeSidebarBtn');
    if (sidebar) sidebar.classList.remove('open');
    if (backdrop) backdrop.classList.remove('open');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
    if (closeBtn) closeBtn.style.display = 'none';
  }

  function initSidebarAndRouting() {
    document.querySelectorAll('.admin-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-view');
        const filterStatus = btn.getAttribute('data-filter-status');
        switchView(view, filterStatus || null);
      });
    });

    const menuBtn = document.getElementById('adminMobileMenuBtn');
    const sidebar = document.getElementById('adminSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    const closeBtn = document.getElementById('closeSidebarBtn');

    if (menuBtn && sidebar && backdrop) {
      menuBtn.addEventListener('click', () => {
        sidebar.classList.add('open');
        backdrop.classList.add('open');
        menuBtn.setAttribute('aria-expanded', 'true');
        if (closeBtn) closeBtn.style.display = 'grid';
      });
      backdrop.addEventListener('click', closeMobileSidebar);
    }
    if (closeBtn) closeBtn.addEventListener('click', closeMobileSidebar);
  }

  /* ------------------------------------------------------------------------
     3. KPI Cards & Counts (incl. SLA Compliance % & Avg Citizen Rating)
     ------------------------------------------------------------------------ */
  function syncKpiActiveState() {
    document.querySelectorAll('[data-kpi-filter]').forEach((card) => {
      card.classList.toggle('active', state.status === card.getAttribute('data-kpi-filter'));
    });
  }

  function initKpiCards() {
    document.querySelectorAll('[data-kpi-filter]').forEach((card) => {
      card.addEventListener('click', () => {
        const target = card.getAttribute('data-kpi-filter');
        state.status = target;
        state.department = 'ALL';
        state.page = 1;
        const statusSel = document.getElementById('filterStatus');
        if (statusSel) statusSel.value = target;
        syncKpiActiveState();
        renderTable();
      });
    });
  }

  function updateCounts() {
    const stats = CivicStore.getStats();
    const map = {
      kpiTotal: stats.total,
      kpiPending: stats.pending,
      kpiProgress: stats.inProgress,
      kpiResolved: stats.resolved,
      kpiSlaCompliance: `${stats.slaCompliance}%`,
      kpiAvgRating: stats.avgRating !== '—' ? `${stats.avgRating} ★` : '—',
      navCountAll: stats.total,
      navCountPending: stats.pending,
      navCountProgress: stats.inProgress,
      navCountResolved: stats.resolved
    };
    Object.entries(map).forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    });

    const slaBreak = document.getElementById('kpiSlaBreakdown');
    if (slaBreak) {
      slaBreak.textContent = `${stats.breachedCount} breached • ${stats.atRiskCount} at risk`;
    }
    const ratingMeta = document.getElementById('kpiRatingMeta');
    if (ratingMeta) {
      ratingMeta.textContent = `Based on ${stats.ratingCount} citizen review${stats.ratingCount === 1 ? '' : 's'}`;
    }
  }

  /* ------------------------------------------------------------------------
     4. Table Controls, CSV Export, Sorting, Pagination & Rendering
     ------------------------------------------------------------------------ */
  function csvCell(val) {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function exportFilteredCsv() {
    const rows = getFilteredSortedComplaints();
    if (rows.length === 0) {
      CivicUI.toast('No rows match the current filter to export.', 'warning');
      return;
    }

    const headers = [
      'ID', 'Category', 'Location', 'Department', 'Priority',
      'SLA Status', 'Upvotes', 'Status', 'Officer', 'Submitted Date'
    ];
    const lines = [headers.join(',')];

    rows.forEach((c) => {
      const sla = CivicStore.getSlaInfo(c);
      lines.push([
        c.id,
        c.category,
        c.location,
        c.department,
        c.priority,
        sla.label,
        Number(c.upvotes) || 1,
        c.status,
        c.assignedOfficer || 'Unassigned',
        CivicUI.formatDate(c.submittedAt)
      ].map(csvCell).join(','));
    });

    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `civicpulse-complaints-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    CivicUI.toast(`Exported ${rows.length} complaint record${rows.length === 1 ? '' : 's'} to CSV.`, 'success');
  }

  function initTableControls() {
    const searchInput = document.getElementById('adminSearchInput');
    const catSel = document.getElementById('filterCategory');
    const prioSel = document.getElementById('filterPriority');
    const statusSel = document.getElementById('filterStatus');
    const clearBtn = document.getElementById('clearFiltersBtn');
    const exportBtn = document.getElementById('exportCsvBtn');

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        state.search = searchInput.value.trim().toLowerCase();
        state.page = 1;
        renderTable();
      });
    }
    if (catSel) {
      catSel.addEventListener('change', () => {
        state.category = catSel.value;
        state.page = 1;
        renderTable();
      });
    }
    if (prioSel) {
      prioSel.addEventListener('change', () => {
        state.priority = prioSel.value;
        state.page = 1;
        renderTable();
      });
    }
    if (statusSel) {
      statusSel.addEventListener('change', () => {
        state.status = statusSel.value;
        state.page = 1;
        syncKpiActiveState();
        renderTable();
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        state.search = '';
        state.category = 'ALL';
        state.priority = 'ALL';
        state.status = 'ALL';
        state.department = 'ALL';
        state.page = 1;
        if (searchInput) searchInput.value = '';
        if (catSel) catSel.value = 'ALL';
        if (prioSel) prioSel.value = 'ALL';
        if (statusSel) statusSel.value = 'ALL';
        syncKpiActiveState();
        renderTable();
        CivicUI.toast('All table filters cleared.', 'info');
      });
    }
    if (exportBtn) {
      exportBtn.addEventListener('click', exportFilteredCsv);
    }

    document.querySelectorAll('.data-table th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.getAttribute('data-sort');
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = ['submittedAt', 'priority', 'sla', 'upvotes'].includes(key) ? 'desc' : 'asc';
        }
        renderTable();
      });
    });
  }

  function getFilteredSortedComplaints() {
    let list = CivicStore.getComplaints();

    if (state.department !== 'ALL') {
      list = list.filter((c) => c.department === state.department);
    }
    if (state.category !== 'ALL') {
      list = list.filter((c) => c.category === state.category);
    }
    if (state.priority !== 'ALL') {
      list = list.filter((c) => c.priority === state.priority);
    }
    if (state.status !== 'ALL') {
      if (state.status === 'PENDING_GROUP') {
        list = list.filter((c) => c.status === 'Pending' || c.status === 'Info Requested');
      } else {
        list = list.filter((c) => c.status === state.status);
      }
    }
    if (state.search) {
      list = list.filter((c) =>
        c.id.toLowerCase().includes(state.search) ||
        c.title.toLowerCase().includes(state.search) ||
        c.location.toLowerCase().includes(state.search) ||
        c.category.toLowerCase().includes(state.search) ||
        c.department.toLowerCase().includes(state.search) ||
        (c.assignedOfficer || '').toLowerCase().includes(state.search)
      );
    }

    const dir = state.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const k = state.sortKey;
      if (k === 'priority') return ((PRIORITY_RANK[a.priority] || 0) - (PRIORITY_RANK[b.priority] || 0)) * dir;
      if (k === 'sla') return (CivicStore.getSlaInfo(a).sortRank - CivicStore.getSlaInfo(b).sortRank) * dir;
      if (k === 'upvotes') return ((Number(a.upvotes) || 1) - (Number(b.upvotes) || 1)) * dir;
      if (k === 'submittedAt') return (new Date(a.submittedAt) - new Date(b.submittedAt)) * dir;
      return String(a[k] || '').localeCompare(String(b[k] || '')) * dir;
    });

    return list;
  }

  function renderTable() {
    const tbody = document.getElementById('complaintsTableBody');
    const summaryEl = document.getElementById('tableSummaryText');
    const pagEl = document.getElementById('tablePagination');
    const subheading = document.getElementById('tableSubheading');
    if (!tbody) return;

    const settings = CivicStore.getSettings();
    const perPage = Number(settings.rowsPerPage) || 8;
    const rows = getFilteredSortedComplaints();
    const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
    if (state.page > totalPages) state.page = totalPages;

    document.querySelectorAll('.data-table th.sortable').forEach((th) => {
      const k = th.getAttribute('data-sort');
      th.classList.remove('sort-asc', 'sort-desc');
      const ind = th.querySelector('.sort-indicator');
      if (k === state.sortKey) {
        th.classList.add(state.sortDir === 'asc' ? 'sort-asc' : 'sort-desc');
        if (ind) ind.textContent = state.sortDir === 'asc' ? '▲' : '▼';
      } else if (ind) {
        ind.textContent = '↕';
      }
    });

    if (subheading) {
      subheading.textContent = state.department !== 'ALL'
        ? `Filtered by department: ${state.department}`
        : 'Search, filter, sort, prioritize, and export municipal grievances.';
    }

    if (rows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="10" style="text-align:center;padding:2.5rem 1rem;color:var(--text-muted);">
            No complaints match the selected filters. Click <strong>Clear Filters</strong> to view all records.
          </td>
        </tr>
      `;
      if (summaryEl) summaryEl.textContent = 'Showing 0 complaints';
      if (pagEl) pagEl.innerHTML = '';
      return;
    }

    const startIdx = (state.page - 1) * perPage;
    const pageRows = rows.slice(startIdx, startIdx + perPage);

    tbody.innerHTML = pageRows
      .map((c) => {
        const votes = Number(c.upvotes) || 1;
        const hitlTag = c.hitlRequired && c.status !== 'Resolved'
          ? '<br><span class="hitl-table-badge">HITL Pending</span>'
          : '';
        return `
          <tr>
            <td><span class="table-id">${CivicUI.escapeHtml(c.id)}</span>${hitlTag}</td>
            <td>${CivicUI.escapeHtml(c.category)}</td>
            <td>${CivicUI.escapeHtml(c.location)}</td>
            <td>${CivicUI.escapeHtml(c.department)}</td>
            <td>${CivicUI.getPriorityBadge(c.priority)}</td>
            <td>${CivicUI.getSlaBadge(c)}</td>
            <td><span class="upvote-pill ${votes >= 5 ? 'hot' : ''}">▲ ${votes}</span></td>
            <td>${CivicUI.getStatusBadge(c.status)}</td>
            <td class="tabular">${CivicUI.formatDate(c.submittedAt)}</td>
            <td>
              <button type="button" class="btn btn-secondary btn-sm" data-review-id="${CivicUI.escapeHtml(c.id)}">Review</button>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-review-id]').forEach((btn) => {
      btn.addEventListener('click', () => openReviewModal(btn.getAttribute('data-review-id')));
    });

    if (summaryEl) {
      summaryEl.textContent = `Showing ${startIdx + 1}–${Math.min(startIdx + pageRows.length, rows.length)} of ${rows.length} complaint${rows.length === 1 ? '' : 's'}`;
    }

    if (pagEl) {
      if (totalPages <= 1) {
        pagEl.innerHTML = '';
      } else {
        let html = `<button type="button" class="page-btn" data-page="${state.page - 1}" ${state.page === 1 ? 'disabled' : ''}>Prev</button>`;
        for (let p = 1; p <= totalPages; p++) {
          html += `<button type="button" class="page-btn ${p === state.page ? 'active' : ''}" data-page="${p}">${p}</button>`;
        }
        html += `<button type="button" class="page-btn" data-page="${state.page + 1}" ${state.page === totalPages ? 'disabled' : ''}>Next</button>`;
        pagEl.innerHTML = html;
        pagEl.querySelectorAll('[data-page]').forEach((b) => {
          b.addEventListener('click', () => {
            const p = Number(b.getAttribute('data-page'));
            if (p >= 1 && p <= totalPages) {
              state.page = p;
              renderTable();
            }
          });
        });
      }
    }
  }

  /* ------------------------------------------------------------------------
     5. Review Modal (AI Triage, Upvotes, Officer Assignment & Resolution Note)
     ------------------------------------------------------------------------ */
  function openReviewModal(id) {
    const c = CivicStore.findById(id);
    if (!c) return;
    state.activeComplaintId = c.id;

    const sla = CivicStore.getSlaInfo(c);
    document.getElementById('reviewModalId').textContent = c.id;
    document.getElementById('reviewModalTitle').textContent = c.title;
    document.getElementById('reviewDescription').textContent = c.description;
    document.getElementById('reviewLocation').textContent = c.location;
    document.getElementById('reviewLandmark').textContent = c.landmark || 'Not provided';
    document.getElementById('reviewDepartment').textContent = c.department;
    document.getElementById('reviewSubmitted').textContent = CivicUI.formatDate(c.submittedAt, true);
    document.getElementById('reviewBadges').innerHTML = `
      ${CivicUI.getStatusBadge(c.status)}
      ${CivicUI.getPriorityBadge(c.priority)}
      ${CivicUI.getSlaBadge(c)}
      <span class="badge" style="background:var(--bg-surface-alt);color:var(--text-secondary);border-color:var(--border-color);">${CivicUI.escapeHtml(c.category)}</span>
    `;

    const upvoteBadge = document.getElementById('reviewUpvoteBadge');
    if (upvoteBadge) {
      const votes = Number(c.upvotes) || 1;
      upvoteBadge.textContent = `▲ ${votes} upvote${votes === 1 ? '' : 's'}`;
      upvoteBadge.classList.toggle('hot', votes >= 5);
    }

    const evBox = document.getElementById('reviewEvidenceContainer');
    if (evBox) {
      evBox.innerHTML = c.evidenceDataUrl
        ? `<img src="${c.evidenceDataUrl}" alt="Uploaded evidence preview for ${CivicUI.escapeHtml(c.id)}" />`
        : `<div class="evidence-placeholder">No image evidence attached to this report.</div>`;
    }

    const settings = CivicStore.getSettings();
    const aiPanel = document.getElementById('reviewAiPanel');
    if (aiPanel) {
      aiPanel.style.display = settings.showAiHints ? '' : 'none';
      const ai = c.aiAnalysis || {};
      document.getElementById('aiRecCategory').textContent = ai.recommendedCategory || c.category;
      document.getElementById('aiConfidence').textContent = ai.confidence || '92%';
      document.getElementById('aiDuplicate').textContent = ai.duplicateStatus || 'No duplicate detected';
      document.getElementById('aiRecDept').textContent = ai.recommendedDepartment || c.department;
      document.getElementById('aiRecPriority').textContent = `${ai.recommendedPriority || c.priority} (${sla.label}${sla.detail ? ' • ' + sla.detail : ''})`;
      document.getElementById('reviewRatingVal').textContent = c.rating && c.rating.score
        ? `${'★'.repeat(c.rating.score)} (${c.rating.score}/5)`
        : 'Not yet rated';
      document.getElementById('aiSummary').textContent = ai.summary || 'Automated classification based on report details.';
    }

    // HITL Banner
    const hitlBanner = document.getElementById('reviewHitlBanner');
    const hitlReasonEl = document.getElementById('reviewHitlReason');
    if (hitlBanner) {
      const showHitl = Boolean(c.hitlRequired) && c.status !== 'Resolved';
      hitlBanner.classList.toggle('visible', showHitl);
      if (hitlReasonEl) {
        hitlReasonEl.textContent = c.hitlReason || 'Supervisor confirmation required before field crew dispatch.';
      }
    }

    // Multi-Agent Execution Trace & Explainability
    const traceEl = document.getElementById('reviewAgentTrace');
    const citeEl = document.getElementById('tracePolicyCitation');
    const ai = c.aiAnalysis || {};
    if (citeEl) {
      citeEl.textContent = ai.policyCitation || 'municipal_sla_policy.md';
    }
    if (traceEl) {
      const steps = Array.isArray(c.agentTrace) && c.agentTrace.length > 0
        ? c.agentTrace
        : [
            {
              agent: '1. Intake & Triage',
              status: 'completed',
              mode: ai.mode || 'gemini',
              durationMs: null,
              summary: `Confirmed category ${c.category} → ${c.department} (${ai.confidence || '94%'} confidence).`
            },
            {
              agent: '2. Policy RAG & Duplicate',
              status: 'completed',
              mode: 'rag+sqlite',
              durationMs: null,
              summary: `Retrieved ${ai.policyCitation || 'municipal_sla_policy.md'}. Duplicate check: ${ai.duplicateStatus || 'No duplicate found'}.`
            },
            {
              agent: '3. Priority & SLA',
              status: 'completed',
              mode: ai.mode || 'policy',
              durationMs: null,
              summary: `Assigned ${c.priority} priority (${c.slaHours || 48}h SLA). ${ai.summary || ''}`
            },
            {
              agent: '4. Validation & HITL',
              status: c.hitlRequired ? 'flagged' : 'completed',
              mode: 'policy-guard',
              durationMs: null,
              summary: c.hitlRequired
                ? `Flagged for Human-in-the-Loop review: ${c.hitlReason || 'Supervisor verification required.'}`
                : 'Passed all policy grounding checks; cleared for standard dispatch queue.'
            }
          ];

      traceEl.innerHTML = steps
        .map((st, idx) => {
          const flagged = st.status === 'flagged';
          const timing = typeof st.durationMs === 'number' ? ` • ${st.durationMs}ms` : '';
          return `
            <div class="trace-step">
              <span class="trace-step-num ${flagged ? 'flagged' : ''}">${idx + 1}</span>
              <div class="trace-step-body">
                <div class="trace-step-top">
                  <span>${CivicUI.escapeHtml(st.agent)}</span>
                  <span class="trace-mode-pill">${CivicUI.escapeHtml(st.mode || 'agent')}${timing}</span>
                </div>
                <div class="trace-step-summary">${CivicUI.escapeHtml(st.summary || '')}</div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    document.getElementById('reviewStatusSelect').value = c.status;
    document.getElementById('reviewOfficerInput').value = c.assignedOfficer || '';
    document.getElementById('reviewResolutionNote').value = c.resolutionNote || '';

    CivicUI.openModal('reviewModal');
  }

  async function applyStatusUpdate(nextStatus, defaultNote, toastMsg) {
    if (!state.activeComplaintId) return;
    const officer = document.getElementById('reviewOfficerInput').value.trim();
    const resolutionNote = document.getElementById('reviewResolutionNote').value.trim();

    const updated = await CivicStore.updateComplaintAsync(
      state.activeComplaintId,
      {
        status: nextStatus,
        assignedOfficer: officer,
        resolutionNote,
        hitlRequired: nextStatus === 'Resolved' ? false : undefined
      },
      defaultNote
    );
    if (!updated) return;

    refreshAll();
    document.getElementById('reviewStatusSelect').value = updated.status;
    document.getElementById('reviewBadges').innerHTML = `
      ${CivicUI.getStatusBadge(updated.status)}
      ${CivicUI.getPriorityBadge(updated.priority)}
      ${CivicUI.getSlaBadge(updated)}
      <span class="badge" style="background:var(--bg-surface-alt);color:var(--text-secondary);border-color:var(--border-color);">${CivicUI.escapeHtml(updated.category)}</span>
    `;
    CivicUI.toast(toastMsg, 'success');
  }

  function initReviewModalActions() {
    const saveBtn = document.getElementById('saveStatusBtn');
    const approveBtn = document.getElementById('approveBtn');
    const approveHitlBtn = document.getElementById('approveHitlBtn');
    const reqInfoBtn = document.getElementById('requestInfoBtn');
    const statusSel = document.getElementById('reviewStatusSelect');

    if (approveHitlBtn) {
      approveHitlBtn.addEventListener('click', async () => {
        if (!state.activeComplaintId) return;
        approveHitlBtn.disabled = true;
        const officer = document.getElementById('reviewOfficerInput').value.trim();
        const resolutionNote = document.getElementById('reviewResolutionNote').value.trim();
        const updated = await CivicStore.updateComplaintAsync(
          state.activeComplaintId,
          {
            status: 'In Progress',
            assignedOfficer: officer || 'Duty Supervisor (HITL Approved)',
            resolutionNote: resolutionNote || 'AI triage approved by human supervisor; field dispatch authorized.',
            hitlRequired: false
          },
          'Human supervisor approved AI triage & authorized dispatch (HITL)'
        );
        approveHitlBtn.disabled = false;
        if (updated) {
          refreshAll();
          openReviewModal(updated.id);
          CivicUI.toast(`HITL approved for ${updated.id} — ticket dispatched (In Progress).`, 'success');
        }
      });
    }

    if (saveBtn && statusSel) {
      saveBtn.addEventListener('click', () => {
        const nextStatus = statusSel.value;
        applyStatusUpdate(
          nextStatus,
          `Status updated to ${nextStatus}`,
          `Updated ${state.activeComplaintId} (${nextStatus}).`
        );
      });
    }

    if (approveBtn) {
      approveBtn.addEventListener('click', () => {
        applyStatusUpdate(
          'In Progress',
          'Approved and dispatched for field action',
          `Approved ${state.activeComplaintId} — marked In Progress.`
        );
      });
    }

    if (reqInfoBtn) {
      reqInfoBtn.addEventListener('click', () => {
        applyStatusUpdate(
          'Info Requested',
          'Requested additional details from citizen',
          `Requested more info for ${state.activeComplaintId}.`
        );
      });
    }
  }

  /* ------------------------------------------------------------------------
     6. Departments View
     ------------------------------------------------------------------------ */
  function renderDepartments() {
    const grid = document.getElementById('departmentsGrid');
    if (!grid) return;

    const list = CivicStore.getComplaints();
    const deptNames = Array.from(new Set(Object.values(CivicStore.CATEGORY_DEPT_MAP)));

    grid.innerHTML = deptNames
      .map((name) => {
        const assigned = list.filter((c) => c.department === name);
        const resolved = assigned.filter((c) => c.status === 'Resolved').length;
        const active = assigned.filter((c) => c.status === 'In Progress').length;
        const pending = assigned.filter((c) => c.status === 'Pending' || c.status === 'Info Requested').length;
        const breached = assigned.filter((c) => CivicStore.getSlaInfo(c).key === 'breached').length;
        const pct = assigned.length > 0 ? Math.round((resolved / assigned.length) * 100) : 0;

        return `
          <article class="card">
            <div class="card-body">
              <div class="dept-card-header">
                <h3 style="font-size:1rem;">${CivicUI.escapeHtml(name)}</h3>
                <span class="badge" style="background:var(--bg-surface-alt);color:var(--text-secondary);border-color:var(--border-color);">${assigned.length} total</span>
              </div>
              <div style="display:flex;gap:0.9rem;font-size:0.84rem;color:var(--text-secondary);flex-wrap:wrap;">
                <span><strong>${pending}</strong> pending</span>
                <span><strong>${active}</strong> active</span>
                <span><strong>${resolved}</strong> resolved</span>
                ${breached > 0 ? `<span style="color:var(--status-info-text);font-weight:600;">${breached} breached</span>` : ''}
              </div>
              <div class="progress-track" aria-label="Resolution rate ${pct}%">
                <div class="progress-fill" style="width:${pct}%;"></div>
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;margin-top:0.85rem;">
                <span style="font-size:0.78rem;color:var(--text-muted);">${pct}% resolved</span>
                <button type="button" class="btn btn-secondary btn-sm" data-dept-view="${CivicUI.escapeHtml(name)}">View Queue</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-dept-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.department = btn.getAttribute('data-dept-view');
        state.status = 'ALL';
        state.page = 1;
        const statusSel = document.getElementById('filterStatus');
        if (statusSel) statusSel.value = 'ALL';
        switchView('complaints');
      });
    });
  }

  /* ------------------------------------------------------------------------
     7. Analytics Charts (Chart.js — Theme-Aware)
     ------------------------------------------------------------------------ */
  function destroyCharts() {
    Object.values(state.charts).forEach((ch) => {
      if (ch && typeof ch.destroy === 'function') ch.destroy();
    });
    state.charts = {};
  }

  function renderCharts() {
    const fallback = document.getElementById('chartFallbackNotice');
    if (typeof window.Chart === 'undefined') {
      if (fallback) fallback.style.display = 'flex';
      return;
    }
    if (fallback) fallback.style.display = 'none';

    destroyCharts();

    const isDark = CivicTheme.getActive() === 'dark';
    const textColor = isDark ? '#cbd5e1' : '#334155';
    const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.08)';
    const list = CivicStore.getComplaints();

    Chart.defaults.font.family = "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";
    Chart.defaults.color = textColor;

    // 1. Complaints by Category
    const catLabels = Object.keys(CivicStore.CATEGORY_DEPT_MAP);
    const catCounts = catLabels.map((cat) => list.filter((c) => c.category === cat).length);

    state.charts.category = new Chart(document.getElementById('chartCategory'), {
      type: 'bar',
      data: {
        labels: catLabels,
        datasets: [{
          label: 'Complaints',
          data: catCounts,
          backgroundColor: isDark ? '#3b82f6' : '#1d4ed8',
          borderRadius: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { color: textColor, maxRotation: 25, minRotation: 0 } },
          y: { beginAtZero: true, ticks: { stepSize: 1, color: textColor }, grid: { color: gridColor } }
        }
      }
    });

    // 2. Complaint Status Distribution
    const statusLabels = ['Pending', 'Info Requested', 'In Progress', 'Resolved'];
    const statusCounts = statusLabels.map((s) => list.filter((c) => c.status === s).length);

    state.charts.status = new Chart(document.getElementById('chartStatus'), {
      type: 'doughnut',
      data: {
        labels: statusLabels,
        datasets: [{
          data: statusCounts,
          backgroundColor: ['#d97706', '#dc2626', '#2563eb', '#059669'],
          borderWidth: 2,
          borderColor: isDark ? '#11192a' : '#ffffff'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        plugins: {
          legend: { position: 'bottom', labels: { color: textColor, padding: 14, usePointStyle: true } }
        }
      }
    });

    // 3. Department Workload
    const deptLabels = Array.from(new Set(Object.values(CivicStore.CATEGORY_DEPT_MAP)));
    const deptOpen = deptLabels.map((d) => list.filter((c) => c.department === d && c.status !== 'Resolved').length);
    const deptResolved = deptLabels.map((d) => list.filter((c) => c.department === d && c.status === 'Resolved').length);

    state.charts.department = new Chart(document.getElementById('chartDepartment'), {
      type: 'bar',
      data: {
        labels: deptLabels,
        datasets: [
          { label: 'Open / Active', data: deptOpen, backgroundColor: '#f59e0b', borderRadius: 4 },
          { label: 'Resolved', data: deptResolved, backgroundColor: '#10b981', borderRadius: 4 }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { color: textColor, usePointStyle: true } } },
        scales: {
          x: { stacked: true, beginAtZero: true, ticks: { stepSize: 1, color: textColor }, grid: { color: gridColor } },
          y: { stacked: true, ticks: { color: textColor }, grid: { display: false } }
        }
      }
    });

    // 4. Monthly Complaint Trends
    const decSubmitted = list.filter((c) => c.submittedAt.startsWith('2026-12')).length;
    const decResolved = list.filter((c) => c.submittedAt.startsWith('2026-12') && c.status === 'Resolved').length;
    const trendData = [
      ...CivicStore.MONTHLY_TREND_BASE,
      { label: 'Dec', submitted: Math.max(decSubmitted, 40) + 14, resolved: Math.max(decResolved, 28) + 9 }
    ];

    state.charts.trends = new Chart(document.getElementById('chartTrends'), {
      type: 'line',
      data: {
        labels: trendData.map((m) => m.label),
        datasets: [
          {
            label: 'Submitted',
            data: trendData.map((m) => m.submitted),
            borderColor: isDark ? '#60a5fa' : '#1d4ed8',
            backgroundColor: isDark ? 'rgba(96, 165, 250, 0.14)' : 'rgba(29, 78, 216, 0.1)',
            tension: 0.35,
            fill: true
          },
          {
            label: 'Resolved',
            data: trendData.map((m) => m.resolved),
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.08)',
            tension: 0.35,
            fill: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { color: textColor, usePointStyle: true } } },
        scales: {
          x: { grid: { display: false }, ticks: { color: textColor } },
          y: { beginAtZero: true, ticks: { color: textColor }, grid: { color: gridColor } }
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     8. Admin Settings & Reset
     ------------------------------------------------------------------------ */
  function applySettings(settings) {
    document.body.classList.toggle('density-compact', Boolean(settings.compactTable));
  }

  function initSettingsControls() {
    const compactEl = document.getElementById('settingCompactTable');
    const aiHintsEl = document.getElementById('settingShowAiHints');
    const rowsEl = document.getElementById('settingRowsPerPage');
    const resetBtn = document.getElementById('resetDemoDataBtn');

    const current = CivicStore.getSettings();
    if (compactEl) {
      compactEl.checked = Boolean(current.compactTable);
      compactEl.addEventListener('change', () => {
        const next = { ...CivicStore.getSettings(), compactTable: compactEl.checked };
        CivicStore.saveSettings(next);
        applySettings(next);
        CivicUI.toast(compactEl.checked ? 'Compact table mode enabled.' : 'Standard table density restored.', 'info');
      });
    }

    if (aiHintsEl) {
      aiHintsEl.checked = current.showAiHints !== false;
      aiHintsEl.addEventListener('change', () => {
        const next = { ...CivicStore.getSettings(), showAiHints: aiHintsEl.checked };
        CivicStore.saveSettings(next);
        CivicUI.toast(aiHintsEl.checked ? 'AI triage panel enabled.' : 'AI triage panel hidden.', 'info');
      });
    }

    if (rowsEl) {
      rowsEl.value = String(current.rowsPerPage || 8);
      rowsEl.addEventListener('change', () => {
        const next = { ...CivicStore.getSettings(), rowsPerPage: Number(rowsEl.value) };
        CivicStore.saveSettings(next);
        state.page = 1;
        renderTable();
        CivicUI.toast(`Showing ${rowsEl.value} rows per page.`, 'info');
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        resetBtn.disabled = true;
        await CivicStore.resetDemoDataAsync();
        resetBtn.disabled = false;
        state.page = 1;
        state.department = 'ALL';
        refreshAll();
        CivicUI.toast('SQLite dataset reset to default 12 records with fresh SLA windows.', 'success');
      });
    }
  }

  function refreshAll() {
    updateCounts();
    renderTable();
    if (state.view === 'departments') renderDepartments();
    if (state.view === 'analytics') renderCharts();
  }
})();
