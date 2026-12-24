/* ==========================================================================
   CivicPulse — AI Civic Assistant JavaScript
   Features:
     - Web Speech API Microphone Voice Input with live "Listening..." state
     - Automatic issue parsing (category + location + description extraction)
     - 1-click "Auto-Fill Complaint Form →" button into complaint.html
     - Instant Complaint ID lookup against CivicStore
   ========================================================================== */

(function () {
  'use strict';

  const WELCOME_HTML = `
    <p>Hello! I am the <strong>CivicPulse Guide</strong>.</p>
    <p>Describe or speak a civic problem (for example, <em>"There is a huge pothole near Connaught Place"</em>) and I will detect the category, estimate priority, and generate a <strong>1-click auto-fill link</strong> for the complaint form. You can also enter an ID like <code>SCG-2026-1047</code>.</p>
  `;

  function getTimeLabel() {
    return new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  }

  /* ------------------------------------------------------------------------
     Smart Issue Parser (Category + Location Extraction for Auto-Fill)
     ------------------------------------------------------------------------ */
  const CATEGORY_KEYWORDS = [
    { category: 'Waterlogging', terms: ['waterlog', 'waterlogging', 'flood', 'flooded', 'standing water', 'stagnant water', 'submerged'] },
    { category: 'Drainage', terms: ['drain', 'drainage', 'sewage', 'sewer', 'manhole', 'clogged', 'gutter'] },
    { category: 'Water Supply', terms: ['water supply', 'drinking water', 'no water', 'low pressure', 'pipeline', 'water pipe', 'leak', 'seepage', 'burst pipe'] },
    { category: 'Road and Potholes', terms: ['pothole', 'road', 'footpath', 'crater', 'crack', 'curb', 'asphalt', 'paving', 'highway'] },
    { category: 'Streetlights', terms: ['streetlight', 'street light', 'lamp', 'pole', 'dark road', 'flicker', 'light out', 'broken light'] },
    { category: 'Garbage', terms: ['garbage', 'trash', 'waste', 'bin', 'litter', 'dump', 'rubbish', 'smell', 'sanitation'] }
  ];

  function extractLocation(text) {
    const match = text.match(/\b(?:near|at|in|on|outside|opposite|along|beside|around)\s+([A-Za-z0-9][A-Za-z0-9\s,'#-]{2,48}?)(?:[.!?;]|$|\s+(?:that|which|is|are|has|have|since|and\s+it|causing))/i);
    if (match && match[1]) {
      return match[1].replace(/[.,]+$/, '').trim();
    }
    return '';
  }

  function detectIssueFromMessage(rawText) {
    const q = rawText.toLowerCase();
    // Skip pure questions like "how do I..." or "which category..."
    if (/^(how|what|which|when|where|can i|who)\b/i.test(rawText.trim())) {
      return null;
    }
    for (const entry of CATEGORY_KEYWORDS) {
      if (entry.terms.some((term) => q.includes(term))) {
        const location = extractLocation(rawText);
        return {
          category: entry.category,
          location,
          description: rawText.trim()
        };
      }
    }
    return null;
  }

  function buildReply(rawText) {
    const q = rawText.trim().toLowerCase();

    // 1. Complaint ID Lookup
    const idMatch = rawText.match(/SCG-\d{4}-\d+/i);
    if (idMatch) {
      const id = idMatch[0].toUpperCase();
      const rec = CivicStore.findById(id);
      if (rec) {
        const sla = CivicStore.getSlaInfo(rec);
        return `
          <p>Here is the current record for <code>${CivicUI.escapeHtml(rec.id)}</code>:</p>
          <ul>
            <li><strong>Category:</strong> ${CivicUI.escapeHtml(rec.category)} (${CivicUI.escapeHtml(rec.department)})</li>
            <li><strong>Location:</strong> ${CivicUI.escapeHtml(rec.location)}</li>
            <li><strong>Priority / SLA:</strong> ${CivicUI.escapeHtml(rec.priority)} • ${CivicUI.escapeHtml(sla.label)}</li>
            <li><strong>Status:</strong> ${CivicUI.escapeHtml(rec.status)}</li>
            <li><strong>Assigned Officer:</strong> ${CivicUI.escapeHtml(rec.assignedOfficer || 'Pending assignment')}</li>
          </ul>
          <p><a href="track.html?id=${encodeURIComponent(rec.id)}">Open full timeline &amp; details &rarr;</a></p>
        `;
      }
      return `
        <p>I could not find a complaint matching <code>${CivicUI.escapeHtml(id)}</code>.</p>
        <p>Try IDs such as <code>SCG-2026-1048</code>, <code>SCG-2026-1047</code>, or <code>SCG-2026-1046</code>, or visit <a href="track.html">Track Complaint</a>.</p>
      `;
    }

    // 2. Smart Problem Detection -> 1-Click Auto-Fill CTA
    const issue = detectIssueFromMessage(rawText);
    if (issue) {
      const prio = CivicStore.detectPriority(issue.category, issue.description);
      const dept = CivicStore.CATEGORY_DEPT_MAP[issue.category] || 'Municipal Operations';
      const qs = new URLSearchParams({
        category: issue.category,
        description: issue.description
      });
      if (issue.location) qs.set('location', issue.location);

      return `
        <p>I identified a civic issue you can report right away:</p>
        <ul>
          <li><strong>Detected Category:</strong> ${CivicUI.escapeHtml(issue.category)}</li>
          <li><strong>Suggested Department:</strong> ${CivicUI.escapeHtml(dept)}</li>
          <li><strong>Auto-Priority &amp; SLA:</strong> ${CivicUI.escapeHtml(prio.priority)} (${prio.slaHours}h target)</li>
          ${issue.location ? `<li><strong>Detected Location:</strong> ${CivicUI.escapeHtml(issue.location)}</li>` : ''}
        </ul>
        <a class="autofill-cta" href="complaint.html?${qs.toString()}">Auto-Fill Complaint Form &rarr;</a>
      `;
    }

    // 3. Workflow / FAQ Replies
    if (q.includes('register') || q.includes('submit') || q.includes('file')) {
      return `
        <p>To submit a complaint on CivicPulse:</p>
        <ul>
          <li>Open <a href="complaint.html">Register Complaint</a> (or describe the issue here for 1-click auto-fill).</li>
          <li>Select the closest category and verify the auto-priority / SLA preview.</li>
          <li>Enter the street address or click <strong>Use GPS</strong> to pin exact coordinates.</li>
          <li>If a duplicate exists nearby, you can <strong>Upvote (+1)</strong> it instead of creating a duplicate.</li>
        </ul>
      `;
    }

    if (q.includes('track') || q.includes('status')) {
      return `
        <p>You can track any complaint by its ID on the <a href="track.html">Track Complaint</a> page or by pasting the ID directly here (e.g., <code>SCG-2026-1047</code>).</p>
        <p>Resolved tickets also allow you to submit a <strong>1–5 star citizen satisfaction rating</strong>.</p>
      `;
    }

    if (q.includes('category') || q.includes('which') || q.includes('choose')) {
      return `
        <p>CivicPulse routes 7 municipal categories automatically:</p>
        <ul>
          <li><strong>Garbage:</strong> Waste buildup, overflowing bins &rarr; <em>Sanitation &amp; Waste</em></li>
          <li><strong>Road and Potholes:</strong> Potholes, cracks, curbs &rarr; <em>Roads &amp; Infrastructure</em></li>
          <li><strong>Water Supply:</strong> Low pressure, pipeline leaks &rarr; <em>Water Works</em></li>
          <li><strong>Drainage:</strong> Blocked drains, sewage backup &rarr; <em>Stormwater &amp; Drainage</em></li>
          <li><strong>Waterlogging:</strong> Standing water, flooding &rarr; <em>Stormwater &amp; Drainage</em></li>
          <li><strong>Streetlights:</strong> Dark or flickering poles &rarr; <em>Street Lighting &amp; Power</em></li>
          <li><strong>Other:</strong> Public signage &amp; general civic upkeep &rarr; <em>Municipal Operations</em></li>
        </ul>
      `;
    }

    if (q.includes('after') || q.includes('happen') || q.includes('workflow') || q.includes('sla')) {
      return `
        <p>Every submitted complaint enters our automated SLA workflow:</p>
        <ul>
          <li><strong>Auto-Priority:</strong> Urgent terms assign Critical (12h), High (24h), Medium (48h), or Low (72h) SLA deadlines.</li>
          <li><strong>Upvotes Escalate:</strong> Reports reaching 5+ citizen upvotes automatically escalate priority.</li>
          <li><strong>Officer Dispatch:</strong> Administrators assign field officers and log resolution notes inside the Command Centre.</li>
        </ul>
      `;
    }

    return `
      <p>Try describing a civic issue—like <em>"Broken streetlight at Lodhi Garden"</em> or <em>"Huge pothole near Connaught Place"</em>—and I will prepare a 1-click auto-filled complaint form. You can also enter an ID like <code>SCG-2026-1047</code> to check status.</p>
    `;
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

    const scrollToBottom = () => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    };

    const appendMessage = (role, htmlContent) => {
      const wrapper = document.createElement('div');
      wrapper.className = `chat-msg ${role}`;
      const avatarText = role === 'assistant' ? 'AI' : 'You';
      wrapper.innerHTML = `
        <div class="chat-avatar" aria-hidden="true">${avatarText}</div>
        <div>
          <div class="chat-bubble">${htmlContent}</div>
          <div class="chat-time">${getTimeLabel()}</div>
        </div>
      `;
      messagesEl.appendChild(wrapper);
      scrollToBottom();
      return wrapper;
    };

    const appendTyping = () => {
      const el = document.createElement('div');
      el.className = 'chat-msg assistant';
      el.innerHTML = `
        <div class="chat-avatar" aria-hidden="true">AI</div>
        <div class="chat-bubble">
          <div class="typing-dots" aria-label="Analyzing message">
            <span></span><span></span><span></span>
          </div>
        </div>
      `;
      messagesEl.appendChild(el);
      scrollToBottom();
      return el;
    };

    const sendQuestion = async (rawText) => {
      const text = rawText.trim();
      if (!text) return;

      appendMessage('user', `<p>${CivicUI.escapeHtml(text)}</p>`);
      input.value = '';
      sendBtn.disabled = true;
      input.disabled = true;

      const typing = appendTyping();
      const apiRes = await CivicAPI.chat(text);

      typing.remove();
      if (apiRes && apiRes.reply) {
        let html = `<p>${CivicUI.escapeHtml(apiRes.reply)}</p>`;
        if (apiRes.type === 'tracking' && apiRes.complaint) {
          html += `<p><a href="track.html?id=${encodeURIComponent(apiRes.complaint.id)}">Open full timeline &amp; details &rarr;</a></p>`;
        } else if (apiRes.type === 'autofill' && apiRes.detectedIssue) {
          const iss = apiRes.detectedIssue;
          const qs = new URLSearchParams({
            category: iss.category,
            description: iss.description
          });
          if (iss.location) qs.set('location', iss.location);
          html += `<a class="autofill-cta" href="complaint.html?${qs.toString()}">Auto-Fill Complaint Form &rarr;</a>`;
        }
        if (Array.isArray(apiRes.citations) && apiRes.citations.length > 0) {
          html += `<div class="citation-row">${apiRes.citations.map((c) => `<span class="policy-chip">${CivicUI.escapeHtml(c)}</span>`).join('')}</div>`;
        }
        appendMessage('assistant', html);
      } else {
        appendMessage('assistant', buildReply(text));
      }

      sendBtn.disabled = false;
      input.disabled = false;
      input.focus();
    };

    // Web Speech API Voice Input
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition = null;
    let isListening = false;

    const setListeningUi = (active) => {
      isListening = active;
      if (micBtn) {
        micBtn.classList.toggle('listening', active);
        micBtn.setAttribute('aria-pressed', String(active));
        micBtn.title = active ? 'Stop listening' : 'Speak your complaint (Voice Input)';
      }
      if (listeningBanner) {
        listeningBanner.classList.toggle('visible', active);
      }
    };

    if (micBtn) {
      if (!SpeechRecognition) {
        micBtn.addEventListener('click', () => {
          CivicUI.toast('Voice input requires a Web Speech API browser (Chrome or Edge). Please type your message instead.', 'warning');
        });
      } else {
        recognition = new SpeechRecognition();
        recognition.lang = 'en-IN';
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;

        recognition.onstart = () => {
          setListeningUi(true);
        };

        recognition.onresult = (event) => {
          let transcript = '';
          for (let i = 0; i < event.results.length; i++) {
            transcript += event.results[i][0].transcript;
          }
          input.value = transcript;
          if (event.results[event.results.length - 1].isFinal && transcript.trim()) {
            setListeningUi(false);
            sendQuestion(transcript.trim());
          }
        };

        recognition.onerror = (event) => {
          setListeningUi(false);
          if (event.error !== 'no-speech' && event.error !== 'aborted') {
            CivicUI.toast('Microphone access denied or unavailable. Please type your message.', 'warning');
          }
        };

        recognition.onend = () => {
          setListeningUi(false);
        };

        micBtn.addEventListener('click', () => {
          if (isListening) {
            recognition.stop();
            setListeningUi(false);
          } else {
            try {
              recognition.start();
            } catch {
              setListeningUi(false);
            }
          }
        });
      }
    }

    appendMessage('assistant', WELCOME_HTML);

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      sendQuestion(input.value);
    });

    document.querySelectorAll('[data-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendQuestion(btn.getAttribute('data-prompt'));
      });
    });

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        messagesEl.innerHTML = '';
        appendMessage('assistant', WELCOME_HTML);
        CivicUI.toast('Chat conversation cleared.', 'info');
      });
    }
  });
})();
