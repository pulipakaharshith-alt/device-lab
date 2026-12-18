// iPhone simulators through Xcode's `xcrun simctl`. Taps, typing and element lookup use Meta's idb when installed.
import { run, which, viaTempFile, pngSize, sleep } from './util.mjs';

const PREFIX = 'Lab · ';
// Screen sizes in points. Order matters: "Pro Max" before "Pro".
const POINTS = [
  [/SE/, 375, 667], [/Pro Max|Plus/, 440, 956], [/Air/, 420, 912], [/\d+e\b/, 390, 844],
  [/Pro/, 402, 874], [/iPad mini/, 744, 1133], [/iPad/, 820, 1180], [/iPhone/, 393, 852],
];
// The four iPhones the lab creates: smallest, regular, Pro, Pro Max.
const SLOTS = [/^iPhone SE/, /^iPhone \d+$/, /^iPhone \d+ Pro$/, /^iPhone \d+ Pro Max$/];

const points = name => { const m = POINTS.find(([re]) => re.test(name)); return m ? { w: m[1], h: m[2] } : { w: 393, h: 852 }; };
const num = s => { const m = String(s).match(/(\d+)(?:st|nd|rd|th)? generation|iPhone (\d+)/); return m ? Number(m[1] || m[2]) : 0; };
const simctl = (args, opts) => run('xcrun', ['simctl', ...args], opts);

