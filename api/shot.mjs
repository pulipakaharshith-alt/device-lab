// Screenshots for the public demo at findvyb.com/devicelab, so AIs in a room can see the screen.
// The page posts the HTML that is on its wall; this renders it at desktop, tablet and phone widths and returns
// JPEGs. Scripts are off and every network request is blocked: it only ever draws the HTML it was given.
// On a Mac the helper takes real screenshots itself and never uses this.
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

const VIEWS = [
  { label: 'desktop', width: 1440, height: 900 },
  { label: 'tablet', width: 834, height: 1194 },
  { label: 'phone', width: 390, height: 844 },
];
const MAX_HTML = 800_000;
const MAX_HEIGHT = 2400;
const ALLOWED_ORIGINS = /^https:\/\/(findvyb\.com|www\.findvyb\.com|device-lab[a-z0-9-]*\.vercel\.app)$/;

// A light limit per visitor (per running instance): the demo shares screens at most every few seconds.
const LIMIT = { per: 10 * 60_000, max: 30 };
const seen = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (seen.get(ip) || []).filter(t => now - t < LIMIT.per);
  list.push(now); seen.set(ip, list);
  if (seen.size > 5000) for (const [k, v] of seen) if (!v.some(t => now - t < LIMIT.per)) seen.delete(k);
  return list.length > LIMIT.max;
}

let browser;
async function getBrowser() {
  if (browser && browser.connected) return browser;
  browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: true,
    defaultViewport: null,
  });
  return browser;
}

async function render(html, view) {
  const b = await getBrowser();
  const page = await b.newPage();
  try {
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', r => (/^(data|about|blob):/.test(r.url()) ? r.continue() : r.abort()));
    await page.setViewport({ width: view.width, height: view.height, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load', timeout: 8000 });
    const full = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
    const height = Math.min(Math.max(full, view.height), MAX_HEIGHT);
    const image = await page.screenshot({ type: 'jpeg', quality: 72, encoding: 'base64', clip: { x: 0, y: 0, width: view.width, height } });
    return { label: view.label, width: view.width, height, type: 'image/jpeg', image };
  } finally {
    await page.close().catch(() => {});
  }
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.test(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('access-control-allow-methods', 'POST');
    res.setHeader('access-control-allow-headers', 'content-type');
    return res.status(204).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST the HTML to draw' });
  // Browsers always send Origin with this POST; scripts without one (or with another site's) are turned away.
  if (!ALLOWED_ORIGINS.test(origin)) return res.status(403).json({ error: 'Only the Device lab demo can use this' });
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (tooMany(ip)) return res.status(429).json({ error: 'Too many screenshots for now. Try again in a few minutes.' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const html = typeof body.html === 'string' ? body.html : '';
  if (!html || html.length > MAX_HTML) return res.status(400).json({ error: 'Send {"html": "..."} under 800 KB' });
  const want = Array.isArray(body.views) ? VIEWS.filter(v => body.views.includes(v.label)) : VIEWS;
  try {
    const screens = [];
    for (const v of want) screens.push(await render(html, v));
    res.setHeader('cache-control', 'no-store');
    return res.status(200).json({ screens });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Could not draw the screens' });
  }
}
