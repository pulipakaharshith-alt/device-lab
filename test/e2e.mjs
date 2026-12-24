#!/usr/bin/env node
// End-to-end check of Device lab: starts the helper with mock phones on throwaway projects and clicks
// through the device wall, the website preview, Steps, Push, the phone tabs, the MCP tools and the
// setup window (with a stand-in for the Mac app's bridge). No real phones, Xcode or GitHub needed.
//
//   node test/e2e.mjs            (needs Playwright: npm i -D playwright, or a global install)
//   node test/e2e.mjs --keep     (leaves the temp projects for a look)
//
// Prints one line per check and exits 1 if any failed.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const LAB = join(HERE, '../helper/lab.mjs');
const SETUP = join(HERE, '../app/setup.html');
const KEEP = process.argv.includes('--keep');
const { chromium } = createRequire(import.meta.url)('playwright');

const results = [];
async function check(name, fn) {
  const t = Date.now();
  try { await fn(); results.push([true, name]); console.log(`PASS  ${name} (${Date.now() - t} ms)`); }
  catch (e) { results.push([false, name, e.message]); console.log(`FAIL  ${name}\n      ${String(e.message).split('\n')[0].slice(0, 300)}`); }
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, msg, ms = 15_000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await sleep(250); }
  throw new Error(`${msg} (timed out; last: ${JSON.stringify(last)?.slice(0, 200)})`);
}
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/* ---------- throwaway projects ---------- */
const root = mkdtempSync(join(tmpdir(), 'devicelab-e2e-'));
const site = join(root, 'site'), empty = join(root, 'empty'), remote = join(root, 'remote.git');
mkdirSync(site); mkdirSync(empty);
writeFileSync(join(site, 'index.html'), '<!doctype html><title>Shop</title><h1 id="hero">Hello shoppers</h1><a class="cta" href="#">Buy now</a>\n');
writeFileSync(join(site, '.env'), 'SECRET_KEY=do-not-push\n');
git(site, 'init', '-q'); git(site, 'config', 'user.email', 'e2e@example.com'); git(site, 'config', 'user.name', 'e2e');
git(root, 'init', '-q', '--bare', remote);
git(site, 'remote', 'add', 'origin', remote);

const procs = [];

/* ---------- a stand-in for the remote-mode relay (server/remote) ---------- */
const relay = { hello: null, queue: [], results: [], links: 0 };
const RELAY = 4955;
const relayServer = (await import('node:http')).createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  const authed = req.headers['x-link-id'] === '00000000-0000-0000-0000-000000000001' && req.headers.authorization === 'Bearer mac-key';
  if (req.url === '/link' && req.method === 'POST') { relay.links++; return send({ link_id: '00000000-0000-0000-0000-000000000001', mac_key: 'mac-key', connector_url: `http://127.0.0.1:${RELAY}/c/secret/mcp` }); }
  if (!authed) return send({ error: 'bad key' }, 401);
  if (req.url === '/mac/hello') { relay.hello = JSON.parse(body); return send({ ok: true }); }
  if (req.url.startsWith('/mac/next')) { const end = Date.now() + 2000; while (!relay.queue.length && Date.now() < end) await sleep(50); return send({ calls: relay.queue.splice(0) }); }
  if (req.url === '/mac/result') { relay.results.push(JSON.parse(body)); return send({ ok: true }); }
  if (req.url === '/link/rotate') return send({ connector_url: `http://127.0.0.1:${RELAY}/c/secret2/mcp` });
  send({ error: 'not found' }, 404);
}).listen(RELAY, '127.0.0.1');
/* ---------- a stand-in for GitHub's API (pull requests and the screens branch) ---------- */
const gh = { calls: [], refs: {}, n: 0, prs: [] };
const GH = 4956;
const ghServer = (await import('node:http')).createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const b = body ? JSON.parse(body) : {};
  gh.calls.push({ method: req.method, url: req.url, body: b, auth: req.headers.authorization });
  const send = (o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  const u = req.url.replace(/^\/repos\/me\/prsite/, '');
  if (req.method === 'GET' && u === '') return send({ default_branch: 'main' });
  if (req.method === 'GET' && u.startsWith('/git/ref/heads/')) { const r = gh.refs[u.slice(15)]; return r ? send({ object: { sha: r } }) : send({ message: 'Not Found' }, 404); }
  if (req.method === 'GET' && u.startsWith('/git/commits/')) return send({ tree: { sha: 'tree-' + u.slice(13) } });
  if (req.method === 'POST' && u === '/git/blobs') return send({ sha: 'blob' + ++gh.n });
  if (req.method === 'POST' && u === '/git/trees') return send({ sha: 'tree' + ++gh.n });
  if (req.method === 'POST' && u === '/git/commits') return send({ sha: 'commit' + ++gh.n });
  if (req.method === 'POST' && u === '/git/refs') { gh.refs[b.ref.replace('refs/heads/', '')] = b.sha; return send({}); }
  if (req.method === 'PATCH' && u.startsWith('/git/refs/heads/')) { gh.refs[u.slice(16)] = b.sha; return send({}); }
  if (req.method === 'POST' && u === '/pulls') {
    if (gh.prs.some(p => p.head === b.head)) return send({ message: 'A pull request already exists' }, 422);
    const pr = { number: gh.prs.length + 1, head: b.head, html_url: `https://github.com/me/prsite/pull/${gh.prs.length + 1}` }; gh.prs.push(pr); return send(pr, 201);
  }
  if (req.method === 'GET' && u.startsWith('/pulls?')) return send(gh.prs.filter(p => u.includes(encodeURIComponent('me:' + p.head))));
  if (req.method === 'POST' && /^\/issues\/\d+\/comments$/.test(u)) return send({}, 201);
  send({ message: 'Not Found' }, 404);
}).listen(GH, '127.0.0.1');

