// Live website preview: runs the site's dev server, serves it to the wall through a small proxy that adds
// click-to-change and error reporting, and takes screenshots at desktop, tablet and phone widths for the AI.
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, watch } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, relative, sep } from 'node:path';

export const VIEWS = { desktop: { w: 1440, h: 900 }, tablet: { w: 834, h: 1194 }, phone: { w: 390, h: 844 } };

const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\[::\]):(\d+)[^\s'"]*/;
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const IGNORE = /(^|[\\/])(node_modules|\.git|\.lab|\.next|\.nuxt|\.svelte-kit|\.astro|\.turbo|\.cache|\.vercel|dist|build|out|coverage|\.expo|ios[\\/]Pods|android[\\/]\.gradle)([\\/]|$)/;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.webm': 'video/webm' };

export function createWeb({ project, here, port, emit, config, onFile = () => {} }) {
  const s = { state: 'off', target: null, proc: null, logs: [], errors: [], error: '', staticServer: null, reloaders: new Set() };
  const proxyUrl = `http://127.0.0.1:${port}`;
  const log = (line, kind = 'out') => {
    line = String(line).replace(ANSI, '').trimEnd();
    if (!line) return;
    s.logs.push(`${kind === 'browser' ? '[browser] ' : ''}${line}`);
    if (s.logs.length > 500) s.logs.splice(0, s.logs.length - 500);
  };

  // Errors in the page (console.error, uncaught exceptions) are kept for the AI and shown on the wall, at most one a few seconds.
  let lastIssue = 0, lastEdit = 0; // errors from before the last saved edit are probably fixed: not counted
  function browserError(text) {
    text = String(text).slice(0, 600);
    // The same error from the three widths (or a render loop) counts once.
    const same = s.errors.find(e => e.text === text);
    if (same) { same.times++; same.time = Date.now(); return; }
    s.errors.push({ time: Date.now(), text, times: 1 });
    if (s.errors.length > 50) s.errors.shift();
    if (Date.now() - lastIssue > 4000) { lastIssue = Date.now(); emit('issue', `Website error: ${text.slice(0, 180)}`, 'Website'); }
  }

  const portOpen = (p, host = '127.0.0.1') => new Promise(ok => { const c = net.connect(p, host); c.once('connect', () => { c.destroy(); ok(true); }); c.once('error', () => ok(false)); });
  // On a Mac, "localhost" dev servers often listen on IPv6 only (::1): find which address answers.
  async function reach(url) {
    const port = Number(new URL(url).port);
    for (const h of ['127.0.0.1', '::1']) if (await portOpen(port, h)) return `http://${h.includes(':') ? `[${h}]` : h}:${port}`;
    return null;
  }
  const bare = h => h.replace(/^\[|\]$/g, '');
  // Dev servers trust "localhost" (Next.js blocks hot reload from 127.0.0.1 unless configured), so the preview
  // presents itself as localhost on the dev server's port, whatever address it connects to.
  const asLocal = t => ({ host: `localhost:${t.port}`, origin: `http://localhost:${t.port}` });

  /** A plain HTML site with no dev server: serve the folder ourselves and reload the page when a file changes. */
  function startStatic() {
    return new Promise(ok => {
      const srv = http.createServer(async (req, res) => {
        try {
          let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
          let file = normalize(join(project, path));
          if (!file.startsWith(project + sep) && file !== project) { res.writeHead(403); return res.end(); }
          if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
          if (!existsSync(file) && !extname(file)) file += '.html';
          if (!existsSync(file) || relative(project, file).split(sep).some(p => p.startsWith('.'))) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
          res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
          res.end(await readFile(file));
        } catch (e) { res.writeHead(500); res.end(e.message); }
      });
      srv.listen(0, '127.0.0.1', () => { s.staticServer = srv; ok(srv.address().port); });
    });
  }

  async function start() {
    const c = config();
    const w = c.web || {};
    if (s.state === 'running' && s.target && await reach(s.target)) return status();
    if (c.kind !== 'web' && !w.command && !w.static) throw new Error('This project is not a website yet: no package.json with a dev script (Next.js, Vite, Astro and others) and no index.html. Create the site first, then call start_website again.');
    s.error = '';
    if (w.static || !w.command) {
      if (!s.staticServer) s.target = `http://127.0.0.1:${await startStatic()}`;
      s.state = 'running';
      emit('ok', 'Website is live on the wall', 'Device lab');
      return status();
    }
    if (w.url) { const r = await reach(w.url); if (r) { s.target = r; s.state = 'running'; return status(); } }
    if (!s.proc || s.proc.exitCode !== null) {
      s.state = 'starting'; s.target = null;
      emit('agent', `Starting the website: ${w.command}`, 'Device lab');
      log(`$ ${w.command}`);
      const env = (({ CI, ...e }) => ({ ...e, BROWSER: 'none', FORCE_COLOR: '0', NO_COLOR: '1' }))(process.env);
      s.proc = spawn('/bin/sh', ['-c', w.command], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      const onData = buf => {
        for (const line of buf.toString().split(/\r?\n/)) {
          log(line);
          const clean = line.replace(ANSI, '');
          const m = !s.target && clean.match(URL_RE);
          if (m) s.target = `http://127.0.0.1:${m[1]}`;
          if (/\b(error|failed to compile|unhandled|cannot find module)\b/i.test(clean) && !/0 errors?/i.test(clean)) {
            if (Date.now() - lastIssue > 4000) { lastIssue = Date.now(); emit('issue', `Website build: ${clean.trim().slice(0, 180)}`, 'Website'); }
          }
        }
      };
      s.proc.stdout.on('data', onData); s.proc.stderr.on('data', onData);
      s.proc.on('exit', code => {
        if (s.state !== 'off') { s.state = 'crashed'; s.error = `The dev server stopped${code ? ` (exit ${code})` : ''}. See website_logs.`; emit('issue', s.error, 'Website'); }
      });
      process.on('exit', () => stopProc());
    }
    const fallback = w.url || (w.port ? `http://127.0.0.1:${w.port}` : null);
    for (let i = 0; i < 180; i++) {
      if (s.proc.exitCode !== null) throw new Error(`The dev server stopped. Last lines:\n${s.logs.slice(-30).join('\n')}`);
      const t = s.target || fallback;
      const r = t && await reach(t);
      if (r) { s.target = r; s.state = 'running'; emit('ok', 'Website is live on the wall', 'Device lab'); return status(); }
      await new Promise(r => setTimeout(r, 1000));
    }
    s.state = 'crashed'; s.error = 'The dev server did not show a local URL within 3 minutes.';
    throw new Error(`${s.error} Last lines:\n${s.logs.slice(-30).join('\n')}`);
  }

  function stopProc() {
    if (!s.proc || s.proc.exitCode !== null) return;
    try { process.kill(-s.proc.pid, 'SIGTERM'); } catch { try { s.proc.kill(); } catch { /* gone */ } }
  }
  function stop() {
    s.state = 'off'; stopProc(); s.proc = null;
    if (s.staticServer) { s.staticServer.close(); s.staticServer = null; }
    s.target = null;
  }

  function status() {
    const c = config();
    return { state: s.state, url: s.state === 'running' ? proxyUrl : null, target: s.target, isSite: c.kind === 'web' || !!c.web?.command || !!c.web?.static, framework: c.web?.framework || null, error: s.error, errors: s.errors.filter(e => e.time > lastEdit).length };
  }

  // ---------- proxy: the dev server plus a script that enables click-to-change and error reporting ----------
  const inject = () => readFileSync(join(here, 'ui/inject.js'), 'utf8');
  const TAG = '<script src="/__devicelab/inject.js"></script>';
  function addTag(html) {
    if (html.includes(TAG)) return html;
    const m = html.match(/<head[^>]*>/i);
    return m ? html.replace(m[0], m[0] + TAG) : TAG + html;
  }
  function waitingPage(res) {
    res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    const msg = s.state === 'crashed' ? 'The website stopped. Your AI can read why with website_logs.' : s.state === 'starting' ? 'Starting the website…' : 'No website running yet. Ask your AI to call start_website.';
    res.end(`<!doctype html><meta charset=utf-8><meta http-equiv=refresh content=2><title>Website</title><body style="margin:0;display:grid;place-items:center;height:100vh;font:17px -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:#3c3c43;background:#f2f2f7"><p>${msg}</p>`);
  }

  const proxy = http.createServer(async (req, res) => {
    if (!LOCAL_HOST.test(req.headers.host || '')) { res.writeHead(403); return res.end('Host not allowed'); }
    const path = req.url || '/';
    if (path === '/__devicelab/inject.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(inject()); }
    if (path === '/__devicelab/log' && req.method === 'POST') {
      let body = ''; req.on('data', c => { if (body.length < 20_000) body += c; });
      req.on('end', () => { try { const b = JSON.parse(body); browserError(b.text); } catch { /* bad */ } res.writeHead(204); res.end(); });
      return;
    }
    if (path === '/__devicelab/reload') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': hi\n\n'); s.reloaders.add(res); req.on('close', () => s.reloaders.delete(res));
      return;
    }
    if (s.state !== 'running' || !s.target) return waitingPage(res);
    const t = new URL(s.target), as = asLocal(t);
    const headers = { ...req.headers, host: as.host, 'accept-encoding': 'identity' };
    if (headers.origin) headers.origin = as.origin;
    if (headers.referer) headers.referer = headers.referer.replace(proxyUrl, as.origin);
    const up = http.request({ hostname: bare(t.hostname), port: t.port, method: req.method, path, headers }, r => {
      const h = { ...r.headers };
      delete h['content-security-policy']; delete h['x-frame-options'];
      if (h.location) h.location = h.location.replace(t.origin, proxyUrl).replace(asLocal(t).origin, proxyUrl);
      if (/text\/html/i.test(h['content-type'] || '') && req.method !== 'HEAD') {
        const chunks = [];
        r.on('data', c => chunks.push(c));
        r.on('end', () => {
          const out = Buffer.from(addTag(Buffer.concat(chunks).toString('utf8')));
          delete h['content-length']; delete h['transfer-encoding'];
          res.writeHead(r.statusCode, { ...h, 'content-length': out.length }); res.end(out);
        });
      } else { res.writeHead(r.statusCode, h); r.pipe(res); }
    });
    up.on('error', () => { if (!res.headersSent) waitingPage(res); else res.end(); });
    req.pipe(up);
  });
  // Hot reload uses WebSockets (Vite, Next.js): pass them straight through.
  proxy.on('upgrade', (req, sock, head) => {
    if (!s.target || !LOCAL_HOST.test(req.headers.host || '')) return sock.destroy();
    const t = new URL(s.target);
    const up = net.connect(Number(t.port), bare(t.hostname), () => {
      const as = asLocal(t);
      const hdr = { ...req.headers, host: as.host };
      if (hdr.origin) hdr.origin = as.origin;
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(hdr).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(sock); sock.pipe(up);
    });
    up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  });
  proxy.listen(port, '127.0.0.1');
  proxy.on('error', e => emit('issue', `Website preview port ${port} is busy (${e.code}). Close what uses it and restart Device lab.`, 'Device lab'));

  // ---------- every file the AI saves shows on the wall; plain HTML sites reload ----------
  const recent = new Map();
  let burst = 0, burstAt = 0, hidden = 0;
  try {
    watch(project, { recursive: true }, (_e, name) => {
      if (!name || IGNORE.test(name) || /(^|[\\/])\.|~$|\.swp$/.test(name)) return;
      const now = Date.now();
      if (now - (recent.get(name) || 0) < 3000) return;
      recent.set(name, now);
      onFile(name); lastEdit = now;
      if (s.staticServer) for (const r of s.reloaders) r.write('data: reload\n\n');
      if (now - burstAt > 5000) { if (hidden) emit('agent', `…and ${hidden} more file${hidden > 1 ? 's' : ''}`, 'Files'); burst = 0; hidden = 0; burstAt = now; }
      if (++burst > 8) { hidden++; return; }
      emit('agent', `Edited ${name.split(sep).join('/')}`, 'Files');
    });
  } catch { /* recursive watch not supported here */ }

  // ---------- screenshots ----------
  function findChrome() {
    const list = [
      process.env.DEVICE_LAB_CHROME,
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/pw-browsers/chromium/chrome-linux/chrome',
    ];
    try { for (const d of readdirSync('/opt/pw-browsers')) list.push(`/opt/pw-browsers/${d}/chrome-linux/chrome`, `/opt/pw-browsers/${d}/chrome-linux64/chrome`); } catch { /* none */ }
    return list.find(p => p && existsSync(p));
  }
  const runFor = (cmd, args, env, ms) => new Promise((ok, bad) => {
    const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; p.stderr.on('data', d => { err += d; });
    const t = setTimeout(() => { p.kill('SIGKILL'); bad(new Error('Screenshot timed out')); }, ms);
    p.on('exit', code => { clearTimeout(t); code === 0 ? ok() : bad(new Error(err.slice(-400) || `exit ${code}`)); });
    p.on('error', e => { clearTimeout(t); bad(e); });
  });

  /** A PNG of the site at the given width (full window height). */
  async function screenshot(view = 'desktop', path = '/') {
    if (s.state !== 'running' || !s.target) throw new Error('No website running. Call start_website first.');
    const v = VIEWS[view] || VIEWS.desktop;
    const url = s.target + (path.startsWith('/') ? path : `/${path}`);
    const dir = await mkdtemp(join(tmpdir(), 'labshot-'));
    const out = join(dir, 'shot.png');
    try {
      const chrome = findChrome();
      if (chrome) {
        await runFor(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--no-first-run', `--user-data-dir=${join(dir, 'profile')}`, `--window-size=${v.w},${v.h}`, '--virtual-time-budget=5000', `--screenshot=${out}`, url], process.env, 45_000);
      } else if (process.versions.electron) {
        const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
        await runFor(process.execPath, [join(here, 'webshot.cjs'), url, String(v.w), String(v.h), out], env, 45_000);
      } else throw new Error('No browser for screenshots: install Google Chrome, or run Device lab from the Mac app.');
      return await readFile(out);
    } finally { rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }

  function logsText() {
    const line = e => `- ${e.text}${e.times > 1 ? ` (${e.times} times)` : ''}`;
    const now = s.errors.filter(e => e.time > lastEdit).slice(-15), old = s.errors.filter(e => e.time <= lastEdit).slice(-5);
    const errs = (now.map(line).join('\n') || 'none since the last edit') + (old.length ? `\n\nFrom before the last edit (may be fixed; reload to check):\n${old.map(line).join('\n')}` : '');
    return `Website: ${s.state}${s.target ? ` at ${s.target} (the wall shows it through ${proxyUrl})` : ''}${s.error ? `\n${s.error}` : ''}\n\nErrors in the page:\n${errs}\n\nDev server output (last lines):\n${s.logs.slice(-80).join('\n') || 'none'}`;
  }

  return { start, stop, status, screenshot, logsText, proxyUrl, views: VIEWS };
}
