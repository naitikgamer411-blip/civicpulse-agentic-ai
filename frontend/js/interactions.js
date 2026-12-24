/* ==========================================================================
   CivicPulse — Motion & Micro-Interactions JavaScript
   Handles:
     - Once-per-session snappy Opening Intro overlay (click to skip)
     - Origin-aware radial ripple wave on interactive controls
     - Soft click-ring pulse (throttled; skipped inside form fields)
     - Action feedback pop helper (window.CivicMotion.pop(el))
     - Sliding active tab indicator for .cp-tabs groups
     - Hero video graceful fallback under error or reduced-motion
   ========================================================================== */

(function () {
  'use strict';

  const prefersReduced = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ------------------------------------------------------------------------
     1. Opening Intro Overlay (Home only, once per session, click to skip)
     ------------------------------------------------------------------------ */
  function initOpeningIntro() {
    const overlay = document.getElementById('cpIntroOverlay');
    if (!overlay) return;

    const seenKey = 'civicpulse_intro_seen';
    if (prefersReduced() || sessionStorage.getItem(seenKey) === '1') {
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
     2. Hero 3D Video Graceful Fallback
     ------------------------------------------------------------------------ */
  function initHeroVideo() {
    const video = document.getElementById('heroBgVideo');
    if (!video) return;
    if (prefersReduced()) {
      video.pause();
      video.style.display = 'none';
      return;
    }
    video.addEventListener('error', () => {
      video.style.display = 'none';
    });
    const sources = video.querySelectorAll('source');
    let failedCount = 0;
    sources.forEach((src) => {
      src.addEventListener('error', () => {
        failedCount++;
        if (failedCount >= sources.length) {
          video.style.display = 'none';
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
     3. Origin-Aware Ripple Wave
     ------------------------------------------------------------------------ */
  const RIPPLE_SELECTOR = '.btn, .nav-link, .nav-admin-btn, .chip-btn, .action-card, .suggested-btn, .cp-tab-btn, .page-btn, .category-card';

  function initRipples() {
    document.addEventListener('pointerdown', (e) => {
      if (prefersReduced() || e.button !== 0) return;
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

  /* ------------------------------------------------------------------------
     4. Soft Global Click-Ring Pulse (throttled, skips form inputs)
     ------------------------------------------------------------------------ */
  function initClickRing() {
    let lastRing = 0;
    document.addEventListener('click', (e) => {
      if (prefersReduced()) return;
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
          buttons.forEach((b) => {
            b.classList.remove('active');
            b.setAttribute('aria-selected', 'false');
          });
          btn.classList.add('active');
          btn.setAttribute('aria-selected', 'true');
          positionIndicator(group);

          const panelId = btn.getAttribute('data-tab-target');
          if (panelId) {
            const container = group.closest('[data-tab-container]') || document;
            container.querySelectorAll('.cp-tab-panel').forEach((p) => {
              p.classList.toggle('active', p.id === panelId);
            });
          }
          window.dispatchEvent(new CustomEvent('civic:tabchange', { detail: { target: panelId } }));
        });
      });

      requestAnimationFrame(() => positionIndicator(group));
      window.addEventListener('resize', () => positionIndicator(group));
    });
  }

  /* ------------------------------------------------------------------------
     6. Action Feedback Pop Helper
     ------------------------------------------------------------------------ */
  function popElement(el) {
    if (!el || prefersReduced()) return;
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
    initSlidingTabs();
  });
})();
