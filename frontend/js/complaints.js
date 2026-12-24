/* ==========================================================================
   CivicPulse — Citizen Features JavaScript
   Powers:
     1. Citizen Homepage (index.html): Overview stats & MapLibre GL JS city map
     2. Complaint Registration (complaint.html): URL auto-fill, live duplicate
        detection + upvoting, GPS location picker, auto-priority hint, validation
     3. Complaint Tracking (track.html): ID lookup, SLA status, officer &
        resolution note display, and 5-star citizen satisfaction rating
   ========================================================================== */

(function () {
  'use strict';

  const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
  const DEFAULT_CENTER = CivicStore.DEFAULT_COORDS || [77.2167, 28.6229];
  const DEFAULT_ZOOM = 11.8;

  /* ------------------------------------------------------------------------
     1. Homepage: Overview Statistics & Interactive MapLibre GL JS Map
     ------------------------------------------------------------------------ */
  function initHomepageStats() {
    const totalEl = document.getElementById('statTotal');
    if (!totalEl) return;

    const stats = CivicStore.getStats();
    totalEl.textContent = String(stats.total);
    document.getElementById('statPending').textContent = String(stats.pending);
    document.getElementById('statProgress').textContent = String(stats.inProgress);
    document.getElementById('statResolved').textContent = String(stats.resolved);
  }

  function statusToMarkerClass(status) {
    if (status === 'In Progress') return 'progress';
    if (status === 'Resolved') return 'resolved';
    if (status === 'Info Requested') return 'info';
    return 'pending';
  }

  function initCityMap() {
    const container = document.getElementById('cityMap');
    if (!container) return;

    const loadingState = document.getElementById('mapLoadingState');
    const errorState = document.getElementById('mapErrorState');
    const errorMsg = document.getElementById('mapErrorMsg');
    const statusText = document.getElementById('mapSearchStatus');
    const searchForm = document.getElementById('mapSearchForm');
    const searchInput = document.getElementById('mapSearchInput');
    const resetBtn = document.getElementById('mapResetBtn');

    const showError = (msg) => {
      if (loadingState) loadingState.classList.add('hidden');
      if (errorState) errorState.classList.remove('hidden');
      if (errorMsg && msg) errorMsg.textContent = msg;
      if (statusText) statusText.textContent = 'Interactive map could not be loaded. Use Track Complaint to view records.';
    };

    if (typeof window.maplibregl === 'undefined') {
      showError('MapLibre GL JS failed to load. Please check your internet connection or reload the page.');
      return;
    }

    let map;
    let loadFinished = false;
    const markers = [];
    const complaints = CivicStore.getComplaints();

    const timeoutId = setTimeout(() => {
      if (!loadFinished) {
        showError('The OpenFreeMap tile service took too long to respond. Please check your connection and retry.');
      }
    }, 12000);

    try {
      map = new maplibregl.Map({
        container: 'cityMap',
        style: MAP_STYLE_URL,
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        attributionControl: true
      });
    } catch (err) {
      clearTimeout(timeoutId);
      showError('Unable to initialize the map renderer in this browser.');
      return;
    }

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

    const buildPopupHtml = (c) => `
      <div class="popup-id">${CivicUI.escapeHtml(c.id)}</div>
      <div class="popup-title">${CivicUI.escapeHtml(c.category)}: ${CivicUI.escapeHtml(c.title)}</div>
      <div class="popup-meta">${CivicUI.escapeHtml(c.location)}</div>
      <div style="display:flex;gap:0.35rem;flex-wrap:wrap;margin-bottom:0.45rem;">
        ${CivicUI.getPriorityBadge(c.priority)}
        ${CivicUI.getSlaBadge(c)}
      </div>
      <div class="popup-footer">
        ${CivicUI.getStatusBadge(c.status)}
        <a href="track.html?id=${encodeURIComponent(c.id)}" style="font-size:0.8rem;font-weight:600;">Track &rarr;</a>
      </div>
    `;

    const addMarkers = (items) => {
      markers.forEach((m) => m.marker.remove());
      markers.length = 0;

      items.forEach((c) => {
        if (!Array.isArray(c.coords) || c.coords.length !== 2) return;
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `civic-marker ${statusToMarkerClass(c.status)}`;
        el.setAttribute('aria-label', `${c.id}: ${c.category} at ${c.location}`);
        el.title = `${c.id} — ${c.category} (${c.status})`;

        const popup = new maplibregl.Popup({ offset: 18, maxWidth: '290px' }).setHTML(buildPopupHtml(c));
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat(c.coords)
          .setPopup(popup)
          .addTo(map);

        markers.push({ complaint: c, marker, popup });
      });
    };

    map.on('load', () => {
      loadFinished = true;
      clearTimeout(timeoutId);
      if (loadingState) loadingState.classList.add('hidden');
      if (errorState) errorState.classList.add('hidden');
      addMarkers(complaints);
      if (statusText) {
        statusText.textContent = `Showing ${markers.length} active civic grievance marker${markers.length === 1 ? '' : 's'} on OpenFreeMap Liberty.`;
      }
    });

    map.on('error', (e) => {
      if (!loadFinished) {
        clearTimeout(timeoutId);
        console.warn('MapLibre error:', e);
        showError('Unable to fetch map tiles from OpenFreeMap. Please verify network access and try again.');
      }
    });

    const retryBtn = document.getElementById('mapRetryBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => window.location.reload());
    }

    if (searchForm && searchInput) {
      searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const query = searchInput.value.trim().toLowerCase();
        if (!query) {
          addMarkers(complaints);
          map.flyTo({ center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM, duration: 700 });
          if (statusText) statusText.textContent = `Showing all ${complaints.length} civic grievance markers.`;
          return;
        }

        const matches = complaints.filter((c) =>
          c.id.toLowerCase().includes(query) ||
          c.location.toLowerCase().includes(query) ||
          (c.landmark || '').toLowerCase().includes(query) ||
          c.category.toLowerCase().includes(query) ||
          c.title.toLowerCase().includes(query)
        );

        if (matches.length === 0) {
          if (statusText) {
            statusText.textContent = `No markers matched "${searchInput.value.trim()}". Try "Janpath", "Drainage", "Lodhi", or "SCG-2026-1047".`;
          }
          CivicUI.toast('No matching locations found on the map.', 'warning');
          return;
        }

        addMarkers(matches);
        const first = matches[0];
        map.flyTo({ center: first.coords, zoom: 14.2, duration: 850 });
        const found = markers.find((m) => m.complaint.id === first.id);
        if (found) found.marker.togglePopup();

        if (statusText) {
          statusText.textContent = `Found ${matches.length} marker${matches.length === 1 ? '' : 's'} matching "${searchInput.value.trim()}". Focused on ${first.id}.`;
        }
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        addMarkers(complaints);
        map.flyTo({ center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM, duration: 700 });
        if (statusText) statusText.textContent = `Showing all ${complaints.length} civic grievance markers.`;
      });
    }
  }

  /* ------------------------------------------------------------------------
     2. Complaint Registration Page (complaint.html)
     ------------------------------------------------------------------------ */
  function initComplaintForm() {
    const form = document.getElementById('complaintForm');
    if (!form) return;

    const categoryEl = document.getElementById('complaintCategory');
    const descriptionEl = document.getElementById('complaintDescription');
    const locationEl = document.getElementById('complaintLocation');
    const landmarkEl = document.getElementById('complaintLandmark');
    const imageEl = document.getElementById('evidenceImage');
    const uploadZone = document.getElementById('uploadZone');
    const previewWrap = document.getElementById('uploadPreview');
    const previewImg = document.getElementById('uploadPreviewImg');
    const previewName = document.getElementById('uploadPreviewName');
    const previewSize = document.getElementById('uploadPreviewSize');
    const removeImgBtn = document.getElementById('removeImageBtn');
    const charCount = document.getElementById('descCharCount');
    const suggestedDeptEl = document.getElementById('suggestedDeptHint');
    const autoPriorityEl = document.getElementById('autoPriorityHint');
    const submitBtn = document.getElementById('submitComplaintBtn');

    // GPS elements
    const gpsBtn = document.getElementById('useGpsBtn');
    const gpsStatus = document.getElementById('gpsStatus');

    // Duplicate alert elements
    const dupAlert = document.getElementById('duplicateAlert');
    const dupTitle = document.getElementById('duplicateAlertTitle');
    const dupMeta = document.getElementById('duplicateAlertMeta');
    const dupUpvoteBtn = document.getElementById('duplicateUpvoteBtn');
    const dupTrackLink = document.getElementById('duplicateTrackLink');

    const MAX_CHARS = 500;
    const MIN_CHARS = 20;
    const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
    let uploadedDataUrl = null;
    let capturedCoords = null;
    let matchedDuplicateId = null;

    const setFieldError = (input, errorId, message) => {
      const errEl = document.getElementById(errorId);
      if (message) {
        input.classList.add('is-invalid');
        if (errEl) {
          errEl.textContent = message;
          errEl.classList.add('visible');
        }
        return false;
      }
      input.classList.remove('is-invalid');
      if (errEl) {
        errEl.textContent = '';
        errEl.classList.remove('visible');
      }
      return true;
    };

    // Update department routing & live auto-priority/SLA hint
    const refreshTriageHints = () => {
      const cat = categoryEl.value;
      const desc = descriptionEl.value;
      const dept = CivicStore.CATEGORY_DEPT_MAP[cat];
      if (suggestedDeptEl) {
        suggestedDeptEl.textContent = dept
          ? `Routed dept: ${dept}`
          : 'Select a category to preview department routing.';
      }
      if (autoPriorityEl) {
        if (cat || desc.trim().length > 5) {
          const detected = CivicStore.detectPriority(cat || 'Other', desc);
          autoPriorityEl.innerHTML = `Auto-Priority: ${CivicUI.getPriorityBadge(detected.priority)} <span>(${detected.slaHours}h SLA)</span>`;
        } else {
          autoPriorityEl.innerHTML = '';
        }
      }
    };

    // Live duplicate detection checker (SQLite-backed with local fallback)
    const checkDuplicate = async () => {
      if (!dupAlert) return;
      const cat = categoryEl.value;
      const loc = locationEl.value.trim();

      if (!cat || loc.length < 4) {
        matchedDuplicateId = null;
        dupAlert.classList.remove('visible');
        return;
      }

      const match = await CivicStore.findDuplicateAsync(cat, loc);
      if (!match) {
        matchedDuplicateId = null;
        dupAlert.classList.remove('visible');
        return;
      }

      matchedDuplicateId = match.id;
      dupTitle.textContent = `Similar issue already reported nearby: ${match.title} (${match.id})`;
      dupMeta.textContent = `${match.location} • ${match.upvotes} upvote${match.upvotes === 1 ? '' : 's'} • Priority: ${match.priority}. Upvote it instead of creating a duplicate?`;
      if (dupTrackLink) dupTrackLink.href = `track.html?id=${encodeURIComponent(match.id)}`;
      if (dupUpvoteBtn) {
        dupUpvoteBtn.disabled = false;
        dupUpvoteBtn.textContent = `Upvote (+1)`;
      }
      dupAlert.classList.add('visible');
    };

    if (dupUpvoteBtn) {
      dupUpvoteBtn.addEventListener('click', async () => {
        if (!matchedDuplicateId) return;
        const result = await CivicStore.upvoteComplaintAsync(matchedDuplicateId);
        if (!result) return;
        const { complaint, escalated } = result;
        dupMeta.textContent = `${complaint.location} • ${complaint.upvotes} upvotes • Priority: ${complaint.priority}. Thank you for backing this report!`;
        dupUpvoteBtn.disabled = true;
        dupUpvoteBtn.textContent = `Upvoted (${complaint.upvotes})`;
        if (escalated) {
          CivicUI.toast(`Upvoted ${complaint.id}! Reached ${complaint.upvotes} votes — priority auto-escalated to ${complaint.priority}.`, 'success');
        } else {
          CivicUI.toast(`Upvoted ${complaint.id} (+1). Total upvotes: ${complaint.upvotes}.`, 'success');
        }
      });
    }

    // GPS Location Picker
    const resetGpsUi = () => {
      capturedCoords = null;
      if (gpsBtn) {
        gpsBtn.classList.remove('captured');
        gpsBtn.disabled = false;
        gpsBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/><circle cx="12" cy="12" r="8"/></svg> Use GPS';
      }
      if (gpsStatus) {
        gpsStatus.className = 'gps-status';
        gpsStatus.textContent = 'Optional: click Use GPS to pin exact map coordinates.';
      }
    };

    if (gpsBtn) {
      gpsBtn.addEventListener('click', () => {
        if (!navigator.geolocation) {
          capturedCoords = [...CivicStore.DEFAULT_COORDS];
          if (gpsStatus) {
            gpsStatus.className = 'gps-status warn';
            gpsStatus.textContent = `Geolocation unavailable. Using central city coordinates (${capturedCoords[1].toFixed(4)}, ${capturedCoords[0].toFixed(4)}).`;
          }
          CivicUI.toast('GPS not supported in this browser; using default city coordinates.', 'warning');
          return;
        }

        gpsBtn.disabled = true;
        gpsBtn.textContent = 'Locating...';
        if (gpsStatus) {
          gpsStatus.className = 'gps-status';
          gpsStatus.textContent = 'Requesting device GPS coordinates...';
        }

        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const lat = Number(pos.coords.latitude.toFixed(5));
            const lng = Number(pos.coords.longitude.toFixed(5));
            capturedCoords = [lng, lat];
            gpsBtn.disabled = false;
            gpsBtn.classList.add('captured');
            gpsBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> GPS Pinned';
            if (gpsStatus) {
              gpsStatus.className = 'gps-status success';
              gpsStatus.textContent = `Coordinates captured: ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
            }
            if (!locationEl.value.trim()) {
              locationEl.value = `GPS Pin (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
              setFieldError(locationEl, 'locationError', '');
              checkDuplicate();
            }
            CivicUI.toast('Exact GPS coordinates captured for map pinning.', 'success');
          },
          () => {
            capturedCoords = [...CivicStore.DEFAULT_COORDS];
            gpsBtn.disabled = false;
            gpsBtn.classList.remove('captured');
            gpsBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/><circle cx="12" cy="12" r="8"/></svg> Use GPS';
            if (gpsStatus) {
              gpsStatus.className = 'gps-status warn';
              gpsStatus.textContent = `Location access denied. Defaulting to central city pin (${capturedCoords[1].toFixed(4)}, ${capturedCoords[0].toFixed(4)}).`;
            }
            CivicUI.toast('GPS permission denied — falling back to central New Delhi coordinates.', 'warning');
          },
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
        );
      });
    }

    // Wire form listeners
    if (categoryEl) {
      categoryEl.addEventListener('change', () => {
        refreshTriageHints();
        checkDuplicate();
        if (categoryEl.value) setFieldError(categoryEl, 'categoryError', '');
      });
    }

    if (descriptionEl && charCount) {
      const updateCount = () => {
        const len = descriptionEl.value.length;
        charCount.textContent = `${len} / ${MAX_CHARS}`;
        charCount.classList.toggle('warn', len >= MAX_CHARS - 50);
        if (len >= MIN_CHARS) setFieldError(descriptionEl, 'descriptionError', '');
        refreshTriageHints();
      };
      descriptionEl.addEventListener('input', updateCount);
      updateCount();
    }

    let dupTimer = null;
    if (locationEl) {
      locationEl.addEventListener('input', () => {
        if (locationEl.value.trim().length >= 4) setFieldError(locationEl, 'locationError', '');
        clearTimeout(dupTimer);
        dupTimer = setTimeout(checkDuplicate, 220);
      });
    }

    // Image Preview & Validation
    const clearImage = () => {
      uploadedDataUrl = null;
      if (imageEl) imageEl.value = '';
      if (previewWrap) previewWrap.classList.remove('visible');
      if (previewImg) previewImg.src = '';
    };

    const handleFile = (file) => {
      if (!file) return;
      const errEl = document.getElementById('imageError');
      if (!file.type.startsWith('image/')) {
        if (errEl) {
          errEl.textContent = 'Please upload a valid image file (PNG, JPG, or WebP).';
          errEl.classList.add('visible');
        }
        clearImage();
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        if (errEl) {
          errEl.textContent = 'Image must be 2 MB or smaller.';
          errEl.classList.add('visible');
        }
        clearImage();
        return;
      }
      if (errEl) {
        errEl.textContent = '';
        errEl.classList.remove('visible');
      }

      const reader = new FileReader();
      reader.onload = (ev) => {
        uploadedDataUrl = ev.target.result;
        if (previewImg) previewImg.src = uploadedDataUrl;
        if (previewName) previewName.textContent = file.name;
        if (previewSize) previewSize.textContent = `${(file.size / 1024).toFixed(0)} KB • Attached`;
        if (previewWrap) previewWrap.classList.add('visible');
      };
      reader.readAsDataURL(file);
    };

    if (uploadZone && imageEl) {
      uploadZone.addEventListener('click', () => imageEl.click());
      uploadZone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          imageEl.click();
        }
      });
      imageEl.addEventListener('change', () => handleFile(imageEl.files[0]));

      ['dragenter', 'dragover'].forEach((evtName) => {
        uploadZone.addEventListener(evtName, (e) => {
          e.preventDefault();
          uploadZone.classList.add('dragover');
        });
      });
      ['dragleave', 'drop'].forEach((evtName) => {
        uploadZone.addEventListener(evtName, (e) => {
          e.preventDefault();
          uploadZone.classList.remove('dragover');
        });
      });
      uploadZone.addEventListener('drop', (e) => {
        const file = e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files[0] : null;
        handleFile(file);
      });
    }

    if (removeImgBtn) {
      removeImgBtn.addEventListener('click', () => {
        clearImage();
        CivicUI.toast('Uploaded preview removed.', 'info');
      });
    }

    form.addEventListener('reset', () => {
      setTimeout(() => {
        setFieldError(categoryEl, 'categoryError', '');
        setFieldError(descriptionEl, 'descriptionError', '');
        setFieldError(locationEl, 'locationError', '');
        const imgErr = document.getElementById('imageError');
        if (imgErr) {
          imgErr.textContent = '';
          imgErr.classList.remove('visible');
        }
        clearImage();
        resetGpsUi();
        if (dupAlert) dupAlert.classList.remove('visible');
        matchedDuplicateId = null;
        if (charCount) {
          charCount.textContent = `0 / ${MAX_CHARS}`;
          charCount.classList.remove('warn');
        }
        refreshTriageHints();
      }, 0);
    });

    // Auto-fill from AI Assistant URL Query Parameters (?category=...&location=...&description=...)
    const params = new URLSearchParams(window.location.search);
    let prefilled = false;
    const pCat = params.get('category');
    const pLoc = params.get('location');
    const pDesc = params.get('description');

    if (pCat && Array.from(categoryEl.options).some((opt) => opt.value === pCat)) {
      categoryEl.value = pCat;
      prefilled = true;
    }
    if (pLoc) {
      locationEl.value = pLoc;
      prefilled = true;
    }
    if (pDesc) {
      descriptionEl.value = pDesc.slice(0, MAX_CHARS);
      if (charCount) charCount.textContent = `${descriptionEl.value.length} / ${MAX_CHARS}`;
      prefilled = true;
    }
    if (prefilled) {
      refreshTriageHints();
      checkDuplicate();
      CivicUI.toast('Complaint form pre-filled from AI Civic Assistant.', 'success');
    }

    // Submit Validation & Creation
    form.addEventListener('submit', (e) => {
      e.preventDefault();

      const catOk = setFieldError(
        categoryEl,
        'categoryError',
        categoryEl.value ? '' : 'Please select a complaint category.'
      );

      const descVal = descriptionEl.value.trim();
      let descMsg = '';
      if (!descVal) descMsg = 'Please describe the civic issue.';
      else if (descVal.length < MIN_CHARS) descMsg = `Please provide at least ${MIN_CHARS} characters for accurate triage.`;
      const descOk = setFieldError(descriptionEl, 'descriptionError', descMsg);

      const locVal = locationEl.value.trim();
      let locMsg = '';
      if (!locVal) locMsg = 'Please enter the street, sector, or area name.';
      else if (locVal.length < 4) locMsg = 'Please enter a more specific location (at least 4 characters).';
      const locOk = setFieldError(locationEl, 'locationError', locMsg);

      if (!catOk || !descOk || !locOk) {
        CivicUI.toast('Please correct the highlighted fields before submitting.', 'error');
        const firstInvalid = form.querySelector('.is-invalid');
        if (firstInvalid) firstInvalid.focus();
        return;
      }

      const originalHtml = submitBtn.innerHTML;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Running 4-Agent AI Triage...';

      CivicStore.addComplaintAsync({
        category: categoryEl.value,
        description: descVal,
        location: locVal,
        landmark: landmarkEl ? landmarkEl.value : '',
        coords: capturedCoords || CivicStore.DEFAULT_COORDS,
        evidenceDataUrl: uploadedDataUrl
      }).then((created) => {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalHtml;

        document.getElementById('confirmComplaintId').textContent = created.id;
        document.getElementById('confirmCategory').textContent = created.category;
        document.getElementById('confirmPrioritySla').innerHTML = `${CivicUI.getPriorityBadge(created.priority)} <span style="font-size:0.82rem;color:var(--text-secondary);margin-left:4px;">${created.slaHours}h SLA</span>`;
        document.getElementById('confirmDepartment').textContent = created.department;
        document.getElementById('confirmLocation').textContent = `${created.location} (${created.coords[1].toFixed(4)}, ${created.coords[0].toFixed(4)})`;
        const trackLink = document.getElementById('confirmTrackLink');
        if (trackLink) trackLink.href = `track.html?id=${encodeURIComponent(created.id)}`;

        form.reset();
        CivicUI.openModal('confirmationModal');
        const hitlNote = created.hitlRequired ? ' • Flagged for HITL review' : '';
        CivicUI.toast(`Complaint ${created.id} registered (${created.priority} • ${created.slaHours}h SLA${hitlNote}).`, 'success');
      });
    });
  }

  /* ------------------------------------------------------------------------
     3. Complaint Tracking Page (track.html)
     ------------------------------------------------------------------------ */
  function initTrackingPage() {
    const form = document.getElementById('trackForm');
    if (!form) return;

    const input = document.getElementById('trackIdInput');
    const resultArea = document.getElementById('trackResultArea');
    const sampleContainer = document.getElementById('sampleIdChips');

    if (sampleContainer) {
      const sampleIds = CivicStore.getComplaints().slice(0, 4).map((c) => c.id);
      sampleContainer.innerHTML = sampleIds
        .map((id) => `<button type="button" class="chip-btn" data-sample-id="${CivicUI.escapeHtml(id)}">${CivicUI.escapeHtml(id)}</button>`)
        .join('') +
        `<button type="button" class="chip-btn" data-sample-id="SCG-2026-9999" title="Test unknown ID outcome">SCG-2026-9999</button>`;

      sampleContainer.querySelectorAll('[data-sample-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.getAttribute('data-sample-id');
          input.value = val;
          runLookup(val);
        });
      });
    }

    const renderEmpty = () => {
      resultArea.innerHTML = `
        <div class="state-box">
          <div class="state-box-icon">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </div>
          <h3>Enter a Complaint ID to view live status</h3>
          <p>Select one of the quick lookup IDs above or enter the Tracking ID received when registering a complaint.</p>
          <a href="complaint.html" class="btn btn-secondary btn-sm">Register a Complaint</a>
        </div>
      `;
    };

    const renderNotFound = (query) => {
      resultArea.innerHTML = `
        <div class="state-box">
          <div class="state-box-icon error">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6m0-6 6 6"/></svg>
          </div>
          <h3>No Record Found</h3>
          <p>No complaint matched <strong>${CivicUI.escapeHtml(query.toUpperCase())}</strong>. Please verify the ID format (example: <code>SCG-2026-1047</code>).</p>
          <div style="display:flex;gap:0.75rem;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-sm" id="tryKnownIdBtn">Try SCG-2026-1047</button>
            <a href="assistant.html" class="btn btn-secondary btn-sm">Ask AI Civic Assistant</a>
          </div>
        </div>
      `;
      const btn = document.getElementById('tryKnownIdBtn');
      if (btn) {
        btn.addEventListener('click', () => {
          input.value = 'SCG-2026-1047';
          runLookup('SCG-2026-1047');
        });
      }
    };

    const renderRatingWidget = (c) => {
      if (c.status !== 'Resolved') return '';

      if (c.rating && c.rating.score) {
        const stars = '★'.repeat(c.rating.score) + '☆'.repeat(5 - c.rating.score);
        return `
          <div class="rating-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
              <strong style="font-size:0.95rem;">Citizen Satisfaction Rating</strong>
              <span style="color:#f59e0b;font-size:1.15rem;letter-spacing:1px;" aria-label="${c.rating.score} out of 5 stars">${stars}</span>
            </div>
            <p style="font-size:0.86rem;color:var(--text-secondary);margin-top:0.35rem;">
              ${c.rating.feedback ? `"${CivicUI.escapeHtml(c.rating.feedback)}"` : 'Thank you for rating the resolution.'}
            </p>
            <div style="margin-top:0.65rem;">
              <button type="button" class="btn btn-secondary btn-sm" id="editRatingBtn">Update Rating</button>
            </div>
          </div>
        `;
      }

      return `
        <div class="rating-card" id="ratingWidgetCard">
          <strong style="font-size:0.96rem;">Rate Resolution Quality</strong>
          <p style="font-size:0.83rem;color:var(--text-secondary);margin-top:2px;">Help us improve municipal service by rating how well this issue was resolved.</p>
          <div class="star-rating" role="radiogroup" aria-label="Rate from 1 to 5 stars">
            ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="star-btn" data-star="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}
          </div>
          <textarea id="ratingFeedbackInput" class="form-control" rows="2" placeholder="Optional short feedback..." style="min-height:70px;margin-bottom:0.75rem;"></textarea>
          <button type="button" class="btn btn-primary btn-sm" id="submitRatingBtn" disabled>Submit Feedback</button>
        </div>
      `;
    };

    const bindRatingHandlers = (c) => {
      const editBtn = document.getElementById('editRatingBtn');
      if (editBtn) {
        editBtn.addEventListener('click', () => {
          const temp = { ...c, rating: null };
          const container = editBtn.closest('.rating-card');
          if (container) {
            container.outerHTML = renderRatingWidget(temp);
            bindRatingHandlers(c);
          }
        });
        return;
      }

      const submitBtn = document.getElementById('submitRatingBtn');
      const feedbackEl = document.getElementById('ratingFeedbackInput');
      if (!submitBtn) return;

      let selected = 0;
      const stars = document.querySelectorAll('[data-star]');
      stars.forEach((btn) => {
        btn.addEventListener('click', () => {
          selected = Number(btn.getAttribute('data-star'));
          stars.forEach((s) => {
            s.classList.toggle('active', Number(s.getAttribute('data-star')) <= selected);
          });
          submitBtn.disabled = false;
        });
      });

      submitBtn.addEventListener('click', async () => {
        if (selected < 1) return;
        submitBtn.disabled = true;
        const updated = await CivicStore.submitRatingAsync(c.id, selected, feedbackEl ? feedbackEl.value : '');
        if (updated) {
          CivicUI.toast(`Thank you! Submitted ${selected}-star rating for ${c.id}.`, 'success');
          renderComplaint(updated);
        }
      });
    };

    const renderComplaint = (c) => {
      const timelineHtml = c.timeline
        .map((step) => {
          const stateCls = step.done ? 'done' : step.current ? 'current' : '';
          const checkIcon = step.done
            ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
            : '';
          return `
            <li class="timeline-item ${stateCls}">
              <span class="timeline-marker">${checkIcon}</span>
              <div class="timeline-title">${CivicUI.escapeHtml(step.step)}</div>
              <div class="timeline-date">${step.date ? CivicUI.formatDate(step.date, true) : 'Upcoming'}</div>
              <div class="timeline-note">${CivicUI.escapeHtml(step.note)}</div>
            </li>
          `;
        })
        .join('');

      const evidenceHtml = c.evidenceDataUrl
        ? `<div class="evidence-box"><img src="${c.evidenceDataUrl}" alt="Uploaded complaint evidence preview" /></div>`
        : '';

      const resCallout = c.resolutionNote
        ? `
          <div class="resolution-callout">
            <div class="resolution-callout-label">${c.status === 'Resolved' ? 'Resolution Note' : 'Latest Action Note'}</div>
            <div>${CivicUI.escapeHtml(c.resolutionNote)}</div>
          </div>
        `
        : '';

      resultArea.innerHTML = `
        <div class="track-result-grid">
          <div class="card">
            <div class="card-header">
              <div>
                <div class="table-id" style="font-size:0.86rem;">${CivicUI.escapeHtml(c.id)}</div>
                <h2 style="font-size:1.22rem;margin-top:0.2rem;">${CivicUI.escapeHtml(c.title)}</h2>
              </div>
              <span class="upvote-pill ${(c.upvotes || 1) >= 5 ? 'hot' : ''}" title="Citizen upvotes">▲ ${Number(c.upvotes) || 1}</span>
            </div>
            <div class="card-body">
              <div style="display:flex;gap:0.45rem;flex-wrap:wrap;margin-bottom:1rem;">
                ${CivicUI.getStatusBadge(c.status)}
                ${CivicUI.getPriorityBadge(c.priority)}
                ${CivicUI.getSlaBadge(c)}
                <span class="badge" style="background:var(--bg-surface-alt);color:var(--text-secondary);border-color:var(--border-color);">${CivicUI.escapeHtml(c.category)}</span>
              </div>

              <p style="color:var(--text-secondary);font-size:0.93rem;">${CivicUI.escapeHtml(c.description)}</p>
              ${resCallout}
              ${evidenceHtml}

              <div class="detail-kv-grid">
                <div class="kv-item">
                  <div class="kv-label">Location</div>
                  <div class="kv-value">${CivicUI.escapeHtml(c.location)}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">Landmark</div>
                  <div class="kv-value">${CivicUI.escapeHtml(c.landmark || 'Not provided')}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">Assigned Department</div>
                  <div class="kv-value">${CivicUI.escapeHtml(c.department)}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">Assigned Officer</div>
                  <div class="kv-value">${CivicUI.escapeHtml(c.assignedOfficer || 'Pending assignment')}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">SLA Target</div>
                  <div class="kv-value tabular">${c.slaHours || 48}h (${CivicUI.formatDate(c.slaDeadline, true)})</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">Submitted On</div>
                  <div class="kv-value tabular">${CivicUI.formatDate(c.submittedAt)}</div>
                </div>
              </div>

              ${renderRatingWidget(c)}
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3 style="font-size:1.05rem;">Status Timeline</h3>
              <span style="font-size:0.78rem;color:var(--text-muted);">Updated ${CivicUI.formatDate(c.updatedAt)}</span>
            </div>
            <div class="card-body">
              <ul class="timeline">${timelineHtml}</ul>
            </div>
          </div>
        </div>
      `;

      bindRatingHandlers(c);
    };

    const runLookup = (raw) => {
      const q = String(raw || '').trim();
      if (!q) {
        input.classList.add('is-invalid');
        CivicUI.toast('Please enter a Complaint ID to search.', 'warning');
        renderEmpty();
        return;
      }
      input.classList.remove('is-invalid');

      resultArea.innerHTML = `
        <div class="state-box" style="border-style:solid;">
          <div class="spinner" style="margin:0 auto 1rem;"></div>
          <p style="margin:0;">Retrieving complaint record...</p>
        </div>
      `;

      setTimeout(async () => {
        const remote = await CivicAPI.getComplaint(q);
        const record = remote && remote.id ? remote : CivicStore.findById(q);
        if (record) renderComplaint(record);
        else renderNotFound(q);
      }, 150);
    };

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      runLookup(input.value);
    });

    const params = new URLSearchParams(window.location.search);
    const idParam = params.get('id');
    if (idParam) {
      input.value = idParam;
      runLookup(idParam);
    } else {
      renderEmpty();
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    await CivicStore.sync();
    initHomepageStats();
    initCityMap();
    initComplaintForm();
    initTrackingPage();
  });
})();
