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
    const hitl = c.hitlRequired && c.status !== 'Resolved'
      ? '<span class="hitl-table-badge" style="margin-top:0;">HITL Pending</span>'
      : '';
    return `
      <div class="popup-id">${CivicUI.escapeHtml(c.id)}</div>
      <div class="popup-title">${CivicUI.escapeHtml(c.category)}: ${CivicUI.escapeHtml(c.title)}</div>
      <div class="popup-meta">${CivicUI.escapeHtml(c.location)}</div>
      <div style="display:flex;gap:0.35rem;flex-wrap:wrap;align-items:center;margin-bottom:0.45rem;">
        ${CivicUI.getPriorityBadge(c.priority)}
        ${CivicUI.getSlaBadge(c.sla)}
        <span class="upvote-pill ${(c.upvotes || 1) >= 5 ? 'hot' : ''}" style="font-size:0.7rem;padding:0.12rem 0.42rem;">▲ ${Number(c.upvotes) || 1}</span>
        ${hitl}
      </div>
      <div class="popup-footer">
        ${CivicUI.getStatusBadge(c.status)}
        <a href="track.html?id=${encodeURIComponent(c.id)}" style="font-size:0.8rem;font-weight:600;">Track &rarr;</a>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     1. Homepage Categories & Live Stats
     ------------------------------------------------------------------------ */
  function renderHomeCategories() {
    const grid = document.getElementById('homeCategoriesGrid');
    if (!grid) return;
    const meta = CivicMeta.get();
    grid.innerHTML = meta.categories
      .map((c) => `
        <a class="category-card" href="complaint.html?category=${encodeURIComponent(c.value)}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;">
            <h3>${CivicUI.escapeHtml(c.label)}</h3>
            ${CivicUI.getPriorityBadge(c.basePriority)}
          </div>
          <p>${CivicUI.escapeHtml(c.description)}</p>
          <span style="font-size:0.74rem;color:var(--accent-text);font-weight:600;margin-top:auto;">${CivicUI.escapeHtml(c.department)}</span>
        </a>
      `)
      .join('');
  }

  async function refreshHomeStats() {
    const totalEl = document.getElementById('statTotal');
    if (!totalEl) return;
    const res = await CivicAPI.getStats();
    if (!res.ok || !res.data || typeof res.data.total !== 'number') {
      totalEl.textContent = 'No data yet';
      ['statPending', 'statProgress', 'statResolved'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.textContent = 'No data yet';
      });
      return;
    }
    const s = res.data;
    if (s.total === 0) {
      totalEl.textContent = '0';
      document.getElementById('statPending').textContent = '0';
      document.getElementById('statProgress').textContent = '0';
      document.getElementById('statResolved').textContent = '0';
    } else {
      totalEl.textContent = String(s.total);
      document.getElementById('statPending').textContent = String(s.pending);
      document.getElementById('statProgress').textContent = String(s.inProgress);
      document.getElementById('statResolved').textContent = String(s.resolved);
    }
    const clk = document.getElementById('serverClockBadge');
    if (clk && s.serverTimeUtc) {
      clk.textContent = `Server: ${CivicUI.formatDate(s.serverTimeUtc, true)}`;
    }
  }

  /* ------------------------------------------------------------------------
     2. Homepage Live Map (Leaflet Primary + Optional Google Maps)
     ------------------------------------------------------------------------ */
  async function initCityMap() {
    const container = document.getElementById('cityMap');
    if (!container) return;

    const loadingState = document.getElementById('mapLoadingState');
    const errorState = document.getElementById('mapErrorState');
    const statusText = document.getElementById('mapSearchStatus');
    const providerBadge = document.getElementById('mapProviderBadge');
    const searchForm = document.getElementById('mapSearchForm');
    const searchInput = document.getElementById('mapSearchInput');
    const resetBtn = document.getElementById('mapResetBtn');
    const refreshBtn = document.getElementById('mapRefreshBtn');
    const retryBtn = document.getElementById('mapRetryBtn');

    if (retryBtn) retryBtn.addEventListener('click', () => window.location.reload());

    // Check optional Google Maps key from /api/config (fallback to Leaflet cleanly)
    let useGoogle = false;
    const gKey = await CivicMaps.shouldUseGoogle();
    if (gKey) {
      useGoogle = await CivicMaps.loadGoogleScript(gKey);
    }

    let currentComplaints = [];
    let leafletMap = null;
    let leafletLayer = null;
    let gMap = null;
    let gMarkers = [];
    let gInfoWindow = null;

    const hideLoading = () => { if (loadingState) loadingState.classList.add('hidden'); if (errorState) errorState.classList.add('hidden'); };
    const showError = (msg) => {
      if (loadingState) loadingState.classList.add('hidden');
      if (errorState) errorState.classList.remove('hidden');
      const e = document.getElementById('mapErrorMsg');
      if (e && msg) e.textContent = msg;
    };

    const drawMarkers = (items, fitAll = false) => {
      if (useGoogle && gMap) {
        gMarkers.forEach((m) => m.setMap(null));
        gMarkers = [];
        const bounds = new google.maps.LatLngBounds();
        let count = 0;
        items.forEach((c) => {
          if (!Array.isArray(c.coords) || c.coords.length !== 2) return;
          const pos = { lat: Number(c.coords[1]), lng: Number(c.coords[0]) };
          if (!Number.isFinite(pos.lat) || !Number.isFinite(pos.lng)) return;
          count++;
          bounds.extend(pos);
          const marker = new google.maps.Marker({
            map: gMap,
            position: pos,
            title: `${c.id} — ${c.category}`,
            icon: {
              path: google.maps.SymbolPath.CIRCLE,
              scale: 9,
              fillColor: STATUS_COLOR[c.status] || '#d97706',
              fillOpacity: 1,
              strokeColor: '#ffffff',
              strokeWeight: 2.5
            }
          });
          marker.addListener('click', () => {
            gInfoWindow.setContent(buildPublicPopupHtml(c));
            gInfoWindow.open(gMap, marker);
          });
          gMarkers.push(marker);
        });
        if (fitAll && count > 1) gMap.fitBounds(bounds);
        else if (fitAll && count === 1) { gMap.setCenter(bounds.getCenter()); gMap.setZoom(14); }
        return count;
      }

      if (!leafletMap || !leafletLayer) return 0;
      leafletLayer.clearLayers();
      const latLngs = [];
      items.forEach((c) => {
        if (!Array.isArray(c.coords) || c.coords.length !== 2) return;
        const lng = Number(c.coords[0]);
        const lat = Number(c.coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        latLngs.push([lat, lng]);
        L.marker([lat, lng], { icon: makeLeafletIcon(c.status) })
          .bindPopup(buildPublicPopupHtml(c), { maxWidth: 295 })
          .addTo(leafletLayer);
      });
      if (fitAll && latLngs.length > 1) leafletMap.fitBounds(latLngs, { padding: [40, 40], maxZoom: 14 });
      else if (fitAll && latLngs.length === 1) leafletMap.setView(latLngs[0], 14);
      return latLngs.length;
    };

    const syncLive = async (fitAll = false, notify = false) => {
      const res = await CivicAPI.listComplaints();
      if (!res.ok || !res.data) {
        if (statusText) statusText.textContent = 'Unable to reach /api/complaints right now.';
        return;
      }
      currentComplaints = res.data.complaints || [];
      refreshHomeStats();
      const q = searchInput ? searchInput.value.trim().toLowerCase() : '';
      const filtered = q
        ? currentComplaints.filter((c) =>
            c.id.toLowerCase().includes(q) || c.location.toLowerCase().includes(q) ||
            (c.landmark || '').toLowerCase().includes(q) || c.category.toLowerCase().includes(q) ||
            c.title.toLowerCase().includes(q)
          )
        : currentComplaints;
      const shown = drawMarkers(filtered, fitAll);
      const stamp = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if (statusText) statusText.textContent = `Showing ${shown} live SQLite marker${shown === 1 ? '' : 's'} (synced at ${stamp}).`;
      if (notify) CivicUI.toast(`Synced ${shown} live complaints.`, 'info');
    };

    if (useGoogle) {
      if (providerBadge) providerBadge.textContent = 'Google Maps';
      gMap = new google.maps.Map(container, { center: { lat: DEFAULT_COORDS[1], lng: DEFAULT_COORDS[0] }, zoom: 12 });
      gInfoWindow = new google.maps.InfoWindow();
      hideLoading();
      await syncLive(true, false);
    } else {
      if (providerBadge) providerBadge.textContent = 'Leaflet + OSM';
      if (typeof window.L === 'undefined') {
        showError('Leaflet map library failed to load. Please check your connection.');
        return;
      }
      leafletMap = L.map('cityMap').setView([DEFAULT_COORDS[1], DEFAULT_COORDS[0]], 12);
      const homeTiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19
      }).addTo(leafletMap);
      let homeTileNotice = document.getElementById('cityMapTileNotice');
      if (!homeTileNotice && container.parentElement) {
        homeTileNotice = document.createElement('div');
        homeTileNotice.id = 'cityMapTileNotice';
        homeTileNotice.className = 'tile-fallback-notice';
        homeTileNotice.setAttribute('role', 'status');
        container.parentElement.appendChild(homeTileNotice);
      }
      CivicUI.attachTileFallback(homeTiles, homeTileNotice);
      leafletLayer = L.layerGroup().addTo(leafletMap);
      hideLoading();
      setTimeout(() => leafletMap.invalidateSize(), 150);
      await syncLive(true, false);
      window.addEventListener('resize', () => leafletMap.invalidateSize());
      window.addEventListener('orientationchange', () => setTimeout(() => leafletMap.invalidateSize(), 200));
    }

    window.addEventListener('focus', () => syncLive(false, false));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncLive(false, false); });
    if (refreshBtn) refreshBtn.addEventListener('click', async () => { refreshBtn.disabled = true; await syncLive(true, true); refreshBtn.disabled = false; });

    if (searchForm && searchInput) {
      searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = searchInput.value.trim().toLowerCase();
        const filtered = q
          ? currentComplaints.filter((c) =>
              c.id.toLowerCase().includes(q) || c.location.toLowerCase().includes(q) ||
              (c.landmark || '').toLowerCase().includes(q) || c.category.toLowerCase().includes(q) ||
              c.title.toLowerCase().includes(q)
            )
          : currentComplaints;
        if (filtered.length === 0) {
          CivicUI.toast('No matching complaints found on the map.', 'warning');
          if (statusText) statusText.textContent = `No markers matched "${searchInput.value.trim()}".`;
          return;
        }
        const n = drawMarkers(filtered, true);
        if (statusText) statusText.textContent = `Showing ${n} matching marker${n === 1 ? '' : 's'}.`;
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        drawMarkers(currentComplaints, true);
        if (statusText) statusText.textContent = `Showing all ${currentComplaints.length} live SQLite markers.`;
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
    const landmarkEl = document.getElementById('complaintLandmark');
    const contactEl = document.getElementById('complaintContact');
    const consentEl = document.getElementById('privacyConsent');
    const inputLat = document.getElementById('inputLat');
    const inputLng = document.getElementById('inputLng');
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
    let coordSource = 'Default City Fallback';
    let compressedPhotoFile = null;
    let matchedDuplicateId = null;
    let lastCreatedComplaint = null;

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

    // Two-Way Leaflet Pin Picker <-> lat/lng inputs <-> address
    let pickerMap = null;
    let pickerMarker = null;
    const syncCoordUi = (lng, lat, label, isExact, moveMap = false) => {
      capturedCoords = [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
      coordSource = label;
      if (inputLat) inputLat.value = lat.toFixed(5);
      if (inputLng) inputLng.value = lng.toFixed(5);
      if (coordReadout) coordReadout.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      if (coordSourceBadge) {
        coordSourceBadge.textContent = label;
        coordSourceBadge.className = `coord-source-pill ${isExact ? 'exact' : 'fallback'}`;
      }
      if (pickerMarker) pickerMarker.setLatLng([lat, lng]);
      if (pickerMap && moveMap) pickerMap.setView([lat, lng], Math.max(pickerMap.getZoom(), 15));
    };

    const reverseGeocode = async (lat, lng, force = false) => {
      const res = await CivicAPI.geocodeReverse(lat, lng);
      if (res.ok && res.data && res.data.found && res.data.address) {
        const shortAddr = res.data.address.split(',').slice(0, 3).map((s) => s.trim()).join(', ');
        if (force || !locationEl.value.trim()) {
          locationEl.value = shortAddr;
          setFieldError(locationEl, 'locationError', '');
          checkDuplicate();
        }
        if (gpsStatus) { gpsStatus.className = 'gps-status success'; gpsStatus.textContent = `Pinned: ${shortAddr}`; }
      } else if (gpsStatus) {
        gpsStatus.className = 'gps-status warn';
        gpsStatus.textContent = `Coordinates set (${lat.toFixed(4)}, ${lng.toFixed(4)}). Reverse geocoding unavailable; enter street manually.`;
      }
    };

    const forwardGeocode = async (silent = false) => {
      const q = [locationEl.value.trim(), landmarkEl ? landmarkEl.value.trim() : ''].filter(Boolean).join(', ');
      if (q.length < 3) { if (!silent) CivicUI.toast('Enter at least 3 characters of address first.', 'warning'); return; }
      if (geocodeBtn) { geocodeBtn.disabled = true; geocodeBtn.textContent = '...'; }
      const res = await CivicAPI.geocodeSearch(q);
      if (geocodeBtn) { geocodeBtn.disabled = false; geocodeBtn.textContent = 'Locate'; }
      if (res.ok && res.data && res.data.found) {
        syncCoordUi(res.data.lng, res.data.lat, 'Geocoded Pin', true, true);
        if (gpsStatus) { gpsStatus.className = 'gps-status success'; gpsStatus.textContent = `Matched coordinates: ${res.data.lat.toFixed(4)}, ${res.data.lng.toFixed(4)}`; }
        if (!silent) CivicUI.toast('Map pin moved to address.', 'success');
      } else if (!silent) {
        if (gpsStatus) { gpsStatus.className = 'gps-status warn'; gpsStatus.textContent = 'Could not locate address automatically. Drag the pin manually.'; }
        CivicUI.toast('Geocoder returned no match — drag the pin manually.', 'warning');
      }
    };

    if (document.getElementById('locationPickerMap') && typeof window.L !== 'undefined') {
      pickerMap = L.map('locationPickerMap').setView([DEFAULT_COORDS[1], DEFAULT_COORDS[0]], 12);
      const pickerTiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap', maxZoom: 19 }).addTo(pickerMap);
      const pickerEl = document.getElementById('locationPickerMap');
      let pickerTileNotice = document.getElementById('pickerTileNotice');
      if (!pickerTileNotice && pickerEl.parentElement) {
        pickerTileNotice = document.createElement('div');
        pickerTileNotice.id = 'pickerTileNotice';
        pickerTileNotice.className = 'tile-fallback-notice';
        pickerTileNotice.setAttribute('role', 'status');
        pickerEl.parentElement.appendChild(pickerTileNotice);
      }
      CivicUI.attachTileFallback(pickerTiles, pickerTileNotice);
      pickerMarker = L.marker([DEFAULT_COORDS[1], DEFAULT_COORDS[0]], { draggable: true }).addTo(pickerMap);
      setTimeout(() => pickerMap.invalidateSize(), 150);

      pickerMarker.on('dragend', async () => {
        const p = pickerMarker.getLatLng();
        syncCoordUi(p.lng, p.lat, 'Map Pin (Exact)', true, false);
        await reverseGeocode(p.lat, p.lng, true);
      });
      pickerMap.on('click', async (ev) => {
        syncCoordUi(ev.latlng.lng, ev.latlng.lat, 'Map Pin (Exact)', true, false);
        await reverseGeocode(ev.latlng.lat, ev.latlng.lng, true);
      });
      window.addEventListener('resize', () => pickerMap.invalidateSize());
    }

    const onManualLatLng = () => {
      const lat = Number(inputLat.value);
      const lng = Number(inputLng.value);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        syncCoordUi(lng, lat, 'Manual Coords', true, true);
      }
    };
    if (inputLat) inputLat.addEventListener('change', onManualLatLng);
    if (inputLng) inputLng.addEventListener('change', onManualLatLng);
    if (geocodeBtn) geocodeBtn.addEventListener('click', () => forwardGeocode(false));

    if (gpsBtn) {
      gpsBtn.addEventListener('click', () => {
        if (!navigator.geolocation) {
          CivicUI.toast('Geolocation is unavailable in this browser. Drag the pin or click Locate.', 'warning');
          return;
        }
        gpsBtn.disabled = true;
        gpsBtn.textContent = 'Locating...';
        if (gpsStatus) { gpsStatus.className = 'gps-status'; gpsStatus.textContent = 'Requesting high-accuracy device GPS...'; }
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            syncCoordUi(pos.coords.longitude, pos.coords.latitude, 'GPS Exact', true, true);
            gpsBtn.disabled = false;
            gpsBtn.classList.add('captured');
            gpsBtn.textContent = 'GPS Pinned';
            await reverseGeocode(pos.coords.latitude, pos.coords.longitude, !locationEl.value.trim());
            CivicUI.toast('GPS location captured and pinned.', 'success');
          },
          (err) => {
            gpsBtn.disabled = false;
            gpsBtn.textContent = 'Use GPS';
            const msg = err && err.code === 1
              ? 'GPS permission denied. Click Locate or drag the pin on the map.'
              : 'GPS unavailable/timed out. Please place the pin manually.';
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
        previewSize.textContent = `${(result.size / 1024).toFixed(0)} KB • EXIF stripped`;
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
      if (locationEl.value.trim().length >= 4) setFieldError(locationEl, 'locationError', '');
      clearTimeout(dupTimer);
      dupTimer = setTimeout(checkDuplicate, 250);
    });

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
        capturedCoords = null;
        coordSource = 'Default City Fallback';
        if (coordReadout) coordReadout.textContent = `${DEFAULT_COORDS[1].toFixed(5)}, ${DEFAULT_COORDS[0].toFixed(5)}`;
        if (coordSourceBadge) { coordSourceBadge.textContent = 'Default City Fallback'; coordSourceBadge.className = 'coord-source-pill fallback'; }
        if (pickerMarker) pickerMarker.setLatLng([DEFAULT_COORDS[1], DEFAULT_COORDS[0]]);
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
      const descOk = setFieldError(descriptionEl, 'descriptionError', !descVal ? 'Please describe the issue.' : descVal.length < 20 ? 'Please write at least 20 characters for accurate 4-agent triage.' : '');
      const locVal = locationEl.value.trim();
      const locOk = setFieldError(locationEl, 'locationError', locVal.length >= 4 ? '' : 'Please enter a valid street or area name.');
      const consentOk = setFieldError(consentEl, 'consentError', consentEl.checked ? '' : 'Please acknowledge the Privacy Notice before submitting.');
      if (!catOk || !descOk || !locOk || !consentOk) {
        CivicUI.toast('Please fix the highlighted fields.', 'error');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Running 4-Agent Triage...';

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

      const finalCoords = capturedCoords || DEFAULT_COORDS;
      const res = await CivicAPI.createComplaint({
        category: categoryEl.value,
        description: descVal,
        location: locVal,
        landmark: landmarkEl ? landmarkEl.value.trim() : '',
        coords: finalCoords,
        contactPrivate: contactEl ? contactEl.value.trim() : '',
        consentAccepted: consentEl.checked,
        photoId
      });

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
      document.getElementById('confirmLocation').textContent = `${created.location} (${created.coords[1].toFixed(4)}, ${created.coords[0].toFixed(4)} • ${capturedCoords ? coordSource : 'Default City Fallback'})`;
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
                <div class="kv-item"><div class="kv-label">Location</div><div class="kv-value">${CivicUI.escapeHtml(c.location)}</div></div>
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
    await CivicMeta.load();
    renderHomeCategories();
    await refreshHomeStats();
    initCityMap();
    initComplaintForm();
    initTrackingPage();
  });
})();