export function createIos({ emit, onReady }) {
  let idb;
  const sizes = new Map(); // udid -> points measured by idb
  const hasIdb = async () => (idb ??= await which('idb'));
  const needIdb = async () => {
    if (!(await hasIdb())) throw new Error('Taps and element lookup on iPhone need idb. Install it once: brew tap facebook/fb && brew install idb-companion && pip3 install fb-idb');
  };

  async function available() {
    if (process.platform !== 'darwin') return { ok: false, note: 'iPhone simulators need a Mac with Xcode.' };
    try { await run('xcrun', ['--find', 'simctl'], { timeout: 10_000 }); return { ok: true }; }
    catch { return { ok: false, note: 'Install Xcode from the App Store, open it once, then run: xcode-select -s /Applications/Xcode.app' }; }
  }

  async function all() {
    const j = JSON.parse(await simctl(['list', 'devices', '-j']));
    return Object.values(j.devices).flat().filter(d => d.isAvailable !== false);
  }

  async function list() {
    const devs = (await all()).filter(d => d.name.startsWith(PREFIX));
    return devs.map(d => {
      const model = d.name.slice(PREFIX.length);
      const p = sizes.get(d.udid) || points(model);
      return { id: d.udid, name: model, w: p.w, h: p.h, booted: d.state === 'Booted' };
    }).sort((a, b) => a.w - b.w || a.h - b.h);
  }

  /** Creates the four lab iPhones on the newest iOS runtime, once. */
  async function setup() {
    const existing = await list();
    if (existing.length >= 4) return;
    const allTypes = JSON.parse(await simctl(['list', 'devicetypes', '-j'])).devicetypes;
    const iphoneIds = new Set(allTypes.filter(t => /^iPhone/.test(t.name)).map(t => t.identifier));
    const iphonesOn = r => Array.isArray(r.supportedDeviceTypes) && r.supportedDeviceTypes.length
      ? r.supportedDeviceTypes.filter(t => iphoneIds.has(t.identifier)).length : iphoneIds.size;
    // Some Xcode betas also ship a runtime for one new model only (e.g. iOS-27-2-iPhone19-4).
    // Prefer runtimes that support several iPhones, then the newest version.
    const rt = JSON.parse(await simctl(['list', 'runtimes', '-j'])).runtimes
      .filter(r => r.isAvailable && /iOS/.test(r.name))
      .map(r => ({ r, n: iphonesOn(r) }))
      .sort((a, b) => (b.n >= 3) - (a.n >= 3) || String(b.r.version).localeCompare(String(a.r.version), undefined, { numeric: true }) || b.n - a.n)[0]?.r;
    if (!rt) throw new Error('No iOS simulator runtime installed. In Xcode open Settings > Components and install the iOS platform.');
    let types = allTypes;
    if (Array.isArray(rt.supportedDeviceTypes) && rt.supportedDeviceTypes.length) {
      const ok = new Set(rt.supportedDeviceTypes.map(t => t.identifier));
      types = allTypes.filter(t => ok.has(t.identifier));
      if (!types.some(t => /^iPhone/.test(t.name))) types = allTypes; // lists disagree: trust Xcode's
    }
    const iphones = types.filter(t => /^iPhone/.test(t.name));
    // Prefer one per slot (newest generation); fill any gaps with other iPhones of a size not yet chosen.
    const picked = [];
    for (const re of SLOTS) {
      const t = iphones.filter(x => re.test(x.name) && !picked.includes(x)).sort((a, b) => num(b.name) - num(a.name))[0];
      if (t) picked.push(t);
    }
    const sizeKey = t => { const p = points(t.name); return `${p.w}x${p.h}`; };
    for (const t of [...iphones].sort((a, b) => num(b.name) - num(a.name))) {
      if (picked.length >= 4) break;
      if (!picked.some(x => sizeKey(x) === sizeKey(t))) picked.push(t);
    }
    if (!picked.length) {
      throw new Error(`Could not find iPhone models for ${rt.name}. Xcode lists: ${types.map(t => t.name).slice(0, 12).join(', ') || 'none'}. In Xcode open Settings > Components and install the iOS platform.`);
    }
    if (existing.length >= picked.length) return;
    // An earlier, smaller set (e.g. made on a one-device runtime): replace it with the full one.
    for (const d of existing) {
      await simctl(['shutdown', d.id]).catch(() => {});
      await simctl(['delete', d.id]).catch(() => {});
    }
    const errors = [];
    for (const t of picked) {
      try {
        await simctl(['create', PREFIX + t.name, t.identifier, rt.identifier]);
        emit('system', `Created simulator ${t.name} (${rt.name})`);
      } catch (e) { errors.push(`${t.name}: ${e.message.split('\n')[0]}`); }
    }
    if (!(await list()).length) throw new Error(`Could not create iPhone simulators on ${rt.name}. ${errors.join('; ')}`);
  }

  /** Waits until a simulator has finished starting (starts it first if it is off). */
  const ready = (id, start = false) => simctl(['bootstatus', id, ...(start ? ['-b'] : [])], { timeout: 300_000 });

  /**
   * Starts the given lab iPhones (all if no ids) one after another: the first is waited for, the rest start in
   * the background so the AI can begin. Each one gets the app once it is ready (see onReady in lab.mjs).
   */
  async function boot(ids) {
    await setup();
    let devs = await list();
    if (!devs.length) throw new Error('No lab iPhones exist. Open Xcode > Settings > Components and make sure an iOS simulator is installed.');
    if (ids) devs = devs.filter(d => ids.includes(d.id));
    const off = devs.filter(d => !d.booted);
    const startOne = async d => {
      emit('system', `Starting ${d.name}…`);
      await ready(d.id, true);
      emit('ok', `${d.name} is ready`);
      onReady?.('ios', d.id);
    };
    if (!off.length) return;
    await startOne(off[0]);
    (async () => {
      for (const d of off.slice(1)) {
        try { await startOne(d); } catch (e) { emit('issue', `${d.name} did not start: ${e.message.split('\n')[0]}`); }
      }
    })();
  }

  async function stop(id) { await simctl(['shutdown', id]).catch(() => {}); }

  async function shutdown() { for (const d of await list()) if (d.booted) await simctl(['shutdown', d.id]).catch(() => {}); }

  async function screenshot(id) {
    // Two-screen models (e.g. iPhone Duo) need the screen named; try the main one if the plain call fails.
    const png = await viaTempFile('s.png', f => simctl(['io', id, 'screenshot', '--type=png', f], { timeout: 20_000 })
      .catch(() => simctl(['io', id, 'screenshot', '--type=png', '--display=internal', f], { timeout: 20_000 })));
    return { type: 'image/png', data: png, size: pngSize(png) };
  }

  /** Screen size in points: idb tells the truth, the table is the fallback. */
  async function size(id) {
    if (sizes.has(id)) return sizes.get(id);
    if (await hasIdb()) {
      try {
        const tree = await describeAll(id);
        const f = tree[0]?.frame;
        if (f?.width) { const p = { w: Math.round(f.width), h: Math.round(f.height) }; sizes.set(id, p); return p; }
      } catch { /* fall through */ }
    }
    const d = (await list()).find(x => x.id === id);
    return d ? { w: d.w, h: d.h } : { w: 393, h: 852 };
  }

  /**
   * Runs an idb ui command. If the simulator's touch service did not answer (a stuck idb_companion is the usual
   * cause), restart idb's helper for this phone and try once more.
   */
  async function idbUi(id, args) {
    await needIdb();
    try { return await run('idb', ['ui', ...args, '--udid', id]); }
    catch (e) {
      if (!/liveness|dtuhidd|companion|connect/i.test(e.message)) throw e;
      emit('system', 'Restarting the iPhone touch helper…');
      await run('pkill', ['-f', `idb_companion.*${id}`]).catch(() => {});
      await run('idb', ['kill']).catch(() => {});
      await sleep(1500);
      try { return await run('idb', ['ui', ...args, '--udid', id]); }
      catch (e2) {
        throw new Error(`Taps are not reaching this iPhone: its touch service did not answer. Try: quit and reopen the Device lab app; if that does not help, restart this simulator (Stop all phones, then start again). Details: ${e2.message.split('\n').slice(-2).join(' ')}`);
      }
    }
  }
  async function tap(id, x, y) { await idbUi(id, ['tap', String(Math.round(x)), String(Math.round(y))]); }
  async function tapNorm(id, nx, ny) { const s = await size(id); return tap(id, nx * s.w, ny * s.h); }
  async function swipe(id, x1, y1, x2, y2) { await idbUi(id, ['swipe', ...[x1, y1, x2, y2].map(v => String(Math.round(v)))]); }
  async function type(id, text) { await idbUi(id, ['text', text]); }

  async function describeAll(id) {
    const out = await run('idb', ['ui', 'describe-all', '--udid', id, '--json']);
    const j = JSON.parse(out);
    return Array.isArray(j) ? j : [j];
  }
  const pick = e => e && ({
    label: e.AXLabel || e.title || e.AXValue || '',
    id: e.AXUniqueId || '',
    type: e.type || e.role_description || e.role || '',
    frame: e.frame ? { x: Math.round(e.frame.x), y: Math.round(e.frame.y), w: Math.round(e.frame.width), h: Math.round(e.frame.height) } : null,
  });

  async function inspect(id, nx, ny) {
    if (!(await hasIdb())) return null;
    const s = await size(id);
    const out = await run('idb', ['ui', 'describe-point', '--udid', id, '--json', String(Math.round(nx * s.w)), String(Math.round(ny * s.h))]);
    try { const j = JSON.parse(out); return pick(Array.isArray(j) ? j[0] : j); } catch { return null; }
  }

  async function tree(id) {
    await needIdb();
    const s = await size(id);
    const lines = (await describeAll(id)).map(pick).filter(e => e.label || e.id)
      .map(e => `${e.type || 'element'} "${e.label}"${e.id ? ` id=${e.id}` : ''}${e.frame ? ` at x=${e.frame.x} y=${e.frame.y} w=${e.frame.w} h=${e.frame.h}` : ''}`);
    return `Screen ${s.w}x${s.h} points. Tap coordinates use these points.\n` + lines.join('\n');
  }

  async function hasApp(id, bundle) { try { await simctl(['get_app_container', id, bundle], { timeout: 20_000 }); return true; } catch { return false; } }
  async function install(id, appPath) { await ready(id); await simctl(['install', id, appPath], { timeout: 180_000 }); }
  async function bundleId(appPath) {
    return (await run('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleIdentifier', `${appPath}/Info.plist`])).trim();
  }
  async function launch(id, appId) { await simctl(['launch', '--terminate-running-process', id, appId], { timeout: 60_000 }); }
  /**
   * Opens a link on the phone. The first time a link opens an app, iOS asks "Open in <app>?" and simctl reports a
   * failure while the question is up; with idb the lab taps Open itself.
   */
  async function openUrl(id, url) {
    await ready(id);
    let settled = false, failure = null;
    const opening = simctl(['openurl', id, url]).catch(e => { failure = e; }).finally(() => { settled = true; });
    let accepted = false;
    if (await hasIdb()) {
      for (let i = 0; i < 10 && !accepted; i++) {
        await sleep(600);
        let els = [];
        try { els = (await describeAll(id)).map(pick); } catch { /* screen busy */ }
        if (els.some(e => /^Open in /i.test(e.label))) {
          const btn = els.find(e => e.label === 'Open' && e.frame);
          if (btn) {
            await tap(id, btn.frame.x + btn.frame.w / 2, btn.frame.y + btn.frame.h / 2);
            emit('system', 'Tapped Open on "Open in …?" on the phone');
            accepted = true;
          }
        } else if (settled && !failure) break; // opened without asking
      }
    }
    await opening;
    if (failure && !accepted) {
      throw new Error(`iOS may be asking "Open in …?" on the phone: tap Open on the wall (Use app), then try again. (${failure.message.split('\n')[0]})`);
    }
  }
  async function logs(id, appId) {
    const pred = appId ? `subsystem CONTAINS "${appId.replace(/"/g, '')}" OR process CONTAINS "${appId.split('.').pop().replace(/"/g, '')}"` : 'messageType == error';
    return simctl(['spawn', id, 'log', 'show', '--last', '2m', '--style', 'compact', '--predicate', pred], { timeout: 30_000 });
  }

  return { platform: 'ios', available, list, prepare: setup, boot, stop, shutdown, hasApp, screenshot, tap, tapNorm, swipe, type, inspect, tree, install, bundleId, launch, openUrl, logs };
}
