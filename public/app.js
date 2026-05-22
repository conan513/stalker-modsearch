'use strict';

// ── State ──────────────────────────────────────────────────────────────────
const state = {
  query: '',
  category: '',
  sort: 'ranktoday-desc',
  page: 1,
  totalPages: 1,
  loading: false,
  addons: [],
};

// ── DOM refs ───────────────────────────────────────────────────────────────
const grid = document.getElementById('addons-grid');
const pagination = document.getElementById('pagination');
const searchInput = document.getElementById('search-input');
const sortSelect = document.getElementById('sort-select');
const categorySelect = document.getElementById('category-select');
const resultsCount = document.getElementById('results-count');

// Addon Detail Modal
const modalBackdrop = document.getElementById('modal-backdrop');
const modalContent = document.getElementById('modal-content');
const modalClose = document.getElementById('modal-close');

// Settings Modal
const settingsBackdrop = document.getElementById('settings-backdrop');
const settingsTrigger = document.getElementById('settings-trigger');
const settingsClose = document.getElementById('settings-close');
const settingsCancel = document.getElementById('settings-cancel');
const settingsSave = document.getElementById('settings-save');
const settingsDlPath = document.getElementById('settings-dl-path');

// Downloads panel
const dlPanel = document.getElementById('dl-panel');
const dlPanelToggle = document.getElementById('dl-panel-toggle');
const dlPanelCount = document.getElementById('dl-panel-count');
const dlList = document.getElementById('dl-list');

const toast = document.getElementById('toast');

// ── Init ───────────────────────────────────────────────────────────────────
async function init() {
  // Collapse downloads panel by default
  dlPanel.classList.add('collapsed');
  
  await loadCategories();
  await loadSettings();
  await fetchAddons();
  
  // Initial poll for any active downloads left from previous backend session
  pollDownloads();
}

// ── Load Categories ────────────────────────────────────────────────────────
async function loadCategories() {
  try {
    const res = await fetch('/api/categories');
    const data = await res.json();
    if (!data.success) return;
    Object.entries(data.categories).forEach(([val, label]) => {
      if (!val) return;
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      categorySelect.appendChild(opt);
    });
  } catch (e) {
    console.warn('Could not load categories:', e);
  }
}

// ── Fetch Addons ──────────────────────────────────────────────────────────
async function fetchAddons() {
  if (state.loading) return;
  state.loading = true;
  renderLoader();

  const params = new URLSearchParams({
    q: state.query,
    category: state.category,
    sort: state.sort,
    page: state.page,
  });

  try {
    const res = await fetch(`/api/addons?${params}`);
    const data = await res.json();

    if (!data.success) throw new Error(data.error || 'Ismeretlen hiba');

    state.addons = data.addons;
    state.totalPages = data.totalPages || 1;

    renderGrid(data.addons);
    renderPagination(data.currentPage, data.totalPages);
    updateResultsCount(data.addons.length);
  } catch (err) {
    renderError(err.message);
  } finally {
    state.loading = false;
  }
}

// ── Settings Management ────────────────────────────────────────────────────
async function loadSettings() {
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    if (data.success && data.settings) {
      settingsDlPath.value = data.settings.downloadPath;
    }
  } catch (e) {
    console.error('Sikertelen beállítás betöltés:', e);
  }
}

async function saveSettings() {
  const downloadPath = settingsDlPath.value.trim();
  if (!downloadPath) {
    showToast('Kérlek adj meg egy érvényes elérési utat!');
    return;
  }
  
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ downloadPath })
    });
    const data = await res.json();
    if (data.success) {
      showToast('Mentve: ' + data.settings.downloadPath);
      settingsBackdrop.classList.remove('open');
    } else {
      showToast('Hiba: ' + data.error);
    }
  } catch (e) {
    showToast('Hálózati hiba történt.');
  }
}

// ── Downloads Handling ─────────────────────────────────────────────────────
async function startDownload(url, title) {
  if (!url) return;
  try {
    const res = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, title })
    });
    const data = await res.json();
    if (data.success) {
      showToast('Átvitel elindítva: ' + title);
      dlPanel.classList.remove('collapsed');
      pollDownloads();
    } else {
      showToast('Hiba: ' + data.error);
    }
  } catch (e) {
    showToast('Nem sikerült kapcsolatot létesíteni.');
  }
}

