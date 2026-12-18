// Android emulators through the Android SDK (adb + emulator). Runs them headless; screens are streamed as screenshots.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { run, sleep, pngSize } from './util.mjs';

const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
  join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
const bin = (rel, name) => (existsSync(join(SDK, rel)) ? join(SDK, rel) : name);
const ADB = bin('platform-tools/adb', 'adb');
const EMU = bin('emulator/emulator', 'emulator');
const AVD_HOME = process.env.ANDROID_AVD_HOME || join(homedir(), '.android/avd');

// The four devices `lab.mjs android:create` makes: small phone, regular, large, foldable.
export const LAB_DEVICES = [
  { name: 'Lab_Small_phone', ids: ['small_phone', 'pixel_4a', 'pixel_5', 'pixel_3a'] },
  { name: 'Lab_Pixel', ids: ['pixel_9', 'pixel_8', 'pixel_7', 'pixel_6'] },
  { name: 'Lab_Pixel_XL', ids: ['pixel_9_pro_xl', 'pixel_8_pro', 'pixel_7_pro', 'pixel_6_pro'] },
  { name: 'Lab_Foldable', ids: ['pixel_9_pro_fold', 'pixel_fold', '7.6in Foldable'] },
];

function avdConfig(name) {
  try {
    const ini = readFileSync(join(AVD_HOME, `${name}.avd`, 'config.ini'), 'utf8');
    const get = k => (ini.match(new RegExp(`^${k.replace(/\./g, '\\.')}\\s*=\\s*(.+)$`, 'm')) || [])[1]?.trim();
    const w = Number(get('hw.lcd.width')), h = Number(get('hw.lcd.height')), dpi = Number(get('hw.lcd.density')) || 420;
    const label = get('avd.ini.displayname') || name.replace(/_/g, ' ');
    if (w && h) return { pw: w, ph: h, dpi, label };
    return { label };
  } catch { return {}; }
}

