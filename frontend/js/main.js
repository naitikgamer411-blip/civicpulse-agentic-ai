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
    MOTION: 'civicpulse_motion',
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
    statuses: ['Pending', 'Assigned', 'Info Requested', 'In Progress', 'Resolved', 'Rejected'],
    priorities: ['Low', 'Medium', 'High', 'Critical'],
    slaRules: { Critical: { hours: 12 }, High: { hours: 24 }, Medium: { hours: 48 }, Low: { hours: 72 } }
  };

  /* ------------------------------------------------------------------------
     1. Shared Avatar & Cover Theme Library + Auth Token Helpers
     ------------------------------------------------------------------------ */
  const COVER_THEMES = {
    ocean: 'linear-gradient(135deg, #0f172a 0%, #1d4ed8 58%, #0ea5e9 100%)',
    midnight: 'linear-gradient(135deg, #090f1f 0%, #1e1b4b 55%, #3730a3 100%)',
    emerald: 'linear-gradient(135deg, #064e3b 0%, #059669 60%, #14b8a6 100%)',
    sunset: 'linear-gradient(135deg, #7c2d12 0%, #ea580c 55%, #f59e0b 100%)',
    indigo: 'linear-gradient(135deg, #1e1b4b 0%, #4f46e5 58%, #818cf8 100%)',
    slate: 'linear-gradient(135deg, #0f172a 0%, #334155 60%, #64748b 100%)',
    teal: 'linear-gradient(135deg, #134e4a 0%, #0d9488 60%, #22d3ee 100%)',
    amber: 'linear-gradient(135deg, #451a03 0%, #b45309 60%, #fbbf24 100%)'
  };

  const AVATAR_GRADIENTS = {
    ocean: 'linear-gradient(135deg, #1d4ed8, #0ea5e9)',
    emerald: 'linear-gradient(135deg, #059669, #14b8a6)',
    sunset: 'linear-gradient(135deg, #ea580c, #f59e0b)',
    indigo: 'linear-gradient(135deg, #4f46e5, #8b5cf6)',
    rose: 'linear-gradient(135deg, #be123c, #fb7185)',
    teal: 'linear-gradient(135deg, #0f766e, #22d3ee)',
    slate: 'linear-gradient(135deg, #334155, #64748b)',
    amber: 'linear-gradient(135deg, #b45309, #f59e0b)'
  };

  const PRESET_AVATARS = [
    { id: 'citizen-1', label: 'Civic Star', svg: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c0-3.5 3.1-5.8 7-5.8s7 2.3 7 5.8"/>' },
    { id: 'citizen-2', label: 'Guardian', svg: '<path d="M12 3l7 3v5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3Z"/><path d="m9 12 2 2 4-4"/>' },
    { id: 'citizen-3', label: 'Green City', svg: '<path d="M12 20V9"/><path d="M12 13c-4 0-6-3-6-6 3.5 0 6 2 6 6Z"/><path d="M12 11c4 0 6-3 6-6-3.5 0-6 2-6 6Z"/>' },
    { id: 'citizen-4', label: 'Builder', svg: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M9 10V6l3-2 3 2v4"/><path d="M10 15h4"/>' },
    { id: 'citizen-5', label: 'Explorer', svg: '<circle cx="12" cy="12" r="8"/><polygon points="10,10 15.5,8.5 14,14 8.5,15.5"/>' },
    { id: 'citizen-6', label: 'Helper', svg: '<path d="M12 20s-7-4.6-7-9.5A4 4 0 0 1 12 8a4 4 0 0 1 7 2.5C19 15.4 12 20 12 20Z"/>' },
    { id: 'citizen-7', label: 'Beacon', svg: '<path d="M12 3v3m0 12v3M4.9 4.9l2.1 2.1m10 10 2.1 2.1M3 12h3m12 0h3"/><circle cx="12" cy="12" r="4"/>' },
    { id: 'citizen-8', label: 'Transit', svg: '<rect x="5" y="4" width="14" height="13" rx="3"/><path d="M5 11h14M8 20l2-3m6 3-2-3"/>' },
    { id: 'citizen-9', label: 'Community', svg: '<circle cx="9" cy="9" r="3"/><circle cx="16.5" cy="10" r="2.3"/><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5"/><path d="M14.5 14.5c2.2 0 4.5 1.3 4.5 4"/>' },
    { id: 'citizen-10', label: 'Skyline', svg: '<path d="M3 20h18M6 20V8l4-2v14M10 20v-9l4-2v11M14 20V5l4 2v13"/>' }
  ];

  const BADGE_ICONS = {
    none: '',
    shield: '<path d="M12 21s7-3.5 7-8.8V5.8L12 3 5 5.8v6.4C5 17.5 12 21 12 21Z"/>',
    leaf: '<path d="M12 20V9M12 13c-4 0-6-3-6-6 3.5 0 6 2 6 6ZM12 11c4 0 6-3 6-6-3.5 0-6 2-6 6Z"/>',
    spark: '<path d="m12 3 2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3Z"/>',
    city: '<path d="M3 20h18M6 20V9l4-2v13M14 20V6l4 2v12"/>',
    heart: '<path d="M12 20s-6.5-4.2-6.5-8.7a3.6 3.6 0 0 1 6.5-2.1 3.6 3.6 0 0 1 6.5 2.1C18.5 15.8 12 20 12 20Z"/>'
  };

  const CivicAvatar = {
    COVER_THEMES,
    AVATAR_GRADIENTS,
    PRESET_AVATARS,
    BADGE_ICONS,
    renderInner(user, sizePx = 36) {
      if (!user) {
        return `<svg width="${Math.round(sizePx * 0.52)}" height="${Math.round(sizePx * 0.52)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-3.8 3.6-6.2 8-6.2s8 2.4 8 6.2"/></svg>`;
      }
      const style = user.avatarStyle || {};
      const mode = style.mode || (user.avatarUrl ? 'photo' : 'initials');
      const grad = AVATAR_GRADIENTS[style.gradient] || AVATAR_GRADIENTS.ocean;
      const ring = style.ring_color || '#3b82f6';
      if (mode === 'photo' && user.avatarUrl) {
        return `<span class="cp-avatar-frame" style="width:${sizePx}px;height:${sizePx}px;box-shadow:0 0 0 2px ${ring};"><img src="${CivicUI.escapeHtml(user.avatarUrl)}" alt="${CivicUI.escapeHtml(user.displayName || user.fullName || 'User')}" /></span>`;
      }
      if (mode === 'preset') {
        const preset = PRESET_AVATARS.find((p) => p.id === style.preset_id) || PRESET_AVATARS[0];
        return `<span class="cp-avatar-frame" style="width:${sizePx}px;height:${sizePx}px;background:${grad};color:#fff;box-shadow:0 0 0 2px ${ring};"><svg width="${Math.round(sizePx * 0.56)}" height="${Math.round(sizePx * 0.56)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${preset.svg}</svg></span>`;
      }
      const parts = String(user.displayName || user.fullName || 'CP').trim().split(/\s+/);
      const fallbackInit = ((parts[0] ? parts[0][0] : 'C') + (parts[1] ? parts[1][0] : '')).toUpperCase().slice(0, 2);
      const init = CivicUI.escapeHtml((style.initials || fallbackInit || 'CP').slice(0, 2).toUpperCase());
      const badgeSvg = BADGE_ICONS[style.badge_icon] ? `<span class="cp-avatar-mini-badge"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">${BADGE_ICONS[style.badge_icon]}</svg></span>` : '';
      return `<span class="cp-avatar-frame" style="width:${sizePx}px;height:${sizePx}px;background:${grad};color:#fff;font-size:${Math.round(sizePx * 0.36)}px;font-weight:700;box-shadow:0 0 0 2px ${ring};">${init}${badgeSvg}</span>`;
    }
  };

  const CivicMotionPrefs = {
    get() {
      return localStorage.getItem(STORAGE_KEYS.MOTION) === 'reduced' ? 'reduced' : 'on';
    },
    apply(mode, persist = true) {
      const m = mode === 'reduced' ? 'reduced' : 'on';
      if (persist) localStorage.setItem(STORAGE_KEYS.MOTION, m);
      document.documentElement.setAttribute('data-motion', m);
      document.querySelectorAll('[data-motion-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-motion-choice') === m);
      });
      window.dispatchEvent(new CustomEvent('civic:motionchange', { detail: { mode: m } }));
    },
    init() {
      this.apply(this.get(), false);
      document.querySelectorAll('[data-motion-choice]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const choice = btn.getAttribute('data-motion-choice');
          this.apply(choice, true);
          CivicUI.toast(`Animations set to ${choice === 'reduced' ? 'Reduced' : 'On'}.`, 'info');
        });
      });
    }
  };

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
      const user = this.getCitizenToken() ? this.getCitizenUser() : null;
      const trigger = document.getElementById('navAccountBtn');
      const dropdown = document.getElementById('navAccountDropdown');
      const mobileAccount = document.getElementById('mobileAccountLink');

      // Render compact Log in / Sign up pills directly left of the profile icon when logged out
      const accountMenu = trigger && trigger.closest('.account-menu');
      const navActions = accountMenu && accountMenu.parentElement;
      if (navActions) {
        let guestWrap = navActions.querySelector('#navGuestAuthBtns');
        if (!user) {
          if (!guestWrap) {
            guestWrap = document.createElement('div');
            guestWrap.id = 'navGuestAuthBtns';
            guestWrap.className = 'nav-guest-auth';
            guestWrap.innerHTML =
              '<a href="profile.html?mode=login" class="nav-auth-btn nav-login-btn">Log in</a>' +
              '<a href="profile.html?mode=signup" class="nav-auth-btn nav-signup-btn">Sign up</a>';
            navActions.insertBefore(guestWrap, accountMenu);
          }
          guestWrap.style.display = '';
        } else if (guestWrap) {
          guestWrap.remove();
        }
      }

      if (trigger) {
        if (user) {
          trigger.classList.add('has-avatar');
          trigger.setAttribute('aria-label', `${user.displayName || user.fullName || 'My Account'} menu`);
          trigger.setAttribute('title', user.displayName || user.fullName || 'My Account');
          trigger.setAttribute('href', '#');
          trigger.innerHTML = CivicAvatar.renderInner(user, 34);
        } else {
          trigger.classList.remove('has-avatar');
          trigger.setAttribute('aria-label', 'Sign In or Sign Up');
          trigger.setAttribute('title', 'Sign In / Sign Up');
          trigger.setAttribute('href', 'profile.html');
          trigger.innerHTML = CivicAvatar.renderInner(null, 34);
        }
      }

      if (dropdown && user) {
        const display = CivicUI.escapeHtml(user.displayName || user.fullName || 'Citizen');
        const sub = CivicUI.escapeHtml(user.wardArea || user.email || '');
        dropdown.innerHTML = `
          <div class="acct-dd-head">
            ${CivicAvatar.renderInner(user, 40)}
            <div style="min-width:0;">
              <div class="acct-dd-name">${display}</div>
              <div class="acct-dd-sub">${sub}</div>
            </div>
          </div>
          <div class="acct-dd-links">
            <a href="profile.html" class="acct-dd-item">My Profile &amp; Customize</a>
            <a href="complaint.html" class="acct-dd-item">Register Complaint</a>
            <a href="track.html" class="acct-dd-item">Track Complaint</a>
            <a href="profile.html#complaints" class="acct-dd-item">My Complaints</a>
            <button type="button" class="acct-dd-item" data-open-settings-popover>Settings</button>
            <button type="button" class="acct-dd-item danger" id="navSignOutBtn">Sign Out</button>
          </div>
        `;
        const signOut = dropdown.querySelector('#navSignOutBtn');
        if (signOut) {
          signOut.addEventListener('click', async () => {
            await CivicAPI.citizenLogout();
            CivicAuth.clearCitizenSession();
            dropdown.parentElement.classList.remove('open');
            CivicUI.toast('Signed out.', 'info');
            if (window.location.pathname.endsWith('profile.html')) window.location.reload();
          });
        }
        const openSettings = dropdown.querySelector('[data-open-settings-popover]');
        if (openSettings) {
          openSettings.addEventListener('click', (ev) => {
            ev.stopPropagation();
            dropdown.parentElement.classList.remove('open');
            const sMenu = document.querySelector('.settings-menu');
            if (sMenu) sMenu.classList.add('open');
          });
        }
      }

      if (mobileAccount) {
        mobileAccount.textContent = user ? `${user.displayName || user.fullName} — My Profile` : 'Sign In / Sign Up';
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
    geocodeSearch(q, limit = 5) { return this.request(`/geocode/search?${new URLSearchParams({ q, limit: String(limit) }).toString()}`); },
    geocodeReverse(lat, lng) { return this.request(`/geocode/reverse?${new URLSearchParams({ lat: String(lat), lng: String(lng) }).toString()}`); },
    lookupPincode(pincode) { return this.request(`/pincode/${encodeURIComponent(pincode)}`); },
    createComplaint(payload) { return this.request('/complaints', { method: 'POST', body: JSON.stringify(payload) }, CivicAuth.getCitizenToken()); },
    uploadPhoto(file) {
      const fd = new FormData();
      fd.append('file', file);
      return this.request('/uploads', { method: 'POST', body: fd });
    },
    upvote(id) { return this.request(`/complaints/${encodeURIComponent(id)}/upvote`, { method: 'POST' }); },
    rate(id, score, feedback) { return this.request(`/complaints/${encodeURIComponent(id)}/rating`, { method: 'POST', body: JSON.stringify({ score, feedback }) }); },
    chat(message, history = [], userName = null) {
      const token = CivicAuth.getCitizenToken();
      const user = token ? CivicAuth.getCitizenUser() : null;
      const resolvedName = (userName || (user && (user.displayName || user.fullName)) || '').trim();
      const payload = { message, history };
      if (resolvedName) payload.user_name = resolvedName;
      return this.request('/assistant/chat', { method: 'POST', body: JSON.stringify(payload) }, token);
    },

    // Citizen Auth
    citizenSignup(payload) { return this.request('/auth/signup', { method: 'POST', body: JSON.stringify(payload) }); },
    citizenLogin(email, password) { return this.request('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }); },
    citizenLogout() { return this.request('/auth/logout', { method: 'POST' }, CivicAuth.getCitizenToken()); },
    citizenMe() { return this.request('/auth/me', {}, CivicAuth.getCitizenToken()); },
    citizenUpdateProfile(payload) { return this.request('/auth/profile', { method: 'PATCH', body: JSON.stringify(payload) }, CivicAuth.getCitizenToken()); },
    citizenChangePassword(currentPassword, newPassword) { return this.request('/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }, CivicAuth.getCitizenToken()); },
    sendOtp(target, purpose = 'phone_verify') { return this.request('/auth/send-otp', { method: 'POST', body: JSON.stringify({ target, purpose }) }); },
    verifyOtp(target, otp, purpose = 'phone_verify') { return this.request('/auth/verify-otp', { method: 'POST', body: JSON.stringify({ target, otp, purpose }) }); },
    resetPassword(email, resetToken, newPassword) { return this.request('/auth/reset-password', { method: 'POST', body: JSON.stringify({ email, resetToken, newPassword }) }); },
    citizenUploadAvatar(file) {
      const fd = new FormData();
      fd.append('file', file);
      return this.request('/auth/avatar', { method: 'POST', body: fd }, CivicAuth.getCitizenToken());
    },
    citizenDeleteAvatar() { return this.request('/auth/avatar', { method: 'DELETE' }, CivicAuth.getCitizenToken()); },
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
    adminApproveMap(id, status = null) { return this.request(`/admin/complaints/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify(status ? { status } : {}) }, CivicAuth.getAdminToken()); },
    adminResetMap() { return this.request('/admin/reset-map', { method: 'POST' }, CivicAuth.getAdminToken()); },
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
     4b. Shared 3D MapLibre GL JS Helper (OpenFreeMap Liberty + building-3d)
     - Reuses existing `building-3d` fill-extrusion layer (NEVER duplicates it).
     - Guards render_height / render_min_height so missing attrs stay 0.
     - Theme-syncs Dark/Light tints, WebGL/error fallback, resize & cleanup.
     ------------------------------------------------------------------------ */
  const OPENFREEMAP_LIBERTY_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
  const CivicMap3D = {
    styleUrl: OPENFREEMAP_LIBERTY_STYLE,
    statusColor(status) {
      const m = { Pending: '#d97706', Assigned: '#4f46e5', 'In Progress': '#2563eb', Resolved: '#059669', 'Info Requested': '#dc2626', Rejected: '#b91c1c' };
      return m[status] || '#d97706';
    },
    statusClass(status) {
      const m = { Pending: 'pending', Assigned: 'assigned', 'In Progress': 'progress', Resolved: 'resolved', 'Info Requested': 'info', Rejected: 'rejected' };
      return m[status] || 'pending';
    },
    categoryIconSvg(category) {
      const icons = {
        'Garbage': '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 11v5m4-5v5"/>',
        'Road and Potholes': '<path d="M4 19L8 5m8 0l4 14"/><path d="M12 6v2m0 4v2m0 4v1"/>',
        'Water Supply': '<path d="M12 3s6 6.2 6 10.5a6 6 0 1 1-12 0C6 9.2 12 3 12 3Z"/>',
        'Drainage': '<path d="M4 8h10a3 3 0 0 1 3 3v1"/><path d="M4 14h6"/><path d="M17 16c0 1.8 1.5 3 2.5 3s2.5-1.2 2.5-3-2.5-4-2.5-4S17 14.2 17 16Z"/>',
        'Streetlights': '<path d="M9 18h6m-5 3h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.7.5 1.1 1.3 1.2 2.1h4.6c.1-.8.5-1.6 1.2-2.1A6 6 0 0 0 12 3Z"/>',
        'Waterlogging': '<path d="M2 10c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 20c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>',
        'Other': '<path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10Z"/><circle cx="12" cy="11" r="2"/>'
      };
      return icons[category] || icons['Other'];
    },
    createComplaintPinElement(category, status, isSelected = false) {
      const color = this.statusColor(status);
      const cls = this.statusClass(status);
      const iconPath = this.categoryIconSvg(category);
      const el = document.createElement('div');
      el.className = `cp-cat-pin ${cls}${isSelected ? ' selected' : ''}`;
      el.innerHTML =
        `<svg class="cp-cat-pin-svg" width="32" height="38" viewBox="0 0 32 38" aria-hidden="true">` +
        `<path class="cp-cat-pin-body" d="M16 1.5C8.54 1.5 2.5 7.45 2.5 14.8c0 9.45 11.45 19.8 12.66 20.86a1.28 1.28 0 0 0 1.68 0C18.05 34.6 29.5 24.25 29.5 14.8 29.5 7.45 23.46 1.5 16 1.5Z" fill="${color}" stroke="#ffffff" stroke-width="1.8"/>` +
        `<g transform="translate(8.5 7) scale(0.625)" fill="none" stroke="#ffffff" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round">${iconPath}</g>` +
        `</svg>`;
      return el;
    },
    prefersReducedMotion() {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    },
    isWebGLSupported() {
      if (typeof window.maplibregl === 'undefined') return false;
      if (typeof maplibregl.supported === 'function' && !maplibregl.supported()) return false;
      try {
        const c = document.createElement('canvas');
        return Boolean(window.WebGL2RenderingContext && c.getContext('webgl2')) || Boolean(c.getContext('webgl'));
      } catch { return false; }
    },
    applyBuildingTheme(map) {
      if (!map || !map.isStyleLoaded || !map.isStyleLoaded()) return;
      const dark = CivicTheme.getActive() === 'dark';
      const style = map.getStyle();
      const layers = (style && Array.isArray(style.layers)) ? style.layers : [];
      const b3d = layers.find((l) => l.id === 'building-3d' && l.type === 'fill-extrusion');
      if (b3d) {
        try {
          map.setPaintProperty('building-3d', 'fill-extrusion-color', dark ? '#243247' : '#cbd5e1');
          map.setPaintProperty('building-3d', 'fill-extrusion-opacity', dark ? 0.88 : 0.82);
          map.setPaintProperty('building-3d', 'fill-extrusion-height', [
            'case',
            ['all', ['has', 'render_height'], ['>', ['to-number', ['get', 'render_height'], 0], 0]],
            ['to-number', ['get', 'render_height'], 0],
            0
          ]);
          map.setPaintProperty('building-3d', 'fill-extrusion-base', [
            'case',
            ['all', ['has', 'render_min_height'], ['>', ['to-number', ['get', 'render_min_height'], 0], 0]],
            ['to-number', ['get', 'render_min_height'], 0],
            0
          ]);
        } catch {}
      }
      // Subtle ambient backdrop & 2D building tint to match CivicPulse theme
      const bg = layers.find((l) => l.type === 'background');
      if (bg) { try { map.setPaintProperty(bg.id, 'background-color', dark ? '#0b1220' : '#f1f5f9'); } catch {} }
      const b2d = layers.find((l) => l.id === 'building' && l.type === 'fill');
      if (b2d) { try { map.setPaintProperty('building', 'fill-color', dark ? '#162033' : '#e2e8f0'); } catch {} }
    },
    create({ containerId, center = DEFAULT_COORDS, zoom = 14, pitch = 52, bearing = -18, noticeEl = null, onLoad = null, onFallback = null }) {
      const el = document.getElementById(containerId);
      if (!el) return null;
      const showNotice = (msg) => {
        if (noticeEl) { noticeEl.textContent = msg; noticeEl.style.display = 'block'; }
        if (typeof onFallback === 'function') onFallback(msg);
      };
      const hideNotice = () => { if (noticeEl) noticeEl.style.display = 'none'; };

      if (!this.isWebGLSupported()) {
        showNotice('3D WebGL map is unavailable on this browser/device — stored complaint coordinates remain synced.');
        return null;
      }

      const isMobile = window.innerWidth < 768;
      let map;
      try {
        map = new maplibregl.Map({
          container: el,
          style: this.styleUrl,
          center,
          zoom,
          pitch,
          bearing,
          maxZoom: 18,
          maxPitch: 60,
          fadeDuration: 200,
          antialias: !isMobile,
          attributionControl: false
        });
      } catch {
        showNotice('Unable to initialize 3D map engine — stored coordinates remain synced.');
        return null;
      }

      map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

      let loaded = false;
      const loadTimer = setTimeout(() => {
        if (!loaded) showNotice('3D map tiles are taking longer than expected — stored coordinates remain synced.');
      }, 15000);

      let tileErrors = 0;
      map.on('load', () => {
        loaded = true;
        clearTimeout(loadTimer);
        hideNotice();
        this.applyBuildingTheme(map);
        map.resize();
        if (typeof onLoad === 'function') onLoad(map);
      });
      map.on('error', () => {
        tileErrors++;
        if (!loaded || tileErrors >= 3) {
          showNotice('3D map tiles temporarily unavailable — stored complaint coordinates remain synced.');
        }
      });

      const onTheme = () => this.applyBuildingTheme(map);
      const onResize = () => { if (map && map.resize) map.resize(); };
      const onOrient = () => setTimeout(onResize, 220);
      const onCtxLost = (ev) => { if (ev && ev.preventDefault) ev.preventDefault(); showNotice('WebGL context lost — refresh to restore 3D view.'); };
      const canvas = map.getCanvas();
      if (canvas) canvas.addEventListener('webglcontextlost', onCtxLost);

      window.addEventListener('civic:themechange', onTheme);
      window.addEventListener('resize', onResize);
      window.addEventListener('orientationchange', onOrient);

      const destroy = () => {
        clearTimeout(loadTimer);
        window.removeEventListener('civic:themechange', onTheme);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('orientationchange', onOrient);
        if (canvas) canvas.removeEventListener('webglcontextlost', onCtxLost);
        try { map.remove(); } catch {}
      };
      window.addEventListener('pagehide', destroy, { once: true });

      return {
        map,
        destroy,
        set3D(enable3D) {
          const targetPitch = enable3D ? 52 : 0;
          const targetBearing = enable3D ? -18 : 0;
          if (CivicMap3D.prefersReducedMotion()) map.jumpTo({ pitch: targetPitch, bearing: targetBearing });
          else map.easeTo({ pitch: targetPitch, bearing: targetBearing, duration: 500 });
        },
        flyTo(lngLat, targetZoom = 15, targetPitch = 52) {
          if (CivicMap3D.prefersReducedMotion()) map.jumpTo({ center: lngLat, zoom: targetZoom, pitch: targetPitch });
          else map.flyTo({ center: lngLat, zoom: targetZoom, pitch: targetPitch, speed: 1.25, essential: false });
        }
      };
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
    formatLocation(location, pincode, streetArea = '') {
      const street = String(streetArea || '').trim();
      const loc = String(location || '').trim();
      const pin = String(pincode || '').trim();
      const base = street && loc && !loc.toLowerCase().includes(street.toLowerCase())
        ? `${street}, ${loc}`
        : (loc || street);
      if (pin && /^\d{6}$/.test(pin) && !base.includes(pin)) {
        return base ? `${base} - ${pin}` : pin;
      }
      return base;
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
      const map = { Pending: 'badge-pending', Assigned: 'badge-assigned', 'In Progress': 'badge-progress', Resolved: 'badge-resolved', 'Info Requested': 'badge-info-req', Rejected: 'badge-rejected' };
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
        `Location      : ${this.formatLocation(c.location, c.pincode, c.street_area)}`,
        `Landmark      : ${c.landmark || 'N/A'}`,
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

  /* ------------------------------------------------------------------------
     XSS-Safe Rich Markdown Renderer for PulseAI (shared by drawer & full page)
     ------------------------------------------------------------------------ */
  const CivicMarkdown = {
    render(rawText) {
      const escaped = CivicUI.escapeHtml(rawText || '');
      const lines = escaped.split(/\r?\n/);
      const out = [];
      let listTag = null;

      const closeList = () => {
        if (listTag) { out.push(`</${listTag}>`); listTag = null; }
      };
      const inline = (s) => {
        // 1. Parse inline code first into placeholders so regexes don't mangle code spans
        const codeTokens = [];
        let res = s.replace(/`([^`]+)`/g, (_, code) => {
          const idx = codeTokens.push(`<code>${code}</code>`) - 1;
          return `\u0000CODE${idx}\u0000`;
        });
        // 2. Parse Markdown links [label](url) safely BEFORE bare-path auto-linking
        const linkTokens = [];
        res = res.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, href) => {
          const safeUrl = /^(?:https?:\/\/|\/|\.\/)?[A-Za-z0-9_./?=&%#:-]+$/.test(href) && !/^javascript:/i.test(href);
          if (!safeUrl) return label;
          const isExternal = /^https?:\/\//i.test(href);
          const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
          const idx = linkTokens.push(`<a href="${href}" class="pulse-inline-link"${attrs}>${label}</a>`) - 1;
          return `\u0000LINK${idx}\u0000`;
        });
        // 3. Bold & italic
        res = res
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');
        // 4. Auto-link bare portal paths and ticket IDs (outside already-parsed links/code)
        res = res
          .replace(/(^|[\s(>])(\/(?:complaint|track|helplines|how-it-works|profile|assistant|index)\.html(?:\?[^\s<)"]*)?)/g,
            (_, pre, path) => `${pre}<a href="${path}" class="pulse-inline-link">${path}</a>`)
          .replace(/\b(SCG-\d{4}-\d+)\b(?![^<]*<\/a>)/g,
            '<a href="track.html?id=$1" class="pulse-ticket-pill">$1</a>');
        // 5. Restore tokens cleanly (also format bold/italic inside link labels)
        res = res.replace(/\u0000LINK(\d+)\u0000/g, (_, i) => linkTokens[Number(i)] || '');
        res = res.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeTokens[Number(i)] || '');
        return res;
      };

      for (const rawLine of lines) {
        const t = rawLine.trim();
        if (!t) { closeList(); continue; }
        const h = t.match(/^#{1,4}\s+(.+)$/);
        if (h) { closeList(); out.push(`<h4 class="pulse-md-h">${inline(h[1])}</h4>`); continue; }
        const ul = t.match(/^(?:[-*•])\s+(.+)$/);
        if (ul) {
          if (listTag !== 'ul') { closeList(); out.push('<ul>'); listTag = 'ul'; }
          out.push(`<li>${inline(ul[1])}</li>`);
          continue;
        }
        const ol = t.match(/^\d+\.\s+(.+)$/);
        if (ol) {
          if (listTag !== 'ol') { closeList(); out.push('<ol>'); listTag = 'ol'; }
          out.push(`<li>${inline(ol[1])}</li>`);
          continue;
        }
        closeList();
        const isBoldHeading = /^\*\*[^*]+\*\*:?$/.test(t) && t.length <= 64;
        if (isBoldHeading) {
          out.push(`<h4 class="pulse-md-h">${inline(t.replace(/^\*\*|\*\*:?$/g, ''))}</h4>`);
        } else {
          out.push(`<p>${inline(t)}</p>`);
        }
      }
      closeList();
      return out.join('') || `<p>${inline(escaped)}</p>`;
    },
    mascotHtml(sizePx = 42, extraClass = '') {
      const fallbackSvg =
        `<svg class="pulse-mascot-svg" viewBox="0 0 64 64" fill="none" aria-hidden="true">` +
        `<rect x="16" y="18" width="32" height="24" rx="10" fill="#1e3a8a" stroke="#e2e8f0" stroke-width="2"/>` +
        `<rect x="21" y="23" width="22" height="14" rx="6" fill="#0f172a"/>` +
        `<circle class="pulse-eye" cx="27.5" cy="30" r="2.8" fill="#38bdf8"/>` +
        `<circle class="pulse-eye" cx="36.5" cy="30" r="2.8" fill="#38bdf8"/>` +
        `<path d="M32 10v8" stroke="#e2e8f0" stroke-width="2.5" stroke-linecap="round"/>` +
        `<circle cx="32" cy="8.5" r="3" fill="#22d3ee"/>` +
        `<rect x="21" y="43" width="22" height="14" rx="6" fill="#1d4ed8" stroke="#e2e8f0" stroke-width="2"/>` +
        `<g class="pulse-arm"><path d="M20 46 11 38" stroke="#e2e8f0" stroke-width="4" stroke-linecap="round"/><circle cx="10.5" cy="37" r="3.2" fill="#22d3ee"/></g>` +
        `</svg>`;
      return (
        `<span class="pulse-mascot-wrap ${extraClass}" style="width:${sizePx}px;height:${sizePx}px;">` +
        `<img class="pulse-mascot-img" src="assets/pulse-ai-icon.png" alt="PulseAI" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" />` +
        `<span style="display:none;width:100%;height:100%;">${fallbackSvg}</span>` +
        `</span>`
      );
    }
  };

  /* ------------------------------------------------------------------------
     Shared Indian Phone Validator & Password Eye Toggle / Strength Judge
     ------------------------------------------------------------------------ */
  const CivicPhone = {
    normalize(raw) {
      const cleaned = String(raw || '').trim();
      if (!cleaned) return '';
      let digits = cleaned.replace(/[\s\-()+]/g, '');
      if (!/^\d+$/.test(digits)) return null;
      if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2);
      else if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
      return digits;
    },
    isValid(raw) {
      const d = this.normalize(raw);
      if (d === '') return true; // optional blank allowed where not required
      if (!d || !/^[6-9]\d{9}$/.test(d)) return false;
      if (/^(\d)\1{9}$/.test(d)) return false; // 0000000000, 1111111111, 9999999999
      if (d === '1234567890' || d === '0123456789') return false;
      return true;
    },
    errorMessage: 'Enter a valid 10-digit Indian mobile number starting with 6–9.'
  };

  const EYE_OPEN_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-6.2 0-10-8-10-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.2 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const COMMON_WEAK = ['admin123', 'password', 'password123', '123456', '12345678', '123456789', 'qwerty', 'qwerty123', 'civic123', 'civicpulse', 'welcome', 'letmein', 'india123'];

  const CivicPasswordUI = {
    initEyeToggles() {
      document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
        if (btn.dataset.eyeBound === '1') return;
        btn.dataset.eyeBound = '1';
        btn.innerHTML = EYE_OPEN_SVG;
        btn.addEventListener('click', () => {
          const input = document.getElementById(btn.getAttribute('data-toggle-password'));
          if (!input) return;
          const show = input.type === 'password';
          input.type = show ? 'text' : 'password';
          btn.innerHTML = show ? EYE_OFF_SVG : EYE_OPEN_SVG;
          btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        });
      });
    },
    evaluate(password, userHint = '') {
      const pw = String(password || '');
      const low = pw.toLowerCase();
      const hintParts = String(userHint || '').toLowerCase().split(/[\s@._\-]+/).filter((p) => p.length >= 3);
      const checks = {
        len: pw.length >= 8,
        upper: /[A-Z]/.test(pw),
        lower: /[a-z]/.test(pw),
        num: /\d/.test(pw),
        sym: /[^A-Za-z0-9]/.test(pw)
      };
      const isCommon = COMMON_WEAK.some((w) => low === w || low.includes(w));
      const hasUserInfo = hintParts.some((p) => low.includes(p));
      const passedCount = Object.values(checks).filter(Boolean).length;

      if (!pw) return { level: 'empty', label: '', score: 0, checks, tip: 'Use 8+ chars with uppercase, lowercase, number, and symbol.' };
      if (isCommon) return { level: 'weak', label: 'Weak', score: 20, checks, tip: 'Too common — avoid predictable words like "admin123" or "password". Mix uppercase, numbers & a symbol (e.g., City@2026#Pulse).' };
      if (hasUserInfo) return { level: 'weak', label: 'Weak', score: 24, checks, tip: 'Avoid including your name or email inside your password.' };
      if (passedCount <= 2 || pw.length < 8) return { level: 'weak', label: 'Weak', score: 30, checks, tip: 'Add missing character types (uppercase, number, and symbol) and use 8+ characters.' };
      if (passedCount === 3 || passedCount === 4) return { level: 'medium', label: 'Medium', score: 66, checks, tip: 'Good start — add one more character type for a Strong rating.' };
      return { level: 'strong', label: 'Strong', score: 100, checks, tip: 'Strong password! Meets all recommended checks.' };
    },
    generateStrong() {
      const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      const lower = 'abcdefghijkmnopqrstuvwxyz';
      const nums = '23456789';
      const syms = '@#$%&*!';
      const all = upper + lower + nums + syms;
      const pick = (s) => s[crypto.getRandomValues(new Uint32Array(1))[0] % s.length];
      const chars = [pick(upper), pick(lower), pick(nums), pick(syms)];
      for (let i = 0; i < 8; i++) chars.push(pick(all));
      for (let i = chars.length - 1; i > 0; i--) {
        const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
      }
      return chars.join('');
    },
    renderMeter(containerEl, evalResult) {
      if (!containerEl) return;
      if (evalResult.level === 'empty') { containerEl.innerHTML = ''; return; }
      const item = (ok, label) => `<span class="pw-chk ${ok ? 'ok' : ''}">${ok ? '✓' : '○'} ${label}</span>`;
      containerEl.innerHTML = `
        <div class="pw-meter-row">
          <div class="pw-meter-track"><div class="pw-meter-fill ${evalResult.level}" style="width:${evalResult.score}%;"></div></div>
          <span class="pw-meter-label ${evalResult.level}">${evalResult.label}</span>
        </div>
        <div class="pw-checklist">
          ${item(evalResult.checks.len, '8+ chars')}
          ${item(evalResult.checks.upper, 'A–Z')}
          ${item(evalResult.checks.lower, 'a–z')}
          ${item(evalResult.checks.num, '0–9')}
          ${item(evalResult.checks.sym, 'Symbol')}
        </div>
        <div class="pw-tip ${evalResult.level}">${CivicUI.escapeHtml(evalResult.tip)}</div>
      `;
    }
  };

  /* ------------------------------------------------------------------------
     4c. Shared Leaflet + OpenStreetMap / Carto Voyager Live Map Helper
     - Full India view (minZoom: 4) to street-level zoom (maxZoom: 19)
     - Distinct category color badges & SVG icons per issue type
     - Clean popups (Category badge, Complaint ID, Location, Status, Track link)
     ------------------------------------------------------------------------ */
  const CATEGORY_STYLE = {
    'Road and Potholes': { color: '#ea580c', shortLabel: 'Roads / Potholes', icon: '<path d="M4 19L8 5m8 0l4 14"/><path d="M12 6v2m0 4v2m0 4v1"/>' },
    'Water Supply': { color: '#0284c7', shortLabel: 'Water Supply', icon: '<path d="M12 3s6 6.2 6 10.5a6 6 0 1 1-12 0C6 9.2 12 3 12 3Z"/>' },
    'Streetlights': { color: '#ca8a04', shortLabel: 'Electricity / Streetlight', icon: '<path d="M9 18h6m-5 3h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.7.5 1.1 1.3 1.2 2.1h4.6c.1-.8.5-1.6 1.2-2.1A6 6 0 0 0 12 3Z"/>' },
    'Garbage': { color: '#16a34a', shortLabel: 'Sanitation / Garbage', icon: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 11v5m4-5v5"/>' },
    'Drainage': { color: '#7c3aed', shortLabel: 'Drainage', icon: '<path d="M4 8h10a3 3 0 0 1 3 3v1"/><path d="M4 14h6"/><path d="M17 16c0 1.8 1.5 3 2.5 3s2.5-1.2 2.5-3-2.5-4-2.5-4S17 14.2 17 16Z"/>' },
    'Waterlogging': { color: '#0d9488', shortLabel: 'Waterlogging', icon: '<path d="M2 10c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 20c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>' },
    'Public Safety': { color: '#dc2626', shortLabel: 'Public Safety', icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M12 8v4m0 4h.01"/>' },
    'Other': { color: '#475569', shortLabel: 'Other', icon: '<path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10Z"/><circle cx="12" cy="11" r="2"/>' }
  };

  const CivicLeaflet = {
    CATEGORY_STYLE,
    INDIA_CENTER: [22.9734, 78.6569],
    DELHI_CENTER: [28.6229, 77.2167],
    getCategoryMeta(category) {
      return CATEGORY_STYLE[category] || CATEGORY_STYLE['Other'];
    },
    getCategoryBadgeHtml(category) {
      const m = this.getCategoryMeta(category);
      return `<span class="cp-cat-badge" style="background:${m.color}1a;color:${m.color};border:1px solid ${m.color}55;">` +
        `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${m.icon}</svg>` +
        `${CivicUI.escapeHtml(category)}</span>`;
    },
    createCategoryIcon(category, status, isSelected = false, mapApproved = true) {
      const m = this.getCategoryMeta(category);
      const stColor = CivicMap3D.statusColor(status);
      const unapprovedCls = mapApproved ? '' : ' unapproved';
      const selCls = isSelected ? ' selected' : '';
      return L.divIcon({
        className: 'cp-lf-icon-wrapper',
        html: `<div class="cp-lf-pin${selCls}${unapprovedCls}" style="--pin-color:${m.color};--st-color:${stColor};" title="${CivicUI.escapeHtml(category)} — ${CivicUI.escapeHtml(status)}">` +
          `<svg class="cp-lf-pin-svg" width="34" height="42" viewBox="0 0 34 42" aria-hidden="true">` +
          `<path d="M17 1.5C8.99 1.5 2.5 7.93 2.5 15.86c0 10.17 12.22 21.45 13.52 22.6a1.45 1.45 0 0 0 1.96 0C19.28 37.31 31.5 26.03 31.5 15.86 31.5 7.93 25.01 1.5 17 1.5Z" fill="${m.color}" stroke="#ffffff" stroke-width="2"/>` +
          `<g transform="translate(9 7.8) scale(0.67)" fill="none" stroke="#ffffff" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round">${m.icon}</g>` +
          `<circle cx="27" cy="7" r="5" fill="${stColor}" stroke="#ffffff" stroke-width="1.6"/>` +
          `</svg></div>`,
        iconSize: [34, 42],
        iconAnchor: [17, 40],
        popupAnchor: [0, -36]
      });
    },
    buildPublicPopupHtml(c) {
      const baseLoc = CivicUI.formatLocation(c.location, c.pincode, c.street_area);
      const loc = [baseLoc, c.landmark].filter(Boolean).join(' • ');
      return `
        <div class="cp-lf-popup">
          <div class="cp-lf-popup-top">
            ${this.getCategoryBadgeHtml(c.category)}
            <span class="popup-id">${CivicUI.escapeHtml(c.id)}</span>
          </div>
          <div class="popup-title">${CivicUI.escapeHtml(c.title)}</div>
          <div class="popup-meta" title="${CivicUI.escapeHtml(loc)}">${CivicUI.escapeHtml(loc)}</div>
          <div class="popup-footer">
            ${CivicUI.getStatusBadge(c.status)}
            <a href="track.html?id=${encodeURIComponent(c.id)}" class="cp-lf-track-link">Track Complaint &rarr;</a>
          </div>
        </div>
      `;
    },
    createMap(containerId, opts = {}) {
      const el = document.getElementById(containerId);
      if (!el || typeof window.L === 'undefined') return null;
      const center = opts.center || this.DELHI_CENTER;
      const zoom = typeof opts.zoom === 'number' ? opts.zoom : 12;
      const map = L.map(el, {
        center,
        zoom,
        minZoom: 4,
        maxZoom: 19,
        scrollWheelZoom: true,
        zoomControl: true,
        attributionControl: true
      });

      const osmStandard = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
        maxZoom: 19,
        minZoom: 4
      });
      const osmHot = L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, Humanitarian Style',
        subdomains: 'abc',
        maxZoom: 19,
        minZoom: 4
      });

      const primaryLayer = opts.tileMode === 'hot' ? osmHot : osmStandard;
      const fallbackLayer = opts.tileMode === 'hot' ? osmStandard : osmHot;
      primaryLayer.addTo(map);

      let switched = false;
      let errCount = 0;
      primaryLayer.on('tileerror', () => {
        errCount++;
        if (!switched && errCount >= 3) {
          switched = true;
          if (map.hasLayer(primaryLayer)) map.removeLayer(primaryLayer);
          fallbackLayer.addTo(map);
        }
      });

      if (opts.layerControl !== false) {
        L.control.layers(
          { 'OpenStreetMap': osmStandard, 'Street Detail (HOT)': osmHot },
          null,
          { position: 'topright', collapsed: true }
        ).addTo(map);
      }

      if (opts.noticeEl) CivicUI.attachTileFallback(primaryLayer, opts.noticeEl);
      window.addEventListener('resize', () => { try { map.invalidateSize(); } catch {} });
      return map;
    },
    renderCategoryLegend(containerEl) {
      if (!containerEl) return;
      const cats = ['Road and Potholes', 'Water Supply', 'Streetlights', 'Garbage', 'Drainage', 'Waterlogging', 'Public Safety', 'Other'];
      containerEl.innerHTML = cats.map((cat) => {
        const m = this.getCategoryMeta(cat);
        return `<span class="cat-legend-item">` +
          `<span class="cat-legend-icon" style="background:${m.color};color:#fff;border-color:${m.color};">` +
          `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">${m.icon}</svg>` +
          `</span>${CivicUI.escapeHtml(m.shortLabel)}</span>`;
      }).join('');
    },
    getLatLng(c) {
      if (!c) return null;
      let lat = c.latitude;
      let lng = c.longitude;
      if ((lat === undefined || lat === null || lng === undefined || lng === null) && Array.isArray(c.coords) && c.coords.length === 2) {
        lng = c.coords[0];
        lat = c.coords[1];
      }
      const latN = Number(lat);
      const lngN = Number(lng);
      if (!Number.isFinite(latN) || !Number.isFinite(lngN) || latN < -90 || latN > 90 || lngN < -180 || lngN > 180) return null;
      return [latN, lngN];
    }
  };

  window.CivicPhone = CivicPhone;
  window.CivicPasswordUI = CivicPasswordUI;
  window.CivicAvatar = CivicAvatar;
  window.CivicMotionPrefs = CivicMotionPrefs;
  window.CivicMarkdown = CivicMarkdown;
  window.CivicAuth = CivicAuth;
  window.CivicTheme = CivicTheme;
  window.CivicAPI = CivicAPI;
  window.CivicMeta = CivicMeta;
  window.CivicMaps = CivicMaps;
  window.CivicMap3D = CivicMap3D;
  window.CivicLeaflet = CivicLeaflet;
  window.CivicSettings = CivicSettings;
  window.CivicUI = CivicUI;

  document.addEventListener('DOMContentLoaded', () => {
    CivicTheme.init();
    CivicMotionPrefs.init();
    CivicAuth.syncNav();
    CivicPasswordUI.initEyeToggles();
    CivicUI.initMobileNav();
    CivicUI.initModals();
    CivicUI.initFooterYear();
  });
})();
