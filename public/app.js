'use strict';

// ── State ──────────────────────────────────────────────────────────────────
const state = {
  query: '', category: '', sort: 'ranktoday-desc',
  page: 1, totalPages: 1, loading: false, addons: [],
};

// Install wizard state
let installState = { taskId: null, items: [] }; // items: [{absPath, relPath, parentLabel, enabled}]
let dragSrcIdx = null;

// Real-time conflict tracking state
let currentConflictTask = null;

// ── DOM refs ───────────────────────────────────────────────────────────────
const grid           = document.getElementById('addons-grid');
const pagination     = document.getElementById('pagination');
const searchInput    = document.getElementById('search-input');
const sortSelect     = document.getElementById('sort-select');
const categorySelect = document.getElementById('category-select');
const resultsCount   = document.getElementById('results-count');
const modalBackdrop  = document.getElementById('modal-backdrop');
const modalContent   = document.getElementById('modal-content');
const modalClose     = document.getElementById('modal-close');
const settingsBackdrop = document.getElementById('settings-backdrop');
const settingsTrigger  = document.getElementById('settings-trigger');
const settingsClose    = document.getElementById('settings-close');
const settingsCancel   = document.getElementById('settings-cancel');
const settingsSave     = document.getElementById('settings-save');
const settingsDlPath   = document.getElementById('settings-dl-path');
const settingsInstPath = document.getElementById('settings-inst-path');
const settingsAutoTranslate = document.getElementById('settings-auto-translate');

// Install wizard backdrop and target folder input
const installBackdrop  = document.getElementById('install-backdrop');
const installClose     = document.getElementById('install-close');
const installCancel    = document.getElementById('install-cancel');
const installConfirm   = document.getElementById('install-confirm');
const installSelectAll = document.getElementById('install-select-all');
const installGdList    = document.getElementById('install-gd-list');
const installTargetPath = document.getElementById('install-target-path');

// Conflict resolution modal
const conflictBackdrop = document.getElementById('conflict-backdrop');
const conflictFilePath = document.getElementById('conflict-file-path');

const dlPanel      = document.getElementById('dl-panel');
const dlPanelToggle = document.getElementById('dl-panel-toggle');
const dlPanelCount = document.getElementById('dl-panel-count');
const dlList       = document.getElementById('dl-list');
const toast        = document.getElementById('toast');

// Directory picker refs
const dirPickerBackdrop = document.getElementById('dir-picker-backdrop');
const dirPickerClose    = document.getElementById('dir-picker-close');
const dirPickerCancel   = document.getElementById('dir-picker-cancel');
const dirPickerSelect   = document.getElementById('dir-picker-select');
const dirPickerNewFolder = document.getElementById('dir-picker-new-folder');
const dirPickerSearch   = document.getElementById('dir-picker-search');

// Base game installer refs
const baseGameTrigger   = document.getElementById('base-game-trigger');
const baseGameBackdrop  = document.getElementById('base-game-backdrop');
const baseGameClose     = document.getElementById('base-game-close');
const baseGameCancel    = document.getElementById('base-game-cancel');
const baseGameInstallBtn = document.getElementById('base-game-install-btn');
const baseGameTargetDir = document.getElementById('base-game-target-dir');
const baseGamePathPreview = document.getElementById('base-game-path-preview');

// ── Init ───────────────────────────────────────────────────────────────────
async function init() {
  dlPanel.classList.add('collapsed');
  await loadCategories();
  await loadSettings();
  await fetchAddons();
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
      opt.value = val; opt.textContent = label;
      categorySelect.appendChild(opt);
    });
  } catch (e) { console.warn('Category load failed:', e); }
}

// ── Fetch Addons ──────────────────────────────────────────────────────────
async function fetchAddons() {
  if (state.loading) return;
  state.loading = true;
  renderLoader();
  const params = new URLSearchParams({ q: state.query, category: state.category, sort: state.sort, page: state.page });
  try {
    const res = await fetch(`/api/addons?${params}`);
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Ismeretlen hiba');
    state.addons = data.addons;
    state.totalPages = data.totalPages || 1;
    renderGrid(data.addons);
    renderPagination(data.currentPage, data.totalPages);
    updateResultsCount(data.addons.length);
  } catch (err) { renderError(err.message); }
  finally { state.loading = false; }
}

// ── Settings ───────────────────────────────────────────────────────────────
async function loadSettings() {
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    if (data.success && data.settings) {
      settingsDlPath.value = data.settings.downloadPath || '';
      if (settingsInstPath) settingsInstPath.value = data.settings.installPath || '';
      if (installTargetPath) installTargetPath.value = data.settings.installPath || '';
      if (settingsAutoTranslate) settingsAutoTranslate.checked = !!data.settings.autoTranslate;
    }
  } catch (e) { console.error('Settings load failed:', e); }
}

async function saveSettings() {
  const downloadPath = settingsDlPath.value.trim();
  if (!downloadPath) { showToast('Add meg a letöltési mappát!'); return; }
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        downloadPath,
        installPath: settingsInstPath ? settingsInstPath.value.trim() : '',
        autoTranslate: settingsAutoTranslate ? settingsAutoTranslate.checked : false
      })
    });
    const data = await res.json();
    if (data.success) {
      showToast('Beállítások mentve!');
      if (installTargetPath && data.settings.installPath) installTargetPath.value = data.settings.installPath;
      settingsBackdrop.classList.remove('open');
    } else { showToast('Hiba: ' + data.error); }
  } catch (e) { showToast('Hálózati hiba.'); }
}

