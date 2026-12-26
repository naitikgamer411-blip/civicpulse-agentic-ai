/* ==========================================================================
   CivicPulse — PulseAI ChatGPT-Style Workspace JavaScript
   - Clean sidebar with Saved Chats (Pin, Rename, Share, Mark, Delete)
   - Bottom User Profile Footer (logged-in avatar & settings, or Guest prompt)
   - Animated PulseAI mascot avatar with thinking/waving states
   - Receives active conversation handoff from floating drawer (sessionStorage)
   - XSS-safe rich Markdown rendering (CivicMarkdown.render)
   ========================================================================== */

(function () {
  'use strict';

  const THREADS_KEY = 'pulseai_threads_v1';
  const MAX_HISTORY_TURNS = 8;

  function loadThreads() {
    try {
      const raw = JSON.parse(localStorage.getItem(THREADS_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.map((t) => ({
        id: String(t.id || 'th_' + Date.now()),
        title: String(t.title || 'Civic Chat'),
        messages: Array.isArray(t.messages) ? t.messages : [],
        pinned: Boolean(t.pinned),
        marked: Boolean(t.marked),
        updatedAt: Number(t.updatedAt) || 0,
      }));
    } catch {
      return [];
    }
  }

  function saveThreads(threads) {
    try { localStorage.setItem(THREADS_KEY, JSON.stringify(threads.slice(0, 25))); } catch {}
  }

  function sortThreads(threads) {
    return [...threads].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  async function copyText(str) {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = str;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch {
        return false;
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const stream = document.getElementById('chatMessages');
    const inner = document.getElementById('chatStreamInner');
    const form = document.getElementById('chatForm');
    const input = document.getElementById('chatInput');
    const sendBtn = document.getElementById('chatSendBtn');
    const clearBtn = document.getElementById('clearChatBtn');
    const newChatBtn = document.getElementById('newChatBtn');
    const toggleSidebarBtn = document.getElementById('toggleSidebarBtn');
    const sidebar = document.getElementById('pulseSidebar');
    const savedList = document.getElementById('savedChatsList');
    const profileFooter = document.getElementById('sidebarProfileFooter');
    const headerMascotSlot = document.getElementById('pulseHeaderMascot');
    const statusLabel = document.getElementById('pulseOnlineStatus');
    const micBtn = document.getElementById('micBtn');
    const listeningBanner = document.getElementById('listeningBanner');
    if (!inner || !form || !input) return;

    if (headerMascotSlot) headerMascotSlot.innerHTML = CivicMarkdown.mascotHtml(34);
    const getHeaderMascot = () => headerMascotSlot && headerMascotSlot.querySelector('.pulse-mascot-wrap');

    let threads = sortThreads(loadThreads());
    let activeThreadId = null;
    let history = [];
    let openMenuEl = null;
    let openMenuThreadId = null;

    const closeRowMenu = () => {
      if (openMenuEl) {
        openMenuEl.remove();
        openMenuEl = null;
      }
      openMenuThreadId = null;
      if (savedList) {
        savedList.querySelectorAll('.chatgpt-history-row.menu-open').forEach((r) => r.classList.remove('menu-open'));
      }
    };

    document.addEventListener('click', (e) => {
      if (!openMenuEl) return;
      if (e.target.closest('.chat-row-menu') || e.target.closest('.chat-row-more-btn')) return;
      closeRowMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && openMenuEl) closeRowMenu();
    });

    /* ------------------------------------------------------------------
       Bottom Sidebar Profile Footer (Logged-in vs Guest)
       ------------------------------------------------------------------ */
    const renderProfileFooter = (user) => {
      if (!profileFooter) return;
      if (user) {
        const name = CivicUI.escapeHtml(user.displayName || user.fullName || 'Citizen');
        const sub = CivicUI.escapeHtml(user.wardArea ? `Citizen • ${user.wardArea}` : 'Citizen');
        profileFooter.innerHTML = `
          <div class="sidebar-profile-card">
            <a href="profile.html" class="sidebar-profile-main" aria-label="Open your profile">
              <span class="sidebar-profile-avatar">${CivicAvatar.renderInner(user, 36)}</span>
              <span class="sidebar-profile-meta">
                <span class="sidebar-profile-name">${name}</span>
                <span class="sidebar-profile-sub">${sub}</span>
              </span>
            </a>
            <a href="profile.html" class="sidebar-profile-gear" aria-label="Profile settings" title="Profile &amp; Settings">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>
            </a>
          </div>
        `;
      } else {
        profileFooter.innerHTML = `
          <a href="profile.html" class="sidebar-profile-card is-guest" aria-label="Sign in to sync chats">
            <span class="sidebar-profile-avatar">${CivicAvatar.renderInner(null, 36)}</span>
            <span class="sidebar-profile-meta">
              <span class="sidebar-profile-name">Guest Citizen</span>
              <span class="sidebar-profile-sub">Sign in to sync chats</span>
            </span>
            <span class="sidebar-profile-chevron" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </a>
        `;
      }
    };

    const syncProfileFooter = async () => {
      const token = CivicAuth.getCitizenToken();
      const cached = token ? CivicAuth.getCitizenUser() : null;
      renderProfileFooter(cached);
      if (!token) return;
      const res = await CivicAPI.citizenMe();
      if (res.ok && res.data && res.data.user) {
        CivicAuth.setCitizenSession(token, res.data.user);
        CivicAuth.syncNav();
        renderProfileFooter(res.data.user);
      } else if (res.status === 401) {
        CivicAuth.clearCitizenSession();
        CivicAuth.syncNav();
        renderProfileFooter(null);
      }
    };

    const scrollBottom = () => { if (stream) stream.scrollTop = stream.scrollHeight; };

    const startInlineRename = (thread, rowEl) => {
      closeRowMenu();
      const titleBtn = rowEl.querySelector('.chatgpt-history-select');
      if (!titleBtn) return;
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'chat-rename-input';
      inp.value = thread.title;
      inp.maxLength = 60;
      inp.setAttribute('aria-label', 'Rename chat');
      titleBtn.replaceWith(inp);
      inp.focus();
      inp.select();

      let done = false;
      const commit = () => {
        if (done) return;
        done = true;
        const val = inp.value.trim();
        if (val && val !== thread.title) {
          thread.title = val;
          saveThreads(threads);
          CivicUI.toast('Chat renamed.', 'success');
        }
        renderSidebar();
      };
      const cancel = () => {
        if (done) return;
        done = true;
        renderSidebar();
      };
      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
        if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
      });
      inp.addEventListener('blur', commit);
    };

    const openRowActionMenu = (thread, rowEl, anchorBtn) => {
      const wasSame = openMenuThreadId === thread.id;
      closeRowMenu();
      if (wasSame) return;

      openMenuThreadId = thread.id;
      rowEl.classList.add('menu-open');

      const menu = document.createElement('div');
      menu.className = 'chat-row-menu';
      menu.setAttribute('role', 'menu');
      menu.innerHTML = `
        <button type="button" class="chat-row-menu-item" role="menuitem" data-act="pin">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
          <span>${thread.pinned ? 'Unpin' : 'Pin'}</span>
        </button>
        <button type="button" class="chat-row-menu-item" role="menuitem" data-act="rename">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
          <span>Rename</span>
        </button>
        <button type="button" class="chat-row-menu-item" role="menuitem" data-act="share">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98"/></svg>
          <span>Share</span>
        </button>
        <button type="button" class="chat-row-menu-item" role="menuitem" data-act="mark">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
          <span>${thread.marked ? 'Unmark' : 'Mark'}</span>
        </button>
        <div class="chat-row-menu-sep"></div>
        <button type="button" class="chat-row-menu-item danger" role="menuitem" data-act="delete">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          <span>Delete</span>
        </button>
      `;
      document.body.appendChild(menu);

      // Position cleanly without clipping inside scroll container
      const rect = anchorBtn.getBoundingClientRect();
      const mw = 158;
      const mh = menu.offsetHeight || 200;
      let left = Math.min(rect.left + 4, window.innerWidth - mw - 12);
      if (left < 12) left = 12;
      let top = rect.bottom + 6;
      if (top + mh > window.innerHeight - 12) top = Math.max(12, rect.top - mh - 6);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      openMenuEl = menu;

      menu.querySelectorAll('[data-act]').forEach((itemBtn) => {
        itemBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          const act = itemBtn.getAttribute('data-act');
          if (act === 'pin') {
            thread.pinned = !thread.pinned;
            threads = sortThreads(threads);
            saveThreads(threads);
            closeRowMenu();
            renderSidebar();
            CivicUI.toast(thread.pinned ? 'Chat pinned to top.' : 'Chat unpinned.', 'info');
          } else if (act === 'rename') {
            startInlineRename(thread, rowEl);
          } else if (act === 'share') {
            const transcript = [`PulseAI Chat: ${thread.title}`, '---', ...thread.messages.map((m) => `${m.role === 'user' ? 'You' : 'PulseAI'}: ${m.content}`)].join('\n\n');
            const ok = await copyText(transcript);
            closeRowMenu();
            CivicUI.toast(ok ? 'Chat copied to clipboard' : 'Could not copy chat right now.', ok ? 'success' : 'warning');
          } else if (act === 'mark') {
            thread.marked = !thread.marked;
            saveThreads(threads);
            closeRowMenu();
            renderSidebar();
            CivicUI.toast(thread.marked ? 'Chat marked.' : 'Mark removed.', 'info');
          } else if (act === 'delete') {
            threads = threads.filter((x) => x.id !== thread.id);
            saveThreads(threads);
            closeRowMenu();
            if (activeThreadId === thread.id) {
              activeThreadId = null;
              history = [];
              renderWelcome();
            }
            renderSidebar();
            CivicUI.toast('Chat deleted.', 'info');
          }
        });
      });
    };

    const renderSidebar = () => {
      if (!savedList) return;
      threads = sortThreads(threads);
      if (!threads.length) {
        savedList.innerHTML = `<div style="font-size:0.78rem;color:var(--text-muted);padding:0.35rem 0.5rem;">No saved chats yet.</div>`;
        return;
      }
      savedList.innerHTML = threads.map((t) => `
        <div class="chatgpt-history-row${t.id === activeThreadId ? ' active' : ''}${t.pinned ? ' is-pinned' : ''}${t.marked ? ' is-marked' : ''}" data-row-tid="${CivicUI.escapeHtml(t.id)}">
          <button type="button" class="chatgpt-history-select" data-tid="${CivicUI.escapeHtml(t.id)}" title="${CivicUI.escapeHtml(t.title)}">
            ${t.pinned ? '<span class="chat-pin-ico" aria-label="Pinned"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M16 3a1 1 0 0 1 .7 1.7L15 6.4V10l2.4 2.4a1 1 0 0 1 .3.7v.9a1 1 0 0 1-1 1h-3.7v6l-1 1-1-1v-6H7.3a1 1 0 0 1-1-1v-.9a1 1 0 0 1 .3-.7L9 10V6.4L7.3 4.7A1 1 0 0 1 8 3h8z"/></svg></span>' : ''}
            ${t.marked ? '<span class="chat-mark-dot" aria-label="Marked"></span>' : ''}
            <span class="chat-row-title">${CivicUI.escapeHtml(t.title)}</span>
          </button>
          <button type="button" class="chat-row-more-btn" data-more-tid="${CivicUI.escapeHtml(t.id)}" aria-label="Chat actions" title="More options">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
          </button>
        </div>
      `).join('');

      savedList.querySelectorAll('[data-tid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          closeRowMenu();
          const found = threads.find((x) => x.id === btn.getAttribute('data-tid'));
          if (!found) return;
          activeThreadId = found.id;
          history = [...found.messages];
          renderConversation();
          renderSidebar();
          if (sidebar) sidebar.classList.remove('open');
        });
      });
      savedList.querySelectorAll('[data-more-tid]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const tid = btn.getAttribute('data-more-tid');
          const found = threads.find((x) => x.id === tid);
          const rowEl = btn.closest('.chatgpt-history-row');
          if (found && rowEl) openRowActionMenu(found, rowEl, btn);
        });
      });
    };

    const persistCurrentThread = (firstPrompt) => {
      if (!history.length) return;
      const now = Date.now();
      if (!activeThreadId) {
        activeThreadId = 'th_' + now;
        threads.unshift({ id: activeThreadId, title: (firstPrompt || 'Civic Chat').slice(0, 38), messages: [...history], pinned: false, marked: false, updatedAt: now });
      } else {
        const idx = threads.findIndex((t) => t.id === activeThreadId);
        if (idx !== -1) {
          threads[idx].messages = [...history];
          threads[idx].updatedAt = now;
        } else {
          threads.unshift({ id: activeThreadId, title: (firstPrompt || 'Civic Chat').slice(0, 38), messages: [...history], pinned: false, marked: false, updatedAt: now });
        }
      }
      threads = sortThreads(threads);
      saveThreads(threads);
      renderSidebar();
    };

    const renderWelcome = () => {
      inner.innerHTML = `
        <div class="chatgpt-welcome">
          <div style="display:flex;justify-content:center;margin-bottom:0.85rem;">${CivicMarkdown.mascotHtml(88, 'is-waving')}</div>
          <h1 style="font-size:1.75rem;margin-bottom:0.4rem;">Hi! I'm PulseAI</h1>
          <p style="color:var(--text-secondary);max-width:480px;margin:0 auto;">Your 24&times;7 guide for filing complaints, checking status updates, finding emergency helplines, and customizing your profile.</p>
          <div class="chatgpt-starter-grid">
            <button type="button" class="chatgpt-starter-card" data-starter="How do I register a civic complaint?"><strong>File a Complaint</strong><br/><span style="font-size:0.78rem;color:var(--text-muted);">Step-by-step reporting help</span></button>
            <button type="button" class="chatgpt-starter-card" data-starter="How can I track my complaint SCG-2026-1042?"><strong>Track a Ticket</strong><br/><span style="font-size:0.78rem;color:var(--text-muted);">Look up live status &amp; updates</span></button>
            <button type="button" class="chatgpt-starter-card" data-starter="Where can I find emergency helpline numbers?"><strong>Emergency Helplines</strong><br/><span style="font-size:0.78rem;color:var(--text-muted);">Verified 112, 101, 108 &amp; utility numbers</span></button>
            <button type="button" class="chatgpt-starter-card" data-starter="Meri gali mein street light band hai, kya karu?"><strong>Chat in Hinglish</strong><br/><span style="font-size:0.78rem;color:var(--text-muted);">English, Hindi, or Hinglish</span></button>
          </div>
        </div>
      `;
      inner.querySelectorAll('[data-starter]').forEach((b) => b.addEventListener('click', () => sendQuestion(b.getAttribute('data-starter'))));
    };

    const appendMsg = (role, html, rawCopyText = '') => {
      const welcome = inner.querySelector('.chatgpt-welcome');
      if (welcome) welcome.remove();
      const wrap = document.createElement('div');
      wrap.className = `chat-msg ${role}`;
      const avatar = role === 'assistant'
        ? CivicMarkdown.mascotHtml(32)
        : '';
      const copyIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
      const checkIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
      const actionsRow = role === 'assistant' && rawCopyText
        ? `<div class="assistant-meta-row"><button type="button" class="pulse-copy-icon-btn" title="Copy reply" aria-label="Copy reply">${copyIcon}</button></div>`
        : '';
      wrap.innerHTML = role === 'assistant'
        ? `${avatar}<div class="assistant-prose-col"><div class="chat-bubble assistant-prose">${html}</div>${actionsRow}</div>`
        : `<div class="chat-bubble">${html}</div>`;
      const cb = wrap.querySelector('.pulse-copy-icon-btn');
      if (cb) {
        cb.addEventListener('click', async () => {
          const ok = await copyText(rawCopyText);
          if (ok) {
            cb.innerHTML = checkIcon;
            cb.classList.add('is-copied');
            setTimeout(() => { cb.innerHTML = copyIcon; cb.classList.remove('is-copied'); }, 1400);
          }
        });
      }
      inner.appendChild(wrap);
      scrollBottom();
      return wrap;
    };

    const renderConversation = () => {
      inner.innerHTML = '';
      if (!history.length) { renderWelcome(); return; }
      history.forEach((m) => {
        if (m.role === 'user') appendMsg('user', `<p>${CivicUI.escapeHtml(m.content)}</p>`);
        else appendMsg('assistant', CivicMarkdown.render(m.content), m.content, m.mode || 'online');
      });
    };

    const sendQuestion = async (rawText) => {
      const text = (rawText || '').trim();
      if (!text) return;
      const firstInThread = history.length === 0 ? text : '';
      appendMsg('user', `<p>${CivicUI.escapeHtml(text)}</p>`);
      input.value = '';
      input.style.height = 'auto';
      sendBtn.disabled = true;
      input.disabled = true;
      const hm = getHeaderMascot();
      if (hm) hm.classList.add('is-thinking');
      const typing = appendMsg('assistant', `<div class="typing-dots"><span></span><span></span><span></span></div>`);

      const res = await CivicAPI.chat(text, history.slice(-MAX_HISTORY_TURNS));
      typing.remove();
      if (hm) hm.classList.remove('is-thinking');
      sendBtn.disabled = false;
      input.disabled = false;

      if (!res.ok || !res.data || !res.data.reply) {
        appendMsg('assistant', `<p>I couldn't reach the service right now. Please try again shortly or visit <a href="helplines.html" class="pulse-inline-link">Helplines</a>.</p>`, '', 'fallback');
        input.focus();
        return;
      }

      const data = res.data;
      let html = '';
      if (data.emergencyBanner) {
        html += `<div class="emergency-bar" style="margin-bottom:0.65rem;padding:0.55rem 0.75rem;">${CivicMarkdown.render(data.emergencyBanner)}</div>`;
      }
      if (data.govtIdWarning) {
        html += `<div class="govt-id-warning">${CivicUI.escapeHtml(data.govtIdWarning)}</div>`;
      }
      html += CivicMarkdown.render(data.reply);
      if (data.detectedIssue && data.detectedIssue.category) {
        const iss = data.detectedIssue;
        const qs = new URLSearchParams({ category: iss.category, description: iss.description || text });
        if (iss.location) qs.set('location', iss.location);
        html += `<a class="autofill-cta" href="complaint.html?${qs.toString()}">Auto-Fill Complaint Form &rarr;</a>`;
      }

      const friendlyMode = (data.mode && data.mode.startsWith('gemini')) ? 'online' : 'fallback';
      if (statusLabel) statusLabel.textContent = '● Online • 24×7 Civic Guide';
      appendMsg('assistant', html, data.reply, friendlyMode);

      history.push({ role: 'user', content: text });
      history.push({ role: 'assistant', content: data.reply, mode: friendlyMode });
      persistCurrentThread(firstInThread);
      input.focus();
    };

    // Check handoff conversation from floating PulseAI drawer
    try {
      const handoff = sessionStorage.getItem('pulseai_handoff_history');
      if (handoff) {
        sessionStorage.removeItem('pulseai_handoff_history');
        const parsed = JSON.parse(handoff);
        if (Array.isArray(parsed) && parsed.length > 0) {
          history = parsed;
          persistCurrentThread(parsed[0].content || 'Quick Guide Chat');
        }
      }
    } catch {}

    renderSidebar();
    renderConversation();
    syncProfileFooter();

    // Auto-grow textarea; Enter sends, Shift+Enter newline
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, 150)}px`;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendQuestion(input.value);
      }
    });
    form.addEventListener('submit', (e) => { e.preventDefault(); sendQuestion(input.value); });

    const startFresh = () => {
      closeRowMenu();
      activeThreadId = null;
      history = [];
      renderWelcome();
      renderSidebar();
      if (sidebar) sidebar.classList.remove('open');
    };
    if (newChatBtn) newChatBtn.addEventListener('click', startFresh);
    if (clearBtn) clearBtn.addEventListener('click', startFresh);
    if (toggleSidebarBtn && sidebar) toggleSidebarBtn.addEventListener('click', () => sidebar.classList.toggle('open'));

    // Optional Voice Input
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (micBtn) {
      if (!SpeechRec) {
        micBtn.addEventListener('click', () => CivicUI.toast('Voice input is unavailable in this browser. You can type directly.', 'info'));
      } else {
        const rec = new SpeechRec();
        rec.lang = 'en-IN';
        rec.interimResults = true;
        let listening = false;
        const setUI = (on) => {
          listening = on;
          micBtn.classList.toggle('listening', on);
          micBtn.setAttribute('aria-pressed', String(on));
          if (listeningBanner) listeningBanner.classList.toggle('visible', on);
        };
        rec.onstart = () => setUI(true);
        rec.onend = () => setUI(false);
        rec.onerror = () => { setUI(false); CivicUI.toast('Microphone permission denied. You can type your message instead.', 'warning'); };
        rec.onresult = (ev) => {
          let t = '';
          for (let i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript;
          input.value = t;
          if (ev.results[ev.results.length - 1].isFinal && t.trim()) { setUI(false); sendQuestion(t.trim()); }
        };
        micBtn.addEventListener('click', () => {
          if (listening) { rec.stop(); setUI(false); }
          else { try { rec.start(); } catch { setUI(false); } }
        });
      }
    }
  });
})();