function startLab(project, port, env = {}) {
  const p = spawn(process.execPath, [LAB, 'start', '--mock', '--project', project, '--port', String(port), '--phones', '1'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DEVICE_LAB_GH_TOKEN: '', DEVICE_LAB_REMOTE_API: `http://127.0.0.1:${RELAY}`, DEVICE_LAB_REMOTE_STORE: join(root, `remote-${port}.json`), ...env } });
  let log = ''; p.stdout.on('data', d => log += d); p.stderr.on('data', d => log += d);
  procs.push(p); p.log = () => log;
  return p;
}
const api = (port, path, body) => fetch(`http://127.0.0.1:${port}${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then(async r => { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } });

let mcpSid = null, mcpId = 0;
async function mcp(port, method, params = {}) {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(mcpSid ? { 'mcp-session-id': mcpSid } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method, params }) });
  if (r.headers.get('mcp-session-id')) mcpSid = r.headers.get('mcp-session-id');
  const t = await r.text();
  const j = JSON.parse(t.startsWith('event:') || t.startsWith('data:') ? t.split('\n').find(l => l.startsWith('data:')).slice(5) : t);
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
const tool = async (port, name, args = {}) => { const r = await mcp(port, 'tools/call', { name, arguments: args }); if (r.isError) throw new Error(`${name}: ${r.content?.[0]?.text}`); return r; };

const P = 4931, E = 4941;
startLab(site, P);
startLab(empty, E);
await until(() => api(P, '/api/status').then(s => s.lab), 'site lab did not start');
await until(() => api(E, '/api/status').then(s => s.lab), 'empty lab did not start');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(e.message));
const frames = () => page.locator('#wall iframe[data-view]');

/* ---------- the website preview ---------- */
await check('Wall opens live, on the Website tab, with no page errors', async () => {
  await page.goto(`http://127.0.0.1:${P}/`);
  await until(() => page.locator('#proj').textContent().then(t => /site/.test(t)), 'project name not shown');
  ok(await page.locator('#tabs [data-p="web"]').getAttribute('aria-selected') === 'true', 'Website tab is not selected first');
  ok(!pageErrors.length, pageErrors.join(' | '));
  ok(await page.locator('#about').isHidden() && await page.locator('footer.vyb').isHidden(), 'website text and VYB note should only show on the public page');
});
await check('"Start website" shows the site at three widths', async () => {
  await page.locator('#webStart').click();
  await until(async () => (await frames().count()) === 3, 'expected 3 frames');
  const f = page.frameLocator('#wall iframe[data-view="desktop"]');
  await until(() => f.locator('#hero').textContent().then(t => t === 'Hello shoppers'), 'site content not in the frame');
});
for (const [v, n] of [['desktop', 1], ['tablet', 1], ['phone', 1], ['all', 3]]) {
  await check(`View button "${v}" shows ${n} frame${n > 1 ? 's' : ''}`, async () => {
    await page.locator(`[data-wview="${v}"]`).click();
    await until(async () => (await frames().count()) === n, `expected ${n} frames`);
  });
}
await check('Reload keeps the site', async () => {
  await page.locator('#webReload').click(); await sleep(600);
  await until(() => page.frameLocator('#wall iframe[data-view="desktop"]').locator('#hero').count().then(c => c === 1), 'site gone after reload');
});
await check('Saving a file reloads the preview (live reload)', async () => {
  writeFileSync(join(site, 'index.html'), readFileSync(join(site, 'index.html'), 'utf8').replace('Hello shoppers', 'Hello again'));
  await until(() => page.frameLocator('#wall iframe[data-view="desktop"]').locator('#hero').textContent().then(t => t === 'Hello again'), 'preview did not reload');
});
await check('Open in browser links to the running site', async () => {
  const href = await page.locator('a:has-text("Open in browser")').getAttribute('href');
  const r = await fetch(href); ok(r.ok && /Hello again/.test(await r.text()), `bad response from ${href}`);
});
await check('Edit mode: click an element, describe the change, it reaches the AI', async () => {
  await page.locator('#modeEdit').click();
  const f = page.frameLocator('#wall iframe[data-view="desktop"]');
  await sleep(400);
  await f.locator('.cta').click();
  await until(() => page.locator('#pop').isVisible(), 'change popup did not open');
  const title = await page.locator('#popTitle').textContent();
  ok(/a|link|cta|Buy/i.test(title), `popup title: ${title}`);
  await page.locator('#popText').fill('make the button green');
  await page.locator('#popSend').click();
  const inbox = await until(() => api(P, '/api/inbox').then(r => JSON.stringify(r).includes('make the button green') && r), 'message not in the inbox');
  ok(/cta|Buy now/.test(JSON.stringify(inbox)), 'message does not say which element');
  await page.locator('#modeUse').click();
});
await check('Edit mode: Cancel closes the popup without sending', async () => {
  await page.locator('#modeEdit').click(); await sleep(300);
  await page.frameLocator('#wall iframe[data-view="desktop"]').locator('#hero').click();
  await until(() => page.locator('#pop').isVisible(), 'popup did not open');
  await page.locator('#popCancel').click();
  ok(!(await page.locator('#pop').isVisible()), 'popup still open');
  await page.locator('#modeUse').click();
});
await check('Message box sends a message to the AI', async () => {
  await page.locator('#steer').fill('add a footer');
  await page.locator('#steerForm button[type=submit], #steerForm button').first().click();
  await until(() => api(P, '/api/inbox').then(r => JSON.stringify(r).includes('add a footer')), 'steer message not in the inbox');
});
await check('Pause AI and resume', async () => {
  await page.locator('#pauseBtn').click();
  await until(() => api(P, '/api/status').then(s => s.paused === true), 'not paused');
  await page.locator('#pauseBtn').click();
  await until(() => api(P, '/api/status').then(s => s.paused === false), 'not resumed');
});
await check('"Show on iPhone" and "Show on Android" open the site on the mock phones', async () => {
  for (const p of ['ios', 'android']) {
    const r = await api(P, '/api/website/phones', { platform: p });
    ok(r.ok, `${p}: ${r.error}`);
  }
  await page.locator('[data-wphone="ios"]').click();
  await until(() => api(P, '/api/status').then(s => s.devices.some(d => d.booted)), 'no phone booted');
});