// ── Downloads ─────────────────────────────────────────────────────────────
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
    } else { showToast('Hiba: ' + data.error); }
  } catch (e) { showToast('Nem sikerült kapcsolatot létesíteni.'); }
}

let pollInterval = null;
function startPolling() { if (!pollInterval) pollInterval = setInterval(pollDownloads, 2000); }
function stopPolling()  { if (pollInterval) { clearInterval(pollInterval); pollInterval = null; } }

async function pollDownloads() {
  try {
    const res = await fetch('/api/download/status');
    const data = await res.json();
    if (!data.success) return;
    
    renderDownloads(data.downloads);

    // Sync conflict status in real-time
    const conflictTask = Object.values(data.downloads).find(dl => dl.status === 'conflict_pending');
    if (conflictTask) {
      if (currentConflictTask !== conflictTask.id) {
        currentConflictTask = conflictTask.id;
        openConflictModal(conflictTask);
      }
    } else {
      if (currentConflictTask) {
        currentConflictTask = null;
        closeConflictModal();
      }
    }

    const active = Object.values(data.downloads).some(dl =>
      !['installed','install_failed','extracted_no_gamedata'].includes(dl.status) &&
      dl.status !== 'failed'
    );
    active ? startPolling() : stopPolling();
  } catch (e) { console.error('Poll error:', e); }
}

function renderDownloads(downloads) {
  const list = Object.values(downloads);
  const activeCount = list.filter(dl => !['installed','install_failed','failed','extracted_no_gamedata'].includes(dl.status)).length;
  dlPanelCount.textContent = `${activeCount} aktív`;

  if (list.length === 0) {
    dlList.innerHTML = `<div style="color:var(--text-dim);font-size:12px;text-align:center;padding:20px 0;font-family:var(--font-mono);">Nincsenek aktív letöltések.</div>`;
    return;
  }

  list.sort((a, b) => b.id.localeCompare(a.id));

  dlList.innerHTML = list.map(dl => {
    const statusMap = {
      fetching: 'Zóna keresés...', opening: 'Lekérés...', preparing: 'Kapcsolódás...',
      downloading: 'Letöltés...', extracting: 'Kibontás...', analyzing: 'Elemzés...',
      ready: 'Kész ✓', installing: 'Telepítés...', installed: 'Telepítve ✓',
      conflict_pending: 'Várakozás válaszra...', configuring: 'Konfigurálás...',
      install_failed: 'Telepítési hiba', failed: 'Hiba', extracted_no_gamedata: 'Nincs gamedata'
    };
    const statusText = statusMap[dl.status] || dl.status;

    let sizeInfo = '';
    if (dl.status === 'downloading' && dl.downloadedBytes) sizeInfo = `${(dl.downloadedBytes/1048576).toFixed(1)} MB`;
    else if (dl.totalBytes) sizeInfo = `${(dl.totalBytes/1048576).toFixed(1)} MB`;

    const pct = dl.status === 'installed' ? 100 : dl.status === 'failed' ? 0 : (dl.progress || 0);
    const isReady = dl.status === 'ready';

    return `
      <div class="dl-item">
        <div class="dl-item-title" title="${escHtml(dl.title)}">${escHtml(dl.title)}</div>
        <div class="dl-item-meta">
          <span class="dl-item-status ${dl.status}">${statusText}</span>
          <span>${sizeInfo}</span>
        </div>
        <div class="dl-progress-container"><div class="dl-progress-bar" style="width:${pct}%"></div></div>
        ${isReady ? `<button class="btn btn-primary" style="margin-top:8px;padding:6px 14px;font-size:11px;" onclick="openInstallWizard('${escHtml(dl.id)}')">⚙ TELEPÍTÉS</button>` : ''}
        ${dl.error ? `<div style="color:var(--red);font-size:11px;margin-top:4px;font-family:var(--font-mono);">${escHtml(dl.error)}</div>` : ''}
      </div>`;
  }).join('');
}

// ── Install Wizard ─────────────────────────────────────────────────────────
async function openInstallWizard(taskId) {
  installState.taskId = taskId;
  try {
    const res = await fetch(`/api/install/gamedatas?taskId=${taskId}`);
    const data = await res.json();
    if (!data.success) { showToast('Hiba: ' + data.error); return; }

    // Build items list, all enabled, alphabetical order
    installState.items = data.gamedatas.map(gd => ({ ...gd, enabled: true }));
    renderInstallList();
    installBackdrop.classList.add('open');
  } catch (e) { showToast('Nem sikerült betölteni a gamedata listát.'); }
}

function renderInstallList() {
  if (installState.items.length === 0) {
    installGdList.innerHTML = `<div style="color:var(--text-dim);font-size:12px;text-align:center;padding:20px;font-family:var(--font-mono);">Nem található gamedata mappa az archívumban.</div>`;
    return;
  }

  let orderNum = 0;
  installGdList.innerHTML = installState.items.map((item, idx) => {
    if (item.enabled) orderNum++;
    return `
    <div class="install-gd-row ${item.enabled ? '' : 'unchecked'}"
         draggable="true"
         data-idx="${idx}"
         ondragstart="onDragStart(event,${idx})"
         ondragover="onDragOver(event,${idx})"
         ondragleave="onDragLeave(event)"
         ondrop="onDrop(event,${idx})"
         ondragend="onDragEnd(event)">
      <span class="gd-drag-handle">⠿</span>
      <span class="gd-order-badge">${item.enabled ? orderNum : '—'}</span>
      <input type="checkbox" class="gd-checkbox" ${item.enabled ? 'checked' : ''}
             onchange="toggleGdItem(${idx}, this.checked)">
      <div class="gd-label">
        <span>${escHtml(item.relPath)}</span>
        <span class="gd-parent">Szülő: ${escHtml(item.parentLabel)}</span>
      </div>
    </div>`;
  }).join('');
}

