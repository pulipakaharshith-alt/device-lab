#!/usr/bin/env node
// Device lab helper: runs iPhone simulators, Android emulators and your Mac app on this Mac, streams them to a
// device wall at http://127.0.0.1:4545 and lets any MCP-speaking AI (Claude Code, Codex, Antigravity) drive them.
//
//   node lab.mjs start --project ~/code/my-app [--port 4545] [--phones 1|2|4] [--mock]
//   node lab.mjs android:create          make the 4 lab Android devices
import http from 'node:http';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createWriteStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createIos } from './drivers/ios.mjs';
import { createAndroid, createAndroidDevices } from './drivers/android.mjs';
import { createMac } from './drivers/mac.mjs';
import { createMock } from './drivers/mock.mjs';
import { placeholder, run, runShell } from './drivers/util.mjs';
import { createMcp } from './mcp.mjs';
import { projectConfig } from './detect.mjs';
import { createWeb } from './web.mjs';
import { createSteps } from './steps.mjs';
import * as github from './github.mjs';
import { listTemplates, templateFile, useTemplate } from './templates.mjs';
import { createRoomHost } from './room.mjs';
import { createRemote } from './remote.mjs';
import { createPullRequests } from './pr.mjs';

// The GitHub login from the Mac app (Sign in with GitHub). Taken out of the environment at once so the
// dev servers, builds and scripts this helper starts never inherit it; only git push uses it, per command.
const GH_TOKEN = process.env.DEVICE_LAB_GH_TOKEN || '';
const GH_LOGIN = process.env.DEVICE_LAB_GH_LOGIN || '';
delete process.env.DEVICE_LAB_GH_TOKEN;

const HERE = dirname(fileURLToPath(import.meta.url));
// The app's version: the Mac app passes it in; from source, it is read from app/package.json.
const VERSION = process.env.DEVICE_LAB_VERSION || (() => { try { return JSON.parse(readFileSync(join(HERE, '../app/package.json'), 'utf8')).version; } catch { return 'dev'; } })();
const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: { project: { type: 'string', default: process.cwd() }, port: { type: 'string', default: process.env.DEVICE_LAB_PORT || '4545' }, mock: { type: 'boolean', default: false }, phones: { type: 'string', default: process.env.DEVICE_LAB_PHONES || '4' }, 'one-platform': { type: 'boolean', default: false } },
});
const command = positionals[0] || 'start';