/* ---------- Steps ---------- */
await check('Steps: each save is a step, "See what changed" shows the lines', async () => {
  writeFileSync(join(site, 'about.html'), '<h1>About us</h1>\n');
  await until(() => api(P, '/api/steps').then(r => r.steps.some(s => s.files.some(f => f.path === 'about.html'))), 'no step for about.html', 20_000);
  await page.locator('#showSteps').click();
  await until(() => page.locator('#stepList .seediff').count().then(c => c > 0), 'no "See what changed" button');
  await page.locator('#stepList .seediff').first().click();
  await until(() => page.locator('#stepList .diff').first().textContent().then(t => /About us/.test(t)), 'diff does not show the new line');
});
await check('Steps: "Go back here" needs two taps and puts the files back', async () => {
  const before = existsSync(join(site, 'about.html'));
  const btn = page.locator('#stepList [data-restore]').first();
  await btn.click();
  ok(/again/i.test(await btn.textContent()), 'first tap did not ask to confirm');
  ok(existsSync(join(site, 'about.html')) === before, 'first tap already changed files');
  await btn.click();
  await until(() => !existsSync(join(site, 'about.html')), 'about.html is still there after going back');
  await page.locator('#showFeed').click();
});

/* ---------- Push ---------- */
await check('Push dialog lists changes, keeps .env out, pushes only ticked files', async () => {
  writeFileSync(join(site, 'notes.txt'), 'draft\n');
  await page.locator('#pushBtn').click();
  await until(() => page.locator('#files input[type=checkbox]').count().then(c => c >= 2), 'file list empty');
  const env = page.locator('#files input[value=".env"]');
  ok(await env.count() === 1 && await env.isDisabled(), '.env is not marked as secret');
  await page.locator('#files input[value="notes.txt"]').uncheck();
  await page.locator('#pushGo').click();
  await until(() => page.locator('#pushOut').textContent().then(t => /Pushed|pushed/.test(t)), 'push did not report success', 30_000);
  const files = git(remote, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
  ok(files.includes('index.html'), 'index.html not in the remote');
  ok(!files.includes('.env'), '.env was pushed');
  ok(!files.includes('notes.txt'), 'unticked notes.txt was pushed');
  await page.locator('#pushClose').click();
});

/* ---------- Phones ---------- */
for (const tab of ['ios', 'android', 'both']) {
  await check(`${tab === 'both' ? 'Both' : tab === 'ios' ? 'iPhone' : 'Android'} tab shows mock phones and taps reach them`, async () => {
    await page.locator(`#tabs [data-p="${tab}"]`).click();
    const boot = page.locator('[data-boot]');
    if (await boot.count()) { await boot.first().click(); if (await boot.count()) await boot.first().click().catch(() => {}); }
    await until(() => page.locator('#wall .glass[data-dev]').count().then(c => c >= (tab === 'both' ? 2 : 1)), 'no phone on the wall', 30_000);
    const glass = page.locator('#wall .glass[data-dev]').first();
    const id = await glass.getAttribute('data-dev');
    const box = await glass.boundingBox();
    ok(box && box.width > 50, 'phone screen has no size');
    const r = await api(P, '/api/tap', { id, nx: 0.5, ny: 0.5 });
    ok(r && r.ok !== false, `tap failed: ${JSON.stringify(r)}`);
  });
}
await check('AI switcher opens and closes', async () => {
  await page.locator('#agentBtn').click();
  await until(() => page.locator('#agentDlg').isVisible(), 'dialog did not open');
  ok(!/\/path\/to\//.test(await page.locator('#agents').textContent()), 'connect commands still say /path/to');
  await page.locator('#agentClose').click();
});
await check('Group chat tab: opens beside Activity and Steps, offers to start a room, and back again', async () => {
  await page.locator('#showChat').click();
  await until(() => page.locator('#roomStart').isVisible(), 'no Start the group chat button');
  ok(await page.locator('#steerForm').isHidden(), 'the AI message box should hide in the group chat');
  ok(/Group chat/.test(await page.locator('.side h2').textContent()), 'side heading did not change');
  ok(await page.evaluate(() => typeof window.DLRoom === 'object'), 'room.js did not load');
  await page.locator('#showFeed').click();
  await until(() => page.locator('#steerForm').isVisible(), 'message box did not come back');
  ok(await page.locator('#roomPane').isHidden(), 'group chat still showing');
});
await check('No page errors on the wall during all of the above', async () => { ok(!pageErrors.length, pageErrors.join(' | ')); });

/* ---------- MCP tools (what the AI uses) ---------- */
await check('MCP: connect and list every tool', async () => {
  mcpSid = null;
  await mcp(P, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  const { tools } = await mcp(P, 'tools/list');
  const want = ['get_context', 'save_note', 'remember', 'update_brief', 'start_website', 'website_screenshot', 'website_logs', 'open_website_on_phones', 'lab_status', 'boot_devices', 'screenshot', 'tap', 'type_text', 'logs', 'wait_for_user', 'git_push', 'list_templates', 'use_template', 'room_messages', 'room_send', 'get_watch_link', 'open_pull_request'];
  const missing = want.filter(n => !tools.some(t => t.name === n));
  ok(!missing.length, `missing tools: ${missing.join(', ')}`);
});
await check('MCP: get_context, lab_status, save_note, remember, update_brief', async () => {
  const c = await tool(P, 'get_context'); ok(c.content[0].text.length > 20, 'empty context');
  const s = await tool(P, 'lab_status'); ok(/web|site/i.test(s.content[0].text), 'status does not mention the website');
  await tool(P, 'save_note', { note: 'e2e: added a footer' });
  await tool(P, 'remember', { kind: 'decision', text: 'e2e: the brand colour is green' });
  await tool(P, 'update_brief', { brief: '# Shop\n\nAn e2e test shop.' });
  ok(/brand colour is green/.test((await tool(P, 'get_context')).content.map(x => x.text).join('\n')), 'remembered fact not in context');
});
await check('MCP: room_messages explains how to start a group chat when there is none', async () => {
  const r = await mcp(P, 'tools/call', { name: 'room_messages', arguments: {} });
  ok(r.isError && /Group chat tab/.test(r.content[0].text), JSON.stringify(r).slice(0, 200));
});
await check('MCP: website_screenshot (desktop) returns a picture', async () => {
  const r = await tool(P, 'website_screenshot', { view: 'desktop' });
  ok(r.content.some(x => x.type === 'image' && x.data.length > 1000), 'no image');
});
await check('MCP: website_logs and phone screenshot', async () => {
  ok(/Website/.test((await tool(P, 'website_logs')).content[0].text), 'no logs');
  const d = (await api(P, '/api/status')).devices.find(x => x.booted);
  const r = await tool(P, 'screenshot', d ? { device_id: d.id } : { platform: 'ios' });
  // Mock phones answer with a description instead of a picture; real ones send an image.
  ok(r.content.some(x => x.type === 'image' || /mock screen|iPhone|Android/.test(x.text || '')), 'no phone screenshot');
});
await check('MCP: wait_for_user hands over a wall message', async () => {
  await api(P, '/api/steer', { text: 'e2e: make the title bigger' });
  const r = await tool(P, 'wait_for_user', { timeout_seconds: 5 });
  ok(/make the title bigger/.test(r.content.map(x => x.text).join('\n')), 'message not handed over');
});
await check('MCP: git_push leaves .env out', async () => {
  writeFileSync(join(site, 'index.html'), readFileSync(join(site, 'index.html'), 'utf8') + '<footer>e2e</footer>\n');
  const r = await tool(P, 'git_push', { message: 'e2e footer' });
  ok(/Pushed|pushed/.test(r.content[0].text), r.content[0].text.slice(0, 200));
  ok(!git(remote, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').includes('.env'), '.env was pushed');
});
await check('Remote mode: Claude on the phone reaches the lab through the relay', async () => {
  const post = (path, b) => fetch(`http://127.0.0.1:${P}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  const on = await post('/api/remote', { on: true });
  ok(on.on && /\/c\/secret\/mcp$/.test(on.url || ''), `no connector link: ${JSON.stringify(on)}`);
  await until(() => relay.hello?.tools?.some(t => t.name === 'website_screenshot'), 'the Mac did not send its tools to the relay');
  const call = (id, name, args, sid = '') => relay.queue.push({ id, session_id: sid, method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) });
  relay.queue.push({ id: 1, method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai' } } }) });
  const init = await until(() => relay.results.find(r => r.id === 1), 'initialize did not come back');
  const sid = init.headers['mcp-session-id']; ok(sid, 'no session id');
  call(2, 'website_screenshot', { view: 'phone' }, sid);
  const shot = await until(() => relay.results.find(r => r.id === 2), 'screenshot did not come back');
  ok(JSON.parse(shot.body).result.content.some(c => c.type === 'image'), 'no picture in the remote screenshot');
  // wait_for_user is kept short enough for the relay (asked for 300 s, answers well before).
  const t = Date.now(); call(3, 'wait_for_user', { seconds: 300 }, sid);
  await post('/api/steer', { text: 'make it blue' });
  await until(() => relay.results.find(r => r.id === 3), 'wait_for_user did not come back');
  ok(Date.now() - t < 20_000, 'wait_for_user took too long');
  const ev = await (await fetch(`http://127.0.0.1:${P}/api/status`)).json();
  ok(ev.remote?.on && ev.remote.connected, 'status does not show Remote mode connected');
  const nw = await post('/api/remote/new', {}); ok(/secret2/.test(nw.url), 'new link not used');
  const off = await post('/api/remote', { on: false }); ok(!off.on && !off.url, 'Remote mode did not turn off');
});
await check('Pull request: own branch, pushed, with desktop, tablet and phone screens in the description', async () => {
  const pro = join(root, 'prsite'), bare = join(root, 'prsite.git');
  mkdirSync(pro);
  writeFileSync(join(pro, 'index.html'), '<!doctype html><title>PR</title><h1>Before</h1>\n');
  git(pro, 'init', '-q', '-b', 'main'); git(pro, 'config', 'user.email', 'e2e@example.com'); git(pro, 'config', 'user.name', 'e2e');
  git(pro, 'add', '-A'); git(pro, 'commit', '-qm', 'first');
  git(root, 'init', '-q', '--bare', bare); git(pro, 'remote', 'add', 'origin', bare); git(pro, 'push', '-q', '-u', 'origin', 'main');
  const R = 4951;
  startLab(pro, R, { DEVICE_LAB_GH_TOKEN: 'test-token', DEVICE_LAB_GH_API: `http://127.0.0.1:${GH}`, DEVICE_LAB_GH_REPO: 'me/prsite' });
  await until(() => api(R, '/api/status').then(s => s.lab), 'pr lab did not start');
  await api(R, '/api/website/start', {});
  writeFileSync(join(pro, 'index.html'), '<!doctype html><title>PR</title><h1>After</h1>\n');
  mcpSid = null;
  await mcp(R, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  const r = await tool(R, 'open_pull_request', { title: 'New heading', description: 'Changes the heading.' });
  const out = r.content?.[0]?.text ?? JSON.stringify(r);
  ok(/pull\/1/.test(out), `no pull request link: ${out.slice(0, 300)}`);
  ok(git(pro, 'branch', '--show-current') === 'device-lab/new-heading', 'not on its own branch');
  ok(git(bare, 'log', '-1', '--format=%s', 'device-lab/new-heading') === 'New heading', 'branch not pushed');
  ok(git(bare, 'log', '-1', '--format=%s', 'main') === 'first', 'main should not change');
  const prCall = gh.calls.find(c => c.method === 'POST' && c.url.endsWith('/pulls'));
  ok(prCall.body.base === 'main' && prCall.body.head === 'device-lab/new-heading', 'wrong base or head');
  for (const v of ['Desktop', 'Tablet', 'Phone']) ok(prCall.body.body.includes(`![${v}`), `no ${v} screen in the description`);
  ok(prCall.body.body.startsWith('Changes the heading.'), 'description missing');
  ok(gh.calls.filter(c => c.url.endsWith('/git/blobs')).length === 3, 'three screenshots not uploaded');
  ok(gh.refs['device-lab-screens'], 'screens branch not made');
  ok(gh.calls.every(c => c.auth === 'Bearer test-token'), 'GitHub login not used');
  // Again on the same branch: pushed, and the new screens go to the open pull request as a comment.
  writeFileSync(join(pro, 'index.html'), '<!doctype html><title>PR</title><h1>After, again</h1>\n');
  const r2 = await tool(R, 'open_pull_request', { title: 'Tweak heading' });
  ok(/#1/.test(r2.content[0].text) && gh.calls.some(c => /\/issues\/1\/comments$/.test(c.url)), 'second call did not update the open pull request');
  ok(gh.calls.filter(c => c.method === 'PATCH').length === 1, 'screens branch not moved forward');
});
await check('MCP: git_push stops when a secret file is already in a commit it would upload', async () => {
  // Someone commits .env outside Device lab: the next push must not upload it with the history.
  writeFileSync(join(site, 'server.pem'), 'not a real key\n');
  git(site, 'add', '-f', 'server.pem'); git(site, 'commit', '-q', '-m', 'oops, a key');
  const before = git(remote, 'rev-parse', 'HEAD');
  const r = await mcp(P, 'tools/call', { name: 'git_push', arguments: { message: 'after the oops' } });
  ok(r.isError && /server\.pem/.test(r.content[0].text) && /Not pushed/.test(r.content[0].text), r.content[0].text.slice(0, 200));
  ok(git(remote, 'rev-parse', 'HEAD') === before, 'the remote moved');
  git(site, 'reset', '-q', '--hard', 'HEAD~1');
});

/* ---------- a brand-new, empty project ---------- */
await check('Empty project: wall shows ideas, one click fills the message box', async () => {
  const p2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = []; p2.on('pageerror', e => errs.push(e.message));
  await p2.goto(`http://127.0.0.1:${E}/`);
  await until(() => p2.locator('[data-idea]').count().then(c => c >= 3), 'no ideas shown');
  await p2.locator('[data-idea]').first().click();
  ok(/^Build a landing page/.test(await p2.locator('#steer').inputValue()), 'idea did not fill the message box');
  ok(!errs.length, errs.join(' | '));
  await p2.close();
});
await check('Templates: the gallery lists 5 portfolios and 5 websites, each page loads cleanly', async () => {
  const r = await api(E, '/api/templates');
  ok(r.templates.filter(t => t.kind === 'portfolio').length >= 5 && r.templates.filter(t => t.kind === 'website').length >= 5, `templates: ${r.templates.map(t => t.id).join(', ')}`);
  const p4 = await browser.newPage({ viewport: { width: 390, height: 844 } });
  for (const t of r.templates) {
    const errs = []; p4.removeAllListeners('pageerror'); p4.on('pageerror', e => errs.push(e.message));
    const outside = []; p4.removeAllListeners('request'); p4.on('request', q => { if (!q.url().startsWith(`http://127.0.0.1:${E}/`) && !q.url().startsWith('data:')) outside.push(q.url()); });
    await p4.goto(`http://127.0.0.1:${E}/templates/${t.id}/`, { waitUntil: 'load' });
    ok(!errs.length, `${t.id}: ${errs.join(' | ')}`);
    ok(!outside.length, `${t.id} loads from the internet: ${outside[0]}`);
    const over = await p4.evaluate(() => document.documentElement.scrollWidth);
    ok(over <= 392, `${t.id} is wider than a phone (${over}px)`);
    ok(await p4.locator('h1').count() === 1, `${t.id} should have one h1`);
  }
  await p4.close();
});
await check('Templates: pick one on the wall and the site starts from it', async () => {
  const p5 = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errs = []; p5.on('pageerror', e => errs.push(e.message));
  await p5.goto(`http://127.0.0.1:${E}/`);
  await p5.locator('[data-tpl-open]').first().click();
  await until(() => p5.locator('[data-tpl-use]').count().then(c => c >= 5), 'gallery did not list templates');
  await p5.locator('[data-tpl-kind="website"]').click();
  await until(() => p5.locator('[data-tpl-use="site-saas"]').count().then(c => c === 1), 'website templates not listed');
  await p5.locator('[data-tpl-kind="portfolio"]').click();
  await p5.locator('[data-tpl-use="portfolio-minimal"]').click();
  await until(() => p5.locator('#wall iframe[data-view]').count().then(c => c === 3), 'site did not start from the template', 20_000);
  ok(existsSync(join(empty, 'index.html')), 'template not copied into the project');
  ok(/Device lab template/.test(readFileSync(join(empty, 'index.html'), 'utf8')), 'project index.html is not the template');
  ok(!errs.length, errs.join(' | '));
  await p5.close();
});
await check('Templates: the AI can list them, and a second template does not overwrite the site', async () => {
  mcpSid = null;
  await mcp(E, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  ok(/site-event/.test((await tool(E, 'list_templates')).content[0].text), 'list_templates misses site-event');
  const r = await mcp(E, 'tools/call', { name: 'use_template', arguments: { id: 'site-cafe' } });
  ok(r.isError && /already has a site/.test(r.content[0].text), 'use_template should refuse to overwrite');
  mcpSid = null;
});
await check('Empty project: a plain index.html becomes a website', async () => {
  writeFileSync(join(empty, 'index.html'), '<h1>New site</h1>\n');
  const r = await api(E, '/api/website/start', {});
  ok(r.ok, JSON.stringify(r));
  const s = await until(() => api(E, '/api/status').then(s => s.web.state === 'running' && s), 'site not running');
  ok(/New site/.test(await (await fetch(s.web.url + '/')).text()), 'site does not serve the page');
});

/* ---------- the setup window (Mac app), with a stand-in for its bridge ---------- */
await check('Setup window: website needs only Node and Git; phone setup is optional and closed', async () => {
  const p3 = await browser.newPage({ viewport: { width: 980, height: 1000 } });
  const errs = []; p3.on('pageerror', e => errs.push(e.message));
  await p3.addInitScript(() => {
    const checks = [
      { id: 'node', title: 'Node.js', group: 'web', ok: true, detail: 'Installed (v22)' },
      { id: 'git', title: 'Git', group: 'web', ok: false, detail: 'Needed', action: 'Install' },
      { id: 'xcode', title: 'Xcode', group: 'ios', optional: true, ok: false, detail: 'Big', action: 'Get Xcode' },
      { id: 'android', title: 'Android devices', group: 'android', optional: true, ok: false, detail: 'Big', action: 'Set up' },
      { id: 'disk', title: 'Free disk space', group: 'phones', optional: true, ok: true, detail: '80 GB free' },
    ];
    window.__calls = [];
    window.__state = { checks, helper: { up: true, kind: null }, project: null, recent: [{ dir: '/Users/a/Device Lab/shop', name: 'shop' }], workDir: '/Users/a/Device Lab', agents: [{ id: 'claude-code', name: 'Claude Code', present: true, connected: false }], phone: { configured: true, on: false }, phones: { n: 1 }, github: { configured: true, login: null }, remote: { on: false, lid: { mac: true, allowed: false } } };
    const call = (n, ret) => async (...a) => { window.__calls.push([n, ...a]); return typeof ret === 'function' ? ret(...a) : ret; };
    window.lab = {
      state: async () => window.__state, onProgress() {}, onHelper() {},
      fix: call('fix', id => { window.__state.checks.find(c => c.id === id).ok = true; return true; }),
      newApp: call('newApp', () => { window.__state.project = '/Users/a/Device Lab/my-site'; return true; }),
      clone: call('clone', true), use: call('use', true), pick: call('pick', null), wall: call('wall'),
      connect: call('connect', 'Connected.'), phones: call('phones'), stopPhones: call('stopPhones'),
      phone: call('phone', on => { window.__state.phone = on ? { configured: true, on: true, qr: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', link: 'https://x/watch#a', watchLink: 'https://x/watch#b', expires: Date.now() + 864e5 } : { configured: true, on: false }; }),
      phoneNewLinks: call('phoneNewLinks'),
      ghLogin: call('ghLogin', () => { window.__state.github = { configured: true, login: null, pending: { userCode: 'ABCD-1234', uri: 'https://github.com/login/device' } }; }),
      ghCancel: call('ghCancel'), ghLogout: call('ghLogout'), ghRepos: call('ghRepos', []),
      remote: call('remote', on => { window.__state.remote = on ? { on: true, connected: true, url: 'https://relay/c/abc/mcp', lid: window.__state.remote.lid } : { on: false, lid: window.__state.remote.lid }; return window.__state.remote; }),
      remoteNew: call('remoteNew'), copy: call('copy', true),
      lid: call('lid', allow => { window.__state.remote.lid = { mac: true, allowed: allow, on: allow, why: '' }; }),
    };
  });
  await p3.goto(pathToFileURL(SETUP).href);
  await until(() => p3.locator('#checks .item').count().then(c => c === 2), 'main list should hold only Node and Git');
  ok(!(await p3.locator('#phoneSetup').evaluate(d => d.open)), 'phone setup should start closed');
  ok(await p3.locator('#wallBtn').isDisabled(), 'wall button should wait for Git');
  await p3.locator('#checks [data-fix="git"]').click();
  await p3.locator('#phoneSetup summary').click();
  ok(await p3.locator('#checksIos [data-fix="xcode"]').isVisible(), 'Xcode button not in the iPhone part');
  ok(await p3.locator('#checksAndroid [data-fix="android"]').isVisible(), 'Android button not in the Android part');
  await p3.locator('#newName').fill('my-site'); await p3.locator('#newForm button[type=submit]').click();
  await until(() => p3.locator('#wallBtn').isEnabled(), 'wall button not enabled once Git and a project are there');
  await p3.locator('#wallBtn').click();
  await p3.locator('#switchBtn').click();
  await p3.locator('[data-use]').first().click();
  await p3.locator('#switchBtn').click();
  await p3.locator('#ghUrl').fill('you/shop'); await p3.locator('#ghForm button[type=submit]').click();
  await p3.locator('[data-connect="claude-code"]').click();
  await p3.locator('#ghIn').click();
  await until(() => p3.locator('#ghAcct .code').textContent().then(t => t === 'ABCD-1234'), 'sign-in code not shown');
  await p3.locator('#ghStop').click();
  await p3.locator('#phoneOn').click();
  await until(() => p3.locator('#phoneNew').isVisible(), 'phone links not shown');
  await p3.locator('#phoneNew').click(); await p3.locator('#phoneOff').click();
  await p3.locator('[data-phones="2"]').click();
  await p3.locator('#remoteOn').click();
  await until(() => p3.locator('#remote .link').textContent().then(t => t.includes('/c/abc/mcp')), 'remote link not shown');
  await p3.locator('#remoteCopy').click();
  await p3.locator('#lidOn').click();
  await until(() => p3.locator('#lidOff').isVisible(), 'lid-closed state not shown');
  p3.once('dialog', d => d.accept()); await p3.locator('#remoteNew').click();
  await sleep(200);
  await p3.locator('#remoteOff').click();
  await until(() => p3.locator('#remoteOn').isVisible(), 'Remote mode did not turn off');
  await sleep(300);
  const calls = (await p3.evaluate(() => window.__calls)).map(c => c[0]);
  for (const n of ['fix', 'newApp', 'wall', 'use', 'clone', 'connect', 'ghLogin', 'ghCancel', 'phone', 'phoneNewLinks', 'phones', 'remote', 'remoteNew', 'copy', 'lid']) ok(calls.includes(n), `button for ${n} did nothing`);
  ok(!errs.length, errs.join(' | '));
  await p3.close();
});

/* ---------- done ---------- */
await browser.close();
for (const p of procs) p.kill();
await sleep(300);
if (!KEEP) rmSync(root, { recursive: true, force: true }); else console.log(`Projects kept in ${root}`);
const failed = results.filter(r => !r[0]);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (failed.length) for (const p of procs) if (/Error|error/.test(p.log())) console.log('\nHelper log (last lines):\n' + p.log().split('\n').slice(-15).join('\n'));
relayServer.close(); ghServer.close();
process.exit(failed.length ? 1 : 0);
