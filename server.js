'use strict';

const express = require('express');
const cheerio = require('cheerio');
const NodeCache = require('node-cache');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

// Puppeteer Extra + Stealth Plugin
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());
const { getInstalledBrowsers, install, detectBrowserPlatform, resolveBuildId } = require('@puppeteer/browsers');

const app = express();
const cache = new NodeCache({ stdTTL: 300 });
const PORT = process.env.PORT || 3030;
const MODDB_BASE = 'https://www.moddb.com';
const ADDON_BASE = `${MODDB_BASE}/mods/stalker-anomaly/addons`;

// ── Active downloads tracking ──────────────────────────────────────────────
const activeDownloads = {};

// ── Settings ──────────────────────────────────────────────────────────────
const CONFIG_FILE = path.join(__dirname, 'config.json');
let config = {
  downloadPath: path.join(__dirname, 'downloads'),
  installPath: '',
  autoTranslate: false,
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf8');
      config = { ...config, ...JSON.parse(data) };
      if (config.installPath) {
        config.downloadPath = path.join(path.dirname(config.installPath), 'downloads');
      }
    }
  } catch (e) {
    console.error('[SETTINGS] Failed to load config:', e.message);
  }
}

function saveConfig() {
  try {
    if (config.installPath) {
      config.downloadPath = path.join(path.dirname(config.installPath), 'downloads');
    }
    if (config.downloadPath && !fs.existsSync(config.downloadPath)) {
      fs.mkdirSync(config.downloadPath, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
    console.log('[SETTINGS] Config saved:', config);
  } catch (e) {
    console.error('[SETTINGS] Failed to save config:', e.message);
  }
}

loadConfig();

// Ensure default download directory exists
try {
  if (!fs.existsSync(config.downloadPath)) {
    fs.mkdirSync(config.downloadPath, { recursive: true });
  }
} catch (e) {
  console.error('[SETTINGS] Failed to create download folder:', e.message);
}

// ── Portable Tools Helpers ─────────────────────────────────────────────────
function getToolsDir() {
  const parentDir = config.installPath ? path.dirname(config.installPath) : __dirname;
  return path.join(parentDir, 'tools');
}

function getPortable7zPath() {
  const toolsDir = getToolsDir();
  const exeName = process.platform === 'win32' ? '7za.exe' : '7za';
  const localPath = path.join(toolsDir, '7z', exeName);
  
  if (fs.existsSync(localPath)) {
    return localPath;
  }
  
  try {
    const sevenBin = require('7zip-bin');
    if (fs.existsSync(sevenBin.path7za)) {
      return sevenBin.path7za;
    }
  } catch (e) {}

  return process.platform === 'win32' ? '7z.exe' : '7z';
}

async function getPortableChromePath() {
  const toolsDir = getToolsDir();
  const chromeCacheDir = path.join(toolsDir, 'chrome');
  try {
    if (fs.existsSync(chromeCacheDir)) {
      const installed = await getInstalledBrowsers({ cacheDir: chromeCacheDir });
      const chrome = installed.find(b => b.browser === 'chrome');
      if (chrome && chrome.executablePath) {
        return chrome.executablePath;
      }
    }
  } catch (e) {
    console.error('[TOOLS] Hiba a hordozható Chrome keresése közben:', e.message);
  }
  return null;
}

function getSystemChromePathFallback() {
  if (process.platform === 'win32') {
    const paths = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(os.homedir(), 'AppData\\Local\\Google\\Chrome\\Application\\chrome.exe')
    ];
    for (const p of paths) {
      if (fs.existsSync(p)) return p;
    }
    return 'chrome.exe';
  } else if (process.platform === 'darwin') {
    const p = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (fs.existsSync(p)) return p;
    return 'Google Chrome';
  } else {
    const paths = [
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium'
    ];
    for (const p of paths) {
      if (fs.existsSync(p)) return p;
    }
    return 'google-chrome-stable';
  }
}

let isToolsSetupRunning = false;

async function ensureTools() {
  if (isToolsSetupRunning) return;
  isToolsSetupRunning = true;

  const toolsDir = getToolsDir();
  const chromeCacheDir = path.join(toolsDir, 'chrome');
  const sevenZipDir = path.join(toolsDir, '7z');

  try {
    // 1. Migrate tools if needed (when installPath has changed)
    const localToolsDir = path.join(__dirname, 'tools');
    if (localToolsDir !== toolsDir && fs.existsSync(localToolsDir)) {
      console.log(`[TOOLS] Eszközök migrálása: ${localToolsDir} ➔ ${toolsDir}`);
      try {
        fs.mkdirSync(toolsDir, { recursive: true });
        fs.cpSync(localToolsDir, toolsDir, { recursive: true, force: true });
        try {
          fs.rmSync(localToolsDir, { recursive: true, force: true });
        } catch (e) {}
      } catch (err) {
        console.error('[TOOLS] Nem sikerült migrálni az eszközöket:', err.message);
      }
    }

    // Ensure target directories exist
    fs.mkdirSync(chromeCacheDir, { recursive: true });
    fs.mkdirSync(sevenZipDir, { recursive: true });

    // 2. Setup 7-Zip
    const exeName = process.platform === 'win32' ? '7za.exe' : '7za';
    const dest7z = path.join(sevenZipDir, exeName);
    
    if (!fs.existsSync(dest7z)) {
      console.log(`[TOOLS] 7-Zip másolása a hordozható könyvtárba...`);
      try {
        const sevenBin = require('7zip-bin');
        if (fs.existsSync(sevenBin.path7za)) {
          fs.copyFileSync(sevenBin.path7za, dest7z);
          if (process.platform !== 'win32') {
            fs.chmodSync(dest7z, 0o755);
          }
          console.log(`[TOOLS] 7-Zip sikeresen másolva: ${dest7z}`);
        } else {
          console.warn(`[TOOLS] 7zip-bin csomag forrás nem található!`);
        }
      } catch (e) {
        console.error(`[TOOLS] Hiba a 7-Zip előkészítésekor:`, e.message);
      }
    }

    // 3. Setup Chrome / Chromium
    const installed = await getInstalledBrowsers({ cacheDir: chromeCacheDir });
    const chromeInstalled = installed.find(b => b.browser === 'chrome');

    if (!chromeInstalled) {
      console.log(`[TOOLS] Chromium nem található. Letöltés indítása...`);
      activeDownloads['tools-setup'] = {
        id: 'tools-setup',
        title: 'Hordozható eszközök letöltése (Chromium & 7-Zip)',
        status: 'installing',
        progress: 10,
        error: null,
      };

      try {
        const platform = detectBrowserPlatform();
        const resolvedBuildId = await resolveBuildId('chrome', platform, 'stable');
        console.log(`[TOOLS] Króm verzió feloldva: ${resolvedBuildId} (${platform})`);

        await install({
          browser: 'chrome',
          buildId: resolvedBuildId,
          cacheDir: chromeCacheDir,
          downloadProgressCallback: (downloaded, total) => {
            const pct = Math.round((downloaded / total) * 100);
            if (activeDownloads['tools-setup']) {
              activeDownloads['tools-setup'].progress = 10 + Math.round(pct * 0.85);
            }
          }
        });
        
        console.log(`[TOOLS] Chromium letöltése sikeres!`);
        activeDownloads['tools-setup'].progress = 100;
        activeDownloads['tools-setup'].status = 'installed';
      } catch (err) {
        console.error(`[TOOLS] Hiba a Chromium letöltésekor:`, err.message);
        activeDownloads['tools-setup'].status = 'failed';
        activeDownloads['tools-setup'].error = 'Chromium letöltési hiba: ' + err.message;
      }
      
      setTimeout(() => {
        if (activeDownloads['tools-setup'] && activeDownloads['tools-setup'].status === 'installed') {
          delete activeDownloads['tools-setup'];
        }
      }, 5000);
    } else {
      console.log(`[TOOLS] Hordozható Chromium már telepítve van: ${chromeInstalled.executablePath}`);
    }

  } catch (err) {
    console.error(`[TOOLS] Általános hiba az eszközök beállításakor:`, err.message);
  } finally {
    isToolsSetupRunning = false;
  }
}

// Start tools setup asynchronously on launch
ensureTools().catch(console.error);

// ── Archive / install helpers ─────────────────────────────────────────────
async function extractArchive(archivePath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  await execFileAsync(getPortable7zPath(), ['x', archivePath, `-o${extractDir}`, '-y'], { timeout: 300000 });
}

function findGamedataFolders(rootDir) {
  const results = [];
  function walk(dir, relPath) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const absPath = path.join(dir, entry.name);
      const rel = relPath ? `${relPath}/${entry.name}` : entry.name;
      if (entry.name.toLowerCase() === 'gamedata') {
        results.push({ absPath, relPath: rel, parentLabel: relPath || '(root)' });
        // Don't recurse into the gamedata itself
      } else {
        walk(absPath, rel);
      }
    }
  }
  walk(rootDir, '');
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