const nodeBins = home => { try { return readdirSync(join(home, '.nvm/versions/node')).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).slice(0, 1).map(v => join(home, '.nvm/versions/node', v, 'bin')); } catch { return []; } };
// Apps opened from Finder get a bare PATH; add the usual places for Homebrew, Python tools (idb) and the Android SDK.
{
  const home = homedir();
  const sdk = process.env.ANDROID_HOME || join(home, 'Library/Android/sdk');
  let py = [];
  try { py = readdirSync(join(home, 'Library/Python')).map(v => join(home, 'Library/Python', v, 'bin')); } catch { /* none */ }
  const extra = [join(home, '.devicelab/idb/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...nodeBins(home), join(home, '.volta/bin'), ...py, join(sdk, 'platform-tools'), join(sdk, 'emulator')];
  process.env.PATH = [...extra, process.env.PATH || '/usr/bin:/bin'].join(':');
}

if (command === 'android:create') {
  createAndroidDevices().then(() => console.log('Done. Start the lab and press "Start Android devices".'), e => { console.error(e.message); process.exit(1); });
} else if (command === 'start') {
  start();
} else {
  console.log('Usage: node lab.mjs start --project <app folder> [--port 4545] [--mock]\n       node lab.mjs android:create');
  process.exit(1);
}

function start() {
  const PROJECT = resolve(opt.project.replace(/^~(?=\/|$)/, process.env.HOME || '~'));
  const PORT = Number(opt.port);
  const LAB_DIR = join(PROJECT, '.lab');
  const NOTES = join(LAB_DIR, 'context.md');
  // Project memory, kept in the repo so it travels with the code and every AI (builder, advisor, tester) shares it:
  // brief.md = why the app exists, for whom, what problem; memory.md = decisions, ideas, feedback, test results.
  const BRIEF = join(LAB_DIR, 'brief.md');
  const MEMORY = join(LAB_DIR, 'memory.md');
  const LOG = join(LAB_DIR, 'activity.jsonl');

  const state = { paused: false, pending: [], received: 0, events: [], agent: null, clients: new Set(), waiters: new Set() };
  let seq = 0;
  let steps = null; // the step timeline, made below
  let roomHost = null; // the group chat this Mac hosts, made below

  function emit(kind, text, who) {
    const e = { id: ++seq, time: Date.now(), kind, text: String(text), who: who || (kind === 'user' ? 'You' : kind === 'system' ? 'Device lab' : state.agent || 'AI') };
    if (kind === 'agent' && !['Files', 'Device lab', 'Website', 'Steps'].includes(e.who)) steps?.setAgent(e.who);
    state.events.push(e);
    if (state.events.length > 400) state.events.shift();
    for (const c of state.clients) c.write(`data: ${JSON.stringify(e)}\n\n`);
    mkdir(LAB_DIR, { recursive: true }).then(() => appendFile(LOG, JSON.stringify(e) + '\n')).catch(() => {});
    if (['step', 'ok'].includes(kind)) roomHost?.changed();
    wake();
  }
  function wake() { for (const w of [...state.waiters]) w(); }
  function waitFor(pred, ms) {
    return new Promise(res => {
      if (pred()) return res(true);
      const check = () => { if (pred()) { done(); res(true); } };
      const t = setTimeout(() => { done(); res(pred()); }, ms);
      const done = () => { clearTimeout(t); state.waiters.delete(check); };
      state.waiters.add(check);
    });
  }

  // How to build: detected from the project's files, with lab.json (if any) on top.
  let cfgCache = null, cfgAt = 0;
  function config(fresh = false) {
    if (!fresh && Date.now() - cfgAt < 2000 && cfgCache) return cfgCache;
    cfgAt = Date.now();
    cfgCache = projectConfig(PROJECT);
    return cfgCache;
  }

  // Websites: the dev server, a preview proxy on the next port (click-to-change, page errors) and screenshots.
  // Every burst of saves becomes a step on the timeline; any step can be restored.
  steps = createSteps({ project: PROJECT, emit });
  steps.snapshot('Start of this session').catch(e => console.error('steps:', e.message));
  const web = createWeb({ project: PROJECT, here: HERE, port: PORT + 1, emit, config: () => config(true), onFile: f => steps.changed(f) });
  /** Open the running website in Safari or Chrome on the phones of one platform, through the preview (page errors are reported). */
  /** Puts a template into the project, saves it as a step and starts the website. */
  async function startFromTemplate(id, replace, who) {
    const t = useTemplate(PROJECT, id, { replace });
    await steps.snapshot(`Started from the ${t.name} template`, '', who === 'You' ? '' : who).catch(() => {});
    emit('ok', `Started from the ${t.name} template (${t.kind}). Ask your AI to make it yours.`, who);
    const w = await web.start();
    return { template: t, web: w };
  }

  async function openWebsite(p, path = '/') {
    await web.start();
    // Pressing "Show on iPhone" with no phone running starts one first, instead of an error.
    if (!(await running(p)).length) { emit('agent', `Starting ${p === 'ios' ? 'an iPhone' : 'an Android phone'} for the website…`, 'Device lab'); await boot(p); }
    return openUrl(p, web.proxyUrl + (path.startsWith('/') ? path : `/${path}`));
  }

  // Dev servers (Expo and similar) keep running in the background once started.
  let dev = null;
  const portOpen = port => new Promise(ok => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); ok(true); }); s.once('error', () => ok(false)); });
  async function ensureDevServer() {
    const c = config();
    if (!c.devCommand) return;
    const port = Number((String(Object.values(c.devUrl || {})[0] || '').match(/:(\d+)/) || [])[1] || 8081);
    if (await portOpen(port)) return;
    if (!dev || dev.exitCode !== null) {
      emit('agent', `Starting the dev server: ${c.devCommand}`);
      dev = spawn('/bin/sh', ['-c', c.devCommand], { cwd: PROJECT, env: (({ CI, ...e }) => ({ ...e, BROWSER: 'none' }))(process.env), stdio: 'ignore' });
      dev.on('exit', code => emit(code ? 'issue' : 'system', `Dev server stopped${code ? ` (exit ${code})` : ''}`));
      process.on('exit', () => { try { dev.kill(); } catch { /* gone */ } });
    }
    for (let i = 0; i < 120; i++) { if (await portOpen(port)) { emit('ok', 'Dev server is up'); return; } await new Promise(r => setTimeout(r, 1000)); }
    throw new Error(`The dev server did not start on port ${port} within 2 minutes.`);
  }
  const abs = p => (p && !isAbsolute(p) ? join(PROJECT, p) : p);

  // How many phones per platform to use (1, 2 or 4). Fewer start faster and use less memory.
  const PHONES = [1, 2, 4].includes(Number(opt.phones)) ? Number(opt.phones) : 4;
  /**
   * The phones to use from a platform's list: 1 = a regular size, 2 = smallest + largest, 4 = all four.
   * Phones that are already running are always kept, so the choice never jumps to another phone mid-session
   * (sizes can change once a phone is measured, which would reorder a size-based pick).
   */
  function choose(list) {
    const bySize = [...list].sort((a, b) => a.w * a.h - b.w * b.h || String(a.name).localeCompare(String(b.name)));
    if (bySize.length <= PHONES) return bySize;
    const on = bySize.filter(d => d.booted);
    if (on.length >= PHONES) return on.slice(0, PHONES);
    const ideal = PHONES === 1 ? [bySize[Math.floor((bySize.length - 1) / 2)]]
      : PHONES === 2 ? [bySize[0], bySize[bySize.length - 1]] : bySize.slice(0, PHONES);
    const pick = [...on];
    for (const d of [...ideal, ...bySize]) { if (pick.length >= PHONES) break; if (!pick.includes(d)) pick.push(d); }
    return pick;
  }
  const PHONE_PLATFORMS = new Set(['ios', 'android']);

  // The last app shown per platform, so phones that finish starting later get it too.
  const lastRun = {};
  async function onReady(p, rawId) {
    invalidate();
    const r = lastRun[p];
    if (!r) return;
    try {
      if (r.url) { if (needsExpoGo(r.url)) await ensureExpoGo(p, rawId); await driver(p).openUrl(rawId, r.url); }
      else { await driver(p).install(rawId, r.target); await driver(p).launch(rawId, r.id); }
      const d = (await devices()).find(x => x.raw === rawId);
      emit('ok', `Opened the app on ${d ? d.name : 'the next phone'} too`);
    } catch (e) { emit('issue', `Could not open the app on a phone that just started: ${e.message.split('\n')[0]}`); }
  }

  // ---------- Expo Go ----------
  // exp:// links open in Expo Go. Expo's own CLI installs it quietly; the lab does the same: it downloads the
  // build for the project's Expo SDK once (cached in ~/.devicelab/expo-go) and installs it on phones that lack it.
  const EXPO_GO = { ios: 'host.exp.Exponent', android: 'host.exp.exponent' };
  const expoGoFiles = {};
  function expoSdk() {
    try {
      const pkg = JSON.parse(readFileSync(join(PROJECT, 'package.json'), 'utf8'));
      const v = (pkg.dependencies?.expo || pkg.devDependencies?.expo || '').match(/(\d+)\./);
      return v ? `${v[1]}.0.0` : null;
    } catch { return null; }
  }
  function expoGoFile(p) {
    return (expoGoFiles[p] ??= (async () => {
      const sdk = expoSdk();
      if (!sdk) throw new Error('Could not read the Expo version from package.json.');
      const dir = join(homedir(), '.devicelab/expo-go', sdk);
      const target = join(dir, p === 'ios' ? 'Expo Go.app' : 'expo-go.apk');
      if (existsSync(target)) return target;
      const j = await (await fetch('https://api.expo.dev/v2/versions/latest')).json();
      const v = j?.data?.sdkVersions?.[sdk];
      const url = p === 'ios' ? v?.iosClientUrl : v?.androidClientUrl;
      if (!url) throw new Error(`Expo has no Expo Go download for SDK ${sdk}.`);
      emit('system', `Downloading Expo Go for SDK ${sdk} (first time only, about 150 MB)…`);
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `download-${Date.now()}`);
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Expo Go download failed (${r.status}).`);
      await pipeline(Readable.fromWeb(r.body), createWriteStream(tmp));
      if (p === 'ios') {
        // The archive holds the contents of the .app bundle.
        const work = target + '.part';
        await rm(work, { recursive: true, force: true });
        await mkdir(work, { recursive: true });
        await run('tar', ['xzf', tmp, '-C', work], { timeout: 300_000 });
        await rename(work, target);
        await rm(tmp, { force: true });
      } else await rename(tmp, target);
      return target;
    })().catch(e => { delete expoGoFiles[p]; throw e; }));
  }
  async function ensureExpoGo(p, rawId, name) {
    if (!EXPO_GO[p] || !driver(p).hasApp) return;
    if (!(await driver(p).hasApp(rawId, EXPO_GO[p]))) {
      const file = await expoGoFile(p);
      emit('system', `Installing Expo Go on ${name || 'the phone'}…`);
      await driver(p).install(rawId, file);
    }
    // Skip Expo Go's one-time developer menu intro, which covers the app on first launch.
    if (p === 'ios') await run('xcrun', ['simctl', 'spawn', rawId, 'defaults', 'write', EXPO_GO.ios, 'EXDevMenuIsOnboardingFinished', '-bool', 'YES'], { timeout: 15_000 }).catch(() => {});
  }
  const needsExpoGo = url => /^exps?:\/\//.test(url);

  const ctx = { emit, config, onReady: (...a) => onReady(...a) };
  const drivers = opt.mock
    ? { ios: createMock('ios', ctx), android: createMock('android', ctx), mac: createMock('mac', ctx) }
    : { ios: createIos(ctx), android: createAndroid(ctx), mac: createMac(ctx) };
  const driver = p => { const d = drivers[p]; if (!d) throw new Error(`Unknown platform "${p}". Use ios, android or mac.`); return d; };

  let devCache = null, devAt = 0, availCache = null, availAt = 0;
  async function availability() {
    if (availCache && Date.now() - availAt < 30_000) return availCache;
    const entries = await Promise.all(Object.entries(drivers).map(async ([p, d]) => [p, await d.available().catch(e => ({ ok: false, note: e.message }))]));
    availCache = Object.fromEntries(entries); availAt = Date.now();
    return availCache;
  }
  async function devices() {
    if (devCache && Date.now() - devAt < 1500) return devCache;
    const av = await availability();
    const lists = await Promise.all(Object.entries(drivers).map(async ([p, d]) => {
      if (!av[p].ok) return [];
      try {
        const all = await d.list();
        return (PHONE_PLATFORMS.has(p) ? choose(all) : all).map(x => ({ ...x, platform: p, raw: x.id, id: `${p}:${x.id}` }));
      }
      catch (e) { return []; }
    }));
    devCache = lists.flat(); devAt = Date.now();
    return devCache;
  }
  const invalidate = () => { devCache = null; availCache = null; };
  async function device(id) {
    const d = (await devices()).find(x => x.id === id);
    if (!d) throw new Error(`No device "${id}". Call lab_status for device ids.`);
    return d;
  }
  const running = async p => (await devices()).filter(d => d.platform === p && d.booted);

  /** Starts the chosen phones of a platform, one after another, and stops lab phones outside the choice. */
  async function boot(p) {
    const d = driver(p);
    // On fanless Macs, run one phone platform at a time: stop the other platform's phones first.
    if (opt['one-platform'] && PHONE_PLATFORMS.has(p)) {
      for (const other of PHONE_PLATFORMS) {
        if (other === p) continue;
        const on = (await driver(other).list().catch(() => [])).filter(x => x.booted);
        if (on.length) { await driver(other).shutdown().catch(() => {}); emit('system', `Stopped the ${other === 'ios' ? 'iPhones' : 'Android phones'} first, to keep this Mac cool`); }
      }
    }
    if (d.prepare) await d.prepare();
    const all = await d.list();
    const keep = PHONE_PLATFORMS.has(p) ? choose(all) : all;
    for (const x of all) if (x.booted && !keep.includes(x) && d.stop) await d.stop(x.id).catch(() => {});
    await d.boot(keep.map(x => x.id));
    invalidate();
    return keep;
  }
  /** Stops every lab phone (all platforms), to free memory. */
  async function stopAll() {
    for (const p of PHONE_PLATFORMS) await driver(p).shutdown().catch(() => {});
    invalidate();
    emit('user', 'Stopped all phones');
  }

  // One capture at a time per device; viewers and the AI share it.
  // One capture at a time per device, at most one per SHOT_MS, and at most 2 captures running at once:
  // each `simctl io screenshot` is a heavy process, and an unthrottled wall overloads a laptop.
  const SHOT_MS = 900, MAX_PARALLEL = 2;
  const shots = new Map();
  let inFlight = 0;
  const waiting = [];
  const slot = () => inFlight < MAX_PARALLEL ? (inFlight++, Promise.resolve()) : new Promise(r => waiting.push(r));
  const release = () => { const next = waiting.shift(); if (next) next(); else inFlight--; };
  function capture(d) {
    const c = shots.get(d.id);
    if (c && (c.pending || Date.now() - c.at < SHOT_MS)) return c.p;
    const entry = { at: Date.now(), pending: true };
    entry.p = slot().then(() => driver(d.platform).screenshot(d.raw)).finally(() => { release(); entry.pending = false; entry.at = Date.now(); });
    shots.set(d.id, entry);
    entry.p.catch(() => shots.delete(d.id));
    return entry.p;
  }
  async function screenshots(deviceId, platform) {
    const list = deviceId ? [await device(deviceId)] : await running(platform || 'ios');
    return Promise.all(list.map(async d => {
      try { const s = await capture(d); return { name: d.name, w: d.w, h: d.h, type: s.type, data: s.data }; }
      catch (e) { return { name: d.name, error: e.message }; }
    }));
  }

  function noteAgent(name, connected) {
    if (!name || name === state.agent) return;
    const prev = state.agent;
    state.agent = name;
    if (prev) emit('system', `${name} took over from ${prev}. It reads the same notes with get_context.`);
    else if (connected) emit('system', `${name} connected through MCP`);
  }
  // Messages from the wall wait here until the AI's next lab tool call picks them up.
  function queue(text) { state.pending.push({ n: ++state.received, text }); steps?.setRequest(text); }
  function takePending(agent) {
    if (!state.pending.length) return '';
    const msgs = state.pending.splice(0).map(m => m.text);
    emit('system', `Gave ${msgs.length} message${msgs.length > 1 ? 's' : ''} from you to ${agent}`);
    return 'From the user (they are watching the device wall; do these first):\n' + msgs.map(m => `- ${m}`).join('\n');
  }

  async function saveNote(note, agent) {
    await mkdir(LAB_DIR, { recursive: true });
    await appendFile(NOTES, `\n## ${new Date().toLocaleString()} · ${agent}\n${String(note).trim()}\n`);
  }
  const KINDS = ['decision', 'idea', 'feedback', 'research', 'test', 'request'];
  async function remember(kind, text, who) {
    const k = KINDS.includes(kind) ? kind : 'idea';
    const t = String(text || '').trim().replace(/\s+\n/g, '\n');
    if (!t) throw new Error('Nothing to remember.');
    await mkdir(LAB_DIR, { recursive: true });
    await appendFile(MEMORY, `\n- **${k}** · ${new Date().toLocaleString()} · ${who}: ${t.replace(/\n/g, '\n  ')}\n`);
    if (k !== 'request') emit('system', `Remembered (${k}): ${t.slice(0, 160)}`, who);
  }
  async function writeBrief(text, who) {
    const t = String(text || '').trim();
    if (!t) throw new Error('The brief is empty.');
    await mkdir(LAB_DIR, { recursive: true });
    await writeFile(BRIEF, `${t}\n\n_Last updated ${new Date().toLocaleString()} by ${who}._\n`);
    emit('system', 'Updated the project brief', who);
  }
  /** The project's memory as one text: what every AI should know before building, advising or testing. */
  async function memoryText(limit = 12_000) {
    const brief = existsSync(BRIEF) ? (await readFile(BRIEF, 'utf8')).trim() : '';
    let mem = existsSync(MEMORY) ? (await readFile(MEMORY, 'utf8')).trim() : '';
    if (mem.length > limit) mem = '(older entries trimmed)\n' + mem.slice(-limit);
    return [
      brief ? `PROJECT BRIEF (why we build this, for whom, what problem):\n${brief}` : 'PROJECT BRIEF: none yet. Ask the user what the app is for, who will use it and what problem it solves, then call update_brief.',
      mem ? `PROJECT MEMORY (decisions, ideas, feedback, research, tests; newest last):\n${mem}` : 'PROJECT MEMORY: empty so far.',
    ].join('\n\n');
  }
  async function git(args) { try { return (await run('git', args, { cwd: PROJECT, timeout: 15_000 })).trim(); } catch { return ''; } }
  async function context() {
    const notes = existsSync(NOTES) ? (await readFile(NOTES, 'utf8')).slice(-10_000) : '(none yet)';
    const guides = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'].filter(f => existsSync(join(PROJECT, f)));
    const recent = state.events.slice(-25).map(e => `${new Date(e.time).toLocaleTimeString()} ${e.who}: ${e.text}`).join('\n');
    const devs = (await devices()).map(d => `${d.id} · ${d.name} ${d.w}x${d.h} · ${d.booted ? 'running' : 'off'}`).join('\n');
    const pending = takePending(state.agent || 'AI');
    return [
      `Project: ${PROJECT}`,
      `Git: branch ${await git(['branch', '--show-current']) || '?'}\n${await git(['log', '--oneline', '-5'])}\n${await git(['status', '--short'])}`.trim(),
      guides.length ? `Project guide files to read: ${guides.join(', ')}` : 'No AGENTS.md yet: consider writing one so every AI follows the same rules.',
      await memoryText(),
      `Build settings (detected from the project, lab.json overrides): ${JSON.stringify(config())}`,
      `Handoff notes (newest last):\n${notes}`,
      `Devices:\n${devs || 'none'}`,
      `Recent activity:\n${recent || 'none'}`,
      state.paused ? 'The user has PAUSED you. Call wait_for_user.' : '',
      'When you finish a task, call wait_for_user instead of ending your turn: the user sends requests from the device wall and cannot reach you while you are idle.',
      pending,
    ].filter(Boolean).join('\n\n');
  }

  async function installAndLaunch(p, path, appId) {
    const c = config()[p] || {};
    const target = abs(path || c.app || c.apk);
    const list = await running(p);
    if (!list.length) throw new Error(`No ${p} devices running. Call boot_devices.`);
    if (p === 'mac') { await driver('mac').launch('mac', target); return `Opened ${target || 'the Mac app'}.`; }
    if (!target) throw new Error(`Say where the built app is: pass path, or set "${p}": {"${p === 'ios' ? 'app' : 'apk'}": "..."} in lab.json.`);
    let id = appId || c.bundleId || c.package;
    if (!id && p === 'ios') id = await driver('ios').bundleId(target).catch(() => null);
    if (!id) throw new Error(`Need the app id: pass app_id or set "${p === 'ios' ? 'bundleId' : 'package'}" in lab.json.`);
    lastRun[p] = { target, id };
    await Promise.all(list.map(async d => { await driver(p).install(d.raw, target); await driver(p).launch(d.raw, id); }));
    emit('ok', `Installed and opened on ${list.length} ${p === 'ios' ? 'iPhone' : 'Android'} device${list.length > 1 ? 's' : ''}`);
    return `Installed ${basename(target)} and opened ${id} on: ${list.map(d => d.name).join(', ')}. Now take a screenshot of the platform.`;
  }
  async function openUrl(p, url) {
    const list = await running(p);
    if (!list.length) throw new Error(`No ${p} devices running. Call boot_devices.`);
    lastRun[p] = { url };
    if (needsExpoGo(url)) for (const d of list) await ensureExpoGo(p, d.raw, d.name);
    await Promise.all(list.map(d => driver(p).openUrl(d.raw, url)));
    return `Opened ${url} on ${list.length} device(s).`;
  }
  async function buildAndRun(p) {
    const c = config()[p] || {};
    if (!c.build) {
      const devUrl = config().devUrl?.[p];
      if (devUrl) { await ensureDevServer(); return { ok: true, text: await openUrl(p, devUrl) + ' Edits now hot-reload on every device.' }; }
      return { ok: false, text: `No build command for ${p}. Add to lab.json in the project, for example:\n{"ios": {"build": "xcodebuild -scheme MyApp -sdk iphonesimulator -derivedDataPath .lab/build build", "app": ".lab/build/Build/Products/Debug-iphonesimulator/MyApp.app"},\n "android": {"build": "./gradlew assembleDebug", "apk": "app/build/outputs/apk/debug/app-debug.apk", "package": "com.me.myapp"},\n "devUrl": {"ios": "exp://127.0.0.1:8081"}}` };
    }
    const t0 = Date.now();
    const r = await runShell(c.build, { cwd: PROJECT });
    const tail = r.output.split('\n').filter(l => l.trim()).slice(-60).join('\n');
    if (r.code !== 0) { emit('issue', `Build for ${p} failed`); return { ok: false, text: `Build failed (exit ${r.code}). Last lines:\n${tail}` }; }
    emit('ok', `Built for ${p} in ${Math.round((Date.now() - t0) / 1000)}s`);
    if (config().devUrl?.[p]) { await ensureDevServer(); return { ok: true, text: await openUrl(p, config().devUrl[p]) }; }
    return { ok: true, text: await installAndLaunch(p) };
  }

  // Files that hold keys or passwords are never committed by the lab, even when they are not in .gitignore.
  const SECRET = /(^|\/)(\.env(?!\.(example|sample|template)$)(\..+)?|[^/]+\.(pem|key|p8|p12|pfx|keystore|jks|mobileprovision)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials\.json|service[-_]?account[^/]*\.json|\.npmrc|\.netrc|[^/]*secret[^/]*\.(json|txt|ya?ml))$/i;
  const isSecret = f => SECRET.test(f);
  /** What a push would include: changed files, with secrets marked (they are always left out). */
  async function changes() {
    try { await run('git', ['rev-parse', '--is-inside-work-tree'], { cwd: PROJECT, timeout: 10_000 }); } catch { return { repo: false, files: [] }; }
    const out = await run('git', ['-c', 'core.quotepath=off', 'status', '--porcelain=v1', '-uall'], { cwd: PROJECT, timeout: 30_000 }).catch(() => '');
    const files = out.split('\n').filter(Boolean).map(l => {
      const path = l.slice(3).replace(/^.* -> /, '').replace(/^"|"$/g, '');
      const x = l.slice(0, 2);
      return { path, status: x.includes('D') ? 'deleted' : x === '??' || x.includes('A') ? 'new' : 'changed', secret: isSecret(path) };
    }).filter(f => !f.path.startsWith('.lab/build/'));
    return { repo: true, files };
  }
  // Secret files in commits that a push would upload (committed earlier, outside the lab). Leaving them out of
  // the new commit is not enough: git uploads the whole history, so the push must stop until they are removed.
  async function secretsInUnpushedHistory() {
    const log = await run('git', ['-c', 'core.quotepath=off', 'log', 'HEAD', '--not', '--remotes', '--name-only', '--format='], { cwd: PROJECT, timeout: 60_000 }).catch(() => '');
    return [...new Set(log.split('\n').map(l => l.trim()).filter(f => f && isSecret(f)))];
  }
  async function trackedSecrets() {
    const files = await run('git', ['-c', 'core.quotepath=off', 'ls-files'], { cwd: PROJECT, timeout: 30_000 }).catch(() => '');
    return files.split('\n').filter(f => f && isSecret(f));
  }
  async function gitPush(message, who, only) {
    let out = '';
    try { await run('git', ['rev-parse', '--is-inside-work-tree'], { cwd: PROJECT, timeout: 10_000 }); }
    catch { await run('git', ['init', '-q'], { cwd: PROJECT, timeout: 30_000 }); out += 'Started a git repository in the project.\n'; }
    try {
      if (Array.isArray(only) && only.length) {
        // Only the files the user ticked: unstage anything else first.
        await run('git', ['reset', '-q'], { cwd: PROJECT, timeout: 30_000 }).catch(() => {});
        await run('git', ['add', '-A', '--', ...only.map(String)], { cwd: PROJECT, timeout: 60_000 });
      }
      else if (Array.isArray(only)) return { ok: false, output: 'No files chosen to push.' };
      else await run('git', ['add', '-A'], { cwd: PROJECT, timeout: 60_000 });
      const staged = (await run('git', ['-c', 'core.quotepath=off', 'diff', '--cached', '--name-only'], { cwd: PROJECT, timeout: 30_000 })).split('\n').filter(Boolean);
      const secrets = staged.filter(isSecret);
      if (secrets.length) {
        await run('git', ['reset', '-q', '--', ...secrets], { cwd: PROJECT, timeout: 30_000 });
        out += `Left out ${secrets.length} file${secrets.length > 1 ? 's' : ''} that may hold keys or passwords: ${secrets.join(', ')}. Add them to .gitignore.\n`;
        emit('issue', `Did not push ${secrets.join(', ')}: may hold keys or passwords`, who);
      }
      out += await run('git', ['commit', '-m', message || 'Update from device lab'], { cwd: PROJECT, timeout: 60_000 });
    } catch (e) { if (!/nothing (added )?to commit/.test(e.stdout + e.message)) return { ok: false, output: out + e.message }; out += 'Nothing new to commit.\n'; }
    const leaks = await secretsInUnpushedHistory();
    if (leaks.length) {
      emit('issue', `Did not push: ${leaks.join(', ')} ${leaks.length > 1 ? 'are' : 'is'} in a commit that would be uploaded`, who);
      return { ok: false, output: `${out}Not pushed. ${leaks.join(', ')} ${leaks.length > 1 ? 'are' : 'is'} in commits that are not on GitHub yet, and may hold keys or passwords; pushing would upload ${leaks.length > 1 ? 'them' : 'it'} with the history. Remove ${leaks.length > 1 ? 'them' : 'it'} from those commits first (for the last commit only: git rm --cached <file>, then git commit --amend; for older commits, rewrite them or start a fresh branch), add ${leaks.length > 1 ? 'them' : 'it'} to .gitignore, and push again.` };
    }
    const already = await trackedSecrets();
    if (already.length) out += `Note: ${already.join(', ')} ${already.length > 1 ? 'were' : 'was'} pushed before Device lab and ${already.length > 1 ? 'are' : 'is'} still in the repo. Changes to ${already.length > 1 ? 'them' : 'it'} are never pushed, but treat any keys in ${already.length > 1 ? 'them' : 'it'} as public: replace them, then run git rm --cached on the file.\n`;
    // A new app has no GitHub repo yet: create a private one with GitHub CLI (if signed in) and push to it.
    let hasOrigin = true;
    try { await run('git', ['remote', 'get-url', 'origin'], { cwd: PROJECT, timeout: 10_000 }); } catch { hasOrigin = false; }
    // Signed in with GitHub in Device lab: make the repo and push with that login, no GitHub CLI needed.
    if (GH_TOKEN) {
      const origin = hasOrigin ? (await run('git', ['remote', 'get-url', 'origin'], { cwd: PROJECT, timeout: 10_000 })).trim() : '';
      if (!hasOrigin || github.isGitHubHttps(origin)) {
        const env = { ...process.env, ...github.gitAuthEnv(GH_TOKEN) };
        let made = '';
        try {
          if (!hasOrigin) {
            const name = basename(PROJECT).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-app';
            made = await github.createRepo(GH_TOKEN, name);
            await run('git', ['remote', 'add', 'origin', github.remoteUrl(made)], { cwd: PROJECT, timeout: 10_000 });
            out += `Using GitHub repo ${made} (private).\n`;
          }
          out += await run('git', ['push', '-u', 'origin', 'HEAD'], { cwd: PROJECT, timeout: 180_000, env });
        } catch (e) {
          const msg = String(e.message).replace(/AUTHORIZATION: basic \S+/gi, 'AUTHORIZATION: ***');
          const why = /403|denied|not found|404/i.test(msg) ? ` Your GitHub login (@${GH_LOGIN}) may not have access to this repo.` : '';
          emit('issue', `Push to GitHub failed.${why}`, who);
          return { ok: false, output: out + msg };
        }
        const sha = await git(['rev-parse', '--short', 'HEAD']);
        const url = made ? github.remoteUrl(made).replace(/\.git$/, '') : origin.replace(/\.git$/, '');
        emit('ok', `${made ? 'Made a private GitHub repo and pushed' : 'Pushed to GitHub'} · ${url} · ${sha}`, who);
        return { ok: true, output: `${out}\nPushed ${sha} to ${url}${made ? " (private)" : ""} as @${GH_LOGIN}.` };
      }
    }
    if (!hasOrigin) {
      try {
        await run('gh', ['auth', 'status'], { cwd: PROJECT, timeout: 15_000 });
      } catch {
        emit('issue', 'Push needs GitHub: press "Sign in with GitHub" in the Device lab window', who);
        return { ok: false, output: out + 'This app has no GitHub repo yet. Ask the user to press "Sign in with GitHub" in the Device lab window (section 2), then push again and a private repo is made in their account.' };
      }
      try {
        out += await run('gh', ['repo', 'create', basename(PROJECT), '--private', '--source', '.', '--remote', 'origin', '--push'], { cwd: PROJECT, timeout: 180_000 });
        const url = (await run('gh', ['repo', 'view', '--json', 'url', '-q', '.url'], { cwd: PROJECT, timeout: 30_000 })).trim();
        emit('ok', `Made a private GitHub repo and pushed · ${url}`, who);
        return { ok: true, output: `${out}\nCreated ${url} (private) and pushed.` };
      } catch (e) { emit('issue', 'Could not create the GitHub repo', who); return { ok: false, output: out + e.message }; }
    }
    try { out += await run('git', ['push'], { cwd: PROJECT, timeout: 120_000 }); }
    catch (e) {
      if (/no upstream|set-upstream/.test(e.message)) {
        try { out += await run('git', ['push', '-u', 'origin', 'HEAD'], { cwd: PROJECT, timeout: 120_000 }); }
        catch (e2) { emit('issue', 'Push to GitHub failed', who); return { ok: false, output: out + e2.message }; }
      } else { emit('issue', 'Push to GitHub failed', who); return { ok: false, output: out + e.message }; }
    }
    const sha = await git(['rev-parse', '--short', 'HEAD']);
    emit('ok', `Pushed to GitHub · ${await git(['branch', '--show-current'])} · ${sha}`, who);
    return { ok: true, output: `${out}\nPushed ${sha}.` };
  }

  async function status() {
    const av = await availability();
    return {
      lab: true, version: VERSION, github: GH_LOGIN || null, helperDir: HERE, mock: opt.mock, phones: PHONES, project: PROJECT, projectName: basename(PROJECT), kind: config().kind,
      paused: state.paused, agent: state.agent, pending: state.pending.length, web: web.status(), remote: lab.remote?.status() || null,
      available: Object.fromEntries(Object.entries(av).map(([p, a]) => [p, a.ok])),
      notes: Object.fromEntries(Object.entries(av).map(([p, a]) => [p, a.note || ''])),
      devices: (await devices()).map(({ id, platform, name, w, h, booted }) => ({ id, platform, name, w, h, booted })),
    };
  }

  const lab = { version: VERSION, web, openWebsite, startFromTemplate, listTemplates, state, emit, waitFor, config, driver, invalidate, device, boot, stopAll, phones: PHONES, screenshots, noteAgent, takePending, saveNote, remember, writeBrief, memoryText, context, installAndLaunch, openUrl, buildAndRun, gitPush, status };
  roomHost = createRoomHost({ project: PROJECT, web, state, emit, files: { brief: BRIEF, notes: NOTES, memoryText } });
  roomHost.load().catch(() => {});
  lab.room = roomHost;
  lab.pr = createPullRequests({ project: PROJECT, run, git, gitPush, web, emit, token: GH_TOKEN, github });
  const mcp = createMcp(lab);
  const remote = createRemote(lab, mcp);
  lab.remote = remote;

  // ---------- HTTP ----------
  const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
  const send = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const readBody = req => new Promise((ok, bad) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 2_000_000) { bad(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => ok(s)); req.on('error', bad);
  });
  const fmtPoint = (d, nx, ny) => `(${Math.round(nx * d.w)}, ${Math.round(ny * d.h)}) of ${d.w}x${d.h}`;

  const server = http.createServer(async (req, res) => {
    try {
      // Only this Mac may talk to the lab: block other sites in the browser (DNS rebinding, cross-site requests).
      if (!LOCAL.test(req.headers.host || '')) return send(res, 403, { error: 'Host not allowed' });
      const origin = req.headers.origin;
      if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)) return send(res, 403, { error: 'Origin not allowed' });
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;

      if (p === '/mcp') {
        const r = await mcp.handle(req, req.method === 'POST' ? await readBody(req) : '');
        res.writeHead(r.status, r.headers); return res.end(r.body);
      }
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return send(res, 200, await readFile(join(HERE, 'ui/index.html')), 'text/html; charset=utf-8');
      if (req.method === 'GET' && p.startsWith('/templates/')) { const f = templateFile(p); return f ? send(res, 200, await readFile(f), /\.html$/.test(f) ? 'text/html; charset=utf-8' : /\.css$/.test(f) ? 'text/css' : /\.svg$/.test(f) ? 'image/svg+xml' : 'application/octet-stream') : send(res, 404, { error: 'not found' }); }
      if (req.method === 'GET' && p === '/api/templates') return send(res, 200, { templates: listTemplates() });
      if (req.method === 'GET' && p === '/room.js') return send(res, 200, await readFile(join(HERE, 'ui/room.js')), 'text/javascript; charset=utf-8');
      if (req.method === 'GET' && p === '/api/room') { const r = await roomHost.get(); return send(res, 200, r ? { code: r.code, hostKey: r.hostKey } : {}); }
      if (req.method === 'GET' && p === '/stream') return send(res, 200, await readFile(join(HERE, 'ui/stream.html')), 'text/html; charset=utf-8');
      if (req.method === 'GET' && p === '/watch') return send(res, 200, await readFile(join(HERE, '../web/watch.html')), 'text/html; charset=utf-8');
      if (req.method === 'GET' && p === '/api/remote') return send(res, 200, remote.status());
      if (req.method === 'GET' && p === '/api/status') return send(res, 200, await status());
      if (req.method === 'GET' && p === '/api/changes') return send(res, 200, await changes());
      if (req.method === 'GET' && p === '/api/steps') return send(res, 200, { steps: await steps.list() });
      if (req.method === 'GET' && p === '/api/steps/diff') { try { return send(res, 200, { diff: await steps.diff(url.searchParams.get('id')) }); } catch (e) { return send(res, 400, { error: e.message }); } }
      if (req.method === 'GET' && p === '/api/memory') return send(res, 200, { text: await memoryText(), brief: existsSync(BRIEF) ? await readFile(BRIEF, 'utf8') : '' });
      if (req.method === 'POST' && p === '/api/brief') { const b = JSON.parse((await readBody(req)) || '{}'); await writeBrief(b.text, 'You'); return send(res, 200, { ok: true }); }
      // Used by channel.mjs: waits until a wall message newer than ?after arrives and is still unread.
      if (req.method === 'GET' && p === '/api/inbox') {
        const after = Number(url.searchParams.get('after') || 0);
        const fresh = () => state.pending.filter(m => m.n > after);
        await waitFor(() => fresh().length > 0, Math.min(Number(url.searchParams.get('wait') || 25), 50) * 1000);
        return send(res, 200, { received: state.received, messages: fresh() });
      }
      if (req.method === 'GET' && p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        for (const e of state.events.slice(-60)) res.write(`data: ${JSON.stringify(e)}\n\n`);
        state.clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
        req.on('close', () => { clearInterval(ping); state.clients.delete(res); });
        return;
      }
      if (req.method === 'GET' && p.startsWith('/screen/')) {
        const id = decodeURIComponent(p.slice(8));
        let d;
        try { d = await device(id); } catch { return send(res, 404, placeholder(390, 844, 'Unknown device'), 'image/svg+xml'); }
        if (!d.booted) return send(res, 200, placeholder(d.w, d.h, 'Off', 'Press Start or ask your AI to call boot_devices'), 'image/svg+xml');
        try { const s = await capture(d); return send(res, 200, s.data, s.type); }
        catch (e) { return send(res, 200, placeholder(d.w, d.h, 'Starting…', e.message.slice(0, 160)), 'image/svg+xml'); }
      }
      if (req.method !== 'POST') return send(res, 404, { error: 'Not found' });

      const b = JSON.parse((await readBody(req)) || '{}');
      if (p === '/api/room') { try { const r = await roomHost.create(); return send(res, 200, { code: r.code, hostKey: r.hostKey }); } catch (e) { return send(res, 502, { error: `Could not reach the group chat server: ${e.message}` }); } }
      if (p === '/api/room/share') { try { return send(res, 200, { ok: true, ...(await roomHost.share()) }); } catch (e) { return send(res, 502, { error: e.message }); } }
      if (p === '/api/remote') { try { return send(res, 200, b.on ? await remote.start() : await remote.stop()); } catch (e) { return send(res, 502, { error: e.message }); } }
      if (p === '/api/remote/new') { try { return send(res, 200, await remote.rotate()); } catch (e) { return send(res, 502, { error: e.message }); } }
      if (p === '/api/watch-link') { state.watchLink = /^https:\/\//.test(String(b.url || '')) ? String(b.url) : null; return send(res, 200, { ok: true }); }
      if (p === '/api/room/leave') { await roomHost.leave(); return send(res, 200, { ok: true }); }
      if (p === '/api/steps/restore') {
        const r = await steps.restore(b.id, 'You');
        emit('user', `Went back to: ${r.label}`);
        queue(`The user went back to an earlier step on the timeline: "${r.label}". The project's files now match that step (${r.changed} file${r.changed === 1 ? '' : 's'} changed${r.removed.length ? `, removed ${r.removed.slice(0, 8).join(', ')}` : ''}). Don't redo the undone changes unless the user asks. Re-read any file before editing it.`);
        return send(res, 200, { ok: true, ...r });
      }
      if (p === '/api/templates/use') { try { return send(res, 200, { ok: true, ...(await startFromTemplate(b.id, !!b.replace, 'You')) }); } catch (e) { return send(res, 200, { ok: false, error: e.message }); } }
      if (p === '/api/website/start') { try { return send(res, 200, { ok: true, web: await web.start() }); } catch (e) { return send(res, 200, { ok: false, error: e.message }); } }
      if (p === '/api/website/stop') { web.stop(); emit('user', 'Stopped the website'); return send(res, 200, { ok: true }); }
      if (p === '/api/website/phones') { try { return send(res, 200, { ok: true, text: await openWebsite(b.platform, b.path || '/') }); } catch (e) { return send(res, 200, { ok: false, error: e.message }); } }
      if (p === '/api/boot') { await boot(b.platform); return send(res, 200, { ok: true }); }
      if (p === '/api/stop') { await stopAll(); return send(res, 200, { ok: true }); }
      if (p === '/api/tap') { const d = await device(b.id); await driver(d.platform).tapNorm(d.raw, +b.nx, +b.ny); shots.delete(d.id); return send(res, 200, { ok: true }); }
      if (p === '/api/inspect') { const d = await device(b.id); const element = await driver(d.platform).inspect(d.raw, +b.nx, +b.ny).catch(() => null); return send(res, 200, { element }); }
      if (p === '/api/feedback' && b.web) {
        const el = b.element || {};
        const v = web.views[b.web.view] || {};
        const what = [el.components?.length ? `component ${el.components.join(' < ')}` : '', `<${el.tag || 'element'}>${el.text ? ` "${el.text}"` : ''}`, el.selector ? `(selector ${el.selector})` : '', el.file ? `in ${el.file}` : ''].filter(Boolean).join(' ');
        const msg = `On the website (${b.web.view || 'desktop'} view, ${v.w || b.web.vw}px wide, page ${b.web.path || '/'}) the user clicked ${what} and asked: ${String(b.text).trim()}. Its current style: color ${el.color}, background ${el.background}, font ${el.font}. Change it in the code, then check the desktop, tablet and phone views with website_screenshot.`;
        queue(msg);
        remember('request', `Website ${b.web.path || '/'}, ${el.components?.[0] || `<${el.tag}>`} ${el.text ? `"${String(el.text).slice(0, 40)}"` : ''}: ${String(b.text).trim()}`, 'User').catch(() => {});
        emit('user', `${el.components?.[0] || el.text?.slice(0, 40) || `<${el.tag}>`} on the website: ${String(b.text).trim()}`);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/feedback') {
        const d = await device(b.id);
        const el = b.element;
        const what = el ? `${el.type || 'element'}${el.label ? ` "${el.label}"` : ''}${el.id ? ` (id ${el.id})` : ''}` : 'a spot';
        const msg = `On ${d.name} the user clicked ${what} at ${fmtPoint(d, +b.nx, +b.ny)} and asked: ${String(b.text).trim()}. Change it in the code, then check every device size.`;
        queue(msg);
        remember('request', `On ${d.name}, ${what}: ${String(b.text).trim()}`, 'User').catch(() => {});
        emit('user', `${el?.label || el?.type || 'This spot'} on ${d.name}: ${String(b.text).trim()}`);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/steer') { const t = String(b.text || '').trim(); if (t) { queue(t); emit('user', t); remember('request', t, 'User').catch(() => {}); } return send(res, 200, { ok: true }); }
      if (p === '/api/pause') { state.paused = !!b.paused; emit('user', state.paused ? 'Paused the AI' : 'Resumed the AI'); return send(res, 200, { ok: true, paused: state.paused }); }
      if (p === '/api/pr') { try { return send(res, 200, await lab.pr.open({ title: b.message, body: b.body, files: Array.isArray(b.files) ? b.files : undefined, who: 'You' })); } catch (e) { return send(res, 200, { ok: false, output: e.message }); } }
      if (p === '/api/push') { const r = await gitPush(b.message, 'You', Array.isArray(b.files) ? b.files : undefined); return send(res, 200, r); }
      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  });

  // One failed background job (a screenshot, a phone that stopped) must not take the whole lab down.
  process.on('unhandledRejection', e => { console.error(`[${new Date().toISOString()}] unhandled:`, e?.stack || e); emit('issue', `Background error: ${String(e?.message || e).slice(0, 200)}`); });
  process.on('uncaughtException', e => { console.error(`[${new Date().toISOString()}] uncaught:`, e?.stack || e); emit('issue', `Error: ${String(e?.message || e).slice(0, 200)}`); });
  server.listen(PORT, '127.0.0.1', () => {
    emit('system', `Device lab started for ${basename(PROJECT)}${opt.mock ? ' with mock devices' : ''}`);
    remote.resume().catch(e => console.error('remote:', e.message));
    console.log(`\n  Device lab is running${opt.mock ? ' (mock devices)' : ''}\n  Wall:  http://127.0.0.1:${PORT}\n  Website preview: http://127.0.0.1:${PORT + 1}\n  MCP:   http://127.0.0.1:${PORT}/mcp\n  Project: ${PROJECT}\n\n  Claude Code:  claude mcp add --transport http device-lab http://127.0.0.1:${PORT}/mcp\n  Codex / Antigravity (stdio):  node ${join(HERE, 'mcp-stdio.mjs')}\n`);
  });
  server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Is the lab already running? Use --port to pick another.` : e.message); process.exit(1); });
}
