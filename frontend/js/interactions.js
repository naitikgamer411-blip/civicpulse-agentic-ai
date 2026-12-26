/* ==========================================================================
   CivicPulse — Motion, Shared Popovers & Floating Animated PulseAI Mini-Guide
   ========================================================================== */

(function () {
  'use strict';

  const isReducedMotion = () =>
    document.documentElement.getAttribute('data-motion') === 'reduced' ||
    (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ------------------------------------------------------------------------
     1. Opening Intro Overlay (Home only, once per session, click to skip)
     ------------------------------------------------------------------------ */
  function initOpeningIntro() {
    const overlay = document.getElementById('cpIntroOverlay');
    if (!overlay) return;
    const seenKey = 'civicpulse_intro_seen';
    if (isReducedMotion() || sessionStorage.getItem(seenKey) === '1') {
      overlay.remove();
      return;
    }
    sessionStorage.setItem(seenKey, '1');
    let closed = false;
    const dismiss = () => {
      if (closed) return;
      closed = true;
      overlay.classList.add('cp-intro-exit');
      setTimeout(() => overlay.remove(), 400);
    };
    overlay.addEventListener('click', dismiss);
    setTimeout(dismiss, 1020);
  }

  /* ------------------------------------------------------------------------
     2. Seamless Ambient Hero Video (0.65x slow motion, loop cross-fade, reduced-motion safe)
     ------------------------------------------------------------------------ */
  function initHeroVideo() {
    const video = document.getElementById('heroBgVideo');
    if (!video) return;

    const heroSection = video.closest('.hero');
    const TARGET_OPACITY = 0.42;
    const MIN_LOOP_OPACITY = 0.14;
    const FADE_WINDOW_SEC = 0.4;
    const PLAYBACK_RATE = 0.65;
    let rafId = null;
    let failed = false;

    const applyRate = () => {
      try { video.playbackRate = PLAYBACK_RATE; } catch {}
    };

    const stopFadeLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const updateLoopOpacity = () => {
      if (failed || isReducedMotion() || video.paused) {
        rafId = null;
        return;
      }
      const dur = video.duration;
      const t = video.currentTime;
      if (Number.isFinite(dur) && dur > FADE_WINDOW_SEC * 2) {
        let factor = 1;
        if (t > dur - FADE_WINDOW_SEC) {
          factor = Math.max(0, (dur - t) / FADE_WINDOW_SEC);
        } else if (t < FADE_WINDOW_SEC) {
          factor = Math.max(0, t / FADE_WINDOW_SEC);
        }
        const nextOpacity = MIN_LOOP_OPACITY + (TARGET_OPACITY - MIN_LOOP_OPACITY) * factor;
        video.style.opacity = nextOpacity.toFixed(3);
      } else {
        video.style.opacity = String(TARGET_OPACITY);
      }
      rafId = requestAnimationFrame(updateLoopOpacity);
    };

    const startAmbient = () => {
      if (failed || isReducedMotion()) return;
      video.style.display = 'block';
      video.style.transition = 'opacity 140ms linear';
      if (heroSection) heroSection.classList.add('has-ambient-video');
      applyRate();
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => { /* Autoplay blocked — poster fallback stays visible */ });
      }
      stopFadeLoop();
      rafId = requestAnimationFrame(updateLoopOpacity);
    };

    const pauseAndHide = () => {
      stopFadeLoop();
      video.style.opacity = '0';
      if (heroSection) heroSection.classList.remove('has-ambient-video');
      try { video.pause(); } catch {}
      video.style.display = 'none';
    };

    video.style.opacity = '0';
    if (isReducedMotion()) {
      pauseAndHide();
    } else {
      applyRate();
      video.addEventListener('loadedmetadata', applyRate);
      video.addEventListener('play', () => {
        applyRate();
        if (rafId === null && !failed && !isReducedMotion()) {
          rafId = requestAnimationFrame(updateLoopOpacity);
        }
      });
      video.addEventListener('canplay', startAmbient, { once: true });
      video.addEventListener('loadeddata', startAmbient, { once: true });
      video.addEventListener('error', () => {
        failed = true;
        pauseAndHide();
      });

      const sources = video.querySelectorAll('source');
      let failedSources = 0;
      sources.forEach((src) => {
        src.addEventListener('error', () => {
          failedSources++;
          if (failedSources >= sources.length) {
            failed = true;
            pauseAndHide();
          }
        });
      });

      // Handle already-cached metadata/frames on fast reloads
      if (video.readyState >= 2) startAmbient();
    }

    window.addEventListener('civic:motionchange', () => {
      if (isReducedMotion()) pauseAndHide();
      else if (!failed) startAmbient();
    });
  }

  /* ------------------------------------------------------------------------
     3. Origin-Aware Ripple & Soft Click-Ring
     ------------------------------------------------------------------------ */
  const RIPPLE_SELECTOR = '.btn, .nav-link, .chip-btn, .action-card, .suggested-btn, .cp-tab-btn, .page-btn, .category-card, .pulse-chip';

  function initRipples() {
    document.addEventListener('pointerdown', (e) => {
      if (isReducedMotion() || e.button !== 0) return;
      const target = e.target.closest(RIPPLE_SELECTOR);
      if (!target || target.disabled) return;
      target.classList.add('cp-ripple-host');
      const rect = target.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 0.7;
      const ripple = document.createElement('span');
      ripple.className = 'cp-ripple';
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
      ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
      target.appendChild(ripple);
      ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
      setTimeout(() => ripple.remove(), 600);
    });
  }

  function initClickRing() {
    let lastRing = 0;
    document.addEventListener('click', (e) => {
      if (isReducedMotion()) return;
      const tag = (e.target.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return;
      if (!e.clientX && !e.clientY) return;
      const now = Date.now();
      if (now - lastRing < 120) return;
      lastRing = now;
      const ring = document.createElement('span');
      ring.className = 'cp-click-ring';
      ring.style.left = `${e.clientX}px`;
      ring.style.top = `${e.clientY}px`;
      document.body.appendChild(ring);
      ring.addEventListener('animationend', () => ring.remove(), { once: true });
      setTimeout(() => ring.remove(), 420);
    });
  }

  /* ------------------------------------------------------------------------
     4. Shared Navbar Settings Popover & Account Dropdown
     ------------------------------------------------------------------------ */
  function initHeaderPopovers() {
    document.querySelectorAll('.settings-menu').forEach((menu) => {
      const btn = menu.querySelector('[data-settings-toggle]');
      if (!btn) return;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('.account-menu.open').forEach((m) => m.classList.remove('open'));
        const open = menu.classList.toggle('open');
        btn.setAttribute('aria-expanded', String(open));
      });
    });

    const acctMenu = document.querySelector('.account-menu');
    const acctBtn = document.getElementById('navAccountBtn');
    if (acctMenu && acctBtn) {
      acctBtn.addEventListener('click', (e) => {
        if (!window.CivicAuth || !CivicAuth.getCitizenToken()) return; // logged-out navigates to profile.html
        e.preventDefault();
        e.stopPropagation();
        document.querySelectorAll('.settings-menu.open').forEach((m) => m.classList.remove('open'));
        const open = acctMenu.classList.toggle('open');
        acctBtn.setAttribute('aria-expanded', String(open));
      });
    }

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.settings-menu')) {
        document.querySelectorAll('.settings-menu.open').forEach((m) => m.classList.remove('open'));
      }
      if (!e.target.closest('.account-menu')) {
        document.querySelectorAll('.account-menu.open').forEach((m) => m.classList.remove('open'));
      }
    });
  }

  /* ------------------------------------------------------------------------
     5. Sliding Active Tab Indicator (.cp-tabs)
     ------------------------------------------------------------------------ */
  function positionIndicator(group) {
    const indicator = group.querySelector('.cp-tab-indicator');
    const active = group.querySelector('.cp-tab-btn.active');
    if (!indicator || !active) return;
    indicator.style.width = `${active.offsetWidth}px`;
    indicator.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  function initSlidingTabs() {
    document.querySelectorAll('.cp-tabs').forEach((group) => {
      let indicator = group.querySelector('.cp-tab-indicator');
      if (!indicator) {
        indicator = document.createElement('span');
        indicator.className = 'cp-tab-indicator';
        indicator.setAttribute('aria-hidden', 'true');
        group.prepend(indicator);
      }
      const buttons = group.querySelectorAll('.cp-tab-btn');
      buttons.forEach((btn) => {
        btn.addEventListener('click', () => {
          buttons.forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); });
          btn.classList.add('active');
          btn.setAttribute('aria-selected', 'true');
          positionIndicator(group);
          const panelId = btn.getAttribute('data-tab-target');
          if (panelId) {
            const container = group.closest('[data-tab-container]') || document;
            container.querySelectorAll('.cp-tab-panel').forEach((p) => p.classList.toggle('active', p.id === panelId));
          }
          window.dispatchEvent(new CustomEvent('civic:tabchange', { detail: { target: panelId } }));
        });
      });
      requestAnimationFrame(() => positionIndicator(group));
      window.addEventListener('resize', () => positionIndicator(group));
    });
  }

  /* ------------------------------------------------------------------------
     6. Floating Animated PulseAI Mini-Guide (all pages except assistant/admin)
     ------------------------------------------------------------------------ */
  function initPulseFloatingWidget() {
    const path = (window.location.pathname || '').toLowerCase();
    if (path.endsWith('assistant.html') || path.endsWith('admin.html') || document.getElementById('adminSidebar')) return;
    if (!window.CivicMarkdown || !window.CivicAPI) return;

    const history = [];
    const widget = document.createElement('div');
    widget.className = 'pulse-widget-root';
    widget.innerHTML = `
      <div id="pulseGreetingTip" class="pulse-greeting-tip" role="status">Hi! Need help?</div>
      <button type="button" id="pulseFab" class="pulse-fab" aria-label="Open PulseAI quick guide" aria-expanded="false" aria-controls="pulseDrawer">
        ${CivicMarkdown.mascotHtml(36)}
        <span class="pulse-fab-label">PulseAI</span>
      </button>
      <section id="pulseDrawer" class="pulse-drawer" role="dialog" aria-label="PulseAI Quick Guide">
        <div class="pulse-drawer-header">
          <div style="display:flex;align-items:center;gap:0.6rem;">
            <span id="pulseDrawerMascot">${CivicMarkdown.mascotHtml(38)}</span>
            <div>
              <div style="font-weight:700;font-size:0.95rem;">PulseAI</div>
              <div style="font-size:0.72rem;color:var(--text-muted);" id="pulseDrawerStatus">● Online • 24×7 Civic Guide</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:0.35rem;">
            <button type="button" id="pulseOpenFullBtn" class="btn btn-secondary btn-sm" style="padding:0.28rem 0.55rem;font-size:0.74rem;">Open Full Chat ↗</button>
            <button type="button" id="pulseCloseDrawerBtn" class="icon-close-btn" aria-label="Close PulseAI"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
          </div>
        </div>
        <div id="pulseDrawerBody" class="pulse-drawer-body" aria-live="polite">
          <div class="pulse-msg assistant">
            <div class="pulse-bubble">
              <p>Hi! I'm <strong>PulseAI</strong>. Ask me anything about reporting issues, tracking tickets, emergency helplines, or customizing your profile.</p>
            </div>
          </div>
          <div class="pulse-chips">
            <button type="button" class="pulse-chip" data-pq="How do I register a complaint?">How do I register a complaint?</button>
            <button type="button" class="pulse-chip" data-pq="How can I track my complaint?">How can I track my complaint?</button>
            <button type="button" class="pulse-chip" data-pq="Where are emergency helplines?">Where are emergency helplines?</button>
            <button type="button" class="pulse-chip" data-pq="What is the resolution timeline?">What is the resolution timeline?</button>
          </div>
        </div>
        <form id="pulseDrawerForm" class="pulse-drawer-composer">
          <input type="text" id="pulseDrawerInput" class="form-control" maxlength="1000" placeholder="Ask PulseAI..." autocomplete="off" />
          <button type="submit" id="pulseDrawerSend" class="btn btn-primary btn-sm">Send</button>
        </form>
      </section>
    `;
    document.body.appendChild(widget);

    const fab = document.getElementById('pulseFab');
    const drawer = document.getElementById('pulseDrawer');
    const body = document.getElementById('pulseDrawerBody');
    const tip = document.getElementById('pulseGreetingTip');
    const closeBtn = document.getElementById('pulseCloseDrawerBtn');
    const openFullBtn = document.getElementById('pulseOpenFullBtn');
    const form = document.getElementById('pulseDrawerForm');
    const input = document.getElementById('pulseDrawerInput');
    const sendBtn = document.getElementById('pulseDrawerSend');
    const mascotEl = document.getElementById('pulseDrawerMascot').querySelector('.pulse-mascot-wrap');
    const fabMascot = fab.querySelector('.pulse-mascot-wrap');

    const triggerWave = (el) => {
      if (!el || isReducedMotion()) return;
      el.classList.remove('is-waving');
      void el.offsetWidth;
      el.classList.add('is-waving');
      setTimeout(() => el.classList.remove('is-waving'), 860);
    };

    // Greeting tooltip + periodic friendly wave (~7s)
    setTimeout(() => {
      if (!drawer.classList.contains('open') && !isReducedMotion()) {
        tip.classList.add('visible');
        triggerWave(fabMascot);
        setTimeout(() => tip.classList.remove('visible'), 3600);
      }
    }, 1500);
    const waveTimer = setInterval(() => {
      if (!drawer.classList.contains('open') && !isReducedMotion()) triggerWave(fabMascot);
    }, 7000);
    window.addEventListener('pagehide', () => clearInterval(waveTimer), { once: true });

    const setOpen = (on) => {
      drawer.classList.toggle('open', on);
      fab.setAttribute('aria-expanded', String(on));
      if (on) {
        tip.classList.remove('visible');
        triggerWave(mascotEl);
        setTimeout(() => input.focus(), 180);
      }
    };
    fab.addEventListener('click', () => setOpen(!drawer.classList.contains('open')));
    closeBtn.addEventListener('click', () => setOpen(false));

    openFullBtn.addEventListener('click', () => {
      try {
        if (history.length > 0) sessionStorage.setItem('pulseai_handoff_history', JSON.stringify(history));
      } catch {}
      window.location.href = 'assistant.html';
    });

    const append = (role, html) => {
      const d = document.createElement('div');
      d.className = `pulse-msg ${role}`;
      d.innerHTML = `<div class="pulse-bubble">${html}</div>`;
      body.appendChild(d);
      body.scrollTop = body.scrollHeight;
      return d;
    };

    const ask = async (raw) => {
      const q = (raw || '').trim();
      if (!q) return;
      const chipBox = body.querySelector('.pulse-chips');
      if (chipBox) chipBox.remove();
      append('user', `<p>${CivicUI.escapeHtml(q)}</p>`);
      input.value = '';
      sendBtn.disabled = true;
      if (mascotEl) mascotEl.classList.add('is-thinking');
      const typing = append('assistant', `<div class="typing-dots"><span></span><span></span><span></span></div>`);

      const res = await CivicAPI.chat(q, history.slice(-8));
      typing.remove();
      if (mascotEl) mascotEl.classList.remove('is-thinking');
      sendBtn.disabled = false;

      if (!res.ok || !res.data || !res.data.reply) {
        append('assistant', `<p>Sorry, I couldn't connect right now. Try again or visit <a href="helplines.html">Helplines</a>.</p>`);
        return;
      }

      const data = res.data;
      let html = '';
      if (data.emergencyBanner) {
        html += `<div class="emergency-bar" style="padding:0.45rem 0.65rem;font-size:0.78rem;margin-bottom:0.45rem;">${CivicMarkdown.render(data.emergencyBanner)}</div>`;
      }
      html += CivicMarkdown.render(data.reply);
      if (data.detectedIssue && data.detectedIssue.category) {
        const qs = new URLSearchParams({ category: data.detectedIssue.category, description: data.detectedIssue.description || q });
        if (data.detectedIssue.location) qs.set('location', data.detectedIssue.location);
        html += `<a class="autofill-cta" style="margin-top:0.45rem;font-size:0.78rem;" href="complaint.html?${qs.toString()}">Auto-Fill Complaint &rarr;</a>`;
      }
      append('assistant', html);

      history.push({ role: 'user', content: q });
      history.push({ role: 'assistant', content: data.reply });
      const statusEl = document.getElementById('pulseDrawerStatus');
      if (statusEl) {
        statusEl.textContent = (data.mode && data.mode.startsWith('gemini')) ? '● Online • 24×7 Civic Guide' : '● Quick Help Mode';
      }
    };

    form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
    widget.querySelectorAll('[data-pq]').forEach((b) => b.addEventListener('click', () => ask(b.getAttribute('data-pq'))));
  }

  function popElement(el) {
    if (!el || isReducedMotion()) return;
    el.classList.remove('cp-pop');
    void el.offsetWidth;
    el.classList.add('cp-pop');
  }

  window.CivicMotion = {
    pop: popElement,
    refreshTabs: () => document.querySelectorAll('.cp-tabs').forEach(positionIndicator)
  };

  document.addEventListener('DOMContentLoaded', () => {
    initOpeningIntro();
    initHeroVideo();
    initRipples();
    initClickRing();
    initHeaderPopovers();
    initSlidingTabs();
    initPulseFloatingWidget();
  });
})();