async function copyFileWithConflictResolution(srcPath, destPath, fileRelPath, task) {
  if (fs.existsSync(destPath)) {
    if (task.conflictResolution === 'overwrite_all') {
      fs.copyFileSync(srcPath, destPath);
      return;
    }
    if (task.conflictResolution === 'skip_all') {
      return;
    }

    // Pause installation and prompt the user
    task.status = 'conflict_pending';
    task.conflict = {
      fileRelPath,
      srcPath,
      destPath
    };
    task.conflictResponse = null;

    console.log(`[INSTALL CONFLICT] Task ${task.id}: ${fileRelPath} already exists. Waiting for user response...`);

    while (task.status === 'conflict_pending') {
      if (task.conflictResponse) {
        const resp = task.conflictResponse;
        task.conflictResponse = null;

        if (resp === 'overwrite') {
          fs.copyFileSync(srcPath, destPath);
          task.status = 'installing';
          break;
        } else if (resp === 'overwrite_all') {
          task.conflictResolution = 'overwrite_all';
          fs.copyFileSync(srcPath, destPath);
          task.status = 'installing';
          break;
        } else if (resp === 'skip') {
          task.status = 'installing';
          break;
        } else if (resp === 'skip_all') {
          task.conflictResolution = 'skip_all';
          task.status = 'installing';
          break;
        } else if (resp === 'abort') {
          throw new Error('aborted');
        }
      }
      await new Promise(r => setTimeout(r, 100));
    }
    task.conflict = null;
  } else {
    fs.copyFileSync(srcPath, destPath);
  }
}

async function mergeDirectoryAsync(srcDir, destDir, baseDestDir, task, collectedFiles = []) {
  if (task.status === 'aborted' || task.status === 'failed') throw new Error('aborted');
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const fileRelPath = path.relative(baseDestDir, destPath);

    if (entry.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      await mergeDirectoryAsync(srcPath, destPath, baseDestDir, task, collectedFiles);
    } else if (entry.isFile()) {
      await copyFileWithConflictResolution(srcPath, destPath, fileRelPath, task);
      collectedFiles.push(fileRelPath);
    }
  }
}

// ── Manifest helpers ──────────────────────────────────────────────────────
function manifestDir(installPath) {
  return path.join(installPath, '.mod-manifests');
}

function saveManifest(installPath, manifest) {
  const dir = manifestDir(installPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, manifest.id + '.json'), JSON.stringify(manifest, null, 2), 'utf8');
}

function loadAllManifests(installPath) {
  const dir = manifestDir(installPath);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => new Date(b.installedAt) - new Date(a.installedAt));
}

function loadManifest(installPath, modId) {
  const file = path.join(manifestDir(installPath), modId + '.json');
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function deleteManifest(installPath, modId) {
  const file = path.join(manifestDir(installPath), modId + '.json');
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

// ── Browser singleton ─────────────────────────────────────────────────────
let browser = null;

async function getBrowser() {
  if (browser && browser.connected) return browser;

  // Megvárjuk az eszközök előkészítését, ha éppen folyamatban van
  if (activeDownloads['tools-setup'] && activeDownloads['tools-setup'].status === 'installing') {
    console.log('[BROWSER] Várakozás a hordozható Chromium letöltésére...');
    while (activeDownloads['tools-setup'] && activeDownloads['tools-setup'].status === 'installing') {
      await new Promise(r => setTimeout(r, 500));
    }
  }

  const portableChrome = await getPortableChromePath();
  const executablePath = portableChrome || getSystemChromePathFallback();

  console.log(`[BROWSER] Króm indítása: ${executablePath}`);

  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-first-run',
      '--no-zygote',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,900',
    ],
  });
  browser.on('disconnected', () => { browser = null; });
  console.log('[BROWSER] Chrome + Stealth launched');
  return browser;
}

async function fetchPage(url) {
  const cacheKey = `html:${url}`;
  const cached = cache.get(cacheKey);
  if (cached) { console.log(`[CACHE HIT] ${url}`); return cached; }

  console.log(`[FETCH] ${url}`);
  const br = await getBrowser();
  const page = await br.newPage();

  try {
    await page.setExtraHTTPHeaders({
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    });

    const response = await page.goto(url, {
      waitUntil: 'networkidle2',
      timeout: 45000,
    });

    console.log(`[STATUS] ${response?.status()} — ${url}`);

    // Wait for Cloudflare challenge if necessary
    let attempts = 0;
    while (attempts < 15) {
      const title = await page.title();
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || '');
      const isChallenge = title.includes('challenge') ||
        title === 'Just a moment...' ||
        title === '' ||
        bodyText.includes('Biztonsági ellenőrzés') ||
        bodyText.includes('Security check') ||
        bodyText.includes('checking your browser');

      if (!isChallenge) break;
      await new Promise(r => setTimeout(r, 2000));
      attempts++;
    }

    await new Promise(r => setTimeout(r, 1500));

    const html = await page.content();
    cache.set(cacheKey, html);
    return html;
  } finally {
    await page.close();
  }
}

// ── Parsers ───────────────────────────────────────────────────────────────
function parseAddonList(html) {
  const $ = cheerio.load(html);
  const addons = [];

  const rows = $('div[class*="rowcontent"]');
  console.log(`[PARSE] rowcontent items: ${rows.length}`);

  rows.each((i, el) => {
    const $el = $(el);

    const $titleLink = $el.find('.content h4 a, h4 a').first();
    const title = $titleLink.text().trim();
    const href = $titleLink.attr('href') || '';
    if (!title || !href) return;
    const url = href.startsWith('http') ? href : MODDB_BASE + href;

    const $imgLink = $el.find('a.image, a[class="image"]').first();
    let thumbnail = $imgLink.find('img').attr('src') || '';
    if (!thumbnail) thumbnail = $el.find('img').first().attr('src') || '';
    if (thumbnail && thumbnail.startsWith('/')) thumbnail = MODDB_BASE + thumbnail;

    const description = $el.find('.content p').first().text().trim().slice(0, 300);
    const $time = $el.find('time').first();
    const date = $time.attr('datetime') || $time.text().trim() || '';

    const subheading = $el.find('.subheading').first().text().trim();
    const category = subheading.replace(/\d+\s+comments?/i, '').trim();

    addons.push({ title, url, thumbnail, description, downloads: 0, rating: null, date, author: '', category });
  });

  const pageNums = new Set();
  $('a[href*="/page/"]').each((i, el) => {
    const m = ($(el).attr('href') || '').match(/\/page\/(\d+)/);
    if (m) pageNums.add(parseInt(m[1]));
  });
  const currentPage = 1;
  const totalPages = pageNums.size ? Math.max(...pageNums) : 1;

  console.log(`[PARSE] Found ${addons.length} addons, totalPages: ${totalPages}`);
  return { addons, currentPage, totalPages };
}