function toggleGdItem(idx, checked) {
  installState.items[idx].enabled = checked;
  renderInstallList();
}

function selectAllGd() {
  const allEnabled = installState.items.every(i => i.enabled);
  installState.items.forEach(i => i.enabled = !allEnabled);
  renderInstallList();
}

// ── Drag and Drop ─────────────────────────────────────────────────────────
function onDragStart(e, idx) {
  dragSrcIdx = idx;
  e.currentTarget.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
}

function onDragOver(e, idx) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  if (idx === dragSrcIdx) return;
  document.querySelectorAll('.install-gd-row').forEach(r => r.classList.remove('drag-over'));
  e.currentTarget.classList.add('drag-over');
}

function onDragLeave(e) {
  e.currentTarget.classList.remove('drag-over');
}

function onDrop(e, targetIdx) {
  e.preventDefault();
  if (dragSrcIdx === null || dragSrcIdx === targetIdx) return;
  const items = installState.items;
  const [moved] = items.splice(dragSrcIdx, 1);
  items.splice(targetIdx, 0, moved);
  installState.items = items;
  renderInstallList();
}

function onDragEnd(e) {
  dragSrcIdx = null;
  document.querySelectorAll('.install-gd-row').forEach(r => {
    r.classList.remove('dragging', 'drag-over');
  });
}

async function confirmInstall() {
  const targetPath = installTargetPath.value.trim();
  if (!targetPath) { showToast('Add meg a célmappát!'); return; }

  const selected = installState.items.filter(i => i.enabled);
  if (selected.length === 0) { showToast('Legalább egy gamedata mappát jelölj ki!'); return; }

  try {
    const res = await fetch('/api/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: installState.taskId,
        gamedataPaths: selected.map(i => i.absPath),
        targetPath,
        moddbUrl: installState.moddbUrl || null
      })
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Telepítés elindítva (${selected.length} mappa)...`);
      installBackdrop.classList.remove('open');
      dlPanel.classList.remove('collapsed');
      startPolling();
    } else { showToast('Hiba: ' + data.error); }
  } catch (e) { showToast('Nem sikerült a telepítési kérés elküldése.'); }
}

// ── Mod Manager ─────────────────────────────────────────────────────────
const modsBackdrop = document.getElementById('mods-backdrop');
const modsClose    = document.getElementById('mods-close');
const modsList     = document.getElementById('mods-list');

async function openModManager() {
  modsBackdrop.classList.add('open');
  document.body.style.overflow = 'hidden';
  modsList.innerHTML = `<div style="color:var(--text-dim);font-size:12px;text-align:center;padding:40px 0;font-family:var(--font-mono);">Betöltés...</div>`;
  try {
    const res = await fetch('/api/mods');
    const data = await res.json();
    if (!data.success) throw new Error(data.error);
    renderMods(data.mods);
  } catch (e) {
    modsList.innerHTML = `<div style="color:var(--red);font-family:var(--font-mono);font-size:12px;padding:20px;">Hiba: ${escHtml(e.message)}</div>`;
  }
}

function closeModManager() {
  modsBackdrop.classList.remove('open');
  document.body.style.overflow = '';
}

function renderMods(mods) {
  if (!mods || mods.length === 0) {
    modsList.innerHTML = `<div style="color:var(--text-dim);font-size:13px;text-align:center;padding:50px 0;font-family:var(--font-mono);">Nincs telepített mod.<br><span style="font-size:11px;opacity:.6">Telepíts egy modt az addon keresőből.</span></div>`;
    return;
  }
  modsList.innerHTML = mods.map(mod => {
    const installedDate = mod.installedAt ? new Date(mod.installedAt).toLocaleDateString('hu-HU') : '?';
    const fileCount = mod.files ? mod.files.length : 0;
    return `
    <div class="mod-card ${mod.enabled ? '' : 'disabled'}" id="mod-card-${escHtml(mod.id)}">
      <div class="mod-card-info">
        <div class="mod-card-title" title="${escHtml(mod.title)}">${escHtml(mod.title)}</div>
        <div class="mod-card-meta">
          <span>📅 Telepítve: ${installedDate}</span>
          <span class="mod-files-count">📂 ${fileCount} fájl</span>
          ${mod.moddbUrl ? `<a href="${escHtml(mod.moddbUrl)}" target="_blank" rel="noopener" style="color:var(--green-dim);">ModDB ↗</a>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;" id="mod-badge-${escHtml(mod.id)}">
          <span class="${mod.enabled ? 'mod-ok-badge' : 'mod-update-badge'}">${mod.enabled ? '✔ Aktív' : '■ Letiltva'}</span>
        </div>
      </div>
      <div class="mod-card-actions">
        <label class="mod-toggle" title="${mod.enabled ? 'Letiltás' : 'Engedélyezés'}">
          <input type="checkbox" ${mod.enabled ? 'checked' : ''} onchange="toggleMod('${escHtml(mod.id)}', this)">
          <span class="mod-toggle-slider"></span>
        </label>
        ${mod.moddbUrl ? `<button class="btn btn-secondary" style="padding:4px 10px;font-size:11px;" onclick="checkModUpdate('${escHtml(mod.id)}')">&#8635; Frissítés</button>` : ''}
        <button class="btn btn-secondary" style="padding:4px 10px;font-size:11px;color:var(--red);border-color:rgba(255,51,51,0.3);" onclick="uninstallMod('${escHtml(mod.id)}', '${escHtml(mod.title)}')">&#x1F5D1; Törlés</button>
      </div>
    </div>`;
  }).join('');
}

async function toggleMod(modId, checkbox) {
  checkbox.disabled = true;
  try {
    const res = await fetch(`/api/mods/${modId}/toggle`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      const card = document.getElementById(`mod-card-${modId}`);
      const badge = document.getElementById(`mod-badge-${modId}`);
      if (data.manifest.enabled) {
        card.classList.remove('disabled');
        badge.innerHTML = `<span class="mod-ok-badge">✔ Aktív</span>`;
        showToast(`✅ Engedélyezve: ${data.manifest.title}`);
      } else {
        card.classList.add('disabled');
        badge.innerHTML = `<span class="mod-update-badge">■ Letiltva</span>`;
        showToast(`⚪ Letiltva: ${data.manifest.title}`);
      }
    } else {
      showToast('Hiba: ' + data.error);
      checkbox.checked = !checkbox.checked;
    }
  } catch (e) {
    showToast('Hálózati hiba.');
    checkbox.checked = !checkbox.checked;
  }
  checkbox.disabled = false;
}

async function uninstallMod(modId, title) {
  if (!confirm(`Biztosan törölöd a(z) "${title}" modt? Az összes fájlja törlődik!`)) return;
  try {
    const res = await fetch(`/api/mods/${modId}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      showToast(`🗑 Eltávolítva: ${title} (${data.removed} fájl)`);
      document.getElementById(`mod-card-${modId}`)?.remove();
      if (modsList.children.length === 0) renderMods([]);
    } else {
      showToast('Hiba: ' + data.error);
    }
  } catch (e) { showToast('Hálózati hiba.'); }
}

