/* ==========================================================================
   CivicPulse — Citizen Frontend JavaScript
   - Homepage (index.html): /api/meta categories, live SQLite KPIs, Leaflet map
     (+ optional dynamic Google Maps fallback), auto-refresh on focus
   - Register (complaint.html): canvas EXIF-stripping photo compression,
     two-way GPS/Address <-> Pin <-> lat/lng sync, live duplicate alert + upvote,
     consent checkbox, 112/Govt-ID live warnings, Copy ID & Receipt (.txt)
   - Track (track.html): public PII-masked /api/track/{id} lookup & 5-star rating
   ========================================================================== */

(function () {
  'use strict';

  const DEFAULT_COORDS = CivicUI.DEFAULT_COORDS || [77.2167, 28.6229]; // [lng, lat]
  const STATUS_COLOR = {
    'Pending': '#d97706',
    'In Progress': '#2563eb',
    'Resolved': '#059669',
    'Info Requested': '#dc2626'
  };

  function statusCls(status) {
    if (status === 'In Progress') return 'progress';
    if (status === 'Resolved') return 'resolved';
    if (status === 'Info Requested') return 'info';
    return 'pending';
  }

  function makeLeafletIcon(status) {
    return L.divIcon({
      className: 'cp-leaflet-wrapper',
      html: `<div class="cp-leaflet-pin ${statusCls(status)}"></div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      popupAnchor: [0, -12]
    });
  }

  function buildPublicPopupHtml(c) {
    return CivicLeaflet.buildPublicPopupHtml(c);
  }

  /* ------------------------------------------------------------------------
     1. Homepage Categories (4+3 balanced grid, click-to-filter map) & Live Stats
     ------------------------------------------------------------------------ */
  function renderHomeCategories() {
    const grid = document.getElementById('homeCategoriesGrid');
    if (!grid) return;
    const meta = CivicMeta.get();
    grid.innerHTML = meta.categories
      .map((c) => `
        <button type="button" class="category-card" data-filter-map-cat="${CivicUI.escapeHtml(c.value)}" style="text-align:left;background:var(--bg-surface);border:1px solid var(--border-color);color:var(--text-primary);font-family:inherit;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;">
            <h3>${CivicUI.escapeHtml(c.label)}</h3>
            ${CivicUI.getPriorityBadge(c.basePriority)}
          </div>
          <p>${CivicUI.escapeHtml(c.description)}</p>
          <span style="font-size:0.74rem;color:var(--accent-text);font-weight:600;margin-top:auto;">${CivicUI.escapeHtml(c.department)}</span>
        </button>
      `)
      .join('');
    grid.querySelectorAll('[data-filter-map-cat]').forEach((card) => {
      card.addEventListener('click', () => {
        const cat = card.getAttribute('data-filter-map-cat');
        const sel = document.getElementById('mapFilterCategory');
        if (sel) {
          sel.value = cat;
          sel.dispatchEvent(new Event('change'));
        }
        const sec = document.getElementById('cityMapSection');
        if (sec) sec.scrollIntoView({ behavior: CivicMap3D.prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      });
    });
  }

  async function refreshHomeStats() {
    const totalEl = document.getElementById('statTotal');
    if (!totalEl) return;
    const setVals = (t, p, ip, r) => {
      totalEl.textContent = String(t);
      const pe = document.getElementById('statPending'); if (pe) pe.textContent = String(p);
      const ie = document.getElementById('statProgress'); if (ie) ie.textContent = String(ip);
      const re = document.getElementById('statResolved'); if (re) re.textContent = String(r);
    };

    try {
      const res = await CivicAPI.getStats();
      if (res.ok && res.data && typeof res.data.total === 'number') {
        const s = res.data;
        if (s.total === 0) setVals('No data yet', 0, 0, 0);
        else setVals(s.total, s.pending, s.inProgress, s.resolved);
        const clk = document.getElementById('serverClockBadge');
        if (clk) clk.textContent = 'Live Updates';
        return;
      }

      // Safe fallback to /api/complaints handling {complaints:[]}, {items:[]}, or plain []
      const listRes = await CivicAPI.listComplaints();
      if (listRes.ok && listRes.data) {
        const arr = Array.isArray(listRes.data)
          ? listRes.data
          : Array.isArray(listRes.data.complaints)
            ? listRes.data.complaints
            : Array.isArray(listRes.data.items)
              ? listRes.data.items
              : null;
        if (arr) {
          if (arr.length === 0) { setVals('No data yet', 0, 0, 0); return; }
          const pend = arr.filter((c) => ['Pending', 'Assigned', 'Info Requested'].includes(c.status)).length;
          const prog = arr.filter((c) => c.status === 'In Progress').length;
          const resv = arr.filter((c) => c.status === 'Resolved').length;
          setVals(arr.length, pend, prog, resv);
          const clk = document.getElementById('serverClockBadge');
          if (clk) clk.textContent = 'Live Updates';
          return;
        }
      }
      console.error('[CivicPulse] Unable to load overview counts:', res.error || 'unexpected response');
      setVals('Offline', '—', '—', '—');
    } catch (err) {
      console.error('[CivicPulse] Overview KPI error:', err);
      setVals('Offline', '—', '—', '—');
    }
  }

  /* ------------------------------------------------------------------------
     2. Homepage Live City Map (Leaflet + Carto Voyager / OpenStreetMap)
     - Full India view (minZoom: 4) to street-level zoom (maxZoom: 19)
     - Category color markers, icons & popups, Fit All Pins, My Location
     ------------------------------------------------------------------------ */
  async function initCityMap() {
    const container = document.getElementById('cityMap');
    if (!container) return;

    const loadingState = document.getElementById('mapLoadingState');
    const errorState = document.getElementById('mapErrorState');
    const errorMsg = document.getElementById('mapErrorMsg');
    const tileNotice = document.getElementById('cityMapTileNotice');
    const statusText = document.getElementById('mapSearchStatus');
    const searchForm = document.getElementById('mapSearchForm');
    const searchInput = document.getElementById('mapSearchInput');
    const searchResultsEl = document.getElementById('mapSearchResults');
    const catFilter = document.getElementById('mapFilterCategory');
    const statusFilter = document.getElementById('mapFilterStatus');
    const myLocBtn = document.getElementById('mapMyLocationBtn');
    const fitAllBtn = document.getElementById('mapFitAllBtn');
    const resetBtn = document.getElementById('mapResetBtn');
    const refreshBtn = document.getElementById('mapRefreshBtn');
    const retryBtn = document.getElementById('mapRetryBtn');
    const catLegendEl = document.getElementById('cityMapCategoryLegend');

    if (catLegendEl) CivicLeaflet.renderCategoryLegend(catLegendEl);
    if (retryBtn) retryBtn.addEventListener('click', () => window.location.reload());

    // Populate Category & Status filters from canonical /api/meta
    const meta = CivicMeta.get();
    if (catFilter) {
      catFilter.innerHTML = `<option value="ALL">All Categories</option>` +
        meta.categories.map((c) => `<option value="${CivicUI.escapeHtml(c.value)}">${CivicUI.escapeHtml(c.label)}</option>`).join('');
    }
    if (statusFilter) {
      statusFilter.innerHTML = `<option value="ALL">All Statuses</option>` +
        meta.statuses.map((s) => `<option value="${CivicUI.escapeHtml(s)}">${CivicUI.escapeHtml(s)}</option>`).join('');
    }

    const hideLoading = () => { if (loadingState) loadingState.classList.add('hidden'); if (errorState) errorState.classList.add('hidden'); };
    const showError = (msg) => {
      if (loadingState) loadingState.classList.add('hidden');
      if (errorState) errorState.classList.remove('hidden');
      if (errorMsg && msg) errorMsg.textContent = msg;
    };

    const lfMap = CivicLeaflet.createMap('cityMap', {
      center: CivicLeaflet.DELHI_CENTER,
      zoom: 12,
      noticeEl: tileNotice
    });

    let currentComplaints = [];
    let markersLayer = null;
    let markerIndex = {};
    let selectedId = null;
    let searchMarker = null;
    let userMarker = null;

    const sideList = document.getElementById('mapSideFeedList');
    const sideCount = document.getElementById('sideFeedCount');

    const getFiltered = () => {
      const cat = catFilter ? catFilter.value : 'ALL';
      const st = statusFilter ? statusFilter.value : 'ALL';
      const q = searchInput ? searchInput.value.trim().toLowerCase() : '';
      return currentComplaints.filter((c) => {
        if (cat !== 'ALL' && c.category !== cat) return false;
        if (st !== 'ALL' && c.status !== st) return false;
        if (q) {
          const hit = c.id.toLowerCase().includes(q) || c.location.toLowerCase().includes(q) ||
            (c.landmark || '').toLowerCase().includes(q) || c.category.toLowerCase().includes(q) ||
            c.title.toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      });
    };

    const fitAllMarkers = (items) => {
      if (!lfMap) return;
      const pts = (items || []).map((c) => CivicLeaflet.getLatLng(c)).filter(Boolean);
      if (pts.length === 0) {
        lfMap.setView(CivicLeaflet.INDIA_CENTER, 5);
        return;
      }
      if (pts.length === 1) {
        lfMap.setView(pts[0], 16, { animate: true });
        return;
      }
      const bounds = L.latLngBounds(pts);
      lfMap.fitBounds(bounds, { padding: [48, 48], maxZoom: 15, animate: true });
    };

    const focusComplaintOnMap = (c, cardBtn) => {
      if (!c) return;
      selectedId = c.id;
      if (sideList) {
        sideList.querySelectorAll('.feed-report-item.active').forEach((n) => n.classList.remove('active'));
        if (cardBtn) cardBtn.classList.add('active');
      }
      const entry = markerIndex[c.id];
      if (entry && lfMap) {
        Object.entries(markerIndex).forEach(([id, rec]) => {
          const el = rec.marker.getElement();
          const pin = el && el.querySelector('.cp-lf-pin');
          if (pin) pin.classList.toggle('selected', id === c.id);
        });
        lfMap.setView(entry.latLng, Math.max(lfMap.getZoom(), 16), { animate: true });
        entry.marker.openPopup();
      }
    };

    const renderSideFeed = (items) => {
      if (!sideList) return;
      if (sideCount) sideCount.textContent = String(items.length);
      if (!items.length) {
        sideList.innerHTML = `<p style="font-size:0.83rem;color:var(--text-muted);padding:0.5rem;">No approved map reports match your filters.</p>`;
        return;
      }
      sideList.innerHTML = items.map((c) => {
        const cm = CivicLeaflet.getCategoryMeta(c.category);
        return `
        <button type="button" class="feed-report-item${selectedId === c.id ? ' active' : ''}" data-feed-id="${CivicUI.escapeHtml(c.id)}">
          <div class="feed-report-top">
            <span class="table-id" style="font-size:0.74rem;">${CivicUI.escapeHtml(c.id)}</span>
            <span style="display:inline-flex;gap:0.25rem;align-items:center;flex-wrap:wrap;justify-content:flex-end;">
              ${CivicUI.getStatusBadge(c.status)}
            </span>
          </div>
          <div class="feed-report-title" style="display:flex;align-items:center;gap:0.35rem;">
            <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${cm.color};flex-shrink:0;"></span>
            <span>${CivicUI.escapeHtml(c.category)}: ${CivicUI.escapeHtml(c.title)}</span>
          </div>
          <div class="feed-report-loc">${CivicUI.escapeHtml(CivicUI.formatLocation(c.location, c.pincode, c.street_area))}</div>
        </button>`;
      }).join('');
      sideList.querySelectorAll('[data-feed-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cid = btn.getAttribute('data-feed-id');
          const found = items.find((item) => item.id === cid) || currentComplaints.find((item) => item.id === cid);
          focusComplaintOnMap(found, btn);
        });
      });
    };

    const drawMarkers = (items, fitAll = false) => {
      renderSideFeed(items);
      if (!lfMap) return items.length;
      if (markersLayer) markersLayer.clearLayers();
      else markersLayer = L.layerGroup().addTo(lfMap);
      markerIndex = {};
      let count = 0;

      items.forEach((c) => {
        const latLng = CivicLeaflet.getLatLng(c);
        if (!latLng) return;
        const icon = CivicLeaflet.createCategoryIcon(c.category, c.status, selectedId === c.id, true);
        const marker = L.marker(latLng, { icon, title: `${c.id} • ${c.category} (${c.status})` })
          .bindPopup(buildPublicPopupHtml(c), { maxWidth: 310, className: 'cp-lf-popup-container' })
          .addTo(markersLayer);

        marker.on('click', () => {
          selectedId = c.id;
          Object.entries(markerIndex).forEach(([id, rec]) => {
            const el = rec.marker.getElement();
            const pin = el && el.querySelector('.cp-lf-pin');
            if (pin) pin.classList.toggle('selected', id === c.id);
          });
          if (sideList) {
            sideList.querySelectorAll('.feed-report-item.active').forEach((n) => n.classList.remove('active'));
            const card = sideList.querySelector(`[data-feed-id="${c.id}"]`);
            if (card) { card.classList.add('active'); card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
          }
        });

        markerIndex[c.id] = { marker, latLng };
        count++;
      });

      if (fitAll) fitAllMarkers(items);
      return count;
    };

    const syncLive = async (fitAll = false, notify = false) => {
      const res = await CivicAPI.listComplaints();
      if (!res.ok || !res.data) {
        if (sideList && !currentComplaints.length) {
          sideList.innerHTML = `<p style="font-size:0.83rem;color:var(--text-muted);padding:0.5rem;">Unable to load live map reports right now.</p>`;
        }
        if (statusText) statusText.textContent = 'Unable to load city reports right now.';
        return;
      }
      currentComplaints = res.data.complaints || [];
      refreshHomeStats();
      const shown = drawMarkers(getFiltered(), fitAll);
      if (statusText) statusText.textContent = `Showing ${shown} approved live map report${shown === 1 ? '' : 's'}`;
      if (notify) CivicUI.toast(`Synced ${shown} approved map points.`, 'info');
    };

    if (!lfMap) {
      showError('Leaflet map library could not load. Stored complaint records remain accessible via Track Complaint.');
      syncLive(false, false);
      return;
    }

    hideLoading();
    setTimeout(() => { try { lfMap.invalidateSize(); } catch {} }, 120);
    await syncLive(true, false);

    window.addEventListener('focus', () => syncLive(false, false));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncLive(false, false); });

    if (catFilter) catFilter.addEventListener('change', () => {
      const list = getFiltered();
      const n = drawMarkers(list, true);
      if (statusText) statusText.textContent = `Filtered: ${n} approved marker${n === 1 ? '' : 's'}.`;
    });
    if (statusFilter) statusFilter.addEventListener('change', () => {
      const list = getFiltered();
      const n = drawMarkers(list, true);
      if (statusText) statusText.textContent = `Filtered: ${n} approved marker${n === 1 ? '' : 's'}.`;
    });

    if (fitAllBtn) fitAllBtn.addEventListener('click', () => fitAllMarkers(getFiltered()));
    if (refreshBtn) refreshBtn.addEventListener('click', async () => { refreshBtn.disabled = true; await syncLive(true, true); refreshBtn.disabled = false; });

    if (myLocBtn) {
      myLocBtn.addEventListener('click', () => {
        if (!navigator.geolocation) {
          CivicUI.toast('Browser geolocation is unavailable on this device.', 'warning');
          return;
        }
        myLocBtn.disabled = true;
        myLocBtn.textContent = 'Locating...';
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const latLng = [pos.coords.latitude, pos.coords.longitude];
            if (userMarker) lfMap.removeLayer(userMarker);
            userMarker = L.circleMarker(latLng, {
              radius: 9,
              color: '#ffffff',
              weight: 3,
              fillColor: '#2563eb',
              fillOpacity: 1
            }).addTo(lfMap).bindPopup('<strong>Your Current Location</strong>').openPopup();
            lfMap.setView(latLng, 16, { animate: true });
            myLocBtn.disabled = false;
            myLocBtn.textContent = 'My Location';
            if (statusText) statusText.textContent = 'Centered on your current live location.';
            CivicUI.toast('Showing your current location.', 'success');
          },
          (err) => {
            myLocBtn.disabled = false;
            myLocBtn.textContent = 'My Location';
            const msg = err && err.code === 1
              ? 'Location permission denied. You can still search or browse markers.'
              : 'Unable to determine your location right now.';
            if (statusText) statusText.textContent = msg;
            CivicUI.toast(msg, 'warning');
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
        );
      });
    }

    const placeSearchMarker = (lng, lat, label) => {
      if (searchMarker) lfMap.removeLayer(searchMarker);
      searchMarker = L.circleMarker([lat, lng], {
        radius: 10,
        color: '#ffffff',
        weight: 3,
        fillColor: '#dc2626',
        fillOpacity: 0.92
      }).addTo(lfMap).bindPopup(`<div style="font-size:0.82rem;"><strong>Searched Location</strong><br/>${CivicUI.escapeHtml(label)}</div>`).openPopup();
      lfMap.setView([lat, lng], 16, { animate: true });
    };

    if (searchForm && searchInput) {
      searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const raw = searchInput.value.trim();
        if (searchResultsEl) { searchResultsEl.classList.remove('open'); searchResultsEl.innerHTML = ''; }
        if (!raw) { drawMarkers(getFiltered(), true); return; }

        const matchingComplaints = getFiltered();
        const n = drawMarkers(matchingComplaints, matchingComplaints.length > 0);
        if (matchingComplaints.length > 0 && /^SCG-/i.test(raw)) {
          if (statusText) statusText.textContent = `Showing ${n} matching ticket marker${n === 1 ? '' : 's'}.`;
          return;
        }
        if (raw.length < 3) {
          CivicUI.toast('Enter at least 3 characters to search places.', 'warning');
          return;
        }
        if (statusText) statusText.textContent = `Searching "${raw}"...`;
        const geo = await CivicAPI.geocodeSearch(raw, 5);
        if (geo.ok && geo.data && geo.data.found && Array.isArray(geo.data.results) && geo.data.results.length > 0) {
          const list = geo.data.results;
          if (list.length === 1) {
            placeSearchMarker(list[0].lng, list[0].lat, list[0].displayName);
          } else if (searchResultsEl) {
            searchResultsEl.innerHTML = list.map((item, idx) => `
              <button type="button" class="map-search-result-btn" data-idx="${idx}">
                <span>${CivicUI.escapeHtml(item.displayName.split(',').slice(0, 2).join(','))}</span>
                <span class="map-search-result-sub">${CivicUI.escapeHtml(item.displayName)}</span>
              </button>
            `).join('');
            searchResultsEl.classList.add('open');
            searchResultsEl.querySelectorAll('.map-search-result-btn').forEach((btn) => {
              btn.addEventListener('click', () => {
                const pick = list[Number(btn.getAttribute('data-idx'))];
                searchResultsEl.classList.remove('open');
                placeSearchMarker(pick.lng, pick.lat, pick.displayName);
                if (statusText) statusText.textContent = `Centered on: ${pick.displayName.split(',').slice(0, 2).join(',')}`;
              });
            });
          }
          if (statusText) statusText.textContent = `Found ${list.length} place match${list.length === 1 ? '' : 'es'} for "${raw}".`;
        } else if (n === 0) {
          if (statusText) statusText.textContent = `No complaints or places matched "${raw}".`;
          CivicUI.toast('No matching complaints or places found.', 'warning');
        }
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        if (catFilter) catFilter.value = 'ALL';
        if (statusFilter) statusFilter.value = 'ALL';
        if (searchResultsEl) { searchResultsEl.classList.remove('open'); searchResultsEl.innerHTML = ''; }
        if (searchMarker) { lfMap.removeLayer(searchMarker); searchMarker = null; }
        selectedId = null;
        const n = drawMarkers(currentComplaints, true);
        if (statusText) statusText.textContent = `Showing all ${n} approved markers.`;
      });
    }
  }

  /* ------------------------------------------------------------------------
     3. Client-Side Photo Compression & EXIF Stripping (<canvas>)
     ------------------------------------------------------------------------ */
  function compressAndStripExif(file, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
      if (!validTypes.includes(file.type)) {
        reject(new Error('Only genuine JPEG, PNG, and WebP images are supported.'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read selected file.'));
      reader.onload = (ev) => {
        const img = new Image();
        img.onerror = () => reject(new Error('File is not a valid image (corrupt or spoofed extension).'));
        img.onload = () => {
          const maxDim = 1600;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);

          // Re-encoding through canvas automatically strips hidden EXIF camera/GPS metadata
          const outMime = file.type === 'image/png' ? 'image/webp' : 'image/jpeg';
          let quality = 0.82;
          const tryBlob = () => {
            canvas.toBlob((blob) => {
              if (!blob) { reject(new Error('Image compression failed.')); return; }
              if (blob.size > maxBytes && quality > 0.45) {
                quality -= 0.15;
                tryBlob();
                return;
              }
              if (blob.size > maxBytes) {
                reject(new Error('Compressed image still exceeds 2 MB. Choose a smaller photo.'));
                return;
              }
              const ext = outMime === 'image/webp' ? 'webp' : 'jpg';
              const cleanFile = new File([blob], `evidence.${ext}`, { type: outMime });
              resolve({ file: cleanFile, previewUrl: URL.createObjectURL(blob), size: blob.size });
            }, outMime, quality);
          };
          tryBlob();
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /* ------------------------------------------------------------------------
     4. Complaint Registration Page (complaint.html)
     ------------------------------------------------------------------------ */
  async function initComplaintForm() {
    const form = document.getElementById('complaintForm');
    if (!form) return;

    const categoryEl = document.getElementById('complaintCategory');
    const descriptionEl = document.getElementById('complaintDescription');
    const locationEl = document.getElementById('complaintLocation');
    const streetAreaEl = document.getElementById('complaintStreetArea');
    const pincodeEl = document.getElementById('complaintPincode');
    const pincodeStatusEl = document.getElementById('pincodeLookupStatus');
    const landmarkEl = document.getElementById('complaintLandmark');
    const contactEl = document.getElementById('complaintContact');
    const consentEl = document.getElementById('privacyConsent');
    const hiddenLat = document.getElementById('complaintLat');
    const hiddenLng = document.getElementById('complaintLng');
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
    const gpsBtn = document.getElementById('useGpsBtn');
    const geocodeBtn = document.getElementById('geocodeBtn');
    const gpsStatus = document.getElementById('gpsStatus');
    const coordReadout = document.getElementById('coordReadout');
    const coordSourceBadge = document.getElementById('coordSourceBadge');
    const emBanner = document.getElementById('formEmergencyBanner');
    const govtWarn = document.getElementById('formGovtIdWarn');
    const dupAlert = document.getElementById('duplicateAlert');
    const dupTitle = document.getElementById('duplicateAlertTitle');
    const dupMeta = document.getElementById('duplicateAlertMeta');
    const dupUpvoteBtn = document.getElementById('duplicateUpvoteBtn');
    const dupTrackLink = document.getElementById('duplicateTrackLink');

    // Populate categories from canonical /api/meta
    const meta = CivicMeta.get();
    categoryEl.innerHTML = `<option value="">Select a category...</option>` +
      meta.categories.map((c) => `<option value="${CivicUI.escapeHtml(c.value)}">${CivicUI.escapeHtml(c.label)}</option>`).join('');

    let capturedCoords = null;
    let coordSource = 'Auto-geocode on Submit';
    let compressedPhotoFile = null;
    let matchedDuplicateId = null;
    let lastCreatedComplaint = null;

    const clearCapturedCoords = () => {
      capturedCoords = null;
      coordSource = 'Auto-matched on Submit';
      if (hiddenLat) hiddenLat.value = '';
      if (hiddenLng) hiddenLng.value = '';
      if (coordReadout) coordReadout.textContent = 'Auto-detected from address';
      if (coordSourceBadge) {
        coordSourceBadge.textContent = 'Auto-matched on Submit';
        coordSourceBadge.className = 'coord-source-pill fallback';
      }
      if (gpsBtn) { gpsBtn.classList.remove('captured'); gpsBtn.textContent = 'Use My Live Location'; }
    };

    const extractIndianPincode = (raw) => {
      const digits = String(raw || '').replace(/\D/g, '');
      return digits.length >= 6 ? digits.slice(0, 6) : '';
    };

    const dedupeParts = (arr) => {
      const seen = new Set();
      const out = [];
      for (const raw of arr) {
        const s = String(raw || '').trim();
        if (!s) continue;
        const k = s.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(s);
      }
      return out.join(', ');
    };

    let lastLookedUpPin = '';
    let pincodeLookupSeq = 0;

    const movePreviewMapOnly = (lat, lng, zoom = 13, label = 'Area Preview (from Pincode)') => {
      const latN = Number(lat);
      const lngN = Number(lng);
      if (!Number.isFinite(latN) || !Number.isFinite(lngN)) return;
      if (pickerMap) {
        if (!pickerMarker) {
          pickerMarker = L.marker([latN, lngN], { draggable: true }).addTo(pickerMap);
          pickerMarker.on('dragend', async () => {
            const p = pickerMarker.getLatLng();
            syncCoordUi(p.lng, p.lat, 'Pinned on Map', true, false);
            await reverseGeocode(p.lat, p.lng, true);
          });
        } else {
          pickerMarker.setLatLng([latN, lngN]);
        }
        pickerMap.setView([latN, lngN], zoom, { animate: true });
      }
      if (coordReadout) coordReadout.textContent = label;
      if (coordSourceBadge) {
        coordSourceBadge.textContent = label;
        coordSourceBadge.className = 'coord-source-pill exact';
      }
    };

    const lookupPincodeAndFill = async (pin) => {
      if (!/^\d{6}$/.test(pin) || pin === lastLookedUpPin) return;
      lastLookedUpPin = pin;
      const seq = ++pincodeLookupSeq;
      if (pincodeStatusEl) {
        pincodeStatusEl.className = 'gps-status';
        pincodeStatusEl.textContent = `Looking up pincode ${pin}...`;
      }

      let resolvedLocation = '';
      let previewLat = null;
      let previewLng = null;

      // 1. Free India Post API
      try {
        const ipRes = await fetch(`https://api.postalpincode.in/pincode/${encodeURIComponent(pin)}`);
        if (ipRes.ok) {
          const ipJson = await ipRes.json();
          if (Array.isArray(ipJson) && ipJson[0] && ipJson[0].Status === 'Success' && Array.isArray(ipJson[0].PostOffice) && ipJson[0].PostOffice.length > 0) {
            const po = ipJson[0].PostOffice[0];
            resolvedLocation = dedupeParts([po.Name, po.District || po.Block, po.State]);
          }
        }
      } catch {}

      // 2. Fallback to OpenStreetMap Nominatim (also fetches map preview coords)
      try {
        const nomRes = await fetch(
          `https://nominatim.openstreetmap.org/search?format=json&postalcode=${encodeURIComponent(pin)}&country=India&limit=1&addressdetails=1`,
          { headers: { 'Accept': 'application/json' } }
        );
        if (nomRes.ok) {
          const nomJson = await nomRes.json();
          if (Array.isArray(nomJson) && nomJson.length > 0) {
            const top = nomJson[0];
            previewLat = Number(top.lat);
            previewLng = Number(top.lon);
            if (!resolvedLocation) {
              const ad = top.address || {};
              resolvedLocation = dedupeParts([
                ad.suburb || ad.neighbourhood || ad.village || ad.town,
                ad.city || ad.state_district || ad.county,
                ad.state
              ]) || String(top.display_name || '').split(',').slice(0, 3).map((s) => s.trim()).join(', ');
            }
          }
        }
      } catch {}

      // 3. Backend fallback (/api/pincode/{pin}) if either label or map preview coords are still missing
      if (!resolvedLocation || !Number.isFinite(previewLat) || !Number.isFinite(previewLng)) {
        const bkRes = await CivicAPI.lookupPincode(pin);
        if (bkRes.ok && bkRes.data && bkRes.data.found) {
          if (!resolvedLocation && bkRes.data.location) resolvedLocation = bkRes.data.location;
          if ((!Number.isFinite(previewLat) || !Number.isFinite(previewLng)) && bkRes.data.lat !== null && bkRes.data.lng !== null) {
            previewLat = Number(bkRes.data.lat);
            previewLng = Number(bkRes.data.lng);
          }
        }
      }

      if (seq !== pincodeLookupSeq) return; // stale response guard

      if (!resolvedLocation) {
        if (pincodeStatusEl) {
          pincodeStatusEl.className = 'gps-status warn';
          pincodeStatusEl.textContent = 'Invalid pincode — please check or enter location manually';
        }
        return;
      }

      // Auto-fill Location (Area / City / State) — NEVER overwrite Street / Colony / House Area
      locationEl.value = resolvedLocation;
      setFieldError(locationEl, 'locationError', '');
      setFieldError(pincodeEl, 'pincodeError', '');
      // Clear stale exact hidden coords so backend combines street_area + location + pincode cleanly
      if (hiddenLat) hiddenLat.value = '';
      if (hiddenLng) hiddenLng.value = '';
      capturedCoords = null;
      if (pincodeStatusEl) {
        pincodeStatusEl.className = 'gps-status success';
        pincodeStatusEl.textContent = `Detected: ${resolvedLocation} — now enter your Street / Colony / House Area below.`;
      }
      if (Number.isFinite(previewLat) && Number.isFinite(previewLng)) {
        movePreviewMapOnly(previewLat, previewLng, 14, `Area Preview: ${pin}`);
      }
      checkDuplicate();
    };

    const setFieldError = (input, errId, msg) => {
      const errEl = document.getElementById(errId);
      if (msg) {
        if (input) input.classList.add('is-invalid');
        if (errEl) { errEl.textContent = msg; errEl.classList.add('visible'); }
        return false;
      }
      if (input) input.classList.remove('is-invalid');
      if (errEl) { errEl.textContent = ''; errEl.classList.remove('visible'); }
      return true;
    };

    const refreshHints = () => {
      const cat = categoryEl.value;
      const desc = descriptionEl.value;
      if (suggestedDeptEl) {
        suggestedDeptEl.textContent = cat ? `Routed dept: ${CivicMeta.deptFor(cat)}` : 'Select a category to preview department routing.';
      }
      if (autoPriorityEl && cat) {
        const bp = CivicUI.detectLocalEmergency(desc) ? 'Critical' : CivicMeta.basePriorityFor(cat);
        const hrs = (meta.slaRules[bp] && meta.slaRules[bp].hours) || 48;
        autoPriorityEl.innerHTML = `Est. SLA: ${CivicUI.getPriorityBadge(bp)} <span>(${hrs}h)</span>`;
      } else if (autoPriorityEl) {
        autoPriorityEl.innerHTML = '';
      }
      if (emBanner) emBanner.style.display = CivicUI.detectLocalEmergency(`${desc} ${locationEl.value}`) ? 'flex' : 'none';
      if (govtWarn) govtWarn.style.display = CivicUI.detectLocalGovtId(`${desc} ${locationEl.value}`) ? 'block' : 'none';
    };

    // Two-Way Leaflet Pin Picker <-> strictly hidden lat/lng inputs <-> explicit Locate address search
    const pickerSearchResults = document.getElementById('pickerSearchResults');
    let pickerMap = null;
    let pickerMarker = null;

    const syncCoordUi = (lng, lat, label, isExact, moveMap = false) => {
      const latFixed = Number(lat.toFixed(6));
      const lngFixed = Number(lng.toFixed(6));
      capturedCoords = [lngFixed, latFixed];
      coordSource = label;
      if (hiddenLat) hiddenLat.value = String(latFixed);
      if (hiddenLng) hiddenLng.value = String(lngFixed);
      if (coordReadout) coordReadout.textContent = isExact ? 'Location pinned' : 'Auto-detected from address';
      if (coordSourceBadge) {
        coordSourceBadge.textContent = label;
        coordSourceBadge.className = `coord-source-pill ${isExact ? 'exact' : 'fallback'}`;
      }
      if (pickerMap) {
        if (!pickerMarker) {
          pickerMarker = L.marker([latFixed, lngFixed], { draggable: true }).addTo(pickerMap);
          pickerMarker.on('dragend', async () => {
            const p = pickerMarker.getLatLng();
            syncCoordUi(p.lng, p.lat, 'Pinned on Map', true, false);
            await reverseGeocode(p.lat, p.lng, true);
          });
        } else {
          pickerMarker.setLatLng([latFixed, lngFixed]);
        }
        if (moveMap) pickerMap.setView([latFixed, lngFixed], Math.max(pickerMap.getZoom(), 16), { animate: true });
      }
    };

    const reverseGeocode = async (lat, lng, force = false) => {
      let shortLoc = '';
      let detectedStreet = '';
      let detectedPostcode = '';
      // Primary: direct Nominatim reverse geocoding (exact Indian street/area/city/state + postcode)
      try {
        const directRes = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`,
          { headers: { 'Accept': 'application/json' } }
        );
        if (directRes.ok) {
          const data = await directRes.json();
          const ad = (data && data.address) || {};
          detectedStreet = dedupeParts([
            ad.house_number,
            ad.road || ad.pedestrian || ad.residential,
            ad.neighbourhood || ad.quarter
          ]);
          shortLoc = dedupeParts([
            ad.suburb || ad.city_district || ad.village || ad.town,
            ad.city || ad.state_district || ad.county,
            ad.state
          ]) || (data && data.display_name ? String(data.display_name).split(',').slice(0, 3).map((s) => s.trim()).join(', ') : '');
          if (ad.postcode) detectedPostcode = extractIndianPincode(ad.postcode);
        }
      } catch {}

      // Fallback to backend proxy if browser request fails
      if (!shortLoc || !detectedPostcode) {
        const res = await CivicAPI.geocodeReverse(lat, lng);
        if (res.ok && res.data) {
          if (!shortLoc && (res.data.location || res.data.address)) {
            shortLoc = res.data.location || res.data.address.split(',').slice(0, 3).map((s) => s.trim()).join(', ');
          }
          if (!detectedStreet && res.data.streetArea) detectedStreet = res.data.streetArea;
          if (!detectedPostcode && res.data.postcode) detectedPostcode = extractIndianPincode(res.data.postcode);
        }
      }

      if (detectedPostcode && pincodeEl) {
        pincodeEl.value = detectedPostcode;
        lastLookedUpPin = detectedPostcode;
        setFieldError(pincodeEl, 'pincodeError', '');
        if (pincodeStatusEl) {
          pincodeStatusEl.className = 'gps-status success';
          pincodeStatusEl.textContent = `Live location pincode detected: ${detectedPostcode}`;
        }
      }

      if (shortLoc && (force || !locationEl.value.trim())) {
        locationEl.value = shortLoc;
        setFieldError(locationEl, 'locationError', '');
        checkDuplicate();
      }
      if (detectedStreet && streetAreaEl && (force || !streetAreaEl.value.trim())) {
        streetAreaEl.value = detectedStreet;
        setFieldError(streetAreaEl, 'streetAreaError', '');
      }

      if (shortLoc || detectedStreet) {
        const displayFull = CivicUI.formatLocation(shortLoc || locationEl.value, detectedPostcode, detectedStreet);
        if (gpsStatus) { gpsStatus.className = 'gps-status success'; gpsStatus.textContent = `Pinned: ${displayFull}`; }
      } else if (gpsStatus) {
        gpsStatus.className = 'gps-status warn';
        gpsStatus.textContent = 'Live location pinned! Please enter your street name and pincode.';
      }
    };

    const forwardGeocode = async (silent = false) => {
      const pinVal = pincodeEl ? pincodeEl.value.trim() : '';
      const streetVal = streetAreaEl ? streetAreaEl.value.trim() : '';
      const q = [streetVal, locationEl.value.trim(), landmarkEl ? landmarkEl.value.trim() : '', pinVal, 'India'].filter(Boolean).join(', ');
      if (pickerSearchResults) { pickerSearchResults.classList.remove('open'); pickerSearchResults.innerHTML = ''; }
      if (locationEl.value.trim().length < 3 && !pinVal && !streetVal) { if (!silent) CivicUI.toast('Enter at least 3 characters of address first.', 'warning'); return; }
      if (geocodeBtn) { geocodeBtn.disabled = true; geocodeBtn.textContent = '...'; }
      const res = await CivicAPI.geocodeSearch(q, 5);
      if (geocodeBtn) { geocodeBtn.disabled = false; geocodeBtn.textContent = 'Locate'; }
      const list = (res.ok && res.data && res.data.found && Array.isArray(res.data.results)) ? res.data.results : [];
      if (list.length === 1 || (list.length > 0 && silent)) {
        const top = list[0];
        syncCoordUi(top.lng, top.lat, 'Matched on Map', true, true);
        const matchPost = (top.displayName || '').match(/\b\d{6}\b/);
        if (matchPost && pincodeEl && !pincodeEl.value.trim()) pincodeEl.value = matchPost[0];
        if (gpsStatus) { gpsStatus.className = 'gps-status success'; gpsStatus.textContent = `Location matched on map: ${CivicUI.formatLocation(top.displayName.split(',').slice(0, 3).join(', '), pincodeEl ? pincodeEl.value : '')}`; }
        if (!silent) CivicUI.toast('Map pin moved to address.', 'success');
      } else if (list.length > 1 && pickerSearchResults) {
        pickerSearchResults.innerHTML = list.map((it, idx) => `
          <button type="button" class="map-search-result-btn" data-pidx="${idx}">
            <span>${CivicUI.escapeHtml(it.displayName.split(',').slice(0, 2).join(','))}</span>
            <span class="map-search-result-sub">${CivicUI.escapeHtml(it.displayName)}</span>
          </button>
        `).join('');
        pickerSearchResults.classList.add('open');
        pickerSearchResults.querySelectorAll('.map-search-result-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            const pick = list[Number(btn.getAttribute('data-pidx'))];
            pickerSearchResults.classList.remove('open');
            locationEl.value = pick.displayName.split(',').slice(0, 4).map((s) => s.trim()).join(', ');
            const matchPost = (pick.displayName || '').match(/\b\d{6}\b/);
            if (matchPost && pincodeEl) pincodeEl.value = matchPost[0];
            syncCoordUi(pick.lng, pick.lat, 'Matched on Map', true, true);
            if (gpsStatus) { gpsStatus.className = 'gps-status success'; gpsStatus.textContent = `Location selected: ${CivicUI.formatLocation(locationEl.value, pincodeEl ? pincodeEl.value : '')}`; }
            checkDuplicate();
          });
        });
      } else if (!silent) {
        if (gpsStatus) { gpsStatus.className = 'gps-status warn'; gpsStatus.textContent = 'Could not preview address. We will locate it automatically on submit using your address & pincode.'; }
        CivicUI.toast('No preview match — will auto-locate on submit.', 'warning');
      }
    };

    if (document.getElementById('locationPickerMap')) {
      pickerMap = CivicLeaflet.createMap('locationPickerMap', {
        center: CivicLeaflet.DELHI_CENTER,
        zoom: 12,
        noticeEl: document.getElementById('pickerTileNotice'),
        layerControl: false
      });
      if (pickerMap) {
        setTimeout(() => { try { pickerMap.invalidateSize(); } catch {} }, 120);
        pickerMap.on('click', async (ev) => {
          syncCoordUi(ev.latlng.lng, ev.latlng.lat, 'Pinned on Map', true, false);
          await reverseGeocode(ev.latlng.lat, ev.latlng.lng, true);
        });
      }
    }

    if (geocodeBtn) geocodeBtn.addEventListener('click', () => forwardGeocode(false));

    if (gpsBtn) {
      gpsBtn.addEventListener('click', () => {
        if (!navigator.geolocation) {
          CivicUI.toast('Location detection is unavailable in this browser. Type your address and pincode.', 'warning');
          return;
        }
        gpsBtn.disabled = true;
        gpsBtn.textContent = 'Detecting...';
        if (gpsStatus) { gpsStatus.className = 'gps-status'; gpsStatus.textContent = 'Detecting your live location...'; }
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            syncCoordUi(pos.coords.longitude, pos.coords.latitude, 'Live Location', true, true);
            gpsBtn.disabled = false;
            gpsBtn.classList.add('captured');
            gpsBtn.textContent = 'Live Location Captured';
            await reverseGeocode(pos.coords.latitude, pos.coords.longitude, true);
            CivicUI.toast('Live location, address, and pincode updated.', 'success');
          },
          (err) => {
            gpsBtn.disabled = false;
            gpsBtn.textContent = 'Use My Live Location';
            const msg = err && err.code === 1
              ? 'Location permission denied. Type your Indian address and 6-digit pincode instead.'
              : 'Unable to detect location right now. Type your address and pincode manually.';
            if (gpsStatus) { gpsStatus.className = 'gps-status warn'; gpsStatus.textContent = msg; }
            CivicUI.toast(msg, 'warning');
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
        );
      });
    }

    // Live duplicate detection
    const checkDuplicate = async () => {
      if (!dupAlert) return;
      const cat = categoryEl.value;
      const loc = locationEl.value.trim();
      if (!cat || loc.length < 4) { matchedDuplicateId = null; dupAlert.classList.remove('visible'); return; }
      const res = await CivicAPI.findDuplicates(cat, loc);
      const match = res.ok && res.data && res.data.matches && res.data.matches[0];
      if (!match) { matchedDuplicateId = null; dupAlert.classList.remove('visible'); return; }
      matchedDuplicateId = match.id;
      dupTitle.textContent = `Similar issue already reported nearby: ${match.title} (${match.id})`;
      dupMeta.textContent = `${match.location} • ${match.upvotes} upvotes • Priority: ${match.priority}. Upvote instead of duplicating?`;
      if (dupTrackLink) dupTrackLink.href = `track.html?id=${encodeURIComponent(match.id)}`;
      if (dupUpvoteBtn) { dupUpvoteBtn.disabled = false; dupUpvoteBtn.textContent = 'Upvote (+1)'; }
      dupAlert.classList.add('visible');
    };

    if (dupUpvoteBtn) {
      dupUpvoteBtn.addEventListener('click', async () => {
        if (!matchedDuplicateId) return;
        const res = await CivicAPI.upvote(matchedDuplicateId);
        if (!res.ok || !res.data) { CivicUI.toast(res.error || 'Could not upvote right now.', 'error'); return; }
        const { complaint, escalated } = res.data;
        dupMeta.textContent = `${complaint.location} • ${complaint.upvotes} upvotes • Priority: ${complaint.priority}. Thank you!`;
        dupUpvoteBtn.disabled = true;
        dupUpvoteBtn.textContent = `Upvoted (${complaint.upvotes})`;
        if (window.CivicMotion) window.CivicMotion.pop(dupUpvoteBtn);
        CivicUI.toast(escalated ? `Priority auto-escalated to ${complaint.priority}!` : `Upvoted ${complaint.id} (+1).`, 'success');
      });
    }

    // Photo compression + EXIF strip
    const clearImage = () => {
      compressedPhotoFile = null;
      if (imageEl) imageEl.value = '';
      if (previewWrap) previewWrap.classList.remove('visible');
      if (previewImg) previewImg.src = '';
    };
    const handleFile = async (file) => {
      if (!file) return;
      const errEl = document.getElementById('imageError');
      try {
        const result = await compressAndStripExif(file);
        compressedPhotoFile = result.file;
        if (errEl) { errEl.textContent = ''; errEl.classList.remove('visible'); }
        previewImg.src = result.previewUrl;
        previewName.textContent = file.name;
        previewSize.textContent = `${(result.size / 1024).toFixed(0)} KB • ready to attach`;
        previewWrap.classList.add('visible');
      } catch (err) {
        clearImage();
        if (errEl) { errEl.textContent = err.message; errEl.classList.add('visible'); }
      }
    };
    if (uploadZone && imageEl) {
      uploadZone.addEventListener('click', () => imageEl.click());
      imageEl.addEventListener('change', () => handleFile(imageEl.files[0]));
      uploadZone.addEventListener('dragover', (e) => { e.preventDefault(); uploadZone.classList.add('dragover'); });
      uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('dragover'));
      uploadZone.addEventListener('drop', (e) => { e.preventDefault(); uploadZone.classList.remove('dragover'); if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });
    }
    if (removeImgBtn) removeImgBtn.addEventListener('click', clearImage);

    // Wire listeners
    categoryEl.addEventListener('change', () => { refreshHints(); checkDuplicate(); setFieldError(categoryEl, 'categoryError', ''); });
    descriptionEl.addEventListener('input', () => {
      if (charCount) charCount.textContent = `${descriptionEl.value.length} / 2000`;
      refreshHints();
      if (descriptionEl.value.trim().length >= 20) setFieldError(descriptionEl, 'descriptionError', '');
    });
    let dupTimer = null;
    locationEl.addEventListener('input', () => {
      // Editing address manually clears stale hidden coordinates so backend auto-geocodes the new address
      if (capturedCoords) clearCapturedCoords();
      if (locationEl.value.trim().length >= 4) setFieldError(locationEl, 'locationError', '');
      clearTimeout(dupTimer);
      dupTimer = setTimeout(checkDuplicate, 250);
    });
    if (streetAreaEl) {
      streetAreaEl.addEventListener('input', () => {
        if (streetAreaEl.value.trim().length >= 3) setFieldError(streetAreaEl, 'streetAreaError', '');
      });
    }
    if (pincodeEl) {
      pincodeEl.addEventListener('input', () => {
        const cleaned = pincodeEl.value.replace(/\D/g, '').slice(0, 6);
        pincodeEl.value = cleaned;
        if (cleaned.length < 6) {
          lastLookedUpPin = '';
          if (pincodeStatusEl) {
            pincodeStatusEl.className = 'gps-status';
            pincodeStatusEl.textContent = 'Enter a 6-digit Indian pincode to auto-fill Location and jump the map preview.';
          }
        } else {
          setFieldError(pincodeEl, 'pincodeError', '');
          lookupPincodeAndFill(cleaned);
        }
      });
    }

    // URL Auto-Fill support
    const params = new URLSearchParams(window.location.search);
    if (params.get('category')) categoryEl.value = params.get('category');
    if (params.get('location')) locationEl.value = params.get('location');
    if (params.get('description')) descriptionEl.value = params.get('description').slice(0, 2000);
    if (params.get('category') || params.get('location') || params.get('description')) {
      refreshHints();
      if (charCount) charCount.textContent = `${descriptionEl.value.length} / 2000`;
      if (params.get('location')) forwardGeocode(true);
      checkDuplicate();
    } else if (CivicAuth.getCitizenToken()) {
      const cachedUser = CivicAuth.getCitizenUser();
      if (cachedUser && cachedUser.defaultAddress && !locationEl.value.trim()) {
        locationEl.value = cachedUser.defaultAddress;
      }
    }

    // Copy ID & Receipt (.txt)
    const copyIdBtn = document.getElementById('copyIdBtn');
    const dlReceiptBtn = document.getElementById('downloadReceiptBtn');
    if (copyIdBtn) {
      copyIdBtn.addEventListener('click', async () => {
        if (!lastCreatedComplaint) return;
        try { await navigator.clipboard.writeText(lastCreatedComplaint.id); } catch {}
        if (window.CivicMotion) window.CivicMotion.pop(copyIdBtn);
        CivicUI.toast(`Copied ${lastCreatedComplaint.id} to clipboard.`, 'success');
      });
    }
    if (dlReceiptBtn) {
      dlReceiptBtn.addEventListener('click', () => {
        if (lastCreatedComplaint) CivicUI.downloadReceiptTxt(lastCreatedComplaint);
      });
    }

    // Reset handler
    form.addEventListener('reset', () => {
      setTimeout(() => {
        clearCapturedCoords();
        lastLookedUpPin = '';
        if (pincodeStatusEl) {
          pincodeStatusEl.className = 'gps-status';
          pincodeStatusEl.textContent = 'Enter a 6-digit Indian pincode to auto-fill Location and jump the map preview.';
        }
        if (pickerMarker && pickerMap) { pickerMap.removeLayer(pickerMarker); pickerMarker = null; }
        if (pickerSearchResults) { pickerSearchResults.classList.remove('open'); pickerSearchResults.innerHTML = ''; }
        if (charCount) charCount.textContent = '0 / 2000';
        clearImage();
        if (dupAlert) dupAlert.classList.remove('visible');
        refreshHints();
      }, 0);
    });

    // Submit complaint
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const catOk = setFieldError(categoryEl, 'categoryError', categoryEl.value ? '' : 'Please select a complaint category.');
      const descVal = descriptionEl.value.trim();
      const descOk = setFieldError(descriptionEl, 'descriptionError', !descVal ? 'Please describe the issue.' : descVal.length < 20 ? 'Please write at least 20 characters so our team can route your report accurately.' : '');
      const locVal = locationEl.value.trim();
      const locOk = setFieldError(locationEl, 'locationError', locVal.length >= 4 ? '' : 'Please enter your Area / City / State.');
      const streetVal = streetAreaEl ? streetAreaEl.value.trim() : '';
      const streetOk = setFieldError(streetAreaEl, 'streetAreaError', streetVal.length >= 3 ? '' : 'Please enter your Street / Colony / House Area.');
      const pinVal = pincodeEl ? pincodeEl.value.trim() : '';
      const pinOk = setFieldError(pincodeEl, 'pincodeError', !pinVal || /^\d{6}$/.test(pinVal) ? '' : 'Enter a valid 6-digit Indian pincode.');
      const consentOk = setFieldError(consentEl, 'consentError', consentEl.checked ? '' : 'Please acknowledge the Privacy Notice before submitting.');
      if (!catOk || !descOk || !locOk || !streetOk || !pinOk || !consentOk) {
        CivicUI.toast('Please fix the highlighted fields.', 'error');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting Report...';

      // Upload EXIF-stripped photo first if present
      let photoId = null;
      if (compressedPhotoFile) {
        const upRes = await CivicAPI.uploadPhoto(compressedPhotoFile);
        if (!upRes.ok || !upRes.data) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Submit Complaint';
          const imgErr = document.getElementById('imageError');
          if (imgErr) { imgErr.textContent = upRes.error || 'Photo upload rejected by server.'; imgErr.classList.add('visible'); }
          return;
        }
        photoId = upRes.data.photoId;
      }

      const payload = {
        category: categoryEl.value,
        description: descVal,
        location: locVal,
        street_area: streetVal,
        pincode: pinVal,
        landmark: landmarkEl ? landmarkEl.value.trim() : '',
        contactPrivate: contactEl ? contactEl.value.trim() : '',
        consentAccepted: consentEl.checked,
        photoId
      };
      // Only send hidden lat/lng when captured via Live Location, Map Pin, or Locate;
      // otherwise omit so the backend accurately geocodes location + pincode + India.
      if (hiddenLat && hiddenLng && hiddenLat.value && hiddenLng.value) {
        const latN = Number(hiddenLat.value);
        const lngN = Number(hiddenLng.value);
        if (Number.isFinite(latN) && Number.isFinite(lngN)) {
          payload.latitude = latN;
          payload.longitude = lngN;
          payload.coords = [lngN, latN];
        }
      } else if (capturedCoords) {
        payload.coords = capturedCoords;
        payload.longitude = capturedCoords[0];
        payload.latitude = capturedCoords[1];
      }

      const res = await CivicAPI.createComplaint(payload);

      submitBtn.disabled = false;
      submitBtn.textContent = 'Submit Complaint';

      if (!res.ok || !res.data) {
        CivicUI.toast(res.error || 'Failed to submit complaint.', 'error');
        return;
      }

      const created = res.data;
      lastCreatedComplaint = created;
      document.getElementById('confirmComplaintId').textContent = created.id;
      document.getElementById('confirmCategory').textContent = created.category;
      document.getElementById('confirmPrioritySla').innerHTML = `${CivicUI.getPriorityBadge(created.priority)} <span style="font-size:0.82rem;margin-left:4px;">${created.slaHours}h SLA</span>`;
      document.getElementById('confirmDepartment').textContent = created.department;
      document.getElementById('confirmLocation').textContent = `${CivicUI.formatLocation(created.location, created.pincode, created.street_area)} — Pending Admin Map Approval`;
      document.getElementById('confirmTrackLink').href = `track.html?id=${encodeURIComponent(created.id)}`;
      document.getElementById('confirmEmergencyBar').style.display = created.emergencyBanner ? 'flex' : 'none';
      document.getElementById('confirmGovtIdWarn').style.display = created.govtIdWarning ? 'block' : 'none';

      if (window.CivicMotion) window.CivicMotion.pop(submitBtn);
      form.reset();
      CivicUI.openModal('confirmationModal');
      CivicUI.toast(`Complaint ${created.id} registered!`, 'success');
    });
  }

  /* ------------------------------------------------------------------------
     5. Track Complaint Page (track.html — strictly PII masked)
     ------------------------------------------------------------------------ */
  async function initTrackingPage() {
    const form = document.getElementById('trackForm');
    if (!form) return;

    const input = document.getElementById('trackIdInput');
    const resultArea = document.getElementById('trackResultArea');
    const chips = document.getElementById('sampleIdChips');

    const listRes = await CivicAPI.listComplaints();
    if (chips && listRes.ok && listRes.data && listRes.data.complaints) {
      const sample = ['SCG-2026-1042', 'SCG-2026-1048', 'SCG-2026-1046', 'SCG-2026-9999'];
      chips.innerHTML = sample.map((id) => `<button type="button" class="chip-btn" data-sample-id="${id}">${id}</button>`).join('');
      chips.querySelectorAll('[data-sample-id]').forEach((b) => {
        b.addEventListener('click', () => { input.value = b.getAttribute('data-sample-id'); runLookup(input.value); });
      });
    }

    const renderEmpty = () => {
      resultArea.innerHTML = `<div class="state-box"><h3>Enter a Complaint ID (SCG-YYYY-NNNN)</h3><p>Example: <code>SCG-2026-1042</code>. Personal contact details are strictly masked on public tracking.</p></div>`;
    };
    const renderNotFound = (q) => {
      resultArea.innerHTML = `<div class="state-box"><div class="state-box-icon error"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6m0-6 6 6"/></svg></div><h3>Ticket Not Found</h3><p>No complaint matched <strong>${CivicUI.escapeHtml(q.toUpperCase())}</strong>. Check the format <code>SCG-YYYY-NNNN</code> (example: <code>SCG-2026-1042</code>).</p><button type="button" class="btn btn-primary btn-sm" id="tryExampleTrackBtn">Try SCG-2026-1042</button></div>`;
      const b = document.getElementById('tryExampleTrackBtn');
      if (b) b.addEventListener('click', () => { input.value = 'SCG-2026-1042'; runLookup('SCG-2026-1042'); });
    };

    const renderRating = (c) => {
      if (c.status !== 'Resolved') return '';
      if (c.rating && c.rating.score) {
        return `<div class="rating-card"><strong>Citizen Rating:</strong> <span style="color:#f59e0b;font-size:1.1rem;">${'★'.repeat(c.rating.score)}${'☆'.repeat(5 - c.rating.score)}</span> (${c.rating.score}/5)</div>`;
      }
      return `<div class="rating-card"><strong>Rate Resolution Quality</strong><div class="star-rating">${[1,2,3,4,5].map((n) => `<button type="button" class="star-btn" data-star="${n}">★</button>`).join('')}</div><textarea id="ratingFeedbackInput" class="form-control" rows="2" placeholder="Optional feedback..." style="min-height:66px;margin-bottom:0.65rem;"></textarea><button type="button" class="btn btn-primary btn-sm" id="submitRatingBtn" disabled>Submit Rating</button></div>`;
    };

    const renderComplaint = (c) => {
      const timelineHtml = (c.timeline || []).map((st) => `
        <li class="timeline-item ${st.done ? 'done' : st.current ? 'current' : ''}">
          <span class="timeline-marker"></span>
          <div class="timeline-title">${CivicUI.escapeHtml(st.step)}</div>
          <div class="timeline-date">${st.date ? CivicUI.formatDate(st.date, true) : 'Upcoming'}</div>
          <div class="timeline-note">${CivicUI.escapeHtml(st.note)}</div>
        </li>
      `).join('');

      resultArea.innerHTML = `
        <div class="track-result-grid">
          <div class="card">
            <div class="card-header">
              <div><div class="table-id">${CivicUI.escapeHtml(c.id)}</div><h2 style="font-size:1.2rem;margin-top:2px;">${CivicUI.escapeHtml(c.title)}</h2></div>
              <span class="upvote-pill ${(c.upvotes || 1) >= 5 ? 'hot' : ''}">▲ ${Number(c.upvotes) || 1}</span>
            </div>
            <div class="card-body">
              <div style="display:flex;gap:0.45rem;flex-wrap:wrap;margin-bottom:0.9rem;">
                ${CivicUI.getStatusBadge(c.status)} ${CivicUI.getPriorityBadge(c.priority)} ${CivicUI.getSlaBadge(c.sla)}
                <span class="badge" style="background:var(--bg-surface-alt);color:var(--text-secondary);">${CivicUI.escapeHtml(c.category)}</span>
              </div>
              <p style="color:var(--text-secondary);font-size:0.93rem;">${CivicUI.escapeHtml(c.description)}</p>
              ${c.resolutionNote ? `<div class="resolution-callout"><div class="resolution-callout-label">Latest Action / Resolution Note</div><div>${CivicUI.escapeHtml(c.resolutionNote)}</div></div>` : ''}
              <div class="detail-kv-grid">
                <div class="kv-item"><div class="kv-label">Location</div><div class="kv-value">${CivicUI.escapeHtml(CivicUI.formatLocation(c.location, c.pincode, c.street_area))}</div></div>
                <div class="kv-item"><div class="kv-label">Department</div><div class="kv-value">${CivicUI.escapeHtml(c.department)}</div></div>
                <div class="kv-item"><div class="kv-label">Field Unit</div><div class="kv-value">${CivicUI.escapeHtml(c.assignedUnit || 'Pending assignment')}</div></div>
                <div class="kv-item"><div class="kv-label">SLA Target</div><div class="kv-value tabular">${c.slaHours || 48}h (${CivicUI.formatDate(c.slaDeadline, true)})</div></div>
              </div>
              ${renderRating(c)}
            </div>
          </div>
          <div class="card">
            <div class="card-header"><h3 style="font-size:1.05rem;">Status Timeline</h3></div>
            <div class="card-body"><ul class="timeline">${timelineHtml}</ul></div>
          </div>
        </div>
      `;

      const submitBtn = document.getElementById('submitRatingBtn');
      if (submitBtn) {
        let score = 0;
        const stars = document.querySelectorAll('[data-star]');
        stars.forEach((s) => s.addEventListener('click', () => {
          score = Number(s.getAttribute('data-star'));
          stars.forEach((x) => x.classList.toggle('active', Number(x.getAttribute('data-star')) <= score));
          submitBtn.disabled = false;
        }));
        submitBtn.addEventListener('click', async () => {
          const fb = (document.getElementById('ratingFeedbackInput') || {}).value || '';
          const r = await CivicAPI.rate(c.id, score, fb);
          if (r.ok && r.data) { CivicUI.toast('Thank you for your feedback!', 'success'); renderComplaint(r.data); }
        });
      }
    };

    const runLookup = async (raw) => {
      const q = String(raw || '').trim();
      if (!q) { renderEmpty(); return; }
      resultArea.innerHTML = `<div class="state-box"><div class="spinner" style="margin:0 auto 0.8rem;"></div><p>Looking up ${CivicUI.escapeHtml(q.toUpperCase())}...</p></div>`;
      const res = await CivicAPI.trackComplaint(q);
      if (res.ok && res.data) renderComplaint(res.data);
      else renderNotFound(q);
    };

    form.addEventListener('submit', (e) => { e.preventDefault(); runLookup(input.value); });
    const idParam = new URLSearchParams(window.location.search).get('id');
    if (idParam) { input.value = idParam; runLookup(idParam); } else { renderEmpty(); }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    try { await CivicMeta.load(); } catch (e) { console.error('[CivicPulse] Meta load error:', e); }
    try { renderHomeCategories(); } catch (e) { console.error('[CivicPulse] Categories error:', e); }
    try { await refreshHomeStats(); } catch (e) { console.error('[CivicPulse] Stats error:', e); }
    try { initCityMap(); } catch (e) { console.error('[CivicPulse] City map error:', e); }
    try { initComplaintForm(); } catch (e) { console.error('[CivicPulse] Complaint form error:', e); }
    try { initTrackingPage(); } catch (e) { console.error('[CivicPulse] Track page error:', e); }
  });
})();
