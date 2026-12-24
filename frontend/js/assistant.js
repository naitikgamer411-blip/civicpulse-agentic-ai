/* ==========================================================================
   CivicPulse — AI Civic Assistant JavaScript (Live Backend Only)
   - Exclusively calls relative /api/assistant/chat (no canned replies)
   - Sends last 8 turns of history for natural multi-turn context
   - Displays live mode badge, RAG/DB sources, 112 emergency banner & Govt-ID warning
   - Typing input always visible alongside optional Web Speech API mic
   ========================================================================== */

(function () {
  'use strict';

  const MAX_HISTORY_TURNS = 8;

  const WELCOME_HTML = `
    <p>Hello! I am the <strong>CivicPulse AI Guide</strong>, connected live to Google Gemini, our Municipal SLA Policy RAG knowledge base, and read-only SQLite status metrics.</p>
    <p>Ask any free-form civic question (English, Hindi, or Hinglish), check a Tracking ID like <code>SCG-2026-1042</code>, ask for live stats, or describe a problem for a <strong>1-click Auto-Fill link</strong>.</p>
  `;

  function getTimeLabel() {
    return new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  }

  function formatSafeMarkdown(rawText) {
    const escaped = CivicUI.escapeHtml(rawText || '');
    const lines = escaped.split(/\r?\n/);
    const out = [];
    let inList = false;
    const inline = (line) => line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');

    for (const line of lines) {
      const trimmed = line.trim();
      const bullet = trimmed.match(/^(?:[-*•])\s+(.+)$/);
      if (bullet) {
        if (!inList) { out.push('<ul>'); inList = true; }
        out.push(`<li>${inline(bullet[1])}</li>`);
      } else {
        if (inList) { out.push('</ul>'); inList = false; }
        if (trimmed) out.push(`<p>${inline(trimmed)}</p>`);
      }
    }
    if (inList) out.push('</ul>');
    return out.join('') || `<p>${inline(escaped)}</p>`;
  }

  function renderModeBadge(mode, fallbackReason) {
    if (!mode) return '';
    if (mode.startsWith('gemini')) {
      const label = mode === 'gemini+rag+db' ? 'Live Gemini + RAG + DB' : 'Live Gemini + RAG';
      return `<span class="assistant-mode-badge live">● ${label}</span>`;
    }
    if (mode === 'guardrail') {
      return `<span class="assistant-mode-badge fallback">🛡 Guardrail Active</span>`;
    }
    const extra = fallbackReason ? ` — ${CivicUI.escapeHtml(fallbackReason)}` : '';
    return `<span class="assistant-mode-badge fallback">▲ Fallback Mode${extra}</span>`;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const messagesEl = document.getElementById('chatMessages');
    const form = document.getElementById('chatForm');
    const input = document.getElementById('chatInput');
    const sendBtn = document.getElementById('chatSendBtn');
    const clearBtn = document.getElementById('clearChatBtn');
    const micBtn = document.getElementById('micBtn');
    const listeningBanner = document.getElementById('listeningBanner');
    if (!messagesEl || !form || !input) return;

    const history = [];
    const scrollBottom = () => { messagesEl.scrollTop = messagesEl.scrollHeight; };

    const appendMsg = (role, html, metaHtml = '', isError = false) => {
      const wrap = document.createElement('div');
      wrap.className = `chat-msg ${role}`;
      wrap.innerHTML = `
        <div class="chat-avatar" aria-hidden="true">${role === 'assistant' ? 'AI' : 'You'}</div>
        <div>
          <div class="chat-bubble${isError ? ' is-error' : ''}">${html}</div>
          <div class="assistant-meta-row"><span class="chat-time">${getTimeLabel()}</span>${metaHtml}</div>
        </div>
      `;
      messagesEl.appendChild(wrap);
      scrollBottom();
      return wrap;
    };

    const appendTyping = () => {
      const el = document.createElement('div');
      el.className = 'chat-msg assistant';
      el.innerHTML = `<div class="chat-avatar">AI</div><div class="chat-bubble"><div class="typing-dots"><span></span><span></span><span></span></div></div>`;
      messagesEl.appendChild(el);
      scrollBottom();
      return el;
    };

    const sendQuestion = async (rawText) => {
      const text = rawText.trim();
      if (!text) return;
      appendMsg('user', `<p>${CivicUI.escapeHtml(text)}</p>`);
      input.value = '';
      sendBtn.disabled = true;
      input.disabled = true;

      const typing = appendTyping();
      const res = await CivicAPI.chat(text, history.slice(-MAX_HISTORY_TURNS));
      typing.remove();

      if (!res.ok || !res.data || !res.data.reply) {
        const msg = res.error || 'Unable to reach /api/assistant/chat.';
        appendMsg(
          'assistant',
          `<p><strong>Backend Error:</strong> ${CivicUI.escapeHtml(msg)}</p>`,
          `<span class="assistant-mode-badge error">✕ Connection Error</span>`,
          true
        );
        sendBtn.disabled = false;
        input.disabled = false;
        input.focus();
        return;
      }

      const data = res.data;
      let html = '';
      if (data.emergencyBanner) {
        html += `<div class="emergency-bar" style="margin-bottom:0.65rem;padding:0.55rem 0.75rem;">${formatSafeMarkdown(data.emergencyBanner)}</div>`;
      }
      if (data.govtIdWarning) {
        html += `<div class="govt-id-warning">${CivicUI.escapeHtml(data.govtIdWarning)}</div>`;
      }
      html += formatSafeMarkdown(data.reply);

      if (data.type === 'tracking' && data.complaint && data.complaint.id) {
        html += `<p style="margin-top:0.5rem;"><a href="track.html?id=${encodeURIComponent(data.complaint.id)}">Open public timeline for ${CivicUI.escapeHtml(data.complaint.id)} &rarr;</a></p>`;
      }
      if (data.detectedIssue && data.detectedIssue.category) {
        const iss = data.detectedIssue;
        const qs = new URLSearchParams({ category: iss.category, description: iss.description || text });
        if (iss.location) qs.set('location', iss.location);
        html += `<a class="autofill-cta" href="complaint.html?${qs.toString()}">Auto-Fill Complaint Form &rarr;</a>`;
      }
      const sources = Array.isArray(data.sources) ? data.sources : [];
      if (sources.length > 0) {
        html += `<div class="citation-row">${sources.map((s) => `<span class="policy-chip">${CivicUI.escapeHtml(s)}</span>`).join('')}</div>`;
      }

      appendMsg('assistant', html, renderModeBadge(data.mode, data.fallbackReason), false);

      history.push({ role: 'user', content: text });
      history.push({ role: 'assistant', content: data.reply });
      while (history.length > MAX_HISTORY_TURNS) history.shift();

      sendBtn.disabled = false;
      input.disabled = false;
      input.focus();
    };

    // Optional Voice Input (never blocks typing)
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (micBtn) {
      if (!SpeechRec) {
        micBtn.addEventListener('click', () => CivicUI.toast('Voice input is not supported in this browser. You can type your message directly.', 'info'));
      } else {
        const rec = new SpeechRec();
        rec.lang = 'en-IN';
        rec.interimResults = true;
        let listening = false;
        const setUI = (on) => {
          listening = on;
          micBtn.classList.toggle('listening', on);
          micBtn.setAttribute('aria-pressed', String(on));
          listeningBanner.classList.toggle('visible', on);
        };
        rec.onstart = () => setUI(true);
        rec.onend = () => setUI(false);
        rec.onerror = () => {
          setUI(false);
          CivicUI.toast('Microphone permission denied or unavailable. Please type your message instead.', 'warning');
        };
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

    appendMsg('assistant', WELCOME_HTML);
    form.addEventListener('submit', (e) => { e.preventDefault(); sendQuestion(input.value); });
    document.querySelectorAll('[data-prompt]').forEach((b) => b.addEventListener('click', () => sendQuestion(b.getAttribute('data-prompt'))));
    if (clearBtn) clearBtn.addEventListener('click', () => { history.length = 0; messagesEl.innerHTML = ''; appendMsg('assistant', WELCOME_HTML); });
  });
})();