function parseAddonDetail(html) {
  const $ = cheerio.load(html);
  const title = $('h1').first().text().trim().replace(/\s*addon\s*-.*$/i, '');

  const images = [];
  $('img').each((i, el) => {
    const src = $(el).attr('src') || '';
    if (src && (src.includes('/images/') || src.includes('/mods/')) && src.includes('http') && !src.includes('avatar') && !src.includes('icon')) {
      images.push(src);
    }
  });

  const description = $('#downloaddescription, #profiledescription, .profile .summary, #page p').first().html() || '';
  
  const stats = {};
  $('div.row.clear').each((i, el) => {
    const k = $(el).find('h5').text().trim().toLowerCase().replace(/[\s:]+/g, '_');
    const v = $(el).find('span.summary').text().trim();
    if (k && v) stats[k] = v;
  });

  // Extract start page link
  const downloadLink = $('a').filter((i, el) => {
    const href = $(el).attr('href') || '';
    return href.includes('/addons/start/');
  }).first().attr('href') || '';

  return {
    title,
    description,
    images: [...new Set(images)].slice(0, 6),
    stats,
    downloadLink: downloadLink ? (downloadLink.startsWith('/') ? MODDB_BASE + downloadLink : downloadLink) : ''
  };
}

// ── Translation Helpers ───────────────────────────────────────────────────
async function translateText(text, sl = 'en', tl = 'hu') {
  if (!text) return '';
  const sliced = text.slice(0, 5000);
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t&q=${encodeURIComponent(sliced)}`;
  
  try {
    const res = await globalThis.fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });
    if (!res.ok) throw new Error(`Google Translate returned status ${res.status}`);
    const json = await res.json();
    if (json && json[0]) {
      return json[0].map(item => item[0]).join('');
    }
    return text;
  } catch (e) {
    console.error('[TRANSLATION EXCEPTION]', e.message);
    return text;
  }
}

async function translateHtml(html, sl = 'en', tl = 'hu') {
  if (!html) return '';
  try {
    const $ = cheerio.load(`<div>${html}</div>`);
    const root = $('div').first();
    
    const textNodes = [];
    function traverse(node) {
      if (node.type === 'text') {
        const trimmed = node.data.trim();
        if (trimmed.length > 0) {
          textNodes.push(node);
        }
      } else if (node.children) {
        node.children.forEach(traverse);
      }
    }
    
    traverse(root[0]);
    
    if (textNodes.length === 0) return html;
    
    const originalTexts = textNodes.map(node => node.data);
    const joinedText = originalTexts.join('\n|||\n');
    const translatedJoined = await translateText(joinedText, sl, tl);
    const translatedTexts = translatedJoined.split(/\s*\|\|\|\s*/);
    
    textNodes.forEach((node, idx) => {
      if (translatedTexts[idx] !== undefined) {
        node.data = translatedTexts[idx];
      }
    });
    
    return root.html();
  } catch (e) {
    console.error('[HTML TRANSLATE ERROR]', e.message);
    return html;
  }
}


// ── Express ───────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const CATEGORIES = {
  '': 'Összes kategória', 'weapons': 'Fegyverek', 'characters': 'Karakterek & NPC-k',
  'maps': 'Térképek', 'audio': 'Hang', 'interface': 'Interface',
  'miscellaneous': 'Vegyes', 'textures': 'Textúrák', 'models': 'Modellek',
  'scripts': 'Scriptek', 'gameplay': 'Gameplay', 'visual': 'Vizuális',
};

const SORT_OPTIONS = {
  'ranktoday-desc': 'Népszerű ma', 'ranktotal-desc': 'Összes népszerűség',
  'dateup-desc': 'Legújabb', 'rating-desc': 'Legjobb értékelés',
  'downloads-desc': 'Legtöbb letöltés',
};

// ── API Routes ────────────────────────────────────────────────────────────

app.get('/api/categories', (req, res) => {
  res.json({ success: true, categories: CATEGORIES, sorts: SORT_OPTIONS });
});

app.get('/api/addons', async (req, res) => {
  try {
    const { q = '', category = '', sort = 'ranktoday-desc', page = 1 } = req.query;
    const params = new URLSearchParams();
    if (q) params.set('kw', q);
    if (sort) params.set('sort', sort);
    if (category) params.set('category', category);
    if (q || category || sort) params.set('filter', 't');

    let url = ADDON_BASE;
    if (parseInt(page) > 1) url += `/page/${page}`;
    const qs = params.toString();
    if (qs) url += `?${qs}`;

    const html = await fetchPage(url);
    const result = parseAddonList(html);
    res.json({ success: true, ...result, query: { q, category, sort, page: parseInt(page) } });
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/addon', async (req, res) => {
  try {
    const { url } = req.query;
    if (!url || !url.includes('moddb.com')) return res.status(400).json({ success: false, error: 'Invalid URL' });
    const html = await fetchPage(url);
    const detail = parseAddonDetail(html);

    if (config.autoTranslate) {
      console.log(`[TRANSLATE] Auto-translating detail page: ${detail.title}`);
      detail.title = await translateText(detail.title, 'en', 'hu');
      detail.description = await translateHtml(detail.description, 'en', 'hu');
    }

    res.json({ success: true, ...detail });
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Manual translation endpoint
app.post('/api/translate', async (req, res) => {
  const { text, isHtml } = req.body;
  if (!text) return res.status(400).json({ success: false, error: 'Missing text' });
  try {
    const translated = isHtml 
      ? await translateHtml(text, 'en', 'hu')
      : await translateText(text, 'en', 'hu');
    res.json({ success: true, translated });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Settings Management
app.get('/api/settings', (req, res) => {
  res.json({ success: true, settings: config });
});

app.post('/api/settings', (req, res) => {
  const { downloadPath, installPath, autoTranslate } = req.body;
  try {
    if (installPath !== undefined) config.installPath = installPath;
    if (autoTranslate !== undefined) config.autoTranslate = !!autoTranslate;
    
    if (config.installPath) {
      config.downloadPath = path.join(path.dirname(config.installPath), 'downloads');
    } else {
      if (!downloadPath) {
        return res.status(400).json({ success: false, error: 'Hiányzó elérési út' });
      }
      config.downloadPath = downloadPath;
    }

    if (config.downloadPath && !fs.existsSync(config.downloadPath)) {
      fs.mkdirSync(config.downloadPath, { recursive: true });
    }

    saveConfig();

    // Lezárjuk a meglévő böngészőt, hogy a következő kérésnél a hordozható Chrome induljon el az új helyről
    if (browser) {
      try {
        browser.close().catch(console.error);
      } catch (e) {}
      browser = null;
    }

    // Elindítjuk az eszközök előkészítését/migrálását az új helyre
    ensureTools().catch(console.error);

    res.json({ success: true, settings: config });
  } catch (e) {
    res.status(500).json({ success: false, error: `Hiba a mappa létrehozásakor: ${e.message}` });
  }
});

// Install wizard — get gamedata list for a task
app.get('/api/install/gamedatas', (req, res) => {
  const { taskId } = req.query;
  const task = activeDownloads[taskId];
  if (!task) return res.status(404).json({ success: false, error: 'Task not found' });
  res.json({ success: true, gamedatas: task.gamedatas || [], title: task.title, extractDir: task.extractDir || '' });
});

async function performInstall(taskId, gamedataPaths, targetPath, moddbUrl, conflictResolution = null) {
  const task = activeDownloads[taskId];
  if (!task) throw new Error('Task not found');

  task.status = 'installing';
  task.conflictResolution = conflictResolution || null;
  task.conflict = null;

  fs.mkdirSync(targetPath, { recursive: true });

  console.log(`[INSTALL] Task ${taskId}: merging ${gamedataPaths.length} gamedata(s) into ${targetPath}`);

  const allCollectedFiles = [];

  for (const gdPath of gamedataPaths) {
    if (task.status === 'aborted' || task.status === 'failed') break;

    const folderName = path.basename(gdPath); // usually 'gamedata'
    const destGdPath = path.join(targetPath, folderName);
    fs.mkdirSync(destGdPath, { recursive: true });

    console.log(`[INSTALL] Copying ${gdPath} -> ${destGdPath}`);
    await mergeDirectoryAsync(gdPath, destGdPath, targetPath, task, allCollectedFiles);
  }

  if (task.status !== 'aborted' && task.status !== 'failed') {
    // Save manifest
    const manifest = {
      id: taskId,
      title: task.title || 'Ismeretlen addon',
      moddbUrl: moddbUrl || null,
      downloadUrl: task.url || null,
      fileName: task.fileName || '',
      selectedGamedatas: gamedataPaths.map(abs => {
        const found = (task.gamedatas || []).find(gd => gd.absPath === abs);
        return found ? found.relPath : null;
      }).filter(Boolean),
      installPath: targetPath,
      installedAt: new Date().toISOString(),
      enabled: true,
      files: allCollectedFiles
    };
    saveManifest(targetPath, manifest);
    console.log(`[INSTALL] Manifest saved: ${allCollectedFiles.length} files tracked.`);

    task.status = 'installed';
    task.progress = 100;
    console.log(`[INSTALL] Task ${taskId}: DONE`);
  }
}

// Install wizard — perform the merge
app.post('/api/install', async (req, res) => {
  const { taskId, gamedataPaths, targetPath, moddbUrl } = req.body;
  if (!gamedataPaths || !targetPath)
    return res.status(400).json({ success: false, error: 'Hiányzó paraméterek' });

  const task = activeDownloads[taskId];
  if (!task) return res.status(404).json({ success: false, error: 'Task not found' });

  res.json({ success: true, message: 'Telepítés elindítva' });

  (async () => {
    try {
      await performInstall(taskId, gamedataPaths, targetPath, moddbUrl);
    } catch (e) {
      if (e.message === 'aborted') {
        console.log(`[INSTALL] Task ${taskId}: aborted by user`);
        task.status = 'failed';
        task.error = 'Telepítés megszakítva a felhasználó által.';
      } else {
        console.error(`[INSTALL ERROR] Task ${taskId}:`, e.message);
        task.status = 'install_failed';
        task.error = `Telepítési hiba: ${e.message}`;
      }
    }
  })();
});

// ── Mod Manager API ────────────────────────────────────────────────────────

// List all installed mods
app.get('/api/mods', (req, res) => {
  const installPath = config.installPath;
  if (!installPath) return res.json({ success: true, mods: [] });
  const mods = loadAllManifests(installPath);
  res.json({ success: true, mods });
});

// Toggle a mod enabled/disabled
app.post('/api/mods/:id/toggle', async (req, res) => {
  const { id } = req.params;
  const installPath = config.installPath;
  const manifest = loadManifest(installPath, id);
  if (!manifest) return res.status(404).json({ success: false, error: 'Mod manifest nem található.' });

  const disabledBase = path.join(installPath, '.disabled', id);

  try {
    if (manifest.enabled) {
      // Disable: move files to .disabled/<id>/
      console.log(`[MOD TOGGLE] Disabling mod: ${manifest.title}`);
      for (const relFile of manifest.files) {
        const src = path.join(installPath, relFile);
        const dest = path.join(disabledBase, relFile);
        if (fs.existsSync(src)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.renameSync(src, dest);
        }
      }
      manifest.enabled = false;
    } else {
      // Enable: move files back from .disabled/<id>/
      console.log(`[MOD TOGGLE] Enabling mod: ${manifest.title}`);
      for (const relFile of manifest.files) {
        const src = path.join(disabledBase, relFile);
        const dest = path.join(installPath, relFile);
        if (fs.existsSync(src)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.renameSync(src, dest);
        }
      }
      manifest.enabled = true;
    }
    saveManifest(installPath, manifest);
    res.json({ success: true, manifest });
  } catch (e) {
    console.error('[MOD TOGGLE ERROR]', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Uninstall a mod (delete all tracked files + manifest)
app.delete('/api/mods/:id', (req, res) => {
  const { id } = req.params;
  const installPath = config.installPath;
  const manifest = loadManifest(installPath, id);
  if (!manifest) return res.status(404).json({ success: false, error: 'Mod manifest nem található.' });

  try {
    const basePath = manifest.enabled ? installPath : path.join(installPath, '.disabled', id);
    let removed = 0;
    for (const relFile of manifest.files) {
      const target = path.join(basePath, relFile);
      if (fs.existsSync(target)) { fs.unlinkSync(target); removed++; }
    }
    // Also remove disabled backup dir if exists
    const disabledBase = path.join(installPath, '.disabled', id);
    if (fs.existsSync(disabledBase)) fs.rmSync(disabledBase, { recursive: true, force: true });
    deleteManifest(installPath, id);
    console.log(`[MOD UNINSTALL] ${manifest.title}: removed ${removed} files.`);
    res.json({ success: true, removed });
  } catch (e) {
    console.error('[MOD UNINSTALL ERROR]', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Check for update: re-fetch ModDB page and compare dates
app.get('/api/mods/:id/check-update', async (req, res) => {
  const { id } = req.params;
  const installPath = config.installPath;
  const manifest = loadManifest(installPath, id);
  if (!manifest) return res.status(404).json({ success: false, error: 'Mod manifest nem található.' });
  if (!manifest.moddbUrl) return res.json({ success: true, hasUpdate: false, reason: 'Nincs ModDB URL a manifestben.' });

  try {
    const html = await fetchPage(manifest.moddbUrl);
    const detail = parseAddonDetail(html);
    const remoteAdded = detail?.stats?.added || null;
    const installedAt = manifest.installedAt;

    let hasUpdate = false;
    let remoteDate = null;
    if (remoteAdded) {
      remoteDate = new Date(remoteAdded);
      const localDate = new Date(installedAt);
      hasUpdate = remoteDate > localDate;
    }
    res.json({ success: true, hasUpdate, remoteAdded, installedAt, title: detail?.title || manifest.title });
  } catch (e) {
    console.error('[UPDATE CHECK ERROR]', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Resolve conflict for a specific install task
app.post('/api/install/resolve', (req, res) => {
  const { taskId, resolution } = req.body;
  const task = activeDownloads[taskId];
  if (!task) return res.status(404).json({ success: false, error: 'Task not found' });

  if (task.status !== 'conflict_pending') {
    return res.status(400).json({ success: false, error: 'Nincs függőben lévő ütközés ehhez a feladathoz.' });
  }

  console.log(`[INSTALL RESOLVED] Task ${taskId} -> user response: ${resolution}`);
  task.conflictResponse = resolution;
  res.json({ success: true });
});

function triggerDownloadBackground(taskId, url, title) {
  activeDownloads[taskId] = {
    id: taskId,
    title: title || 'Ismeretlen addon',
    status: 'fetching',
    progress: 0,
    downloadPath: config.downloadPath,
    fileName: '',
    error: null,
    totalBytes: 0,
    downloadedBytes: 0,
    url: url
  };

  // Start download in background
  (async () => {
    console.log(`[DOWNLOAD START] Task ${taskId} -> ${url}`);
    const br = await getBrowser();
    const page = await br.newPage();

    try {
      activeDownloads[taskId].status = 'opening';
      
      // Step 1: Nav to ModDB page to get the start download URL (if it's not already a start url)
      let targetUrl = url;
      if (!url.includes('/addons/start/')) {
        console.log(`[DOWNLOAD] Opening detail page to find start button: ${url}`);
        await page.goto(url, { waitUntil: 'networkidle2', timeout: 35000 });
        const startHref = await page.evaluate(() => {
          const a = Array.from(document.querySelectorAll('a')).find(el => el.href.includes('/addons/start/'));
          return a ? a.href : null;
        });
        if (!startHref) throw new Error('Nem található a letöltési gomb az oldalon.');
        targetUrl = startHref;
      }

      // Step 2: Set Chrome download folder
      console.log(`[DOWNLOAD] Setting download path to: ${config.downloadPath}`);
      const client = await page.target().createCDPSession();
      await client.send('Page.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: config.downloadPath
      });

      // Step 3: Go to the start page to find the mirror link
      activeDownloads[taskId].status = 'preparing';
      console.log(`[DOWNLOAD] Navigating to start page: ${targetUrl}`);
      await page.goto(targetUrl, { waitUntil: 'networkidle2', timeout: 35000 });

      const mirrorHref = await page.evaluate(() => {
        const a = Array.from(document.querySelectorAll('a')).find(el => el.href.includes('/downloads/mirror/'));
        return a ? a.href : null;
      });

      if (!mirrorHref) throw new Error('Nem található letöltési szerver (mirror link).');

      // Extract filename from mirror link or DOM to track it
      const metaFileName = await page.evaluate(() => {
        const a = Array.from(document.querySelectorAll('a')).find(el => el.href.includes('/downloads/mirror/'));
        if (a) {
          const text = a.innerText.trim();
          const match = text.match(/download\s+(.+)$/i);
          return match ? match[1].trim() : '';
        }
        return '';
      });

      activeDownloads[taskId].fileName = metaFileName;
      activeDownloads[taskId].status = 'downloading';

      console.log(`[DOWNLOAD] Navigating to mirror to start download: ${mirrorHref} (FileName: ${metaFileName})`);
      await page.goto(mirrorHref, { waitUntil: 'domcontentloaded' }).catch(() => {});

      // Monitor download in folder
      const checkInterval = 1000;
      let finished = false;
      let counter = 0;
      const maxWaitSeconds = 600; // 10 minutes limit

      while (!finished && counter < maxWaitSeconds) {
        await new Promise(r => setTimeout(r, checkInterval));
        counter++;

        const files = fs.readdirSync(config.downloadPath);
        
        // Check for crdownload file or matching completed file
        const crFile = files.find(f => f.endsWith('.crdownload') || (metaFileName && f.startsWith(metaFileName) && f.endsWith('.crdownload')));
        const doneFile = metaFileName ? files.find(f => f === metaFileName) : null;

        if (crFile) {
          // It is actively downloading
          const filePath = path.join(config.downloadPath, crFile);
          try {
            const stats = fs.statSync(filePath);
            activeDownloads[taskId].downloadedBytes = stats.size;
            // Rough progress text update
            activeDownloads[taskId].progress = Math.min(99, Math.round((stats.size / (1024 * 1024)) * 10) / 10); // show size in MB as progress until complete
          } catch(e) {}
        } else if (doneFile || (metaFileName && files.includes(metaFileName))) {
          // Download confirmed complete
          activeDownloads[taskId].progress = 100;
          const finalFile = doneFile || metaFileName;
          activeDownloads[taskId].fileName = finalFile;
          try {
            const stats = fs.statSync(path.join(config.downloadPath, finalFile));
            activeDownloads[taskId].totalBytes = stats.size;
          } catch(e) {}
          console.log(`[DOWNLOAD COMPLETE] Task ${taskId} -> File: ${finalFile}`);
          finished = true;
        } else {
          const candidateFile = files.find(f => !f.endsWith('.crdownload') && !f.startsWith('.') && !f.startsWith('.extracted'));
          if (candidateFile && metaFileName === '') {
            activeDownloads[taskId].progress = 100;
            activeDownloads[taskId].fileName = candidateFile;
            finished = true;
          }
        }
      }

      if (counter >= maxWaitSeconds) {
        throw new Error('Letöltési időtúllépés (timeout).');
      }

      // ── Post-download: extract + scan for gamedata ────────────────────
      if (finished && activeDownloads[taskId].fileName) {
        const archivePath = path.join(config.downloadPath, activeDownloads[taskId].fileName);
        const extractDir = path.join(config.downloadPath, '.extracted', taskId);
        try {
          activeDownloads[taskId].status = 'extracting';
          console.log(`[EXTRACT] ${archivePath} -> ${extractDir}`);
          await extractArchive(archivePath, extractDir);

          activeDownloads[taskId].status = 'analyzing';
          const gamedatas = findGamedataFolders(extractDir);
          console.log(`[ANALYZE] Task ${taskId}: found ${gamedatas.length} gamedata(s)`);

          activeDownloads[taskId].extractDir = extractDir;
          activeDownloads[taskId].gamedatas = gamedatas;
          activeDownloads[taskId].status = gamedatas.length > 0 ? 'ready' : 'extracted_no_gamedata';
        } catch (exErr) {
          console.error(`[EXTRACT ERROR] Task ${taskId}:`, exErr.message);
          activeDownloads[taskId].status = 'failed';
          activeDownloads[taskId].error = `Kibontási hiba: ${exErr.message}`;
        }
      }

    } catch (err) {
      console.error(`[DOWNLOAD ERROR] Task ${taskId} failed:`, err.message);
      activeDownloads[taskId].status = 'failed';
      activeDownloads[taskId].error = err.message;
    } finally {
      await page.close();
    }
  })();
}

app.post('/api/download', async (req, res) => {
  const { url, title } = req.body;
  if (!url) return res.status(400).json({ success: false, error: 'Missing URL' });

  const taskId = 'dl_' + Date.now();
  triggerDownloadBackground(taskId, url, title);
  res.json({ success: true, taskId });
});

// ── Base Game Installer ────────────────────────────────────────────────────
const BASE_GAME_MODDB_URL = 'https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153';
const BASE_GAME_TASK_ID   = 'base_game_install';

app.get('/api/install-base/status', (req, res) => {
  const task = activeDownloads[BASE_GAME_TASK_ID] || null;
  res.json({ success: true, task, installPath: config.installPath });
});

function canWriteTo(dirPath) {
  try {
    let current = dirPath;
    while (current && !fs.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    if (!current) return false;
    const tempFile = path.join(current, '.permission_test_' + Math.random().toString(36).substring(2));
    fs.writeFileSync(tempFile, 'test');
    fs.unlinkSync(tempFile);
    return true;
  } catch (err) {
    return false;
  }
}

// ── Directory Picker API ──────────────────────────────────────────────────
const os = require('os');

function getWindowsDrives() {
  const drives = [];
  for (let c = 65; c <= 90; c++) {
    const drive = String.fromCharCode(c) + ':\\';
    try {
      if (fs.existsSync(drive)) {
        drives.push(drive);
      }
    } catch (e) {}
  }
  return drives;
}

app.get('/api/browse', (req, res) => {
  let currentPath = req.query.path || '';
  
  if (process.platform === 'win32') {
    if (!currentPath) {
      currentPath = config.installPath || os.homedir();
    }
    
    if (currentPath === 'my-computer') {
      const drives = getWindowsDrives();
      return res.json({
        success: true,
        currentPath: 'Ez a gép',
        parentPath: null,
        subdirs: drives,
        writable: false
      });
    }
    
    currentPath = path.resolve(currentPath);
    
    try {
      const items = fs.readdirSync(currentPath, { withFileTypes: true });
      const subdirs = items
        .filter(item => item.isDirectory() && !item.name.startsWith('.'))
        .map(item => item.name)
        .sort((a, b) => a.localeCompare(b));
        
      const parentPath = path.dirname(currentPath);
      res.json({
        success: true,
        currentPath,
        parentPath: parentPath !== currentPath ? parentPath : 'my-computer',
        subdirs,
        writable: canWriteTo(currentPath)
      });
    } catch (err) {
      const parentPath = path.dirname(currentPath);
      res.json({
        success: false,
        error: err.message,
        currentPath,
        parentPath: parentPath !== currentPath ? parentPath : 'my-computer',
        subdirs: [],
        writable: false
      });
    }
  } else {
    // Unix platforms (Linux, macOS)
    if (!currentPath) {
      currentPath = config.installPath || os.homedir();
    }
    currentPath = path.resolve(currentPath);
    
    try {
      const items = fs.readdirSync(currentPath, { withFileTypes: true });
      const subdirs = items
        .filter(item => item.isDirectory() && !item.name.startsWith('.'))
        .map(item => item.name)
        .sort((a, b) => a.localeCompare(b));
        
      const parentPath = path.dirname(currentPath);
      res.json({
        success: true,
        currentPath,
        parentPath: parentPath !== currentPath ? parentPath : null,
        subdirs,
        writable: canWriteTo(currentPath)
      });
    } catch (err) {
      const parentPath = path.dirname(currentPath);
      res.json({
        success: false,
        error: err.message,
        currentPath,
        parentPath: parentPath !== currentPath ? parentPath : null,
        subdirs: [],
        writable: false
      });
    }
  }
});

app.post('/api/browse/create-dir', (req, res) => {
  const { currentPath, name } = req.body;
  if (!currentPath || !name) {
    return res.status(400).json({ success: false, error: 'Hiányzó adatok.' });
  }
  
  const target = path.join(currentPath, name);
  try {
    if (fs.existsSync(target)) {
      return res.status(400).json({ success: false, error: 'A mappa már létezik.' });
    }
    fs.mkdirSync(target);
    res.json({ success: true, newPath: target });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Nem sikerült létrehozni a mappát: ' + err.message });
  }
});

app.post('/api/install-base', async (req, res) => {
  // targetParentDir: the folder INSIDE which we'll create "stalker-anomaly"
  const { targetParentDir } = req.body;
  if (!targetParentDir) {
    return res.status(400).json({ success: false, error: 'Hiányzó célmappa (targetParentDir).' });
  }

  // Pre-validate write permission to avoid wasting hours of download time
  if (!canWriteTo(targetParentDir)) {
    return res.status(400).json({
      success: false,
      error: `Nincs írási jogosultságod a megadott célhelyhez (${targetParentDir})! Kérlek válassz egy írható mappát (pl. a home könyvtáradat vagy a /mnt/raid/ egyik alkönyvtárát).`
    });
  }

  if (activeDownloads[BASE_GAME_TASK_ID]) {
    const s = activeDownloads[BASE_GAME_TASK_ID].status;
    if (!['failed', 'installed', 'extracted_no_gamedata'].includes(s)) {
      return res.status(409).json({ success: false, error: 'Az alapjáték letöltése/telepítése már folyamatban van.' });
    }
  }

  const taskId = BASE_GAME_TASK_ID;
  activeDownloads[taskId] = {
    id: taskId,
    title: 'S.T.A.L.K.E.R. Anomaly 1.5.3 — Alapjáték',
    status: 'fetching',
    progress: 0,
    downloadPath: config.downloadPath,
    fileName: '',
    error: null,
    totalBytes: 0,
    downloadedBytes: 0,
    isBaseGame: true,
    targetParentDir,
  };

  res.json({ success: true, taskId });

  // ── Background work ───────────────────────────────────────────────────────
  (async () => {
    // Check if there is already a downloaded Anomaly file to avoid re-downloading 9 GB
    try {
      const files = fs.readdirSync(config.downloadPath);
      const existingArchive = files.find(f => f.startsWith('Anomaly-') && (f.endsWith('.7z') || f.endsWith('.zip')));

      if (existingArchive) {
        console.log(`[BASE GAME] Existing archive found: ${existingArchive}. Skipping download.`);
        activeDownloads[taskId].fileName = existingArchive;
        activeDownloads[taskId].status = 'extracting';
        activeDownloads[taskId].progress = 50;

        try {
          const stats = fs.statSync(path.join(config.downloadPath, existingArchive));
          activeDownloads[taskId].totalBytes = stats.size;
          activeDownloads[taskId].downloadedBytes = stats.size;
        } catch (e) {}

        const archivePath = path.join(config.downloadPath, existingArchive);
        const gameFolder  = path.join(targetParentDir, 'stalker-anomaly');

        activeDownloads[taskId].status = 'extracting';
        activeDownloads[taskId].progress = 55;
        console.log(`[BASE GAME] Extracting ${archivePath} → ${gameFolder}`);

        fs.mkdirSync(gameFolder, { recursive: true });
        await execFileAsync(getPortable7zPath(), ['x', archivePath, `-o${gameFolder}`, '-y'], { timeout: 600000 });

        activeDownloads[taskId].progress = 95;
        activeDownloads[taskId].status = 'configuring';
        console.log(`[BASE GAME] Extraction complete. Setting installPath → ${gameFolder}`);

        // Step 7: Update config.installPath
        config.installPath = gameFolder;
        saveConfig();

        activeDownloads[taskId].progress = 100;
        activeDownloads[taskId].status = 'installed';
        activeDownloads[taskId].gamePath = gameFolder;
        console.log(`[BASE GAME] DONE. installPath = ${gameFolder}`);
        return;
      }
    } catch (err) {
      console.error(`[BASE GAME EXISTING CHECK ERROR]`, err.message);
    }

    console.log(`[BASE GAME] Starting download → ${BASE_GAME_MODDB_URL}`);
    const br = await getBrowser();
    const page = await br.newPage();

    try {
      activeDownloads[taskId].status = 'opening';

      // Step 1: Navigate to the download page
      await page.goto(BASE_GAME_MODDB_URL, { waitUntil: 'networkidle2', timeout: 45000 });

      // Step 2: Find the /downloads/start/ link
      const startHref = await page.evaluate(() => {
        const a = Array.from(document.querySelectorAll('a')).find(el =>
          el.href.includes('/downloads/start/')
        );
        return a ? a.href : null;
      });

      if (!startHref) throw new Error('Nem található a letöltési gomb az Anomaly oldalán.');

      // Step 3: Set Chrome download path
      console.log(`[BASE GAME] Download path: ${config.downloadPath}`);
      const client = await page.target().createCDPSession();
      await client.send('Page.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: config.downloadPath,
      });

      // Step 4: Navigate to start page, find mirror link
      activeDownloads[taskId].status = 'preparing';
      console.log(`[BASE GAME] Start page: ${startHref}`);
      await page.goto(startHref, { waitUntil: 'networkidle2', timeout: 35000 });

      const mirrorHref = await page.evaluate(() => {
        const a = Array.from(document.querySelectorAll('a')).find(el =>
          el.href.includes('/downloads/mirror/')
        );
        return a ? a.href : null;
      });

      if (!mirrorHref) throw new Error('Nem található letöltési szerver (mirror link).');

      const metaFileName = await page.evaluate(() => {
        const a = Array.from(document.querySelectorAll('a')).find(el =>
          el.href.includes('/downloads/mirror/')
        );
        if (a) {
          const text = a.innerText.trim();
          const match = text.match(/download\s+(.+)$/i);
          return match ? match[1].trim() : '';
        }
        return '';
      });

      activeDownloads[taskId].fileName = metaFileName;
      activeDownloads[taskId].status = 'downloading';

      console.log(`[BASE GAME] Mirror: ${mirrorHref} | File: ${metaFileName}`);
      await page.goto(mirrorHref, { waitUntil: 'domcontentloaded' }).catch(() => {});

      // Step 5: Monitor the download folder
      const maxWaitSeconds = 900; // 15 minutes for ~9 GB
      let finished = false;
      let counter = 0;

      while (!finished && counter < maxWaitSeconds) {
        await new Promise(r => setTimeout(r, 1000));
        counter++;

        const files = fs.readdirSync(config.downloadPath);
        const crFile = files.find(f =>
          f.endsWith('.crdownload') ||
          (metaFileName && f.startsWith(metaFileName) && f.endsWith('.crdownload'))
        );
        const doneFile = metaFileName ? files.find(f => f === metaFileName) : null;

        if (crFile) {
          try {
            const stats = fs.statSync(path.join(config.downloadPath, crFile));
            activeDownloads[taskId].downloadedBytes = stats.size;
            activeDownloads[taskId].progress = Math.min(
              49,
              Math.round((stats.size / (1024 * 1024 * 100)) * 10) / 10
            );
          } catch (e) {}
        } else if (doneFile || (metaFileName && files.includes(metaFileName))) {
          activeDownloads[taskId].progress = 50;
          const finalFile = doneFile || metaFileName;
          activeDownloads[taskId].fileName = finalFile;
          try {
            const stats = fs.statSync(path.join(config.downloadPath, finalFile));
            activeDownloads[taskId].totalBytes = stats.size;
          } catch (e) {}
          console.log(`[BASE GAME] Download done: ${finalFile}`);
          finished = true;
        } else {
          const candidateFile = files.find(f =>
            !f.endsWith('.crdownload') && !f.startsWith('.') && !f.startsWith('.extracted')
          );
          if (candidateFile && metaFileName === '') {
            activeDownloads[taskId].progress = 50;
            activeDownloads[taskId].fileName = candidateFile;
            finished = true;
          }
        }
      }

      if (counter >= maxWaitSeconds) throw new Error('Letöltési időtúllépés (15 perc).');

      // Step 6: Extract
      if (finished && activeDownloads[taskId].fileName) {
        const archivePath = path.join(config.downloadPath, activeDownloads[taskId].fileName);
        const gameFolder  = path.join(targetParentDir, 'stalker-anomaly');

        activeDownloads[taskId].status = 'extracting';
        activeDownloads[taskId].progress = 55;
        console.log(`[BASE GAME] Extracting ${archivePath} → ${gameFolder}`);

        fs.mkdirSync(gameFolder, { recursive: true });
        await execFileAsync(getPortable7zPath(), ['x', archivePath, `-o${gameFolder}`, '-y'], { timeout: 600000 });

        activeDownloads[taskId].progress = 95;
        activeDownloads[taskId].status = 'configuring';
        console.log(`[BASE GAME] Extraction complete. Setting installPath → ${gameFolder}`);

        // Step 7: Update config.installPath
        config.installPath = gameFolder;
        saveConfig();

        activeDownloads[taskId].progress = 100;
        activeDownloads[taskId].status = 'installed';
        activeDownloads[taskId].gamePath = gameFolder;
        console.log(`[BASE GAME] DONE. installPath = ${gameFolder}`);
      }

    } catch (err) {
      console.error(`[BASE GAME ERROR]`, err.message);
      activeDownloads[taskId].status = 'failed';
      activeDownloads[taskId].error = err.message;
    } finally {
      await page.close();
    }
  })();
});

app.get('/api/download/status', (req, res) => {
  res.json({ success: true, downloads: activeDownloads });
});

app.post('/api/cache/clear', (req, res) => {
  cache.flushAll();
  res.json({ success: true, message: 'Cache cleared' });
});

// Serve modpack JSON files for download (used by the Export button)
app.get('/modpacks/:id.json', (req, res) => {
  const id = req.params.id.replace(/[^a-zA-Z0-9_-]/g, '');
  const filePath = path.join(__dirname, 'modpacks', id + '.json');
  if (!fs.existsSync(filePath)) return res.status(404).json({ success: false, error: 'Modpack not found' });
  res.setHeader('Content-Disposition', `attachment; filename="${id}.json"`);
  res.setHeader('Content-Type', 'application/json');
  res.sendFile(filePath);
});

// ── Modpack Manager ────────────────────────────────────────────────────────
const MODPACKS_DIR = path.join(__dirname, 'modpacks');
fs.mkdirSync(MODPACKS_DIR, { recursive: true });

const https = require('https');
const http = require('http');

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : http;
    protocol.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`Szerver hiba: ${res.statusCode}-s kód`));
        return;
      }
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error('Nem sikerült feldolgozni a JSON választ.'));
        }
      });
    }).on('error', reject);
  });
}

function waitForTaskToFinish(taskId) {
  return new Promise((resolve, reject) => {
    const interval = setInterval(() => {
      const task = activeDownloads[taskId];
      if (!task) {
        clearInterval(interval);
        reject(new Error('A letöltési feladat nem található.'));
      } else if (task.status === 'ready' || task.status === 'extracted_no_gamedata') {
        clearInterval(interval);
        resolve(task);
      } else if (task.status === 'failed' || task.status === 'install_failed') {
        clearInterval(interval);
        reject(new Error(task.error || 'Ismeretlen letöltési hiba.'));
      }
    }, 1000);
  });
}

function getModpacks() {
  if (!fs.existsSync(MODPACKS_DIR)) return [];
  return fs.readdirSync(MODPACKS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(MODPACKS_DIR, f), 'utf8'));
        data.filename = f;
        return data;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

app.get('/api/modpacks', (req, res) => {
  res.json({ success: true, modpacks: getModpacks() });
});

app.post('/api/modpacks', (req, res) => {
  const { name, description, version, author, sourceUrl } = req.body;
  if (!name) return res.status(400).json({ success: false, error: 'Hiányzó modpack név.' });

  const targetPath = config.installPath;
  if (!targetPath) {
    return res.status(400).json({ success: false, error: 'Nincs beállítva a játék könyvtára.' });
  }

  const manifests = loadAllManifests(targetPath);
  // Sort ascending by installedAt
  manifests.sort((a, b) => new Date(a.installedAt) - new Date(b.installedAt));

  const modpackMods = manifests.map(m => ({
    id: m.id,
    title: m.title,
    moddbUrl: m.moddbUrl || null,
    downloadUrl: m.downloadUrl || m.moddbUrl || null,
    fileName: m.fileName || '',
    selectedGamedatas: m.selectedGamedatas || ['gamedata']
  }));

  const modpackId = 'modpack_' + Date.now();
  const modpack = {
    id: modpackId,
    name,
    description: description || '',
    version: version || '1.0.0',
    author: author || 'Ismeretlen stalker',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceUrl: sourceUrl || null,
    mods: modpackMods
  };

  try {
    fs.writeFileSync(path.join(MODPACKS_DIR, modpackId + '.json'), JSON.stringify(modpack, null, 2), 'utf8');
    res.json({ success: true, modpack });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/modpacks/import', async (req, res) => {
  const { url, jsonData } = req.body;
  let modpack;
  let sourceUrl = null;

  try {
    if (url) {
      sourceUrl = url;
      modpack = await fetchJson(url);
    } else if (jsonData) {
      modpack = typeof jsonData === 'string' ? JSON.parse(jsonData) : jsonData;
    } else {
      return res.status(400).json({ success: false, error: 'Nincs megadva forrás.' });
    }

    if (!modpack.name || !Array.isArray(modpack.mods)) {
      throw new Error('Érvénytelen modpack formátum.');
    }

    if (!modpack.id) modpack.id = 'modpack_' + Date.now();
    if (sourceUrl) modpack.sourceUrl = sourceUrl;

    fs.writeFileSync(path.join(MODPACKS_DIR, modpack.id + '.json'), JSON.stringify(modpack, null, 2), 'utf8');
    res.json({ success: true, modpack });
  } catch (e) {
    res.status(500).json({ success: false, error: `Importálási hiba: ${e.message}` });
  }
});

app.post('/api/modpacks/:id/check-update', async (req, res) => {
  const { id } = req.params;
  const modpacks = getModpacks();
  const modpack = modpacks.find(mp => mp.id === id);
  if (!modpack) return res.status(404).json({ success: false, error: 'Modpack nem található.' });

  if (!modpack.sourceUrl) {
    return res.json({ success: true, hasUpdate: false, message: 'Ez egy helyi modpack, frissítés nem elérhető.' });
  }

  try {
    const remote = await fetchJson(modpack.sourceUrl);
    const hasUpdate = remote.version !== modpack.version;
    res.json({
      success: true,
      hasUpdate,
      currentVersion: modpack.version,
      remoteVersion: remote.version,
      remoteDescription: remote.description || ''
    });
  } catch (e) {
    res.status(500).json({ success: false, error: `Frissítés ellenőrzése sikertelen: ${e.message}` });
  }
});

app.post('/api/modpacks/:id/update', async (req, res) => {
  const { id } = req.params;
  const modpacks = getModpacks();
  const modpack = modpacks.find(mp => mp.id === id);
  if (!modpack) return res.status(404).json({ success: false, error: 'Modpack nem található.' });
  if (!modpack.sourceUrl) return res.status(400).json({ success: false, error: 'Nincs frissítési URL.' });

  try {
    const remote = await fetchJson(modpack.sourceUrl);
    if (!remote.name || !Array.isArray(remote.mods)) {
      throw new Error('Érvénytelen modpack formátum.');
    }
    remote.id = modpack.id;
    remote.sourceUrl = modpack.sourceUrl;
    remote.updatedAt = new Date().toISOString();

    fs.writeFileSync(path.join(MODPACKS_DIR, id + '.json'), JSON.stringify(remote, null, 2), 'utf8');
    res.json({ success: true, modpack: remote });
  } catch (e) {
    res.status(500).json({ success: false, error: `Frissítési hiba: ${e.message}` });
  }
});

app.delete('/api/modpacks/:id', (req, res) => {
  const { id } = req.params;
  const filePath = path.join(MODPACKS_DIR, id + '.json');
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Modpack nem található.' });
  }
});

app.post('/api/modpacks/:id/apply', async (req, res) => {
  const { id } = req.params;
  const modpacks = getModpacks();
  const modpack = modpacks.find(mp => mp.id === id);
  if (!modpack) return res.status(404).json({ success: false, error: 'Modpack nem található.' });

  const targetPath = config.installPath;
  if (!targetPath) return res.status(400).json({ success: false, error: 'A játék könyvtára nincs konfigurálva a beállításokban.' });

  const taskId = 'mp_install_' + Date.now();
  activeDownloads[taskId] = {
    id: taskId,
    title: `Modpack: ${modpack.name}`,
    status: 'installing',
    progress: 0,
    downloadPath: config.downloadPath,
    fileName: '',
    error: null,
    totalBytes: 0,
    downloadedBytes: 0,
    isModpack: true,
    modsCount: modpack.mods.length,
    modsInstalled: 0,
    currentStep: 'Telepítési folyamat indítása...'
  };

  res.json({ success: true, taskId });

  // Background installer for modpack
  (async () => {
    try {
      const totalMods = modpack.mods.length;
      for (let i = 0; i < totalMods; i++) {
        const mod = modpack.mods[i];
        
        // Progress update
        activeDownloads[taskId].progress = Math.round((i / totalMods) * 100);
        activeDownloads[taskId].currentStep = `[${i + 1}/${totalMods}] Mod ellenőrzése: ${mod.title}`;
        console.log(`[MODPACK APPLY] Mod ${i + 1}/${totalMods}: ${mod.title}`);

        // Check if already installed
        const manifests = loadAllManifests(targetPath);
        const alreadyInstalled = manifests.find(m => m.title === mod.title && m.enabled);
        if (alreadyInstalled) {
          console.log(`[MODPACK APPLY] "${mod.title}" már telepítve van. Kihagyás.`);
          activeDownloads[taskId].modsInstalled++;
          continue;
        }

        // Check if zip archive exists in downloads folder
        let archiveName = mod.fileName;
        let archivePath = archiveName ? path.join(config.downloadPath, archiveName) : null;
        let archiveExists = archivePath && fs.existsSync(archivePath);

        // Fallback file search if filename exists but not exact case or exact match
        if (!archiveExists && archiveName) {
          const files = fs.readdirSync(config.downloadPath);
          const found = files.find(f => f.toLowerCase() === archiveName.toLowerCase());
          if (found) {
            archiveName = found;
            archivePath = path.join(config.downloadPath, archiveName);
            archiveExists = true;
          }
        }

        const modDlTaskId = 'dl_mp_' + Date.now() + '_' + i;

        if (!archiveExists) {
          if (!mod.downloadUrl) {
            throw new Error(`A(z) "${mod.title}" mod nincs letöltve és nem érhető el letöltési link hozzá.`);
          }
          activeDownloads[taskId].currentStep = `[${i + 1}/${totalMods}] Letöltés ModDB-ről: ${mod.title}`;
          console.log(`[MODPACK APPLY] Letöltés: ${mod.title} -> ${mod.downloadUrl}`);

          triggerDownloadBackground(modDlTaskId, mod.downloadUrl, mod.title);
          await waitForTaskToFinish(modDlTaskId);
        } else {
          console.log(`[MODPACK APPLY] Archívum már létezik: ${archiveName}. Kibontás...`);
          activeDownloads[taskId].currentStep = `[${i + 1}/${totalMods}] Kibontás: ${mod.title}`;

          activeDownloads[modDlTaskId] = {
            id: modDlTaskId,
            title: mod.title,
            status: 'extracting',
            progress: 50,
            downloadPath: config.downloadPath,
            fileName: archiveName,
            error: null,
            totalBytes: 0,
            downloadedBytes: 0,
            url: mod.downloadUrl
          };

          const extractDir = path.join(config.downloadPath, '.extracted', modDlTaskId);
          await extractArchive(archivePath, extractDir);

          activeDownloads[modDlTaskId].status = 'analyzing';
          const gamedatas = findGamedataFolders(extractDir);
          activeDownloads[modDlTaskId].extractDir = extractDir;
          activeDownloads[modDlTaskId].gamedatas = gamedatas;
          activeDownloads[modDlTaskId].status = gamedatas.length > 0 ? 'ready' : 'extracted_no_gamedata';
        }

        const readyTask = activeDownloads[modDlTaskId];
        if (!readyTask || readyTask.status !== 'ready') {
          throw new Error(`Nem sikerült előkészíteni a(z) "${mod.title}" mod gamedata mappáit.`);
        }

        activeDownloads[taskId].currentStep = `[${i + 1}/${totalMods}] Összefésülés: ${mod.title}`;
        console.log(`[MODPACK APPLY] Összefésülés: ${mod.title}`);

        const targetGamedataPaths = (mod.selectedGamedatas || []).map(rel => {
          const found = readyTask.gamedatas.find(g => g.relPath === rel);
          return found ? found.absPath : null;
        }).filter(Boolean);

        if (targetGamedataPaths.length === 0) {
          targetGamedataPaths.push(...readyTask.gamedatas.map(g => g.absPath));
        }

        // Perform merge and overwrite automatically (conflictResolution = overwrite_all)
        await performInstall(modDlTaskId, targetGamedataPaths, targetPath, mod.moddbUrl, 'overwrite_all');

        if (readyTask.status !== 'installed') {
          throw new Error(`Nem sikerült telepíteni a(z) "${mod.title}" modot: ${readyTask.error || 'Ismeretlen hiba'}`);
        }

        activeDownloads[taskId].modsInstalled++;
      }

      activeDownloads[taskId].status = 'installed';
      activeDownloads[taskId].progress = 100;
      activeDownloads[taskId].currentStep = 'A Modpack sikeresen telepítve!';
      console.log(`[MODPACK APPLY] Modpack ${id} successfully applied!`);

    } catch (e) {
      console.error(`[MODPACK APPLY ERROR]`, e);
      activeDownloads[taskId].status = 'failed';
      activeDownloads[taskId].error = `Modpack hiba: ${e.message}`;
      activeDownloads[taskId].currentStep = `Hiba: ${e.message}`;
    }
  })();
});

app.get('/{*splat}', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Start ─────────────────────────────────────────────────────────────────
app.listen(PORT, async () => {
  console.log(`\n🔴 STALKER Mod Search → http://localhost:${PORT}\n`);
  try { await getBrowser(); } catch (e) { console.error('[BROWSER ERROR]', e.message); }
});

process.on('SIGINT', async () => {
  if (browser) await browser.close();
  process.exit(0);
});