async function checkModUpdate(modId) {
  const badge = document.getElementById(`mod-badge-${modId}`);
  if (badge) badge.innerHTML += ` <span style="font-family:var(--font-mono);font-size:10px;color:var(--text-dim);">Ellenőrzés...</span>`;
  try {
    const res = await fetch(`/api/mods/${modId}/check-update`);
    const data = await res.json();
    if (!data.success) { showToast('Hiba: ' + data.error); return; }
    if (data.hasUpdate) {
      if (badge) badge.innerHTML = `<span class="mod-update-badge">⚠ Új verzió elérhető! (${data.remoteAdded || ''})</span>`;
      showToast(`⚠ Frissítés elérhető: ${data.title}`);
    } else {
      if (badge) {
        const cur = badge.querySelector('.mod-ok-badge, .mod-update-badge');
        if (cur) cur.after(Object.assign(document.createElement('span'), { className:'mod-ok-badge', textContent:'✔ Naprakész' }));
      }
      showToast(`✔ Naprakész: ${data.title}`);
    }
  } catch (e) { showToast('Hálózati hiba.'); }
}

// ── Conflict Resolution Modal ──────────────────────────────────────────────
function openConflictModal(task) {
  conflictFilePath.textContent = task.conflict ? task.conflict.fileRelPath : 'Ismeretlen fájl';
  conflictBackdrop.classList.add('open');
}

function closeConflictModal() {
  conflictBackdrop.classList.remove('open');
}

async function resolveConflict(resolution) {
  if (!currentConflictTask) return;
  try {
    const res = await fetch('/api/install/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: currentConflictTask, resolution })
    });
    const data = await res.json();
    if (data.success) {
      showToast('Döntés elküldve: ' + resolution.toUpperCase());
    } else {
      showToast('Hiba: ' + data.error);
    }
  } catch (e) {
    showToast('Hálózati hiba történt.');
  }
}

// ── Render: Loader/Error/Grid ─────────────────────────────────────────────
function renderLoader() {
  grid.innerHTML = `<div class="loader-wrap"><div class="radar"></div><div class="loader-text">SCANNING ZONE...</div></div>`;
  pagination.innerHTML = '';
}

function renderError(msg) {
  grid.innerHTML = `<div class="error-state"><div class="error-icon">⚠</div><h3>KAPCSOLATI HIBA</h3><p>${escHtml(msg)}</p><br><button class="btn btn-secondary" onclick="fetchAddons()" style="margin:auto">↺ Újra</button></div>`;
}

