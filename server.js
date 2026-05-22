'use strict';

const express = require('express');
const cheerio = require('cheerio');
const NodeCache = require('node-cache');
const cors = require('cors');
const path = require('path');

// Puppeteer Extra + Stealth Plugin
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());

const app = express();
const cache = new NodeCache({ stdTTL: 300 });
const PORT = process.env.PORT || 3030;
const MODDB_BASE = 'https://www.moddb.com';
const ADDON_BASE = `${MODDB_BASE}/mods/stalker-anomaly/addons`;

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
    // Extra stealth headers
    await page.setExtraHTTPHeaders({
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    });

    // Navigate
    const response = await page.goto(url, {
      waitUntil: 'networkidle2',
      timeout: 45000,
    });

    console.log(`[STATUS] ${response?.status()} — ${url}`);

    // If Cloudflare challenge page, wait for it to resolve
    let attempts = 0;
    while (attempts < 15) {
      const title = await page.title();
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || '');
      console.log(`[WAIT ${attempts}] title="${title}" body="${bodyText.slice(0,80)}"`);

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

    // Extra wait for dynamic content
    await new Promise(r => setTimeout(r, 1500));

    const html = await page.content();
    cache.set(cacheKey, html);
    return html;
  } finally {
    await page.close();
  }
}

// ── Parser ────────────────────────────────────────────────────────────────
function parseAddonList(html) {
  const $ = cheerio.load(html);
  const addons = [];

  // Actual ModDB structure: each addon is a div with class containing "rowcontent"
  // Structure: div.rowcontent > a.image>img + div.content>h4>a + span.date>time + span.subheading + p
  const rows = $('div[class*="rowcontent"]');
  console.log(`[PARSE] rowcontent items: ${rows.length}`);

  rows.each((i, el) => {
    const $el = $(el);

    // Title & URL
    const $titleLink = $el.find('.content h4 a, h4 a').first();
    const title = $titleLink.text().trim();
    const href = $titleLink.attr('href') || '';
    if (!title || !href) return;
    const url = href.startsWith('http') ? href : MODDB_BASE + href;

    // Thumbnail — it's in an <a class="image"> sibling of .content
    const $imgLink = $el.find('a.image, a[class="image"]').first();
    let thumbnail = $imgLink.find('img').attr('src') || '';
    if (!thumbnail) thumbnail = $el.find('img').first().attr('src') || '';
    if (thumbnail && thumbnail.startsWith('/')) thumbnail = MODDB_BASE + thumbnail;

    // Description
    const description = $el.find('.content p').first().text().trim().slice(0, 300);

    // Date — time element with datetime attr
    const $time = $el.find('time').first();
    const date = $time.attr('datetime') || $time.text().trim() || '';

    // Category — .subheading text, strip comment counts like "GUI 3 comments"
    const subheading = $el.find('.subheading').first().text().trim();
    const category = subheading.replace(/\d+\s+comments?/i, '').trim();

    // Rating — not typically shown in list view
    const rating = null;
    // Downloads — not in list either, shown on detail page
    const downloads = 0;

    addons.push({ title, url, thumbnail, description, downloads, rating, date, author: '', category });
  });

  // Pagination — links like /mods/stalker-anomaly/addons/page/2#downloadsbrowse
  const pageNums = new Set();
  $('a[href*="/page/"]').each((i, el) => {
    const m = ($(el).attr('href') || '').match(/\/page\/(\d+)/);
    if (m) pageNums.add(parseInt(m[1]));
  });
  const currentPage = 1; // ModDB doesn't easily expose current page in the listing
  const totalPages = pageNums.size ? Math.max(...pageNums) : 1;

  console.log(`[PARSE] Found ${addons.length} addons, totalPages: ${totalPages}`);
  return { addons, currentPage, totalPages };
}

function parseAddonDetail(html) {
  const $ = cheerio.load(html);
  const title = $('h1').first().text().trim();

  const images = [];
  $('img').each((i, el) => {
    const src = $(el).attr('src') || '';
    if (src && (src.includes('/images/') || src.includes('/mods/')) && src.includes('http')) {
      images.push(src);
    }
  });

  const description = $('#profiledescription, .profile .summary, #page p').first().text().trim();
  const stats = {};
  $('table tr').each((i, el) => {
    const tds = $(el).find('td');
    if (tds.length >= 2) {
      const k = $(tds[0]).text().trim().toLowerCase().replace(/\s+/g, '_');
      const v = $(tds[1]).text().trim();
      if (k && v) stats[k] = v;
    }
  });

  return { title, description, images: [...new Set(images)].slice(0, 6), stats };
}

// ── Express middleware ────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Constants ─────────────────────────────────────────────────────────────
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

// ── Routes ────────────────────────────────────────────────────────────────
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