let pollInterval = null;
function startPolling() {
  if (pollInterval) return;
  pollInterval = setInterval(pollDownloads, 2000);
}
function stopPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

async function pollDownloads() {
  try {
    const res = await fetch('/api/download/status');
    const data = await res.json();
    if (!data.success) return;
    
    renderDownloads(data.downloads);
    
    // Check if any downloads are active (not completed/failed)
    const list = Object.values(data.downloads);
    const active = list.some(dl => dl.status !== 'completed' && dl.status !== 'failed');
    
    if (active) {
      startPolling();
    } else {
      stopPolling();
    }
  } catch (e) {
    console.error('Download status polling error:', e);
  }
}

function renderDownloads(downloads) {
  const list = Object.values(downloads);
  const activeCount = list.filter(dl => dl.status !== 'completed' && dl.status !== 'failed').length;
  dlPanelCount.textContent = `${activeCount} aktív`;
  
  if (list.length === 0) {
    dlList.innerHTML = `
      <div style="color: var(--text-dim); font-size: 12px; text-align: center; padding: 20px 0; font-family: var(--font-mono);">
        Nincsenek aktív letöltések.
      </div>`;
    return;
  }
  
  // Sort latest first (using task ID timestamps)
  list.sort((a, b) => b.id.localeCompare(a.id));
  
  dlList.innerHTML = list.map(dl => {
    let statusText = 'Várakozás';
    let statusClass = dl.status;
    let sizeInfo = '';
    
    if (dl.status === 'fetching') statusText = 'Zona keresés...';
    else if (dl.status === 'opening') statusText = 'Lekérés...';
    else if (dl.status === 'preparing') statusText = 'Kapcsolódás...';
    else if (dl.status === 'downloading') {
      statusText = 'Adatfolyam...';
      if (dl.downloadedBytes) {
        const mb = (dl.downloadedBytes / (1024 * 1024)).toFixed(1);
        sizeInfo = `${mb} MB`;
      }
    } else if (dl.status === 'completed') {
      statusText = 'Kész';
      if (dl.totalBytes) {
        const mb = (dl.totalBytes / (1024 * 1024)).toFixed(1);
        sizeInfo = `${mb} MB`;
      }
    } else if (dl.status === 'failed') {
      statusText = 'Sérült';
    }
    
    const percent = dl.status === 'completed' ? 100 : (dl.status === 'failed' ? 0 : (dl.progress || 0));
    
    return `
      <div class="dl-item">
        <div class="dl-item-title" title="${escHtml(dl.title)}">${escHtml(dl.title)}</div>
        <div class="dl-item-meta">
          <span class="dl-item-status ${statusClass}">${statusText}</span>
          <span>${sizeInfo}</span>
        </div>
        <div class="dl-progress-container">
          <div class="dl-progress-bar" style="width: ${percent}%"></div>
        </div>
        ${dl.error ? `<div style="color: var(--red); font-size: 11px; margin-top: 4px; font-family: var(--font-mono);">${escHtml(dl.error)}</div>` : ''}
      </div>`;
  }).join('');
}

// ── Render: Loader ─────────────────────────────────────────────────────────
function renderLoader() {
  grid.innerHTML = `
    <div class="loader-wrap">
      <div class="radar"></div>
      <div class="loader-text">SCANNING ZONE...</div>
    </div>`;
  pagination.innerHTML = '';
}

// ── Render: Error ──────────────────────────────────────────────────────────
function renderError(msg) {
  grid.innerHTML = `
    <div class="error-state">
      <div class="error-icon">⚠</div>
      <h3>KAPCSOLATI HIBA</h3>
      <p>${escHtml(msg)}</p>
      <br>
      <button class="btn btn-secondary" onclick="fetchAddons()" style="margin:auto">↺ Újra</button>
    </div>`;
}

