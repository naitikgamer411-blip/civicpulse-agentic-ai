/* ==========================================================================
   CivicPulse — Shared Core JavaScript
   - Theme Manager (Light / Dark / System, localStorage)
   - Canonical Metadata loader (GET /api/meta)
   - Optional Google Maps dynamic loader (fallback to Leaflet on error)
   - Server-Side Auth token helpers (Citizen & Admin Bearer tokens)
   - Live Relative /api/... Client (no-store, zero hardcoded localhost URLs)
   - Shared UI helpers (escapeHtml, badges, toasts, modals, receipt download)
   ========================================================================== */

(function () {
  'use strict';

  const STORAGE_KEYS = {
    THEME: 'civicpulse_theme',
    CITIZEN_TOKEN: 'civicpulse_citizen_token',
    CITIZEN_USER: 'civicpulse_citizen_user',
    ADMIN_TOKEN: 'civicpulse_admin_token',
    ADMIN_EMAIL: 'civicpulse_admin_email',
    SETTINGS: 'civicpulse_admin_settings_v1'
  };

  const DEFAULT_COORDS = [77.2167, 28.6229]; // Central New Delhi fallback
  const API_BASE = window.location.protocol === 'file:' ? '' : '/api';

  const FALLBACK_META = {
    platformName: 'CivicPulse',
    ticketFormat: 'SCG-YYYY-NNNN',
    defaultCoords: { lng: DEFAULT_COORDS[0], lat: DEFAULT_COORDS[1] },
    categories: [
      { value: 'Garbage', label: 'Garbage', department: 'Sanitation & Waste', basePriority: 'Medium', description: 'Overflowing bins, uncollected waste, littering' },
      { value: 'Road and Potholes', label: 'Road and Potholes', department: 'Roads & Infrastructure', basePriority: 'Medium', description: 'Potholes, asphalt cracks, damaged footpaths' },
      { value: 'Water Supply', label: 'Water Supply', department: 'Water Works', basePriority: 'High', description: 'Low pressure, pipeline seepage, outages' },
      { value: 'Drainage', label: 'Drainage', department: 'Stormwater & Drainage', basePriority: 'High', description: 'Blocked grates, silt buildup, sewage backup' },
      { value: 'Streetlights', label: 'Streetlights', department: 'Street Lighting & Power', basePriority: 'Medium', description: 'Outages, flickering poles, exposed wiring' },
      { value: 'Waterlogging', label: 'Waterlogging', department: 'Stormwater & Drainage', basePriority: 'High', description: 'Standing water on roads or metro ramps' },
      { value: 'Other', label: 'Other', department: 'Municipal Operations', basePriority: 'Low', description: 'Signage upkeep and general civic issues' }
    ],
    departments: ['Municipal Operations', 'Roads & Infrastructure', 'Sanitation & Waste', 'Stormwater & Drainage', 'Street Lighting & Power', 'Water Works'],
    statuses: ['Pending', 'Assigned', 'Info Requested', 'In Progress', 'Resolved'],
    priorities: ['Low', 'Medium', 'High', 'Critical'],
    slaRules: { Critical: { hours: 12 }, High: { hours: 24 }, Medium: { hours: 48 }, Low: { hours: 72 } }
  };

  /* ------------------------------------------------------------------------
     1. Auth Token Helpers
     ------------------------------------------------------------------------ */
  const CivicAuth = {
    getCitizenToken() { return localStorage.getItem(STORAGE_KEYS.CITIZEN_TOKEN) || ''; },
    setCitizenSession(token, user) {
      if (token) localStorage.setItem(STORAGE_KEYS.CITIZEN_TOKEN, token);
      if (user) localStorage.setItem(STORAGE_KEYS.CITIZEN_USER, JSON.stringify(user));
      this.syncNav();
    },
    clearCitizenSession() {
      localStorage.removeItem(STORAGE_KEYS.CITIZEN_TOKEN);
      localStorage.removeItem(STORAGE_KEYS.CITIZEN_USER);
      this.syncNav();
    },
    getCitizenUser() {
      try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.CITIZEN_USER) || 'null'); } catch { return null; }
    },
    getAdminToken() { return sessionStorage.getItem(STORAGE_KEYS.ADMIN_TOKEN) || ''; },
    setAdminSession(token, email) {
      if (token) sessionStorage.setItem(STORAGE_KEYS.ADMIN_TOKEN, token);
      if (email) sessionStorage.setItem(STORAGE_KEYS.ADMIN_EMAIL, email);
    },
    clearAdminSession() {
      sessionStorage.removeItem(STORAGE_KEYS.ADMIN_TOKEN);
      sessionStorage.removeItem(STORAGE_KEYS.ADMIN_EMAIL);
    },
    getAdminEmail() { return sessionStorage.getItem(STORAGE_KEYS.ADMIN_EMAIL) || ''; },
    syncNav() {
      const btn = document.getElementById('navAccountBtn');
      if (!btn) return;
      const user = this.getCitizenUser();
      if (user && this.getCitizenToken()) {
        const first = (user.fullName || user.email || 'Profile').split(' ')[0];
        btn.textContent = `Hi, ${first}`;
      } else {
        btn.textContent = 'Sign Up / Login';
      }
    }
  };

  /* ------------------------------------------------------------------------
     2. Theme Manager (Light / Dark / System)
     ------------------------------------------------------------------------ */
  const THEME_ICONS = {
    light: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
    dark: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>'
  };

  const CivicTheme = {
    getPreference() {
      const saved = localStorage.getItem(STORAGE_KEYS.THEME);
      return ['light', 'dark', 'system'].includes(saved) ? saved : 'system';
    },
    resolve(pref) {
      if (pref === 'light' || pref === 'dark') return pref;
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    },
    getActive() { return document.documentElement.getAttribute('data-theme') || this.resolve(this.getPreference()); },
    apply(pref, persist = true) {
      const mode = ['light', 'dark', 'system'].includes(pref) ? pref : 'system';
      if (persist) localStorage.setItem(STORAGE_KEYS.THEME, mode);
      const resolved = this.resolve(mode);
      document.documentElement.setAttribute('data-theme', resolved);
      document.querySelectorAll('[data-theme-icon]').forEach((el) => { el.innerHTML = resolved === 'dark' ? THEME_ICONS.dark : THEME_ICONS.light; });
      document.querySelectorAll('[data-theme-choice]').forEach((btn) => { btn.classList.toggle('active', btn.getAttribute('data-theme-choice') === mode); });
      window.dispatchEvent(new CustomEvent('civic:themechange', { detail: { mode, resolved } }));
    },
    init() {
      this.apply(this.getPreference(), false);
      if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onChange = () => { if (this.getPreference() === 'system') this.apply('system', false); };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
      }
      document.querySelectorAll('.theme-menu').forEach((menu) => {
        const trigger = menu.querySelector('[data-theme-toggle]');
        if (!trigger) return;
        trigger.addEventListener('click', (e) => {
          e.stopPropagation();
          const open = menu.classList.toggle('open');
          trigger.setAttribute('aria-expanded', String(open));
        });
      });
      document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const choice = btn.getAttribute('data-theme-choice');
          this.apply(choice, true);
          document.querySelectorAll('.theme-menu.open').forEach((m) => m.classList.remove('open'));
          CivicUI.toast(`Theme set to ${choice.charAt(0).toUpperCase() + choice.slice(1)} mode.`, 'info');
        });
      });
      document.addEventListener('click', () => {
        document.querySelectorAll('.theme-menu.open').forEach((m) => m.classList.remove('open'));
      });
    }
  };

  /* ------------------------------------------------------------------------
     3. Relative /api/... Client (strictly no-store, Bearer support)
     ------------------------------------------------------------------------ */
  const CivicAPI = {
    async request(path, options = {}, token = '') {
      if (!API_BASE) return { ok: false, status: 0, error: 'Backend API requires running over HTTP/HTTPS.' };
      const method = (options.method || 'GET').toUpperCase();
      let url = `${API_BASE}${path}`;
      if (method === 'GET') url += (url.includes('?') ? '&' : '?') + `_ts=${Date.now()}`;

      const headers = { ...(options.headers || {}) };
      if (!(options.body instanceof FormData) && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      if (token) headers.Authorization = `Bearer ${token}`;

      const controller = new AbortController();
      const timeoutMs = options.timeoutMs || 28000;
      const tid = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { ...options, method, headers, cache: 'no-store', signal: controller.signal });
        clearTimeout(tid);
        const ct = res.headers.get('content-type') || '';
        const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
        if (!res.ok) {
          return { ok: false, status: res.status, error: (data && data.detail) || `HTTP ${res.status}`, data };
        }
        return { ok: true, status: res.status, data };
      } catch (err) {
        clearTimeout(tid);
        return { ok: false, status: 0, error: err && err.name === 'AbortError' ? 'Request timed out. Please retry.' : 'Network error reaching backend API.' };
      }
    },

    getMeta() { return this.request('/meta'); },
    getConfig() { return this.request('/config'); },
    getStats() { return this.request('/stats'); },
    listComplaints() { return this.request('/complaints'); },
    trackComplaint(id) { return this.request(`/track/${encodeURIComponent(id)}`); },
    findDuplicates(cat, loc) { return this.request(`/complaints/duplicates?${new URLSearchParams({ category: cat, location: loc }).toString()}`); },
    geocodeSearch(q) { return this.request(`/geocode/search?${new URLSearchParams({ q }).toString()}`); },
    geocodeReverse(lat, lng) { return this.request(`/geocode/reverse?${new URLSearchParams({ lat: String(lat), lng: String(lng) }).toString()}`); },
    createComplaint(payload) { return this.request('/complaints', { method: 'POST', body: JSON.stringify(payload) }, CivicAuth.getCitizenToken()); },
    uploadPhoto(file) {
      const fd = new FormData();
      fd.append('file', file);
      return this.request('/uploads', { method: 'POST', body: fd });
    },
    upvote(id) { return this.request(`/complaints/${encodeURIComponent(id)}/upvote`, { method: 'POST' }); },
    rate(id, score, feedback) { return this.request(`/complaints/${encodeURIComponent(id)}/rating`, { method: 'POST', body: JSON.stringify({ score, feedback }) }); },
    chat(message, history = []) { return this.request('/assistant/chat', { method: 'POST', body: JSON.stringify({ message, history }) }); },

    // Citizen Auth
    citizenSignup(payload) { return this.request('/auth/signup', { method: 'POST', body: JSON.stringify(payload) }); },
    citizenLogin(email, password) { return this.request('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }); },
    citizenLogout() { return this.request('/auth/logout', { method: 'POST' }, CivicAuth.getCitizenToken()); },
    citizenMe() { return this.request('/auth/me', {}, CivicAuth.getCitizenToken()); },
    citizenExport() { return this.request('/auth/export', {}, CivicAuth.getCitizenToken()); },
    citizenDelete(confirm) { return this.request('/auth/account', { method: 'DELETE', body: JSON.stringify({ confirm }) }, CivicAuth.getCitizenToken()); },

    // Admin Auth & Protected Mutations
    adminLogin(email, password) { return this.request('/admin/login', { method: 'POST', body: JSON.stringify({ email, password }) }); },
    adminLogout() { return this.request('/admin/logout', { method: 'POST' }, CivicAuth.getAdminToken()); },
    adminMe() { return this.request('/admin/me', {}, CivicAuth.getAdminToken()); },
    adminListComplaints() { return this.request('/admin/complaints', {}, CivicAuth.getAdminToken()); },
    adminAuditLogs() { return this.request('/admin/audit-logs', {}, CivicAuth.getAdminToken()); },
    adminAnalytics(params = {}) {
      const qs = new URLSearchParams();
      if (params.department && params.department !== 'ALL') qs.set('department', params.department);
      if (params.dateFrom) qs.set('date_from', params.dateFrom);
      if (params.dateTo) qs.set('date_to', params.dateTo);
      const q = qs.toString();
      return this.request(`/admin/analytics${q ? '?' + q : ''}`, {}, CivicAuth.getAdminToken());
    },
    adminBackup() { return this.request('/admin/backup', {}, CivicAuth.getAdminToken()); },
    adminNotifications() { return this.request('/admin/notifications', {}, CivicAuth.getAdminToken()); },
    adminUpdateComplaint(id, payload) { return this.request(`/complaints/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }, CivicAuth.getAdminToken()); },
    adminReset(confirm) { return this.request('/admin/reset', { method: 'POST', body: JSON.stringify({ confirm }) }, CivicAuth.getAdminToken()); },

    async fetchProtectedBlobUrl(path, token) {
      if (!API_BASE || !path) return null;
      try {
        const res = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
        if (!res.ok) return null;
        const blob = await res.blob();
        return URL.createObjectURL(blob);
      } catch {
        return null;
      }
    }
  };

  /* ------------------------------------------------------------------------
     4. Canonical Meta Store & Optional Google Maps Dynamic Loader
     ------------------------------------------------------------------------ */
  let cachedMeta = FALLBACK_META;
  const CivicMeta = {
    get() { return cachedMeta; },
    async load() {
      const res = await CivicAPI.getMeta();
      if (res.ok && res.data && Array.isArray(res.data.categories)) {
        cachedMeta = res.data;
      }
      return cachedMeta;
    },
    deptFor(category) {
      const found = cachedMeta.categories.find((c) => c.value === category);
      return found ? found.department : 'Municipal Operations';
    },
    basePriorityFor(category) {
      const found = cachedMeta.categories.find((c) => c.value === category);
      return found ? found.basePriority : 'Medium';
    }
  };

  // Optional Google Maps loader (Leaflet remains crisp working default)
  let gmapsPromise = null;
  const CivicMaps = {
    async shouldUseGoogle() {
      const cfg = await CivicAPI.getConfig();
      const key = cfg.ok && cfg.data ? (cfg.data.googleMapsApiKey || '').trim() : '';
      return key || '';
    },
    loadGoogleScript(apiKey) {
      if (gmapsPromise) return gmapsPromise;
      gmapsPromise = new Promise((resolve) => {
        if (window.google && window.google.maps) { resolve(true); return; }
        let settled = false;
        window.gm_authFailure = () => { if (!settled) { settled = true; resolve(false); } };
        const s = document.createElement('script');
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}`;
        s.async = true;
        s.onload = () => { if (!settled) { settled = true; resolve(Boolean(window.google && window.google.maps)); } };
        s.onerror = () => { if (!settled) { settled = true; resolve(false); } };
        document.head.appendChild(s);
        setTimeout(() => { if (!settled) { settled = true; resolve(false); } }, 6000);
      });
      return gmapsPromise;
    }
  };

  /* ------------------------------------------------------------------------
     5. Settings & Shared UI Helpers
     ------------------------------------------------------------------------ */
  const CivicSettings = {
    get() {
      try { return { compactTable: false, showAiHints: true, rowsPerPage: 8, ...JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || '{}') }; }
      catch { return { compactTable: false, showAiHints: true, rowsPerPage: 8 }; }
    },
    save(next) { localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(next)); }
  };

  const CivicUI = {
    DEFAULT_COORDS,
    escapeHtml(value) {
      return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    },
    formatDate(iso, withTime = false) {
      if (!iso) return 'Pending';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '—';
      const opts = { day: '2-digit', month: 'short', year: 'numeric' };
      if (withTime) { opts.hour = '2-digit'; opts.minute = '2-digit'; }
      return d.toLocaleDateString('en-IN', opts);
    },
    getStatusBadge(status) {
      const map = { Pending: 'badge-pending', Assigned: 'badge-assigned', 'In Progress': 'badge-progress', Resolved: 'badge-resolved', 'Info Requested': 'badge-info-req' };
      return `<span class="badge ${map[status] || 'badge-pending'}"><span class="badge-dot"></span>${this.escapeHtml(status)}</span>`;
    },
    attachTileFallback(tileLayer, noticeEl, message = 'Map tiles temporarily unavailable — coordinates are still synced.') {
      if (!tileLayer || !noticeEl) return;
      let errCount = 0;
      let loadedAny = false;
      const show = () => { noticeEl.textContent = message; noticeEl.style.display = 'block'; };
      const hide = () => { noticeEl.style.display = 'none'; };
      const timer = setTimeout(() => { if (!loadedAny) show(); }, 6000);
      tileLayer.on('tileload', () => { loadedAny = true; errCount = 0; clearTimeout(timer); hide(); });
      tileLayer.on('tileerror', () => { errCount++; if (errCount >= 2 && !loadedAny) show(); });
    },
    getPriorityBadge(priority) {
      const map = { Critical: 'badge-prio-critical', High: 'badge-prio-high', Medium: 'badge-prio-medium', Low: 'badge-prio-low' };
      return `<span class="badge ${map[priority] || 'badge-prio-low'}">${this.escapeHtml(priority)}</span>`;
    },
    getSlaBadge(sla) {
      const info = (sla && typeof sla === 'object') ? sla : { key: 'on-track', label: 'On Track', detail: '' };
      const map = { breached: 'badge-sla-breached', 'at-risk': 'badge-sla-at-risk', 'on-track': 'badge-sla-on-track', met: 'badge-sla-met' };
      const title = info.detail ? ` title="${this.escapeHtml(info.detail)}"` : '';
      return `<span class="badge ${map[info.key] || 'badge-sla-on-track'}"${title}>${this.escapeHtml(info.label)}</span>`;
    },
    detectLocalEmergency(text) {
      const kws = ['fire', 'gas leak', 'live wire', 'electrocution', 'building collapse', 'severe accident', 'heart attack', 'assault', 'blast', 'aag', 'bijli ka taar', 'taar gir'];
      const low = String(text || '').toLowerCase();
      return kws.some((k) => low.includes(k));
    },
    detectLocalGovtId(text) {
      const s = String(text || '').replace(/SCG-\d{4}-\d+/gi, '');
      return /\b[A-Z]{5}[0-9]{4}[A-Z]\b/.test(s) || /(?<!\d)(?:\d{4}[\s\-]\d{4}[\s\-]\d{4}|\d{12})(?!\d)/.test(s);
    },
    downloadReceiptTxt(c) {
      const lines = [
        'CivicPulse — Smart Civic Grievance Receipt',
        '==========================================',
        `Ticket ID     : ${c.id}`,
        `Category      : ${c.category}`,
        `Department    : ${c.department}`,
        `Priority / SLA: ${c.priority} (${c.slaHours || 48}h SLA)`,
        `Status        : ${c.status}`,
        `Location      : ${c.location}`,
        `Landmark      : ${c.landmark || 'N/A'}`,
        `Coordinates   : ${Array.isArray(c.coords) ? `${c.coords[1]}, ${c.coords[0]}` : 'N/A'}`,
        `Submitted At  : ${this.formatDate(c.submittedAt, true)}`,
        '',
        'Track status  : /track.html?id=' + encodeURIComponent(c.id),
        'Emergency     : CivicPulse is not an emergency service. Call 112.'
      ];
      const blob = new Blob([lines.join('\r\n')], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${c.id}-receipt.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    toast(message, type = 'info') {
      let container = document.getElementById('toastContainer');
      if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        container.className = 'toast-container';
        container.setAttribute('role', 'status');
        container.setAttribute('aria-live', 'polite');
        document.body.appendChild(container);
      }
      const el = document.createElement('div');
      el.className = `toast ${type}`;
      el.innerHTML = `<span>${this.escapeHtml(message)}</span>`;
      container.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transform = 'translateX(14px)';
        el.style.transition = 'opacity 200ms ease, transform 200ms ease';
        setTimeout(() => el.remove(), 220);
      }, 3600);
    },
    openModal(modalId) {
      const b = document.getElementById(modalId);
      if (!b) return;
      b.classList.add('open');
      b.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
    },
    closeModal(modalId) {
      const b = document.getElementById(modalId);
      if (!b) return;
      b.classList.remove('open');
      b.setAttribute('aria-hidden', 'true');
      if (!document.querySelector('.modal-backdrop.open')) document.body.style.overflow = '';
    },
    initModals() {
      document.querySelectorAll('[data-close-modal]').forEach((btn) => {
        btn.addEventListener('click', () => this.closeModal(btn.getAttribute('data-close-modal')));
      });
      document.querySelectorAll('.modal-backdrop').forEach((b) => {
        b.addEventListener('click', (e) => { if (e.target === b) this.closeModal(b.id); });
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          document.querySelectorAll('.modal-backdrop.open').forEach((m) => this.closeModal(m.id));
          const drawer = document.getElementById('mobileDrawer');
          if (drawer) drawer.classList.remove('open');
        }
      });
    },
    initMobileNav() {
      const btn = document.getElementById('mobileMenuBtn');
      const drawer = document.getElementById('mobileDrawer');
      if (!btn || !drawer) return;
      btn.addEventListener('click', () => {
        const open = drawer.classList.toggle('open');
        btn.setAttribute('aria-expanded', String(open));
      });
    },
    initFooterYear() {
      document.querySelectorAll('[data-current-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
    }
  };

  window.CivicAuth = CivicAuth;
  window.CivicTheme = CivicTheme;
  window.CivicAPI = CivicAPI;
  window.CivicMeta = CivicMeta;
  window.CivicMaps = CivicMaps;
  window.CivicSettings = CivicSettings;
  window.CivicUI = CivicUI;

  document.addEventListener('DOMContentLoaded', () => {
    CivicTheme.init();
    CivicAuth.syncNav();
    CivicUI.initMobileNav();
    CivicUI.initModals();
    CivicUI.initFooterYear();
  });
})();
