// Device lab for Mac: one window with the setup checklist, your app folder, AI connections and the phone link.
// Runs the helper as a child process with this app's own runtime, so users never need Node or a terminal.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, powerMonitor, powerSaveBlocker, safeStorage, shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import QRCode from 'qrcode';
import { fix, runChecks } from './checks.mjs';
import { agentStates, connectAgent } from './connect.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELPER = app.isPackaged ? join(process.resourcesPath, 'helper') : join(HERE, '../helper');
const CONFIG = JSON.parse(readFileSync(join(HERE, 'config.json'), 'utf8'));
const PORT = 4545;
const BASE = `http://127.0.0.1:${PORT}`;
const ctx = { appExe: process.execPath, bridge: join(HELPER, 'mcp-stdio.mjs'), channel: join(HELPER, 'channel.mjs') };

// Finder-launched apps get a bare PATH.
const nodeBins = home => { try { return readdirSync(join(home, '.nvm/versions/node')).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).slice(0, 1).map(v => join(home, '.nvm/versions/node', v, 'bin')); } catch { return []; } };
process.env.PATH = [join(homedir(), '.devicelab/idb/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...nodeBins(homedir()), join(homedir(), '.volta/bin'), join(homedir(), '.local/bin'), process.env.PATH || '/usr/bin:/bin'].join(':');

const prefsFile = () => join(app.getPath('userData'), 'prefs.json');
let prefs = {};
const savePrefs = () => writeFileSync(prefsFile(), JSON.stringify(prefs, null, 2));

let helper = null, helperLog = [], win = null, wall = null, streamer = null;

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

// Phones per platform. Each simulator needs about 1.5–2 GB of memory, so 8 GB Macs start with 2.
const MEM_GB = Math.round(totalmem() / 2 ** 30);
// A MacBook Air has no fan: several simulators make it hot and slow, so it starts with 1 phone and runs one
// platform at a time. The model name comes from system_profiler once at startup.
let MODEL = '';
execFile('system_profiler', ['SPHardwareDataType'], { timeout: 15_000 }, (_e, out) => { MODEL = (String(out || '').match(/Model Name:\s*(.+)/) || [])[1]?.trim() || ''; });
const isAir = () => /MacBook Air/i.test(MODEL);
const phones = () => [1, 2, 4].includes(prefs.phones) ? prefs.phones : (isAir() || MEM_GB <= 8 ? 1 : MEM_GB <= 16 ? 2 : 4);

function startHelper() {
  stopHelper();
  if (!prefs.project || !existsSync(prefs.project)) return;
  helperLog = [];
  helper = spawn(process.execPath, [join(HELPER, 'lab.mjs'), 'start', '--project', prefs.project, '--port', String(PORT), '--phones', String(phones()), ...(isAir() ? ['--one-platform'] : [])], {
    // The GitHub token goes to the helper for pushes; the helper removes it from its environment at start,
    // so dev servers and build commands it runs never see it.
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DEVICE_LAB_VERSION: app.getVersion(), ...(ghToken() ? { DEVICE_LAB_GH_TOKEN: ghToken(), DEVICE_LAB_GH_LOGIN: prefs.gh?.login || '' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Everything the helper prints also goes to ~/.devicelab/helper.log, so a crash can be looked at later.
  mkdirSync(join(homedir(), '.devicelab'), { recursive: true });
  const logFile = join(homedir(), '.devicelab', 'helper.log');
  const take = b => { helperLog.push(...String(b).split('\n').filter(Boolean)); helperLog = helperLog.slice(-200); try { appendFileSync(logFile, String(b)); } catch { /* disk full */ } };
  helper.stdout.on('data', take);
  helper.stderr.on('data', take);
  const started = Date.now();
  helper.on('exit', code => {
    send('helper', { running: false, code, log: helperLog.slice(-20) }); helper = null;
    // Came down on its own after running a while: start it again so the AI and the wall reconnect.
    if (Date.now() - started > 10_000) { take(`\n[${new Date().toISOString()}] helper exited (${code}); restarting\n`); setTimeout(startHelper, 1000); }
  });
  if (prefs.phone) setTimeout(startPhone, 1500);
}
function stopHelper() { if (helper) { helper.removeAllListeners('exit'); helper.kill(); helper = null; } }
async function helperUp() { try { return (await fetch(`${BASE}/api/status`)).ok; } catch { return false; } }

/* ---------- phone link (WebRTC, Mac to phone directly; Supabase only introduces them) ---------- */
// Two links: Watch (see the screens and the feed) and Drive (also tap, pause and message the AI). The Drive key
// never travels through the pairing server: the phone proves it has it over the encrypted peer-to-peer channel.
// Both stop working after a day, or at once with "New links".
const LINK_HOURS = 24;
function phoneLink(drive) { return `${CONFIG.watchUrl}#${prefs.phoneSecret}${drive ? `.${prefs.driveKey}` : ''}`; }
function newLinks() { prefs.phoneSecret = randomBytes(18).toString('base64url'); prefs.driveKey = randomBytes(18).toString('base64url'); prefs.phoneLinkAt = Date.now(); savePrefs(); }
const linksExpired = () => !prefs.phoneSecret || !prefs.driveKey || !prefs.phoneLinkAt || Date.now() - prefs.phoneLinkAt > LINK_HOURS * 3600_000;
setInterval(() => { if (prefs.phone && streamer && linksExpired()) { newLinks(); startPhone(); } }, 10 * 60_000).unref?.();
function startPhone() {
  if (!CONFIG.supabaseUrl || !CONFIG.supabaseAnonKey) throw new Error('Phone watching is not configured in this build (config.json).');
  if (linksExpired()) newLinks();
  prefs.phone = true; savePrefs();
  if (streamer && !streamer.isDestroyed()) streamer.close();
  streamer = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const h = new URLSearchParams({ secret: prefs.phoneSecret, drive: prefs.driveKey, url: CONFIG.supabaseUrl, key: CONFIG.supabaseAnonKey });
  if (CONFIG.turn) h.set('turn', JSON.stringify(CONFIG.turn));
  streamer.loadURL(`${BASE}/stream#${h}`);
  tellWatchLink();
}
function stopPhone() {
  if (streamer && !streamer.isDestroyed()) streamer.close();
  streamer = null;
  prefs.phone = false;
  newLinks(); // the old links stop working
  tellWatchLink();
}
// The helper hands the watch-only link to an AI that asks for it (get_watch_link), e.g. Claude on the user's phone.
async function tellWatchLink() {
  const url = prefs.phone && streamer ? phoneLink(false) : null;
  for (let i = 0; i < 20; i++) {
    try { await helperApi('/api/watch-link', { url }); return; } catch { await new Promise(r => setTimeout(r, 1000)); }
  }
}
async function helperApi(path, body) {
  const r = await fetch(BASE + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Device lab answered ${r.status}`);
  return j;
}

/* ---------- remote mode: Claude on the web or the phone uses this Mac's lab ---------- */
// While Remote mode is on the Mac stays awake (the display may sleep). With the lid closed it stays awake only
// when the user allowed it once (an administrator prompt installs a sudoers file that allows nothing but
// "pmset -a disablesleep 0/1"), the Mac is plugged in, above 20% battery and not hot. Every start, quit and a
// crash guard (a LaunchAgent that checks once a minute) turn it back off, so a closed Mac never stays awake by mistake.
const SUDOERS = '/etc/sudoers.d/device-lab';
const GUARD_LABEL = 'com.findvyb.devicelab.sleepguard';
const guardPath = () => join(homedir(), 'Library/LaunchAgents', `${GUARD_LABEL}.plist`);
let awakeId = null, lidApplied = false, remoteOn = false, battery = { at: 0, pct: null };
const lidAllowed = () => process.platform === 'darwin' && existsSync(SUDOERS);
function setDisableSleep(on) {
  execFile('/usr/bin/sudo', ['-n', '/usr/bin/pmset', '-a', 'disablesleep', on ? '1' : '0'], { timeout: 10_000 }, () => {});
  lidApplied = on;
}
function runAdmin(cmd) {
  return new Promise((res, rej) => execFile('/usr/bin/osascript', ['-e', `do shell script "${cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" with administrator privileges`], (e, _o, err) => {
    if (!e) return res();
    rej(new Error(/-128/.test(String(err)) ? 'Cancelled.' : 'macOS did not allow it. Try again.'));
  }));
}
async function allowLid(allow) {
  if (process.platform !== 'darwin') throw new Error('Only on a Mac.');
  if (!allow) {
    setDisableSleep(false);
    execFile('/bin/launchctl', ['unload', guardPath()], () => {});
    try { rmSync(guardPath(), { force: true }); } catch { /* gone */ }
    if (lidAllowed()) await runAdmin(`/usr/bin/pmset -a disablesleep 0; /bin/rm -f ${SUDOERS}`);
    return;
  }
  const user = process.env.USER || '';
  if (!/^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,63}$/.test(user)) throw new Error('Could not tell which account this is.');
  const dir = join(app.getPath('temp'), `device-lab-lid-${process.pid}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, 'device-lab');
  writeFileSync(tmp, `${user} ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1\n`);
  if (/['"\\$`\n]/.test(tmp)) throw new Error('Could not prepare the file.');
  try { await runAdmin(`/usr/sbin/visudo -cf '${tmp}' && /usr/bin/install -m 0440 -o root -g wheel '${tmp}' ${SUDOERS}`); }
  finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } }
  // The crash guard: once a minute, sleep is allowed again if Device Lab is not running or the Mac is on battery.
  const script = "if ! /usr/bin/pgrep -f 'Device Lab.app/Contents/MacOS/' >/dev/null || /usr/bin/pmset -g batt | /usr/bin/grep -q 'Battery Power'; then /usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0; fi";
  mkdirSync(dirname(guardPath()), { recursive: true });
  writeFileSync(guardPath(), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${GUARD_LABEL}</string>
  <key>AssociatedBundleIdentifiers</key><array><string>com.findvyb.devicelab</string></array>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>${script.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</string></array>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`);
  execFile('/bin/launchctl', ['load', guardPath()], () => {});
  lidApplied = false;
  keepAwake();
}
function batteryPct() {
  if (Date.now() - battery.at < 60_000) return battery.pct;
  battery.at = Date.now();
  execFile('/usr/bin/pmset', ['-g', 'batt'], { timeout: 5000 }, (_e, out) => { const m = String(out || '').match(/(\d+)%/); battery.pct = m ? Number(m[1]) : null; });
  return battery.pct;
}
const hot = () => { try { return ['serious', 'critical'].includes(powerMonitor.getCurrentThermalState()); } catch { return false; } };
function lidState() {
  const onBattery = powerMonitor.isOnBatteryPower();
  const pct = batteryPct();
  const why = !remoteOn ? 'Remote mode is off.' : !lidAllowed() ? 'Not allowed yet.' : onBattery ? 'On battery: closing the lid sleeps the Mac. Plug it in.' : pct !== null && pct <= 20 ? 'Battery is low: charge it above 20%.' : hot() ? 'The Mac is hot: it can sleep until it cools down.' : '';
  return { allowed: lidAllowed(), on: lidApplied, why, mac: process.platform === 'darwin' };
}
function keepAwake() {
  if (remoteOn && awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  if (!remoteOn && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
  if (!lidAllowed()) { lidApplied = false; return; }
  const pct = batteryPct();
  const want = remoteOn && !powerMonitor.isOnBatteryPower() && (pct === null || pct > 20) && !hot();
  if (want !== lidApplied) setDisableSleep(want);
}
async function readRemote() {
  try { const r = await helperApi('/api/remote'); remoteOn = !!r.on; return r; } catch { return null; }
}
setInterval(async () => { await readRemote(); keepAwake(); }, 10_000).unref?.();

/* ---------- IPC for the setup window ---------- */
/* ---------- GitHub sign-in (device flow: no password in the app, works for private repos) ---------- */
const GH = () => import(pathToFileURL(join(HELPER, 'github.mjs')).href);
const ghClientId = () => process.env.DEVICE_LAB_GH_CLIENT_ID || CONFIG.githubClientId || '';
// Reading the keychain can make macOS ask for the Mac's password, and the app waits until it is answered.
// So it is read once per run (and again only after a new sign-in), never on every refresh.
let ghCache = { enc: null, token: '' };
function ghToken() {
  if (!prefs.gh?.enc) return '';
  if (ghCache.enc !== prefs.gh.enc) {
    let token = '';
    try { token = safeStorage.decryptString(Buffer.from(prefs.gh.enc, 'base64')); } catch { /* denied or unreadable: sign in again */ }
    ghCache = { enc: prefs.gh.enc, token };
  }
  return ghCache.token;
}
let ghPending = null; // {userCode, uri, error}
async function ghLogin() {
  if (!ghClientId()) throw new Error('GitHub sign-in is not set up in this build (githubClientId in config.json).');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This Mac cannot store the GitHub login safely (keychain not available).');
  const gh = await GH();
  const login = await gh.startLogin(ghClientId());
  const mine = ghPending = { userCode: login.userCode, uri: login.uri };
  clipboard.writeText(login.userCode);
  shell.openExternal(login.uri);
  gh.waitForToken(ghClientId(), login, () => ghPending !== mine).then(async token => {
    const u = await gh.me(token);
    prefs.gh = { enc: safeStorage.encryptString(token).toString('base64'), login: u.login, name: u.name || u.login, at: Date.now() };
    ghCache = { enc: prefs.gh.enc, token };
    savePrefs(); ghPending = null;
    startHelper(); // the helper gets the login for pushes
    send('helper', { github: u.login });
  }).catch(e => { if (ghPending === mine) { ghPending = { error: e.message }; send('helper', { github: null }); } });
  return { userCode: login.userCode, uri: login.uri };
}
ipcMain.handle('ghLogin', () => ghLogin());
ipcMain.handle('ghCancel', () => { ghPending = null; return true; });
ipcMain.handle('ghLogout', () => { delete prefs.gh; savePrefs(); ghPending = null; startHelper(); return true; });
ipcMain.handle('ghRepos', async () => { const t = ghToken(); if (!t) throw new Error('Sign in with GitHub first.'); return (await GH()).repos(t); });

ipcMain.handle('state', async () => {
  const [checks, agents, up] = await Promise.all([runChecks(), agentStates(ctx), helperUp()]);
  let status = null;
  if (up) { try { status = await (await fetch(`${BASE}/api/status`)).json(); } catch { /* starting */ } }
  return {
    checks, agents, project: prefs.project || null, recent: (prefs.recent || []).filter(d => d !== prefs.project && existsSync(d)).map(d => ({ dir: d, name: basename(d) })), workDir: WORK, helper: { running: !!helper, up, kind: status?.kind, log: helperLog.slice(-8), other: status && prefs.project && (status.project !== prefs.project || status.mock) ? { project: status.project, mock: !!status.mock } : null },
    github: { configured: !!ghClientId(), login: prefs.gh && ghToken() ? prefs.gh.login : null, name: prefs.gh?.name || null, pending: ghPending, cli: !ghClientId() },
    phones: { n: phones(), memGb: MEM_GB, model: MODEL, air: isAir(), running: (status?.devices || []).filter(d => d.booted && d.platform !== 'mac').length },
    remote: up ? { ...(await readRemote() || {}), lid: lidState() } : null,
    phone: { on: !!(prefs.phone && streamer), configured: !!CONFIG.supabaseUrl, link: prefs.phone ? phoneLink(true) : null, watchLink: prefs.phone ? phoneLink(false) : null, expires: prefs.phoneLinkAt ? prefs.phoneLinkAt + LINK_HOURS * 3600_000 : null, qr: prefs.phone ? await QRCode.toDataURL(phoneLink(true), { margin: 1, width: 260 }) : null },
  };
});
ipcMain.handle('fix', (_e, id) => fix(id, line => send('progress', { id, line }), { shell, helperDir: HELPER }));
// Apps live in ~/Device Lab/<name> unless the user picks another folder.
const WORK = join(homedir(), 'Device Lab');
function useProject(dir) {
  prefs.project = dir;
  prefs.recent = [dir, ...(prefs.recent || []).filter(d => d !== dir)].slice(0, 6);
  savePrefs();
  startHelper();
  return dir;
}
const slug = s => String(s || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60);
function freeDir(name) {
  let dir = join(WORK, name), n = 2;
  while (existsSync(dir) && readdirSync(dir).length) dir = join(WORK, `${name}-${n++}`);
  return dir;
}
const git = (args, cwd, onLine) => new Promise(res => {
  const p = spawn('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  let out = '';
  const on = b => { out += b; for (const l of String(b).split(/[\r\n]+/)) if (l.trim()) onLine?.(l.trim()); };
  p.stdout.on('data', on); p.stderr.on('data', on);
  p.on('close', code => res({ ok: code === 0, out }));
  p.on('error', e => res({ ok: false, out: e.message }));
});

ipcMain.handle('pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose your app folder', message: 'Pick your app folder, or an empty folder for a new app.', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return useProject(r.filePaths[0]);
});
ipcMain.handle('use', (_e, dir) => { if (!(prefs.recent || []).includes(dir) || !existsSync(dir)) throw new Error('That folder is gone.'); return useProject(dir); });
ipcMain.handle('newApp', async (_e, name, about) => {
  const n = slug(name) || 'my-app';
  const dir = freeDir(n);
  mkdirSync(dir, { recursive: true });
  // What the user says the app is for becomes the project brief every AI reads first.
  if (String(about || '').trim()) { mkdirSync(join(dir, '.lab'), { recursive: true }); writeFileSync(join(dir, '.lab', 'brief.md'), `# ${String(name || n).trim()}\n\n${String(about).trim()}\n\n_Written by the user when the app was created. AIs: expand this with update_brief (who it is for, the problem, goals, style)._\n`); }
  if (!existsSync(join(dir, '.gitignore'))) writeFileSync(join(dir, '.gitignore'), 'node_modules/\n.lab/build/\n.lab/activity.jsonl\n.expo/\nbuild/\n.DS_Store\n');
  await git(['init', '-q'], dir);
  return useProject(dir);
});
ipcMain.handle('clone', async (_e, input) => {
  // Accepts https://github.com/owner/repo(.git), github.com/owner/repo, git@github.com:owner/repo.git or owner/repo.
  const m = String(input || '').trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:github\.com[/:]|git@github\.com:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (!m) throw new Error('Paste a GitHub link like github.com/you/your-app');
  const [, owner, repo] = m;
  const say = line => send('progress', { id: 'project', line });
  // Already cloned here? Reuse it.
  const existing = join(WORK, repo);
  if (existsSync(join(existing, '.git'))) {
    const r = await git(['remote', 'get-url', 'origin'], existing);
    if (r.ok && r.out.toLowerCase().includes(`${owner}/${repo}`.toLowerCase())) { say('Already on this Mac; pulling the latest…'); await git(['pull', '--ff-only'], existing, say); return useProject(existing); }
  }
  const dir = freeDir(repo);
  mkdirSync(WORK, { recursive: true });
  say(`Cloning ${owner}/${repo}…`);
  // Signed in with GitHub in Device lab: clone with that login (private repos work).
  const token = ghToken();
  if (token) {
    const authEnv = (await GH()).gitAuthEnv(token);
    const r = await new Promise(res => {
      const p = spawn('git', ['clone', '--progress', `https://github.com/${owner}/${repo}.git`, dir], { cwd: WORK, env: { ...process.env, ...authEnv } });
      let out = ''; const on = b => { out += b; for (const l of String(b).split(/[\r\n]+/)) if (l.trim()) say(l.trim()); };
      p.stdout.on('data', on); p.stderr.on('data', on); p.on('close', c => res({ ok: c === 0, out })); p.on('error', e => res({ ok: false, out: e.message }));
    });
    if (!r.ok) throw new Error(/not found|403|could not read/i.test(r.out) ? `Could not open ${owner}/${repo} with your GitHub login (@${prefs.gh.login}). Check the name, or that your account can see it.` : `Clone failed: ${r.out.slice(-300)}`);
    say('Done.');
    return useProject(dir);
  }
  // Use GitHub CLI only when it is installed and signed in; otherwise plain git.
  const gh = await new Promise(res => { const p = spawn('gh', ['auth', 'status'], { stdio: 'ignore' }); p.on('close', c => res(c === 0)); p.on('error', () => res(false)); });
  // gh uses the user's GitHub login (works for private repos); plain git uses the Mac's saved GitHub password.
  const r = gh
    ? await new Promise(res => { const p = spawn('gh', ['repo', 'clone', `${owner}/${repo}`, dir], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }); let out = ''; const on = b => { out += b; for (const l of String(b).split(/[\r\n]+/)) if (l.trim()) say(l.trim()); }; p.stdout.on('data', on); p.stderr.on('data', on); p.on('close', c => res({ ok: c === 0, out })); p.on('error', e => res({ ok: false, out: e.message })); })
    : await git(['clone', '--progress', `https://github.com/${owner}/${repo}.git`, dir], WORK, say);
  if (!r.ok) {
    const priv = /not found|authentication|could not read|403|terminal prompts disabled/i.test(r.out);
    throw new Error(priv ? `Could not open ${owner}/${repo}. If it is private, ${ghClientId() ? 'press "Sign in with GitHub" above first' : 'sign in to GitHub on this Mac first: install GitHub CLI (brew install gh) and run "gh auth login"'}, then try again.` : `Clone failed: ${r.out.slice(-300)}`);
  }
  say('Done.');
  return useProject(dir);
});
ipcMain.handle('connect', (_e, id) => connectAgent(ctx, id));
ipcMain.handle('phones', (_e, n) => { if (![1, 2, 4].includes(n)) return phones(); prefs.phones = n; savePrefs(); startHelper(); return n; });
ipcMain.handle('stopPhones', async () => { try { await fetch(`${BASE}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: '{}' }); return true; } catch { return false; } });
ipcMain.handle('phone', (_e, on) => { if (on) startPhone(); else stopPhone(); return true; });
ipcMain.handle('phoneNewLinks', () => { newLinks(); if (prefs.phone) startPhone(); return true; });
ipcMain.handle('wall', () => openWall());
ipcMain.handle('remote', async (_e, on) => { const r = await helperApi('/api/remote', { on: !!on }); remoteOn = !!r.on; keepAwake(); return r; });
ipcMain.handle('remoteNew', () => helperApi('/api/remote/new', {}));
ipcMain.handle('lid', async (_e, allow) => { await allowLid(!!allow); return lidState(); });
ipcMain.handle('copy', (_e, t) => { clipboard.writeText(String(t || '')); return true; });
ipcMain.handle('open', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });

function createWindow() {
  win = new BrowserWindow({
    width: 980, height: 820, minWidth: 420, title: 'Device lab', backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0c14' : '#ffffff',
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  // Links from the setup window (GitHub sign-in page) open in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.loadFile(join(HERE, 'setup.html'));
}

function openWall() {
  if (wall && !wall.isDestroyed()) { wall.focus(); return; }
  wall = new BrowserWindow({ width: 1400, height: 900, minWidth: 420, title: 'Device lab', backgroundColor: '#070810' });
  // "Open in browser", template previews and other links go to the user's browser, like any Mac app.
  wall.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wall.loadURL(BASE);
}

// The Mac menu bar: the standard menus every Mac app has, plus Device lab's own.
const SITE = 'https://findvyb.com/devicelab';
const REPO = 'https://github.com/pulipakaharshith-alt/device-lab';
function showSetup() { if (!win || win.isDestroyed()) createWindow(); else { win.show(); win.focus(); } }
function buildMenu() {
  app.setAboutPanelOptions({
    applicationName: 'Device Lab', applicationVersion: app.getVersion(), version: '',
    copyright: 'Copyright (c) 2026 UNYFO, Inc. Made by VYB.', website: SITE,
    credits: 'Watch your AI build your website live, at every screen size.',
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: 'about', label: 'About Device Lab' },
      { type: 'separator' },
      { label: 'Settings…', accelerator: 'Cmd+,', click: showSetup },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide', label: 'Hide Device Lab' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit', label: 'Quit Device Lab' },
    ] },
    { label: 'File', submenu: [
      { label: 'Open Device Wall', accelerator: 'Cmd+Shift+W', click: () => openWall() },
      { label: 'Setup and Projects', accelerator: 'Cmd+Shift+P', click: showSetup },
      { type: 'separator' },
      { role: 'close' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { role: 'reload' },
      ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { label: 'Device Lab Website', click: () => shell.openExternal(SITE) },
      { label: 'Guide', click: () => shell.openExternal(REPO + '/blob/main/docs/GUIDE.md') },
      { label: 'Report a Problem', click: () => shell.openExternal(REPO + '/issues/new/choose') },
      { type: 'separator' },
      { label: 'Get VYB', click: () => shell.openExternal('https://findvyb.com') },
    ] },
  ]));
}

app.whenReady().then(() => {
  buildMenu();
  try { prefs = JSON.parse(readFileSync(prefsFile(), 'utf8')); } catch { prefs = {}; }
  // Every start turns lid-closed awake off first, then decides again once Remote mode is known.
  if (lidAllowed()) setDisableSleep(false);
  createWindow();
  // Start the helper once the window has drawn, so a keychain question never leaves a blank window.
  win.webContents.once('did-finish-load', () => setTimeout(startHelper, 300));
  app.on('activate', () => { if (!win || win.isDestroyed()) createWindow(); else win.show(); });
  // Don't leave simulators running while the Mac sleeps: a full memory and disk at sleep time is risky on small Macs.
  powerMonitor.on('suspend', () => { fetch(`${BASE}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: '{}' }).catch(() => {}); });
});
app.on('window-all-closed', () => { /* keep running so the AI and the phone link stay connected; quit from the menu */ });
app.on('before-quit', () => {
  stopHelper();
  // Quitting always lets the Mac sleep again.
  if (awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
  if (lidAllowed()) setDisableSleep(false);
});
