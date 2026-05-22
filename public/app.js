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
const modalBackdrop = document.getElementById('modal-backdrop');
const modalContent = document.getElementById('modal-content');
const modalClose = document.getElementById('modal-close');
const toast = document.getElementById('toast');

// ── Init ───────────────────────────────────────────────────────────────────
async function init() {
  await loadCategories();
  await fetchAddons();
}

// ── Load Categories ────────────────────────────────────────────────────────
async function loadCategories() {
  try {
    const res = await fetch('/api/categories');
    const data = await res.json();
    if (!data.success) return;
    Object.entries(data.categories).forEach(([val, label]) => {
      if (!val) return; // skip empty (already have "Összes")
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

  // Attach click listeners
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
      <span class="card-stat">⬇ ${dls}</span>
      ${addon.rating !== null ? `<span class="card-stat">${starsHtml}</span>` : ''}
      <span class="card-date">${formatDate(addon.date)}</span>
    </div>
  </div>`;
}

// ── Render: Pagination ────────────────────────────────────────────────────
function renderPagination(current, total) {
  if (total <= 1) { pagination.innerHTML = ''; return; }

  let html = '';

  // Prev
  html += `<button class="page-btn" ${current === 1 ? 'disabled' : ''} onclick="goPage(${current - 1})">← Előző</button>`;

  // Page numbers (smart window)
  const pages = pageWindow(current, total);
  let prev = null;
  for (const p of pages) {
    if (prev !== null && p - prev > 1) {
      html += `<span class="page-btn" style="cursor:default;opacity:.4">…</span>`;
    }
    html += `<button class="page-btn ${p === current ? 'active' : ''}" onclick="goPage(${p})">${p}</button>`;
    prev = p;
  }

  // Next
  html += `<button class="page-btn" ${current === total ? 'disabled' : ''} onclick="goPage(${current + 1})">Következő →</button>`;

  pagination.innerHTML = html;
  pagination.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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

  // Try fetching detail page
  let detail = null;
  try {
    const res = await fetch(`/api/addon?url=${encodeURIComponent(addon.url)}`);
    const data = await res.json();
    if (data.success) detail = data;
  } catch (e) { /* fallback to card data */ }

  renderModal(addon, detail);
}

function renderModal(addon, detail) {
  const heroImg = (detail?.images?.[0] || addon.thumbnail)
    ? `<img class="modal-hero" src="${escHtml(detail?.images?.[0] || addon.thumbnail)}" alt="${escHtml(addon.title)}" onerror="this.style.display='none'">`
    : '';

  const dls = formatNum(addon.downloads);
  const starsHtml = renderStars(addon.rating);

  const descHtml = detail?.description
    ? `<div class="modal-desc">${detail.description}</div>`
    : addon.description
    ? `<div class="modal-desc">${escHtml(addon.description)}</div>`
    : '';

  const stats = detail?.stats || {};
  const metaItems = [
    addon.author && { label: 'Szerző', value: escHtml(addon.author) },
    { label: 'Letöltések', value: dls, cls: 'green' },
    addon.rating && { label: 'Értékelés', value: `${addon.rating}/5` },
    addon.category && { label: 'Kategória', value: escHtml(addon.category.slice(0, 30)) },
    addon.date && { label: 'Dátum', value: formatDate(addon.date) },
    stats.size && { label: 'Méret', value: escHtml(stats.size) },
  ].filter(Boolean);

  const metaHTML = metaItems.map(m => `
    <div class="meta-item">
      <span class="meta-label">${m.label}</span>
      <span class="meta-value ${m.cls || ''}">${m.value}</span>
    </div>`).join('');

  const dlBtn = addon.url
    ? `<a class="btn btn-primary" href="${escHtml(addon.url)}" target="_blank" rel="noopener">☢ Megnyitás ModDB-n</a>`
    : '';

  modalContent.innerHTML = `
    ${heroImg}
    <div class="modal-body">
      <h2 class="modal-title">${escHtml(addon.title)}</h2>
      <div class="modal-meta">${metaHTML}</div>
      ${descHtml}
      <div class="modal-actions">
        ${dlBtn}
        <button class="btn btn-secondary" onclick="closeModal()">← Vissza</button>
      </div>
    </div>`;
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

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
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
  setTimeout(() => toast.classList.remove('show'), 3000);
}

// ── Start ──────────────────────────────────────────────────────────────────
init();