function renderGrid(addons) {
  if (!addons || addons.length === 0) {
    grid.innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><h3>Nem találtunk addonokat</h3><p style="color:var(--text-dim);font-family:var(--font-mono);font-size:13px">Próbálj más feltételeket</p></div>`;
    return;
  }
  grid.innerHTML = addons.map(a => cardHTML(a)).join('');
  grid.querySelectorAll('.addon-card').forEach((card, i) => {
    card.addEventListener('click', () => openModal(addons[i]));
  });
}

function cardHTML(addon) {
  const thumb = addon.thumbnail
    ? `<img src="${escHtml(addon.thumbnail)}" alt="${escHtml(addon.title)}" loading="lazy" onerror="this.parentElement.innerHTML='<div class=\\'card-thumb-placeholder\\'>☢</div>'">`
    : `<div class="card-thumb-placeholder">☢</div>`;
  const cat = addon.category ? `<span class="card-category-badge">${escHtml(addon.category.slice(0,20))}</span>` : '';
  return `
  <div class="addon-card">
    <div class="card-thumb">${thumb}${cat}</div>
    <div class="card-body">
      <div class="card-title">${escHtml(addon.title)}</div>
      <div class="card-desc">${escHtml(addon.description || 'Nincs leírás.')}</div>
    </div>
    <div class="card-footer">
      <span class="card-stat">${addon.date ? '🕒 ' + formatDate(addon.date) : ''}</span>
    </div>
  </div>`;
}

function renderPagination(current, total) {
  if (total <= 1) { pagination.innerHTML = ''; return; }
  let html = `<button class="page-btn" ${current===1?'disabled':''} onclick="goPage(${current-1})">← Előző</button>`;
  const pages = pageWindow(current, total);
  let prev = null;
  for (const p of pages) {
    if (prev !== null && p - prev > 1) html += `<span class="page-btn" style="cursor:default;opacity:.4">…</span>`;
    html += `<button class="page-btn ${p===current?'active':''}" onclick="goPage(${p})">${p}</button>`;
    prev = p;
  }
  html += `<button class="page-btn" ${current===total?'disabled':''} onclick="goPage(${current+1})">Következő →</button>`;
  pagination.innerHTML = html;
}

function pageWindow(current, total) {
  const pages = new Set([1, total]);
  for (let i = Math.max(2, current-2); i <= Math.min(total-1, current+2); i++) pages.add(i);
  return [...pages].sort((a,b) => a-b);
}

function goPage(p) { state.page = p; window.scrollTo({top:0,behavior:'smooth'}); fetchAddons(); }
function updateResultsCount(count) {
  const pi = state.totalPages > 1 ? ` — ${state.page}/${state.totalPages}. oldal` : '';
  resultsCount.innerHTML = `<strong>${count}</strong> addon${pi}`;
}

// ── Modal ─────────────────────────────────────────────────────────────────
async function openModal(addon) {
  modalContent.innerHTML = `<div class="loader-wrap" style="padding:60px 0"><div class="radar"></div><div class="loader-text">LOADING...</div></div>`;
  modalBackdrop.classList.add('open');
  document.body.style.overflow = 'hidden';
  let detail = null;
  try {
    const res = await fetch(`/api/addon?url=${encodeURIComponent(addon.url)}`);
    const data = await res.json();
    if (data.success) detail = data;
  } catch (e) { console.error('Detail fetch failed:', e); }
  renderModal(addon, detail);
}

function renderModal(addon, detail) {
  const heroImg = (detail?.images?.[0] || addon.thumbnail)
    ? `<img class="modal-hero" src="${escHtml(detail?.images?.[0]||addon.thumbnail)}" alt="${escHtml(addon.title)}" onerror="this.style.display='none'">`
    : '';
  const descHtml = detail?.description
    ? `<div class="modal-desc">${detail.description}</div>`
    : addon.description ? `<div class="modal-desc">${escHtml(addon.description)}</div>` : '<div class="modal-desc">Nincs leírás.</div>';

  const stats = detail?.stats || {};
  const metaItems = [
    stats.uploader && { label: 'Feltöltő', value: escHtml(stats.uploader) },
    stats.filename && { label: 'Fájlnév', value: escHtml(stats.filename) },
    stats.size     && { label: 'Méret', value: escHtml(stats.size), cls: 'green' },
    stats.downloads && { label: 'Letöltések', value: escHtml(stats.downloads) },
    stats.added    && { label: 'Feltöltve', value: escHtml(stats.added) },
    addon.category && { label: 'Kategória', value: escHtml(addon.category) },
  ].filter(Boolean);

  const metaHTML = metaItems.map(m =>
    `<div class="meta-item"><span class="meta-label">${m.label}</span><span class="meta-value ${m.cls||''}">${m.value}</span></div>`
  ).join('');

  const isAuto = settingsAutoTranslate && settingsAutoTranslate.checked;
  const translateControl = isAuto
    ? `<div style="font-family:var(--font-mono);font-size:10px;color:var(--green-dim);margin-bottom:14px;display:flex;align-items:center;gap:4px;">🌐 Automatikusan lefordítva (magyar)</div>`
    : `<button class="btn btn-secondary" style="padding:4px 10px;font-size:11px;margin-bottom:14px;display:inline-flex;align-items:center;gap:6px;border-color:rgba(57,255,20,0.2);" onclick="translateModalContent(this)">🌐 Fordítás magyarra</button>`;

  const dlUrl = detail?.downloadLink || addon.url;
  modalContent.innerHTML = `
    ${heroImg}
    <div class="modal-body">
      <h2 class="modal-title">${escHtml(detail?.title||addon.title)}</h2>
      <div class="modal-meta">${metaHTML}</div>
      ${translateControl}
      ${descHtml}
      <div class="modal-actions" style="margin-top:24px;padding-top:16px;border-top:1px solid var(--border);">
        <button class="btn btn-primary" id="btn-addon-download">⬇ LETÖLTÉS & TELEPÍTÉS</button>
        <a class="btn btn-secondary" href="${escHtml(addon.url)}" target="_blank" rel="noopener">☢ Megnyitás ModDB-n</a>
        <button class="btn btn-secondary" onclick="closeModal()">← Bezárás</button>
      </div>
    </div>`;

  document.getElementById('btn-addon-download').addEventListener('click', () => {
    closeModal();
    startDownload(dlUrl, detail?.title || addon.title);
  });
}

async function translateModalContent(btn) {
  const titleEl = document.querySelector('#modal-content .modal-title');
  const descEl = document.querySelector('#modal-content .modal-desc');
  if (!titleEl || !descEl) return;
  
  const originalTitle = titleEl.textContent;
  const originalDescHtml = descEl.innerHTML;
  
  btn.disabled = true;
  btn.textContent = '🌐 Fordítás...';
  
  try {
    const [titleRes, descRes] = await Promise.all([
      fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: originalTitle, isHtml: false })
      }).then(r => r.json()),
      fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: originalDescHtml, isHtml: true })
      }).then(r => r.json())
    ]);
    
    if (titleRes.success && titleRes.translated) {
      titleEl.textContent = titleRes.translated;
    }
    if (descRes.success && descRes.translated) {
      descEl.innerHTML = descRes.translated;
    }
    
    btn.innerHTML = '✔ Lefordítva';
    btn.style.color = 'var(--green)';
    btn.style.borderColor = 'rgba(57,255,20,0.3)';
  } catch (e) {
    showToast('Fordítási hiba történt.');
    btn.disabled = false;
    btn.textContent = '🌐 Fordítás magyarra';
  }
}

function closeModal() { modalBackdrop.classList.remove('open'); document.body.style.overflow = ''; }

// ── Events ─────────────────────────────────────────────────────────────────
let searchTimer;
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.query = searchInput.value.trim(); state.page = 1; fetchAddons(); }, 500);
});
sortSelect.addEventListener('change', () => { state.sort = sortSelect.value; state.page = 1; fetchAddons(); });
categorySelect.addEventListener('change', () => { state.category = categorySelect.value; state.page = 1; fetchAddons(); });
modalClose.addEventListener('click', closeModal);
modalBackdrop.addEventListener('click', e => { if (e.target === modalBackdrop) closeModal(); });

settingsTrigger.addEventListener('click', () => settingsBackdrop.classList.add('open'));
settingsClose.addEventListener('click', () => settingsBackdrop.classList.remove('open'));
settingsCancel.addEventListener('click', () => settingsBackdrop.classList.remove('open'));
settingsSave.addEventListener('click', saveSettings);
settingsBackdrop.addEventListener('click', e => { if (e.target === settingsBackdrop) settingsBackdrop.classList.remove('open'); });

installClose.addEventListener('click', () => installBackdrop.classList.remove('open'));
installCancel.addEventListener('click', () => installBackdrop.classList.remove('open'));
installConfirm.addEventListener('click', confirmInstall);
installSelectAll.addEventListener('click', selectAllGd);
installBackdrop.addEventListener('click', e => { if (e.target === installBackdrop) installBackdrop.classList.remove('open'); });

// Mod Manager
document.getElementById('mods-manager-trigger').addEventListener('click', openModManager);
modsClose.addEventListener('click', closeModManager);
modsBackdrop.addEventListener('click', e => { if (e.target === modsBackdrop) closeModManager(); });

dlPanelToggle.addEventListener('click', () => dlPanel.classList.toggle('collapsed'));

// Bind Conflict Resolution dialog buttons
document.getElementById('conflict-btn-overwrite').addEventListener('click', () => resolveConflict('overwrite'));
document.getElementById('conflict-btn-overwrite-all').addEventListener('click', () => resolveConflict('overwrite_all'));
document.getElementById('conflict-btn-skip').addEventListener('click', () => resolveConflict('skip'));
document.getElementById('conflict-btn-skip-all').addEventListener('click', () => resolveConflict('skip_all'));
document.getElementById('conflict-btn-abort').addEventListener('click', () => resolveConflict('abort'));

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeModal();
    settingsBackdrop.classList.remove('open');
    installBackdrop.classList.remove('open');
    conflictBackdrop.classList.remove('open');
    closeModManager();
    closeDirPicker();
    baseGameBackdrop.classList.remove('open');
  }
});

// ── Directory Picker ───────────────────────────────────────────────────────
let currentDirPickerPath = '';
let currentDirPickerParentPath = null;
let currentDirPickerSubdirs = [];
let activeTargetInput = null;

function openDirPicker(targetInputVal) {
  dirPickerSearch.value = '';
  dirPickerBackdrop.classList.add('open');
  loadDir(targetInputVal);
}

function closeDirPicker() {
  dirPickerBackdrop.classList.remove('open');
}

async function loadDir(dirPath) {
  const listDiv = document.getElementById('dir-picker-list');
  listDiv.innerHTML = '<div style="color:var(--text-dim);font-size:12px;text-align:center;padding:20px;font-family:var(--font-mono);">Betöltés...</div>';
  
  try {
    const res = await fetch(`/api/browse?path=${encodeURIComponent(dirPath || '')}`);
    const data = await res.json();
    if (data.success) {
      currentDirPickerPath = data.currentPath;
      currentDirPickerParentPath = data.parentPath;
      currentDirPickerSubdirs = data.subdirs || [];
      renderDirPicker(data);
    } else {
      currentDirPickerPath = data.currentPath || dirPath;
      currentDirPickerParentPath = data.parentPath !== undefined ? data.parentPath : null;
      currentDirPickerSubdirs = [];
      renderDirPicker({
        success: false,
        error: data.error || 'Sikertelen betöltés',
        currentPath: currentDirPickerPath,
        parentPath: currentDirPickerParentPath,
        subdirs: [],
        writable: false
      });
    }
  } catch (e) {
    console.error('Error loading directory:', e);
    listDiv.innerHTML = `<div style="color:var(--red);font-size:12px;text-align:center;padding:20px;font-family:var(--font-mono);">Hálózati hiba: ${e.message}</div>`;
  }
}

function renderDirPicker(data) {
  const writableSpan = document.getElementById('dir-picker-writable-status');
  
  renderBreadcrumbs(data.currentPath);

  if (data.writable) {
    writableSpan.textContent = 'Írható ✓';
    writableSpan.className = 'dir-picker-writable writable';
  } else {
    writableSpan.textContent = data.currentPath === 'Ez a gép' ? '' : 'Nem írható ✗';
    writableSpan.className = 'dir-picker-writable readonly';
  }

  renderDirList();
}

function renderBreadcrumbs(currentPath) {
  const pathDiv = document.getElementById('dir-picker-path');
  pathDiv.innerHTML = '';

  if (!currentPath) {
    const span = document.createElement('span');
    span.textContent = '/';
    pathDiv.appendChild(span);
    return;
  }

  if (currentPath === 'Ez a gép') {
    const span = document.createElement('span');
    span.className = 'breadcrumb-item active';
    span.textContent = '💻 Ez a gép';
    pathDiv.appendChild(span);
    return;
  }

  const parts = currentPath.split(/[/\\]/).filter(Boolean);
  const isWindows = currentPath.includes(':') || currentPath.startsWith('\\\\');
  
  if (isWindows) {
    const rootSpan = document.createElement('span');
    rootSpan.className = 'breadcrumb-item link';
    rootSpan.textContent = '💻 Ez a gép';
    rootSpan.onclick = () => loadDir('my-computer');
    pathDiv.appendChild(rootSpan);
    
    const sep = document.createElement('span');
    sep.className = 'breadcrumb-separator';
    sep.textContent = ' ➔ ';
    pathDiv.appendChild(sep);
  } else {
    const rootSpan = document.createElement('span');
    rootSpan.className = 'breadcrumb-item link';
    rootSpan.textContent = '📁 /';
    rootSpan.onclick = () => loadDir('/');
    pathDiv.appendChild(rootSpan);
  }

  let accumulatedPath = '';
  parts.forEach((part, idx) => {
    if (idx > 0 || isWindows) {
      const sep = document.createElement('span');
      sep.className = 'breadcrumb-separator';
      sep.textContent = ' ➔ ';
      pathDiv.appendChild(sep);
    }

    if (isWindows) {
      if (idx === 0) {
        accumulatedPath = part + '\\';
      } else {
        accumulatedPath += (accumulatedPath.endsWith('\\') ? '' : '\\') + part;
      }
    } else {
      accumulatedPath += '/' + part;
    }

    const span = document.createElement('span');
    if (idx === parts.length - 1) {
      span.className = 'breadcrumb-item active';
      span.textContent = part;
    } else {
      span.className = 'breadcrumb-item link';
      span.textContent = part;
      const targetPath = accumulatedPath;
      span.onclick = () => loadDir(targetPath);
    }
    pathDiv.appendChild(span);
  });
}

function renderDirList(filterQuery = '') {
  const listDiv = document.getElementById('dir-picker-list');
  listDiv.innerHTML = '';

  if (currentDirPickerParentPath) {
    const upRow = document.createElement('div');
    upRow.className = 'dir-picker-item parent-dir';
    upRow.innerHTML = `<span>⬆ .. (Szülőmappa)</span>`;
    const parentPath = currentDirPickerParentPath;
    upRow.onclick = () => loadDir(parentPath);
    listDiv.appendChild(upRow);
  }

  const filtered = currentDirPickerSubdirs.filter(sub => 
    sub.toLowerCase().includes(filterQuery)
  );

  if (filtered.length === 0) {
    const emptyMsg = document.createElement('div');
    emptyMsg.style.color = 'var(--text-dim)';
    emptyMsg.style.fontSize = '12px';
    emptyMsg.style.textAlign = 'center';
    emptyMsg.style.padding = '12px';
    emptyMsg.style.fontFamily = 'var(--font-mono)';
    emptyMsg.textContent = 'Nincsenek alkönyvtárak.';
    listDiv.appendChild(emptyMsg);
    return;
  }

  filtered.forEach(sub => {
    const row = document.createElement('div');
    row.className = 'dir-picker-item';
    row.innerHTML = `<span>📁 ${escHtml(sub)}</span>`;
    
    let nextPath = '';
    if (currentDirPickerPath === 'Ez a gép') {
      nextPath = sub;
    } else {
      const isWindows = currentDirPickerPath.includes(':') || currentDirPickerPath.startsWith('\\\\');
      const separator = isWindows ? '\\' : '/';
      if (currentDirPickerPath.endsWith('/') || currentDirPickerPath.endsWith('\\')) {
        nextPath = currentDirPickerPath + sub;
      } else {
        nextPath = currentDirPickerPath + separator + sub;
      }
    }
    
    const targetPath = nextPath;
    row.onclick = () => loadDir(targetPath);
    listDiv.appendChild(row);
  });
}

async function createNewFolder() {
  if (!currentDirPickerPath || currentDirPickerPath === 'Ez a gép') {
    showToast('Itt nem hozható létre új mappa.');
    return;
  }
  
  const name = prompt('Add meg az új mappa nevét:');
  if (!name || !name.trim()) return;
  
  try {
    const res = await fetch('/api/browse/create-dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPath: currentDirPickerPath, name: name.trim() })
    });
    const data = await res.json();
    if (data.success) {
      showToast('Mappa sikeresen létrehozva!');
      await loadDir(currentDirPickerPath);
    } else {
      showToast('Hiba: ' + data.error);
    }
  } catch (e) {
    showToast('Nem sikerült a mappát létrehozni.');
  }
}

function selectDirectory() {
  if (!currentDirPickerPath || currentDirPickerPath === 'Ez a gép') {
    showToast('Kérlek válassz egy érvényes mappát!');
    return;
  }
  if (activeTargetInput) {
    activeTargetInput.value = currentDirPickerPath;
    activeTargetInput.dispatchEvent(new Event('input'));
  }
  closeDirPicker();
}

// ── Base Game Installer ───────────────────────────────────────────────────
function updateBaseGamePreview() {
  let val = baseGameTargetDir.value.trim();
  if (val) {
    if ((val.endsWith('/') || val.endsWith('\\')) && val.length > 3) {
      val = val.slice(0, -1);
    }
    baseGamePathPreview.textContent = val;
  } else {
    baseGamePathPreview.textContent = '...';
  }
}

// ── Bind Events ───────────────────────────────────────────────────────────
document.querySelectorAll('.browse-trigger-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-target');
    activeTargetInput = document.getElementById(targetId);
    if (activeTargetInput) {
      openDirPicker(activeTargetInput.value.trim());
    }
  });
});

dirPickerClose.addEventListener('click', closeDirPicker);
dirPickerCancel.addEventListener('click', closeDirPicker);
dirPickerSelect.addEventListener('click', selectDirectory);
dirPickerNewFolder.addEventListener('click', createNewFolder);
dirPickerBackdrop.addEventListener('click', e => { if (e.target === dirPickerBackdrop) closeDirPicker(); });
dirPickerSearch.addEventListener('input', (e) => {
  const query = e.target.value.toLowerCase().trim();
  renderDirList(query);
});

baseGameTrigger.addEventListener('click', () => {
  const instVal = settingsInstPath.value.trim();
  if (instVal) {
    const lastSlashIdx = Math.max(instVal.lastIndexOf('/'), instVal.lastIndexOf('\\'));
    if (lastSlashIdx !== -1) {
      baseGameTargetDir.value = instVal.substring(0, lastSlashIdx);
    } else {
      baseGameTargetDir.value = instVal;
    }
  } else {
    baseGameTargetDir.value = '';
  }
  updateBaseGamePreview();
  baseGameBackdrop.classList.add('open');
});

baseGameClose.addEventListener('click', () => baseGameBackdrop.classList.remove('open'));
baseGameCancel.addEventListener('click', () => baseGameBackdrop.classList.remove('open'));
baseGameBackdrop.addEventListener('click', e => { if (e.target === baseGameBackdrop) baseGameBackdrop.classList.remove('open'); });
baseGameTargetDir.addEventListener('input', updateBaseGamePreview);

baseGameInstallBtn.addEventListener('click', async () => {
  const targetParentDir = baseGameTargetDir.value.trim();
  if (!targetParentDir) {
    showToast('Kérlek add meg a célmappát!');
    return;
  }
  
  baseGameInstallBtn.disabled = true;
  baseGameInstallBtn.textContent = 'Indítás...';
  
  try {
    const res = await fetch('/api/install-base', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetParentDir })
    });
    const data = await res.json();
    if (data.success) {
      showToast('Alapjáték telepítés elindítva!');
      baseGameBackdrop.classList.remove('open');
      dlPanel.classList.remove('collapsed');
      pollDownloads();
    } else {
      showToast('Hiba: ' + data.error);
    }
  } catch (e) {
    showToast('Hálózati hiba.');
  } finally {
    baseGameInstallBtn.disabled = false;
    baseGameInstallBtn.textContent = '⬇ LETÖLTÉS & TELEPÍTÉS INDÍTÁSA';
  }
});

if (settingsInstPath) {
  settingsInstPath.addEventListener('input', () => {
    const val = settingsInstPath.value.trim();
    if (val) {
      const lastSlashIdx = Math.max(val.lastIndexOf('/'), val.lastIndexOf('\\'));
      if (lastSlashIdx !== -1) {
        const parent = val.substring(0, lastSlashIdx);
        const separator = val.charAt(lastSlashIdx);
        settingsDlPath.value = parent + separator + 'downloads';
      }
    }
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────
function escHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function formatDate(str) {
  if (!str) return '';
  try { const d = new Date(str); return isNaN(d) ? str : d.toLocaleDateString('hu-HU',{year:'numeric',month:'short',day:'numeric'}); }
  catch { return str; }
}
function showToast(msg) {
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 4000);
}

// ── Start ──────────────────────────────────────────────────────────────────
init();
