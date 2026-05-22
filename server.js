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

const app = express();
const cache = new NodeCache({ stdTTL: 300 });
const PORT = process.env.PORT || 3030;
const MODDB_BASE = 'https://www.moddb.com';
const ADDON_BASE = `${MODDB_BASE}/mods/stalker-anomaly/addons`;

// ── Settings ──────────────────────────────────────────────────────────────
const CONFIG_FILE = path.join(__dirname, 'config.json');
let config = {
  downloadPath: path.join(__dirname, 'downloads'),
  installPath: '',
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf8');
      config = { ...config, ...JSON.parse(data) };
    }
  } catch (e) {
    console.error('[SETTINGS] Failed to load config:', e.message);
  }
}

function saveConfig() {
  try {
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

// ── Active downloads tracking ──────────────────────────────────────────────
const activeDownloads = {};

// ── Archive / install helpers ─────────────────────────────────────────────
async function extractArchive(archivePath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  await execFileAsync('/usr/bin/7z', ['x', archivePath, `-o${extractDir}`, '-y'], { timeout: 300000 });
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

async function mergeDirectoryAsync(srcDir, destDir, baseDestDir, task) {
  if (task.status === 'aborted' || task.status === 'failed') throw new Error('aborted');
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const fileRelPath = path.relative(baseDestDir, destPath);

    if (entry.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      await mergeDirectoryAsync(srcPath, destPath, baseDestDir, task);
    } else if (entry.isFile()) {
      await copyFileWithConflictResolution(srcPath, destPath, fileRelPath, task);
    }
  }
}

// ── Browser singleton ─────────────────────────────────────────────────────
let browser = null;

async function getBrowser() {
  if (browser && browser.connected) return browser;
  browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome-stable',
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
    res.json({ success: true, ...detail });
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Settings Management
app.get('/api/settings', (req, res) => {
  res.json({ success: true, settings: config });
});

app.post('/api/settings', (req, res) => {
  const { downloadPath, installPath } = req.body;
  if (!downloadPath) {
    return res.status(400).json({ success: false, error: 'Hiányzó elérési út' });
  }
  try {
    if (!fs.existsSync(downloadPath)) {
      fs.mkdirSync(downloadPath, { recursive: true });
    }
    config.downloadPath = downloadPath;
    if (installPath !== undefined) config.installPath = installPath;
    saveConfig();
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

// Install wizard — perform the merge
app.post('/api/install', async (req, res) => {
  const { taskId, gamedataPaths, targetPath } = req.body;
  if (!gamedataPaths || !targetPath)
    return res.status(400).json({ success: false, error: 'Hiányzó paraméterek' });

  const task = activeDownloads[taskId];
  if (!task) return res.status(404).json({ success: false, error: 'Task not found' });

  res.json({ success: true, message: 'Telepítés elindítva' });

  (async () => {
    try {
      task.status = 'installing';
      task.conflictResolution = null;
      task.conflict = null;

      // Ensure targetPath folder exists (e.g. /path/to/stalker-anomaly)
      fs.mkdirSync(targetPath, { recursive: true });

      console.log(`[INSTALL] Task ${taskId}: merging ${gamedataPaths.length} gamedata(s) into ${targetPath}`);

      for (const gdPath of gamedataPaths) {
        if (task.status === 'aborted' || task.status === 'failed') break;

        // Get the folder name itself (usually 'gamedata')
        const folderName = path.basename(gdPath);
        // Destination directory will be targetPath/gamedata
        const destGdPath = path.join(targetPath, folderName);

        // Ensure the destGdPath exists (e.g. /path/to/stalker-anomaly/gamedata)
        fs.mkdirSync(destGdPath, { recursive: true });

        console.log(`[INSTALL] Copying ${gdPath} -> ${destGdPath}`);
        await mergeDirectoryAsync(gdPath, destGdPath, targetPath, task);
      }

      if (task.status !== 'aborted' && task.status !== 'failed') {
        task.status = 'installed';
        task.progress = 100;
        console.log(`[INSTALL] Task ${taskId}: DONE`);
      }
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

// Background Downloader Endpoint
app.post('/api/download', async (req, res) => {
  const { url, title } = req.body;
  if (!url) return res.status(400).json({ success: false, error: 'Missing URL' });

  const taskId = 'dl_' + Date.now();
  activeDownloads[taskId] = {
    id: taskId,
    title: title || 'Ismeretlen addon',
    status: 'fetching',
    progress: 0,
    downloadPath: config.downloadPath,
    fileName: '',
    error: null,
    totalBytes: 0,
    downloadedBytes: 0
  };

  res.json({ success: true, taskId });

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
});

app.get('/api/download/status', (req, res) => {
  res.json({ success: true, downloads: activeDownloads });
});

app.post('/api/cache/clear', (req, res) => {
  cache.flushAll();
  res.json({ success: true, message: 'Cache cleared' });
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