export function createAndroid({ emit, onReady }) {
  const px = new Map(); // serial -> {w,h} pixels
  const adb = (serial, args, opts) => run(ADB, ['-s', serial, ...args], opts);

  async function available() {
    try { await run(ADB, ['version'], { timeout: 10_000 }); } catch { return { ok: false, note: 'Install Android Studio (it brings the Android SDK), or set ANDROID_HOME.' }; }
    try { await run(EMU, ['-version'], { timeout: 15_000 }); } catch { return { ok: false, note: 'The Android emulator is missing. In Android Studio open SDK Manager > SDK Tools and install Android Emulator.' }; }
    return { ok: true };
  }

  async function avds() {
    const out = await run(EMU, ['-list-avds'], { timeout: 15_000 });
    return out.split('\n').map(s => s.trim()).filter(s => /^[\w.-]+$/.test(s));
  }

  async function running() {
    const out = await run(ADB, ['devices'], { timeout: 10_000 });
    const serials = out.split('\n').map(l => l.split('\t')).filter(p => p[1] === 'device' && p[0].startsWith('emulator-')).map(p => p[0]);
    const map = new Map();
    for (const s of serials) {
      try { const name = (await adb(s, ['emu', 'avd', 'name'], { timeout: 5000 })).split('\n')[0].trim(); map.set(name, s); } catch { /* still starting */ }
    }
    return map;
  }

  async function labAvds() {
    const names = await avds();
    const lab = names.filter(n => n.startsWith('Lab_'));
    return (lab.length ? lab : names).slice(0, 4);
  }

  async function list() {
    const [names, on] = await Promise.all([labAvds(), running()]);
    return names.map(n => {
      const c = avdConfig(n);
      const scale = (c.dpi || 420) / 160;
      return { id: n, name: c.label || n, w: c.pw ? Math.round(c.pw / scale) : 412, h: c.ph ? Math.round(c.ph / scale) : 915, booted: on.has(n), serial: on.get(n) };
    }).sort((a, b) => a.w - b.w);
  }

  async function serial(id) {
    const s = (await running()).get(id);
    if (!s) throw new Error(`Android device ${id} is not running. Call boot_devices first.`);
    return s;
  }

  /**
   * Starts the given lab Android devices (all if no names) one after another: the first is waited for, the rest
   * start in the background. Snapshots are kept, so later starts take seconds instead of a cold boot.
   */
  async function boot(ids) {
    let names = await labAvds();
    if (!names.length) throw new Error('No Android virtual devices yet. Open the Device lab app and press Set up on Android.');
    if (ids) names = names.filter(n => ids.includes(n));
    const on = await running();
    const off = names.filter(n => !on.has(n));
    if (!off.length) return;
    const used = new Set([...on.values()].map(s => Number(s.split('-')[1])));
    let port = 5554;
    const startOne = async n => {
      while (used.has(port)) port += 2;
      used.add(port);
      const serial = `emulator-${port}`;
      const child = spawn(EMU, ['-avd', n, '-port', String(port), '-no-window', '-no-audio', '-no-boot-anim'], { detached: true, stdio: 'ignore' });
      child.unref();
      emit('system', `Starting Android ${n.replace(/^Lab_/, '').replace(/_/g, ' ')}…`);
      if (await waitBoot(serial, n)) onReady?.('android', n);
    };
    await startOne(off[0]);
    (async () => { for (const n of off.slice(1)) await startOne(n).catch(e => emit('issue', `${n} did not start: ${e.message}`)); })();
  }

  async function waitBoot(s, n) {
    for (let i = 0; i < 100; i++) {
      await sleep(3000);
      try { if ((await adb(s, ['shell', 'getprop', 'sys.boot_completed'], { timeout: 5000 })).trim() === '1') { emit('ok', `Android ${n.replace(/^Lab_/, '').replace(/_/g, ' ')} is ready`); return true; } }
      catch { /* not up yet */ }
    }
    emit('issue', `Android ${n} did not finish starting within 5 minutes`);
    return false;
  }

  async function stop(id) { const s = (await running()).get(id); if (s) await adb(s, ['emu', 'kill']).catch(() => {}); }

  async function shutdown() { for (const s of (await running()).values()) await adb(s, ['emu', 'kill']).catch(() => {}); }

  async function pixels(s) {
    if (px.has(s)) return px.get(s);
    const out = await adb(s, ['shell', 'wm', 'size']);
    const m = (out.match(/Override size: (\d+)x(\d+)/) || out.match(/Physical size: (\d+)x(\d+)/));
    const p = m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 1080, h: 2400 };
    px.set(s, p);
    return p;
  }

  async function screenshot(id) {
    const png = await adb(await serial(id), ['exec-out', 'screencap', '-p'], { binary: true, timeout: 20_000 });
    return { type: 'image/png', data: png, size: pngSize(png) };
  }

  async function tap(id, x, y) { await adb(await serial(id), ['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))]); }
  async function tapNorm(id, nx, ny) { const s = await serial(id); const p = await pixels(s); await adb(s, ['shell', 'input', 'tap', String(Math.round(nx * p.w)), String(Math.round(ny * p.h))]); }
  async function swipe(id, x1, y1, x2, y2) { await adb(await serial(id), ['shell', 'input', 'swipe', ...[x1, y1, x2, y2].map(v => String(Math.round(v))), '300']); }
  async function type(id, text) {
    const safe = text.replace(/([\\'"`$&|;<>()*?~#!{}[\]])/g, '\\$1').replace(/ /g, '%s');
    await adb(await serial(id), ['shell', 'input', 'text', safe]);
  }

  async function nodes(id) {
    const s = await serial(id);
    const out = await adb(s, ['exec-out', 'uiautomator', 'dump', '/dev/tty'], { timeout: 30_000 });
    const attr = (tag, k) => { const m = tag.match(new RegExp(`\\s${k}="([^"]*)"`)); return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'") : ''; };
    return (out.match(/<node [^>]*>/g) || []).map(tag => {
      const b = attr(tag, 'bounds').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
      return {
        label: attr(tag, 'text') || attr(tag, 'content-desc'), id: attr(tag, 'resource-id'),
        type: attr(tag, 'class').split('.').pop(), clickable: attr(tag, 'clickable') === 'true',
        frame: b ? { x: +b[1], y: +b[2], w: b[3] - b[1], h: b[4] - b[2] } : null,
      };
    }).filter(n => n.frame);
  }

  async function inspect(id, nx, ny) {
    const p = await pixels(await serial(id));
    const x = nx * p.w, y = ny * p.h;
    const hits = (await nodes(id)).filter(n => x >= n.frame.x && x <= n.frame.x + n.frame.w && y >= n.frame.y && y <= n.frame.y + n.frame.h)
      .sort((a, b) => a.frame.w * a.frame.h - b.frame.w * b.frame.h);
    const best = hits.find(n => n.label || n.id) || hits[0];
    return best ? { label: best.label, id: best.id, type: best.type, frame: best.frame } : null;
  }

  async function tree(id) {
    const p = await pixels(await serial(id));
    const lines = (await nodes(id)).filter(n => n.label || n.id || n.clickable)
      .map(n => `${n.type}${n.clickable ? ' (tappable)' : ''} "${n.label}"${n.id ? ` id=${n.id}` : ''} at x=${n.frame.x} y=${n.frame.y} w=${n.frame.w} h=${n.frame.h}`);
    return `Screen ${p.w}x${p.h} pixels. Tap coordinates use these pixels.\n` + lines.join('\n');
  }

  async function hasApp(id, pkg) { try { return /package:/.test(await adb(await serial(id), ['shell', 'pm', 'path', pkg], { timeout: 20_000 })); } catch { return false; } }
  async function install(id, apk) { await adb(await serial(id), ['install', '-r', apk], { timeout: 300_000 }); }
  async function launch(id, pkg) { await adb(await serial(id), ['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']); }
  async function openUrl(id, url) {
    const s = await serial(id);
    // A site on this Mac (localhost:3000): forward the port into the emulator so the same address works there.
    const m = String(url).match(/^https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/);
    if (m) await adb(s, ['reverse', `tcp:${m[1]}`, `tcp:${m[1]}`]).catch(() => {});
    await adb(s, ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url]);
  }
  async function logs(id, pkg) {
    const s = await serial(id);
    let args = ['logcat', '-d', '-t', '300'];
    if (pkg) { try { const pid = (await adb(s, ['shell', 'pidof', pkg])).trim(); if (pid) args = ['logcat', '-d', '-t', '300', `--pid=${pid}`]; } catch { /* app not running */ } }
    return adb(s, args, { timeout: 20_000 });
  }

  return { platform: 'android', available, list, boot, stop, shutdown, hasApp, screenshot, tap, tapNorm, swipe, type, inspect, tree, install, launch, openUrl, logs };
}

/** `lab.mjs android:create`: makes the four lab devices from an installed system image. */
// Screen specs for the four lab phones. The AVD files are written directly (no avdmanager), which needs no Java
// and avoids avdmanager's dependence on the emulator's hardware-properties.ini.
const SPECS = {
  Lab_Small_phone: { label: 'Small phone', device: 'small_phone', w: 720, h: 1280, dpi: 320 },
  Lab_Pixel: { label: 'Pixel 9', device: 'pixel_9', w: 1080, h: 2424, dpi: 420 },
  Lab_Pixel_XL: { label: 'Pixel 9 Pro XL', device: 'pixel_9_pro_xl', w: 1344, h: 2992, dpi: 480 },
  Lab_Foldable: { label: 'Pixel Fold (open)', device: 'pixel_fold', w: 1840, h: 2208, dpi: 420 },
};

export async function createAndroidDevices(log = console.log) {
  const arch = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
  const root = join(SDK, 'system-images');
  const images = [];
  if (existsSync(root)) {
    for (const api of readdirSync(root)) for (const tag of readdirSync(join(root, api))) {
      const dir = join(root, api, tag, arch);
      // A finished install has source.properties and system.img; a half-unpacked one (e.g. disk full) does not.
      if (existsSync(join(dir, 'source.properties')) && existsSync(join(dir, 'system.img'))) images.push({ api, tag, n: Number(api.replace(/\D/g, '')) || 0 });
    }
  }
  images.sort((a, b) => b.n - a.n || (a.tag === 'google_apis_playstore' ? -1 : 1));
  const img = images[0];
  if (!img) throw new Error(`No complete ${arch} Android system image found in ${root}. Delete that folder and press Set up again.`);
  mkdirSync(AVD_HOME, { recursive: true });
  for (const d of LAB_DEVICES) {
    const s = SPECS[d.name];
    const dir = join(AVD_HOME, `${d.name}.avd`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const config = {
      'AvdId': d.name,
      'avd.ini.displayname': s.label,
      'avd.ini.encoding': 'UTF-8',
      'abi.type': arch,
      'hw.cpu.arch': arch === 'arm64-v8a' ? 'arm64' : 'x86_64',
      'hw.cpu.ncore': '2',
      'hw.ramSize': '2048',
      'vm.heapSize': '256',
      'disk.dataPartition.size': '2G',
      'image.sysdir.1': `system-images/${img.api}/${img.tag}/${arch}/`,
      'tag.id': img.tag,
      'tag.display': img.tag === 'google_apis_playstore' ? 'Google Play' : 'Google APIs',
      'PlayStore.enabled': img.tag === 'google_apis_playstore' ? 'yes' : 'no',
      'hw.device.name': s.device,
      'hw.device.manufacturer': 'Google',
      'hw.lcd.width': String(s.w),
      'hw.lcd.height': String(s.h),
      'hw.lcd.density': String(s.dpi),
      'hw.keyboard': 'yes',
      'hw.gpu.enabled': 'yes',
      'hw.gpu.mode': 'auto',
      'hw.sdCard': 'no',
      'showDeviceFrame': 'no',
      'fastboot.forceColdBoot': 'no',
      'runtime.network.latency': 'none',
      'runtime.network.speed': 'full',
    };
    writeFileSync(join(dir, 'config.ini'), Object.entries(config).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
    writeFileSync(join(AVD_HOME, `${d.name}.ini`), `avd.ini.encoding=UTF-8\npath=${dir}\npath.rel=avd/${d.name}.avd\ntarget=${img.api}\n`);
    log(`Created ${d.name} (${s.label}, ${s.w}×${s.h}, ${img.api})`);
  }
}
