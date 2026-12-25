/* ==========================================================================
   CivicPulse — Citizen Profile, Auth, Export JSON & Delete Account
   ========================================================================== */

(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', () => {
    const authView = document.getElementById('authView');
    const profileView = document.getElementById('profileView');
    if (!authView || !profileView) return;

    const errEl = document.getElementById('authError');
    const loginForm = document.getElementById('citizenLoginForm');
    const signupForm = document.getElementById('citizenSignupForm');
    const logoutBtn = document.getElementById('citizenLogoutBtn');
    const exportBtn = document.getElementById('exportMyDataBtn');
    const openDelBtn = document.getElementById('openDeleteAccountBtn');
    const delInput = document.getElementById('deleteConfirmInput');
    const confirmDelBtn = document.getElementById('confirmDeleteAccountBtn');

    const showError = (msg) => {
      if (!errEl) return;
      errEl.textContent = msg;
      errEl.classList.add('visible');
    };
    const clearError = () => {
      if (!errEl) return;
      errEl.textContent = '';
      errEl.classList.remove('visible');
    };

    const loadProfile = async () => {
      if (!CivicAuth.getCitizenToken()) {
        authView.style.display = '';
        profileView.style.display = 'none';
        if (window.CivicMotion) window.CivicMotion.refreshTabs();
        return;
      }

      const res = await CivicAPI.citizenMe();
      if (!res.ok) {
        CivicAuth.clearCitizenSession();
        authView.style.display = '';
        profileView.style.display = 'none';
        return;
      }

      const { user, complaints } = res.data;
      CivicAuth.setCitizenSession(CivicAuth.getCitizenToken(), user);
      authView.style.display = 'none';
      profileView.style.display = 'grid';

      document.getElementById('profName').textContent = user.fullName || '—';
      document.getElementById('profEmail').textContent = user.email || '—';
      document.getElementById('profPhone').textContent = user.phoneOptional || 'Not provided';
      document.getElementById('profWard').textContent = user.wardArea || 'Not specified';
      document.getElementById('profComplaintCount').textContent = String((complaints || []).length);

      const listEl = document.getElementById('myComplaintsList');
      if (!complaints || complaints.length === 0) {
        listEl.innerHTML = `<p style="color:var(--text-muted);font-size:0.9rem;">No complaints linked to your account yet. <a href="complaint.html">Register your first complaint &rarr;</a></p>`;
        return;
      }

      listEl.innerHTML = complaints
        .map((c) => `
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
              ${c.resolutionNote ? `<div class="resolution-callout" style="margin-top:0.65rem;"><div class="resolution-callout-label">Latest Action / Resolution Note</div><div>${CivicUI.escapeHtml(c.resolutionNote)}</div></div>` : ''}
              ${c.hasPhoto ? `<div id="ownerPhoto-${CivicUI.escapeHtml(c.id)}" style="margin-top:0.65rem;"></div>` : ''}
              <div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.85rem;">
                <a href="track.html?id=${encodeURIComponent(c.id)}" class="btn btn-secondary btn-sm">View Timeline</a>
                <button type="button" class="btn btn-secondary btn-sm" data-receipt-id="${CivicUI.escapeHtml(c.id)}">Download Receipt (.txt)</button>
              </div>
            </div>
          </div>
        `)
        .join('');

      // Load private owner photos with Bearer Authorization header
      const token = CivicAuth.getCitizenToken();
      complaints.forEach(async (c) => {
        if (c.photoUrl) {
          const blobUrl = await CivicAPI.fetchProtectedBlobUrl(c.photoUrl, token);
          const slot = document.getElementById(`ownerPhoto-${c.id}`);
          if (slot && blobUrl) {
            slot.innerHTML = `<img src="${blobUrl}" alt="Private evidence photo for ${CivicUI.escapeHtml(c.id)}" class="owner-photo-thumb" />`;
          }
        }
      });

      listEl.querySelectorAll('[data-receipt-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = complaints.find((x) => x.id === btn.getAttribute('data-receipt-id'));
          if (found) CivicUI.downloadReceiptTxt(found);
        });
      });
    };

    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearError();
        const email = document.getElementById('citLoginEmail').value.trim();
        const password = document.getElementById('citLoginPassword').value;
        const res = await CivicAPI.citizenLogin(email, password);
        if (!res.ok) {
          showError(res.error || 'Invalid email or password.');
          return;
        }
        CivicAuth.setCitizenSession(res.data.token, res.data.user);
        CivicUI.toast('Signed in to your CivicPulse profile.', 'success');
        loadProfile();
      });
    }

    if (signupForm) {
      signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearError();
        const payload = {
          fullName: document.getElementById('citFullName').value.trim(),
          email: document.getElementById('citSignupEmail').value.trim(),
          phoneOptional: document.getElementById('citPhone').value.trim(),
          wardArea: document.getElementById('citWard').value.trim(),
          password: document.getElementById('citSignupPassword').value
        };
        if (payload.password.length < 6) {
          showError('Password must be at least 6 characters.');
          return;
        }
        const res = await CivicAPI.citizenSignup(payload);
        if (!res.ok) {
          showError(res.error || 'Unable to create account.');
          return;
        }
        CivicAuth.setCitizenSession(res.data.token, res.data.user);
        CivicUI.toast('Citizen account created!', 'success');
        loadProfile();
      });
    }

    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        await CivicAPI.citizenLogout();
        CivicAuth.clearCitizenSession();
        CivicUI.toast('Logged out.', 'info');
        loadProfile();
      });
    }

    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        const res = await CivicAPI.citizenExport();
        if (!res.ok || !res.data) {
          CivicUI.toast('Unable to export your data right now.', 'error');
          return;
        }
        const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'civicpulse-my-data.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        CivicUI.toast('Exported your personal records as JSON.', 'success');
      });
    }

    if (openDelBtn && delInput && confirmDelBtn) {
      openDelBtn.addEventListener('click', () => {
        delInput.value = '';
        confirmDelBtn.disabled = true;
        CivicUI.openModal('deleteAccountModal');
      });
      delInput.addEventListener('input', () => {
        confirmDelBtn.disabled = delInput.value.trim().toUpperCase() !== 'DELETE';
      });
      confirmDelBtn.addEventListener('click', async () => {
        const res = await CivicAPI.citizenDelete(delInput.value.trim());
        if (!res.ok) {
          CivicUI.toast(res.error || 'Account deletion failed.', 'error');
          return;
        }
        CivicAuth.clearCitizenSession();
        CivicUI.closeModal('deleteAccountModal');
        CivicUI.toast('Your account was deleted and personal fields detached.', 'success');
        loadProfile();
      });
    }

    loadProfile();
  });
})();