// ── Render: Grid ───────────────────────────────────────────────────────────
function renderGrid(addons) {
  if (!addons || addons.length === 0) {
    grid.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🔍</div>
        <h3>Nem találtunk addonokat</h3>
        <p style="color:var(--text-dim);font-family:var(--font-mono);font-size:13px">Próbálj más keresési feltételeket</p>
      </div>`;
    return;
  }

  grid.innerHTML = addons.map(addon => cardHTML(addon)).join('');

  grid.querySelectorAll('.addon-card').forEach((card, i) => {
    card.addEventListener('click', () => openModal(addons[i]));
  });
}

// ── Card HTML ─────────────────────────────────────────────────────────────
function cardHTML(addon) {
  const thumb = addon.thumbnail
    ? `<img src="${escHtml(addon.thumbnail)}" alt="${escHtml(addon.title)}" loading="lazy" onerror="this.parentElement.innerHTML='<div class=\\'card-thumb-placeholder\\'>☢</div>'">`
    : `<div class="card-thumb-placeholder">☢</div>`;

  const starsHtml = renderStars(addon.rating);
  const dls = formatNum(addon.downloads);
  const cat = addon.category ? `<span class="card-category-badge">${escHtml(addon.category.slice(0, 20))}</span>` : '';

  return `
  <div class="addon-card">
    <div class="card-thumb">
      ${thumb}
      ${cat}
    </div>
    <div class="card-body">
      <div class="card-title">${escHtml(addon.title)}</div>
      <div class="card-desc">${escHtml(addon.description || 'Nincs leírás.')}</div>
    </div>
    <div class="card-footer">
      <span class="card-stat">${addon.date ? '🕒 ' + formatDate(addon.date) : ''}</span>
      ${addon.rating !== null ? `<span class="card-stat">${starsHtml}</span>` : ''}
    </div>
  </div>`;
}

// ── Render: Pagination ────────────────────────────────────────────────────
function renderPagination(current, total) {
  if (total <= 1) { pagination.innerHTML = ''; return; }

  let html = '';
  html += `<button class="page-btn" ${current === 1 ? 'disabled' : ''} onclick="goPage(${current - 1})">← Előző</button>`;

  const pages = pageWindow(current, total);
  let prev = null;
  for (const p of pages) {
    if (prev !== null && p - prev > 1) {
      html += `<span class="page-btn" style="cursor:default;opacity:.4">…</span>`;
    }
    html += `<button class="page-btn ${p === current ? 'active' : ''}" onclick="goPage(${p})">${p}</button>`;
    prev = p;
  }

  html += `<button class="page-btn" ${current === total ? 'disabled' : ''} onclick="goPage(${current + 1})">Következő →</button>`;

  pagination.innerHTML = html;
}

function pageWindow(current, total) {
  const delta = 2;
  const pages = new Set([1, total]);
  for (let i = Math.max(2, current - delta); i <= Math.min(total - 1, current + delta); i++) {
    pages.add(i);
  }
  return [...pages].sort((a, b) => a - b);
}

function goPage(p) {
  state.page = p;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  fetchAddons();
}

// ── Update results count ──────────────────────────────────────────────────
function updateResultsCount(count) {
  const pageInfo = state.totalPages > 1 ? ` — ${state.page}/${state.totalPages}. oldal` : '';
  resultsCount.innerHTML = `<strong>${count}</strong> addon${pageInfo}`;
}

// ── Modal ─────────────────────────────────────────────────────────────────
async function openModal(addon) {
  modalContent.innerHTML = `
    <div class="loader-wrap" style="padding:60px 0">
      <div class="radar"></div>
      <div class="loader-text">LOADING...</div>
    </div>`;
  modalBackdrop.classList.add('open');
  document.body.style.overflow = 'hidden';

  let detail = null;
  try {
    const res = await fetch(`/api/addon?url=${encodeURIComponent(addon.url)}`);
    const data = await res.json();
    if (data.success) detail = data;
  } catch (e) {
    console.error('Detail fetch failed:', e);
  }

  renderModal(addon, detail);
}

function renderModal(addon, detail) {
  const heroImg = (detail?.images?.[0] || addon.thumbnail)
    ? `<img class="modal-hero" src="${escHtml(detail?.images?.[0] || addon.thumbnail)}" alt="${escHtml(addon.title)}" onerror="this.style.display='none'">`
    : '';

  const starsHtml = renderStars(addon.rating);

  // Description containing original formatted HTML
  const descHtml = detail?.description
    ? `<div class="modal-desc">${detail.description}</div>`
    : addon.description
    ? `<div class="modal-desc">${escHtml(addon.description)}</div>`
    : '<div class="modal-desc">Nincs leírás.</div>';

  const stats = detail?.stats || {};
  
  // Format metadata keys nicely
  const metaItems = [
    stats.uploader && { label: 'Feltöltő', value: escHtml(stats.uploader) },
    stats.filename && { label: 'Fájlnév', value: escHtml(stats.filename) },
    stats.size && { label: 'Méret', value: escHtml(stats.size), cls: 'green' },
    stats.downloads && { label: 'Letöltések száma', value: escHtml(stats.downloads) },
    stats.added && { label: 'Létrehozva', value: escHtml(stats.added) },
    addon.category && { label: 'Kategória', value: escHtml(addon.category) }
  ].filter(Boolean);

  const metaHTML = metaItems.map(m => `
    <div class="meta-item">
      <span class="meta-label">${m.label}</span>
      <span class="meta-value ${m.cls || ''}">${m.value}</span>
    </div>`).join('');

  // Use the extracted direct download page or fallback to the addon URL
  const dlTargetUrl = detail?.downloadLink || addon.url;

  modalContent.innerHTML = `
    ${heroImg}
    <div class="modal-body">
      <h2 class="modal-title">${escHtml(detail?.title || addon.title)}</h2>
      <div class="modal-meta">${metaHTML}</div>
      ${descHtml}
      <div class="modal-actions" style="margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--border);">
        <button class="btn btn-primary" id="btn-addon-download">
          ⬇ LETÖLTÉS
        </button>
        <a class="btn btn-secondary" href="${escHtml(addon.url)}" target="_blank" rel="noopener">
          ☢ Megnyitás ModDB-n
        </a>
        <button class="btn btn-secondary" onclick="closeModal()">← Bezárás</button>
      </div>
    </div>`;
    
  // Attach event to download button
  document.getElementById('btn-addon-download').addEventListener('click', () => {
    startDownload(dlTargetUrl, detail?.title || addon.title);
  });
}

function closeModal() {
  modalBackdrop.classList.remove('open');
  document.body.style.overflow = '';
}

// ── Event Listeners ────────────────────────────────────────────────────────

// Search — debounced
let searchTimer;
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = searchInput.value.trim();
    state.page = 1;
    fetchAddons();
  }, 500);
});

sortSelect.addEventListener('change', () => {
  state.sort = sortSelect.value;
  state.page = 1;
  fetchAddons();
});

categorySelect.addEventListener('change', () => {
  state.category = categorySelect.value;
  state.page = 1;
  fetchAddons();
});

modalClose.addEventListener('click', closeModal);
modalBackdrop.addEventListener('click', (e) => {
  if (e.target === modalBackdrop) closeModal();
});

// Settings triggers
settingsTrigger.addEventListener('click', () => {
  settingsBackdrop.classList.add('open');
});
settingsClose.addEventListener('click', () => settingsBackdrop.classList.remove('open'));
settingsCancel.addEventListener('click', () => settingsBackdrop.classList.remove('open'));
settingsSave.addEventListener('click', saveSettings);
settingsBackdrop.addEventListener('click', (e) => {
  if (e.target === settingsBackdrop) settingsBackdrop.classList.remove('open');
});

// Downloads drawer toggle
dlPanelToggle.addEventListener('click', () => {
  dlPanel.classList.toggle('collapsed');
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeModal();
    settingsBackdrop.classList.remove('open');
  }
});

// ── Helpers ────────────────────────────────────────────────────────────────
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatNum(n) {
  if (!n) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

function formatDate(str) {
  if (!str) return '';
  try {
    const d = new Date(str);
    if (isNaN(d)) return str;
    return d.toLocaleDateString('hu-HU', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch { return str; }
}

function renderStars(rating) {
  if (!rating) return '';
  const full = Math.round(rating);
  return Array.from({ length: 5 }, (_, i) =>
    `<span class="star ${i < full ? 'filled' : ''}">★</span>`
  ).join('');
}

function showToast(msg) {
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 4000);
}

// ── Start ──────────────────────────────────────────────────────────────────
init();
