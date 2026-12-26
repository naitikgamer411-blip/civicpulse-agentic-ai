/* ==========================================================================
   CivicPulse — Full Citizen Profile & 3-Mode Avatar/Image Studio JavaScript
   - Editable profile info, cover themes, language, notification preferences
   - Change Password, Export My Data (JSON), Typed DELETE Account
   - 3-Tab Avatar Studio:
       1. Upload & Edit Photo (<canvas> drag-to-pan, Zoom 1x-2.5x, Rotate 90°, 512x512 export)
       2. 10 Built-in Preset SVG Avatars + gradient & ring color
       3. Custom 1-2 char Initials + mini badge icon + gradient & ring color
   - Immediately syncs Navbar Avatar & Account Dropdown across the site
   ========================================================================== */

(function () {
  'use strict';

  const RING_COLORS = ['#3b82f6', '#06b6d4', '#10b981', '#f59e0b', '#f43f5e', '#8b5cf6', '#64748b', '#ffffff'];

  document.addEventListener('DOMContentLoaded', () => {
    const authView = document.getElementById('authView');
    const profileView = document.getElementById('profileView');
    if (!authView || !profileView) return;

    const errEl = document.getElementById('authError');
    const brandMascotSlot = document.getElementById('authBrandMascot');
    if (brandMascotSlot && window.CivicMarkdown) brandMascotSlot.innerHTML = CivicMarkdown.mascotHtml(60, 'is-waving');
    if (window.CivicPasswordUI) CivicPasswordUI.initEyeToggles();

    let currentUser = null;
    let verifiedPhone = '';
    let resetTokenVal = '';
    let selectedCover = 'ocean';
    let studioState = { mode: 'initials', preset_id: 'citizen-1', gradient: 'ocean', ring_color: '#3b82f6', initials: 'CP', badge_icon: 'none' };

    // Cropper state
    let cropImg = null;
    let cropZoom = 1;
    let cropRot = 0;
    let cropX = 0;
    let cropY = 0;
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;

    const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.classList.add('visible'); } };
    const clearErr = () => { if (errEl) { errEl.textContent = ''; errEl.classList.remove('visible'); } };

    const syncUserHeader = (user, stats) => {
      currentUser = user;
      CivicAuth.setCitizenSession(CivicAuth.getCitizenToken(), user);
      const cover = document.getElementById('profCoverBanner');
      if (cover) cover.style.background = CivicAvatar.COVER_THEMES[user.coverTheme] || CivicAvatar.COVER_THEMES.ocean;
      const slot = document.getElementById('profAvatarSlot');
      if (slot) slot.innerHTML = CivicAvatar.renderInner(user, 92);
      document.getElementById('profDisplayHeading').textContent = user.displayName || user.fullName || 'Citizen';
      document.getElementById('profHandle').textContent = user.username ? `@${user.username}` : user.email;
      document.getElementById('profWardBadge').textContent = user.wardArea ? `• ${user.wardArea}` : '';
      document.getElementById('profMemberSince').textContent = user.createdAt ? `• Joined ${CivicUI.formatDate(user.createdAt)}` : '';
      if (stats) {
        document.getElementById('profStatTotal').textContent = String(stats.total || 0);
        document.getElementById('profStatActive').textContent = String(stats.in_progress || 0);
        document.getElementById('profStatResolved').textContent = String(stats.resolved || 0);
      }
    };

    const fillForm = (user) => {
      selectedCover = user.coverTheme || 'ocean';
      studioState = { ...(user.avatarStyle || studioState) };
      document.getElementById('editFullName').value = user.fullName || '';
      document.getElementById('editDisplayName').value = user.displayName || user.fullName || '';
      document.getElementById('editUsername').value = user.username || '';
      document.getElementById('editWard').value = user.wardArea || '';
      document.getElementById('editPhone').value = user.phoneOptional || '';
      document.getElementById('editLanguage').value = user.preferredLanguage || 'English';
      document.getElementById('editDefaultAddr').value = user.defaultAddress || '';
      document.getElementById('editBio').value = user.bio || '';
      document.getElementById('bioCharCount').textContent = `${(user.bio || '').length} / 160`;
      document.getElementById('prefNotifyEmail').checked = user.notifyEmail !== false;
      document.getElementById('prefNotifyResolution').checked = user.notifyResolution !== false;
      renderCoverSwatches();
    };

    const renderCoverSwatches = () => {
      const box = document.getElementById('coverSwatchGrid');
      if (!box) return;
      box.innerHTML = Object.entries(CivicAvatar.COVER_THEMES).map(([key, grad]) =>
        `<button type="button" class="cover-swatch${selectedCover === key ? ' active' : ''}" data-cover="${key}" style="background:${grad};" title="${key}" aria-label="Cover theme ${key}"></button>`
      ).join('');
      box.querySelectorAll('[data-cover]').forEach((b) => b.addEventListener('click', () => {
        selectedCover = b.getAttribute('data-cover');
        document.getElementById('profCoverBanner').style.background = CivicAvatar.COVER_THEMES[selectedCover];
        renderCoverSwatches();
      }));
    };

    const renderComplaints = (complaints) => {
      document.getElementById('profComplaintCount').textContent = String((complaints || []).length);
      const listEl = document.getElementById('myComplaintsList');
      if (!complaints || complaints.length === 0) {
        listEl.innerHTML = `<p style="color:var(--text-muted);font-size:0.9rem;">No complaints linked to your account yet. <a href="complaint.html">Register your first complaint &rarr;</a></p>`;
        return;
      }
      listEl.innerHTML = complaints.map((c) => `
        <div class="card" style="margin-bottom:var(--space-4);">
          <div class="card-body">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
              <div>
                <div class="table-id">${CivicUI.escapeHtml(c.id)}</div>
                <h3 style="font-size:1rem;margin-top:2px;">${CivicUI.escapeHtml(c.title)}</h3>
                <div style="font-size:0.82rem;color:var(--text-muted);margin-top:2px;">${CivicUI.escapeHtml(c.category)} • ${CivicUI.escapeHtml(c.location)}</div>
              </div>
              <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
                ${CivicUI.getStatusBadge(c.status)}
                ${CivicUI.getPriorityBadge(c.priority)}
                ${CivicUI.getSlaBadge(c.sla)}
              </div>
            </div>
            <p style="font-size:0.88rem;color:var(--text-secondary);margin-top:0.65rem;">${CivicUI.escapeHtml(c.description)}</p>
            ${c.resolutionNote ? `<div class="resolution-callout" style="margin-top:0.65rem;"><div class="resolution-callout-label">Latest Official Update</div><div>${CivicUI.escapeHtml(c.resolutionNote)}</div></div>` : ''}
            ${c.hasPhoto ? `<div id="ownerPhoto-${CivicUI.escapeHtml(c.id)}" style="margin-top:0.65rem;"></div>` : ''}
            <div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.85rem;">
              <a href="track.html?id=${encodeURIComponent(c.id)}" class="btn btn-secondary btn-sm">View Timeline</a>
              <button type="button" class="btn btn-secondary btn-sm" data-receipt-id="${CivicUI.escapeHtml(c.id)}">Download Receipt (.txt)</button>
            </div>
          </div>
        </div>
      `).join('');

      const token = CivicAuth.getCitizenToken();
      complaints.forEach(async (c) => {
        if (c.photoUrl) {
          const blobUrl = await CivicAPI.fetchProtectedBlobUrl(c.photoUrl, token);
          const slot = document.getElementById(`ownerPhoto-${c.id}`);
          if (slot && blobUrl) slot.innerHTML = `<img src="${blobUrl}" alt="Attached evidence" class="owner-photo-thumb" />`;
        }
      });
      listEl.querySelectorAll('[data-receipt-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = complaints.find((x) => x.id === btn.getAttribute('data-receipt-id'));
          if (found) CivicUI.downloadReceiptTxt(found);
        });
      });
    };

    const applyAuthModeFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const mode = (params.get('mode') || params.get('tab') || '').toLowerCase();
      const targetId = mode === 'signup' ? 'tabSignup' : mode === 'forgot' ? 'tabForgot' : mode === 'login' ? 'tabLogin' : '';
      if (!targetId) return;
      const btn = document.querySelector(`[data-tab-target="${targetId}"]`);
      if (btn) btn.click();
    };

    const loadProfile = async () => {
      if (!CivicAuth.getCitizenToken()) {
        authView.style.display = '';
        profileView.style.display = 'none';
        if (window.CivicMotion) window.CivicMotion.refreshTabs();
        applyAuthModeFromUrl();
        return;
      }
      const res = await CivicAPI.citizenMe();
      if (!res.ok || !res.data) {
        CivicAuth.clearCitizenSession();
        authView.style.display = '';
        profileView.style.display = 'none';
        applyAuthModeFromUrl();
        return;
      }
      authView.style.display = 'none';
      profileView.style.display = 'block';
      syncUserHeader(res.data.user, res.data.stats);
      fillForm(res.data.user);
      renderComplaints(res.data.complaints || []);
      if (window.CivicMotion) window.CivicMotion.refreshTabs();
      if (window.location.hash === '#complaints') {
        const b = document.getElementById('profTabComplaintsBtn');
        if (b) b.click();
      }
    };

    // Auth forms
    document.getElementById('citizenLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      clearErr();
      const res = await CivicAPI.citizenLogin(document.getElementById('citLoginEmail').value.trim(), document.getElementById('citLoginPassword').value);
      if (!res.ok) { showErr(res.error || 'Invalid email or password.'); return; }
      CivicAuth.setCitizenSession(res.data.token, res.data.user);
      CivicUI.toast('Signed in to CivicPulse.', 'success');
      loadProfile();
    });

    // Live Indian Phone validation, OTP Verification, Password Strength & Suggest Strong Password
    const phoneInput = document.getElementById('citPhone');
    const phoneErr = document.getElementById('citPhoneError');
    const phoneVerifiedPill = document.getElementById('phoneVerifiedPill');
    const sendPhoneOtpBtn = document.getElementById('sendPhoneOtpBtn');
    const phoneOtpBox = document.getElementById('phoneOtpBox');
    const phoneOtpNotice = document.getElementById('phoneOtpNotice');
    const phoneOtpInput = document.getElementById('phoneOtpInput');
    const verifyPhoneOtpBtn = document.getElementById('verifyPhoneOtpBtn');

    const checkPhoneInline = (inputEl, errBox) => {
      const val = (inputEl.value || '').trim();
      if (!val) {
        inputEl.classList.remove('is-invalid');
        if (errBox) { errBox.textContent = ''; errBox.classList.remove('visible'); }
        return true;
      }
      if (!CivicPhone.isValid(val)) {
        inputEl.classList.add('is-invalid');
        if (errBox) { errBox.textContent = CivicPhone.errorMessage; errBox.classList.add('visible'); }
        return false;
      }
      inputEl.classList.remove('is-invalid');
      if (errBox) { errBox.textContent = ''; errBox.classList.remove('visible'); }
      return true;
    };

    if (phoneInput) {
      phoneInput.addEventListener('input', () => {
        verifiedPhone = '';
        if (phoneVerifiedPill) phoneVerifiedPill.style.display = 'none';
        checkPhoneInline(phoneInput, phoneErr);
      });
    }

    if (sendPhoneOtpBtn && phoneInput) {
      sendPhoneOtpBtn.addEventListener('click', async () => {
        const val = phoneInput.value.trim();
        if (!val || !CivicPhone.isValid(val)) {
          phoneInput.classList.add('is-invalid');
          if (phoneErr) { phoneErr.textContent = CivicPhone.errorMessage; phoneErr.classList.add('visible'); }
          CivicUI.toast(CivicPhone.errorMessage, 'error');
          return;
        }
        sendPhoneOtpBtn.disabled = true;
        const res = await CivicAPI.sendOtp(val, 'phone_verify');
        sendPhoneOtpBtn.disabled = false;
        if (!res.ok || !res.data) { CivicUI.toast(res.error || 'Could not send OTP.', 'error'); return; }
        phoneOtpBox.classList.add('visible');
        if (res.data.demoMode && res.data.demoOtp) {
          phoneOtpNotice.innerHTML = `<strong>Demo Verification Mode:</strong> Use code <code>${CivicUI.escapeHtml(res.data.demoOtp)}</code> (valid 5 min). No SMS sent.`;
          CivicUI.toast(`Demo OTP: ${res.data.demoOtp}`, 'info');
        } else {
          phoneOtpNotice.textContent = res.data.message || 'Enter the 6-digit code sent to your phone.';
        }
      });
    }

    if (verifyPhoneOtpBtn && phoneInput) {
      verifyPhoneOtpBtn.addEventListener('click', async () => {
        const otp = (phoneOtpInput.value || '').trim();
        if (!/^\d{6}$/.test(otp)) { CivicUI.toast('Enter a valid 6-digit OTP code.', 'warning'); return; }
        const res = await CivicAPI.verifyOtp(phoneInput.value.trim(), otp, 'phone_verify');
        if (!res.ok || !res.data || !res.data.verified) { CivicUI.toast(res.error || 'OTP verification failed.', 'error'); return; }
        verifiedPhone = CivicPhone.normalize(phoneInput.value.trim());
        phoneOtpBox.classList.remove('visible');
        if (phoneVerifiedPill) phoneVerifiedPill.style.display = 'inline-flex';
        CivicUI.toast('Mobile number verified!', 'success');
      });
    }

    const signupPw = document.getElementById('citSignupPassword');
    const signupMeter = document.getElementById('signupPwMeter');
    const updateSignupMeter = () => {
      const hint = `${document.getElementById('citFullName').value} ${document.getElementById('citSignupEmail').value}`;
      CivicPasswordUI.renderMeter(signupMeter, CivicPasswordUI.evaluate(signupPw.value, hint));
    };
    if (signupPw) signupPw.addEventListener('input', updateSignupMeter);
    const suggestPwBtn = document.getElementById('suggestPwBtn');
    if (suggestPwBtn && signupPw) {
      suggestPwBtn.addEventListener('click', () => {
        signupPw.value = CivicPasswordUI.generateStrong();
        signupPw.type = 'text';
        updateSignupMeter();
        CivicUI.toast('Strong password generated — save it securely.', 'info');
      });
    }

    const cpNewInput = document.getElementById('cpNewPass');
    if (cpNewInput) {
      cpNewInput.addEventListener('input', () => {
        const hint = currentUser ? `${currentUser.fullName} ${currentUser.email}` : '';
        CivicPasswordUI.renderMeter(document.getElementById('cpPwMeter'), CivicPasswordUI.evaluate(cpNewInput.value, hint));
      });
    }

    // Forgot Password OTP Flow
    const forgotSendForm = document.getElementById('forgotSendForm');
    const forgotVerifyBox = document.getElementById('forgotVerifyBox');
    const forgotResetForm = document.getElementById('forgotResetForm');
    const forgotNewPw = document.getElementById('forgotNewPassword');
    if (forgotNewPw) {
      forgotNewPw.addEventListener('input', () => {
        CivicPasswordUI.renderMeter(document.getElementById('forgotPwMeter'), CivicPasswordUI.evaluate(forgotNewPw.value, document.getElementById('forgotEmail').value));
      });
    }
    if (forgotSendForm) {
      forgotSendForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearErr();
        const em = document.getElementById('forgotEmail').value.trim();
        if (!em) { showErr('Please enter your registered email address.'); return; }
        const res = await CivicAPI.sendOtp(em, 'password_reset');
        if (!res.ok || !res.data) { showErr(res.error || 'Could not send reset code.'); return; }
        forgotVerifyBox.classList.add('visible');
        document.getElementById('forgotOtpNotice').innerHTML = res.data.demoMode && res.data.demoOtp
          ? `<strong>Demo Verification Mode:</strong> Use reset code <code>${CivicUI.escapeHtml(res.data.demoOtp)}</code> (valid 5 min).`
          : CivicUI.escapeHtml(res.data.message || 'Check your email for the 6-digit code.');
      });
    }
    const verifyResetOtpBtn = document.getElementById('verifyResetOtpBtn');
    if (verifyResetOtpBtn) {
      verifyResetOtpBtn.addEventListener('click', async () => {
        clearErr();
        const em = document.getElementById('forgotEmail').value.trim();
        const otp = document.getElementById('forgotOtpInput').value.trim();
        const res = await CivicAPI.verifyOtp(em, otp, 'password_reset');
        if (!res.ok || !res.data || !res.data.resetToken) { showErr(res.error || 'Invalid reset code.'); return; }
        resetTokenVal = res.data.resetToken;
        forgotVerifyBox.classList.remove('visible');
        forgotResetForm.style.display = 'block';
        CivicUI.toast('Code verified — enter your new password.', 'success');
      });
    }
    if (forgotResetForm) {
      forgotResetForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearErr();
        const em = document.getElementById('forgotEmail').value.trim();
        const np = forgotNewPw.value;
        if (np.length < 8) { showErr('Password must be at least 8 characters.'); return; }
        const res = await CivicAPI.resetPassword(em, resetTokenVal, np);
        if (!res.ok) { showErr(res.error || 'Password reset failed.'); return; }
        forgotResetForm.style.display = 'none';
        resetTokenVal = '';
        CivicUI.toast('Password reset! Sign in with your new password.', 'success');
        document.querySelector('[data-tab-target="tabLogin"]').click();
      });
    }

    document.getElementById('citizenSignupForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      clearErr();
      const rawPhone = document.getElementById('citPhone').value.trim();
      if (rawPhone && !checkPhoneInline(phoneInput, phoneErr)) {
        showErr(CivicPhone.errorMessage);
        return;
      }
      const pw = document.getElementById('citSignupPassword').value;
      if (pw.length < 8) { showErr('Password must be at least 8 characters.'); return; }
      const ev = CivicPasswordUI.evaluate(pw, `${document.getElementById('citFullName').value} ${document.getElementById('citSignupEmail').value}`);
      if (ev.level === 'weak') { showErr(ev.tip); return; }

      const payload = {
        fullName: document.getElementById('citFullName').value.trim(),
        email: document.getElementById('citSignupEmail').value.trim(),
        phoneOptional: rawPhone ? CivicPhone.normalize(rawPhone) : '',
        wardArea: document.getElementById('citWard').value.trim(),
        password: pw
      };
      const res = await CivicAPI.citizenSignup(payload);
      if (!res.ok) { showErr(res.error || 'Unable to create account.'); return; }
      CivicAuth.setCitizenSession(res.data.token, res.data.user);
      CivicUI.toast('Account created!', 'success');
      loadProfile();
    });

    document.getElementById('citizenLogoutBtn').addEventListener('click', async () => {
      await CivicAPI.citizenLogout();
      CivicAuth.clearCitizenSession();
      CivicUI.toast('Signed out.', 'info');
      loadProfile();
    });

    // Bio counter & Save Profile Info
    document.getElementById('editBio').addEventListener('input', (e) => {
      document.getElementById('bioCharCount').textContent = `${e.target.value.length} / 160`;
    });

    const editPhoneEl = document.getElementById('editPhone');
    const editPhoneErr = document.getElementById('editPhoneError');
    if (editPhoneEl) editPhoneEl.addEventListener('input', () => checkPhoneInline(editPhoneEl, editPhoneErr));

    document.getElementById('profileEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (editPhoneEl && !checkPhoneInline(editPhoneEl, editPhoneErr)) {
        CivicUI.toast(CivicPhone.errorMessage, 'error');
        return;
      }
      const btn = document.getElementById('saveProfileBtn');
      btn.disabled = true;
      const res = await CivicAPI.citizenUpdateProfile({
        fullName: document.getElementById('editFullName').value.trim(),
        displayName: document.getElementById('editDisplayName').value.trim(),
        username: document.getElementById('editUsername').value.trim(),
        wardArea: document.getElementById('editWard').value.trim(),
        phoneOptional: editPhoneEl.value.trim(),
        preferredLanguage: document.getElementById('editLanguage').value,
        defaultAddress: document.getElementById('editDefaultAddr').value.trim(),
        bio: document.getElementById('editBio').value.trim(),
        coverTheme: selectedCover
      });
      btn.disabled = false;
      if (!res.ok || !res.data) { CivicUI.toast(res.error || 'Could not save profile.', 'error'); return; }
      syncUserHeader(res.data.user, res.data.stats);
      CivicUI.toast('Profile saved!', 'success');
    });

    // Notification prefs & Change Password
    document.getElementById('saveNotifPrefsBtn').addEventListener('click', async () => {
      const res = await CivicAPI.citizenUpdateProfile({
        notifyEmail: document.getElementById('prefNotifyEmail').checked,
        notifyResolution: document.getElementById('prefNotifyResolution').checked
      });
      if (res.ok && res.data) { syncUserHeader(res.data.user, res.data.stats); CivicUI.toast('Preferences saved.', 'success'); }
      else CivicUI.toast(res.error || 'Unable to save preferences.', 'error');
    });

    document.getElementById('changePasswordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const curr = document.getElementById('cpCurrPass').value;
      const next = document.getElementById('cpNewPass').value;
      const res = await CivicAPI.citizenChangePassword(curr, next);
      if (!res.ok) { CivicUI.toast(res.error || 'Password update failed.', 'error'); return; }
      document.getElementById('cpCurrPass').value = '';
      document.getElementById('cpNewPass').value = '';
      CivicUI.toast('Password updated successfully.', 'success');
    });

    // Export JSON & Typed DELETE Account
    document.getElementById('exportMyDataBtn').addEventListener('click', async () => {
      const res = await CivicAPI.citizenExport();
      if (!res.ok || !res.data) { CivicUI.toast('Export failed.', 'error'); return; }
      const url = URL.createObjectURL(new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'civicpulse-my-data.json';
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      CivicUI.toast('Exported your data as JSON.', 'success');
    });

    const delInput = document.getElementById('deleteConfirmInput');
    const confirmDelBtn = document.getElementById('confirmDeleteAccountBtn');
    document.getElementById('openDeleteAccountBtn').addEventListener('click', () => {
      delInput.value = ''; confirmDelBtn.disabled = true; CivicUI.openModal('deleteAccountModal');
    });
    delInput.addEventListener('input', () => { confirmDelBtn.disabled = delInput.value.trim().toUpperCase() !== 'DELETE'; });
    confirmDelBtn.addEventListener('click', async () => {
      const res = await CivicAPI.citizenDelete(delInput.value.trim());
      if (!res.ok) { CivicUI.toast(res.error || 'Deletion failed.', 'error'); return; }
      CivicAuth.clearCitizenSession();
      CivicUI.closeModal('deleteAccountModal');
      CivicUI.toast('Account deleted.', 'success');
      loadProfile();
    });

    /* --------------------------------------------------------------------
       3-Tab Avatar & Image Studio Modal
       -------------------------------------------------------------------- */
    const cropCanvas = document.getElementById('avatarCropCanvas');
    const cropCtx = cropCanvas.getContext('2d');

    const drawCropCanvas = (targetCtx = cropCtx, size = 240) => {
      targetCtx.clearRect(0, 0, size, size);
      targetCtx.fillStyle = '#0f172a';
      targetCtx.fillRect(0, 0, size, size);
      if (!cropImg) {
        targetCtx.fillStyle = '#94a3b8';
        targetCtx.font = '600 13px sans-serif';
        targetCtx.textAlign = 'center';
        targetCtx.fillText('Choose a photo to crop', size / 2, size / 2);
        return;
      }
      const scaleFactor = size / 240;
      const baseScale = Math.max(size / cropImg.width, size / cropImg.height);
      const drawW = cropImg.width * baseScale * cropZoom;
      const drawH = cropImg.height * baseScale * cropZoom;
      targetCtx.save();
      targetCtx.translate(size / 2 + cropX * scaleFactor, size / 2 + cropY * scaleFactor);
      targetCtx.rotate((cropRot * Math.PI) / 180);
      targetCtx.drawImage(cropImg, -drawW / 2, -drawH / 2, drawW, drawH);
      targetCtx.restore();
    };

    const renderRingSwatches = (slotId) => {
      const slot = document.getElementById(slotId);
      if (!slot) return;
      slot.innerHTML = RING_COLORS.map((hex) =>
        `<button type="button" class="ring-swatch${studioState.ring_color === hex ? ' active' : ''}" data-ring="${hex}" style="background:${hex};" aria-label="Ring ${hex}"></button>`
      ).join('');
      slot.querySelectorAll('[data-ring]').forEach((b) => b.addEventListener('click', () => {
        studioState.ring_color = b.getAttribute('data-ring');
        renderRingSwatches('uploadRingSwatches');
        renderRingSwatches('presetRingSwatches');
        renderRingSwatches('initRingSwatches');
        renderStudioPreviews();
      }));
    };

    const renderGradSwatches = (slotId) => {
      const slot = document.getElementById(slotId);
      if (!slot) return;
      slot.innerHTML = Object.entries(CivicAvatar.AVATAR_GRADIENTS).map(([k, g]) =>
        `<button type="button" class="ring-swatch${studioState.gradient === k ? ' active' : ''}" data-grad="${k}" style="background:${g};" title="${k}" aria-label="Gradient ${k}"></button>`
      ).join('');
      slot.querySelectorAll('[data-grad]').forEach((b) => b.addEventListener('click', () => {
        studioState.gradient = b.getAttribute('data-grad');
        renderGradSwatches('presetGradSwatches');
        renderGradSwatches('initGradSwatches');
        renderStudioPreviews();
      }));
    };

    const renderPresetGrid = () => {
      const grid = document.getElementById('presetAvatarsGrid');
      if (!grid) return;
      grid.innerHTML = CivicAvatar.PRESET_AVATARS.map((p) => {
        const fakeUser = { avatarStyle: { mode: 'preset', preset_id: p.id, gradient: studioState.gradient, ring_color: studioState.ring_color } };
        return `<button type="button" class="avatar-preset-btn${studioState.preset_id === p.id ? ' active' : ''}" data-preset="${p.id}">${CivicAvatar.renderInner(fakeUser, 42)}<span>${CivicUI.escapeHtml(p.label)}</span></button>`;
      }).join('');
      grid.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
        studioState.preset_id = b.getAttribute('data-preset');
        renderPresetGrid();
        renderStudioPreviews();
      }));
    };

    const renderStudioPreviews = () => {
      const pSlot = document.getElementById('presetPreviewSlot');
      if (pSlot) pSlot.innerHTML = CivicAvatar.renderInner({ avatarStyle: { ...studioState, mode: 'preset' } }, 84);
      const iSlot = document.getElementById('initialsPreviewSlot');
      if (iSlot) iSlot.innerHTML = CivicAvatar.renderInner({ avatarStyle: { ...studioState, mode: 'initials' } }, 84);
      renderPresetGrid();
    };

    document.getElementById('openAvatarStudioBtn').addEventListener('click', () => {
      studioState = { ...(currentUser && currentUser.avatarStyle ? currentUser.avatarStyle : studioState) };
      document.getElementById('customInitialsInput').value = studioState.initials || 'CP';
      document.getElementById('customBadgeIconSelect').value = studioState.badge_icon || 'none';
      renderRingSwatches('uploadRingSwatches');
      renderRingSwatches('presetRingSwatches');
      renderRingSwatches('initRingSwatches');
      renderGradSwatches('presetGradSwatches');
      renderGradSwatches('initGradSwatches');
      renderStudioPreviews();
      drawCropCanvas();
      CivicUI.openModal('avatarStudioModal');
      if (window.CivicMotion) setTimeout(() => window.CivicMotion.refreshTabs(), 40);
    });

    // Cropper interactions (file pick, drag-to-pan, zoom, rotate)
    const fileInput = document.getElementById('avatarFileInput');
    document.getElementById('pickAvatarFileBtn').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const f = fileInput.files[0];
      if (!f) return;
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) {
        CivicUI.toast('Please pick a JPEG, PNG, or WebP image.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => { cropImg = img; cropZoom = 1; cropRot = 0; cropX = 0; cropY = 0; document.getElementById('avatarZoomSlider').value = '1'; document.getElementById('avatarZoomVal').textContent = '1.0x'; drawCropCanvas(); };
        img.onerror = () => CivicUI.toast('Invalid image file.', 'error');
        img.src = ev.target.result;
      };
      reader.readAsDataURL(f);
    });
    document.getElementById('avatarZoomSlider').addEventListener('input', (e) => {
      cropZoom = Number(e.target.value);
      document.getElementById('avatarZoomVal').textContent = `${cropZoom.toFixed(1)}x`;
      drawCropCanvas();
    });
    document.getElementById('avatarRotateBtn').addEventListener('click', () => { cropRot = (cropRot + 90) % 360; drawCropCanvas(); });

    cropCanvas.addEventListener('pointerdown', (e) => { dragging = true; dragStartX = e.clientX - cropX; dragStartY = e.clientY - cropY; cropCanvas.setPointerCapture(e.pointerId); });
    cropCanvas.addEventListener('pointermove', (e) => { if (!dragging) return; cropX = e.clientX - dragStartX; cropY = e.clientY - dragStartY; drawCropCanvas(); });
    cropCanvas.addEventListener('pointerup', () => { dragging = false; });

    document.getElementById('saveCroppedAvatarBtn').addEventListener('click', async () => {
      if (!cropImg) { CivicUI.toast('Please choose a photo first.', 'warning'); return; }
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = 512;
      exportCanvas.height = 512;
      drawCropCanvas(exportCanvas.getContext('2d'), 512);
      exportCanvas.toBlob(async (blob) => {
        if (!blob) { CivicUI.toast('Could not process image.', 'error'); return; }
        const file = new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
        const upRes = await CivicAPI.citizenUploadAvatar(file);
        if (!upRes.ok || !upRes.data) { CivicUI.toast(upRes.error || 'Avatar upload failed.', 'error'); return; }
        await CivicAPI.citizenUpdateProfile({ avatarStyle: { ...studioState, mode: 'photo' } });
        syncUserHeader(upRes.data.user);
        CivicUI.closeModal('avatarStudioModal');
        CivicUI.toast('Profile photo updated!', 'success');
      }, 'image/jpeg', 0.88);
    });

    document.getElementById('avatarRemovePhotoBtn').addEventListener('click', async () => {
      const res = await CivicAPI.citizenDeleteAvatar();
      if (res.ok && res.data) {
        cropImg = null; drawCropCanvas();
        syncUserHeader(res.data.user);
        CivicUI.toast('Photo removed.', 'info');
      }
    });

    document.getElementById('savePresetAvatarBtn').addEventListener('click', async () => {
      const res = await CivicAPI.citizenUpdateProfile({ avatarStyle: { ...studioState, mode: 'preset' } });
      if (res.ok && res.data) {
        syncUserHeader(res.data.user, res.data.stats);
        CivicUI.closeModal('avatarStudioModal');
        CivicUI.toast('Preset avatar saved!', 'success');
      }
    });

    document.getElementById('customInitialsInput').addEventListener('input', (e) => {
      studioState.initials = e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 2) || 'CP';
      renderStudioPreviews();
    });
    document.getElementById('customBadgeIconSelect').addEventListener('change', (e) => {
      studioState.badge_icon = e.target.value;
      renderStudioPreviews();
    });
    document.getElementById('saveInitialsAvatarBtn').addEventListener('click', async () => {
      const res = await CivicAPI.citizenUpdateProfile({ avatarStyle: { ...studioState, mode: 'initials' } });
      if (res.ok && res.data) {
        syncUserHeader(res.data.user, res.data.stats);
        CivicUI.closeModal('avatarStudioModal');
        CivicUI.toast('Initials badge saved!', 'success');
      }
    });

    loadProfile();
  });
})();
