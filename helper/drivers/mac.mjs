// Your Mac app, running natively on this Mac. The lab captures just its window and clicks inside it.
// Needs two macOS permissions for the terminal that runs the helper: Screen Recording and Accessibility.
import { basename } from 'node:path';
import { run, viaTempFile, pngSize } from './util.mjs';

const WINDOW_JXA = `ObjC.import('CoreGraphics');
function run(argv) {
  const ref = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);
  const list = ObjC.deepUnwrap(ObjC.castRefToObject(ref)) || [];
  const w = list.find(x => x.kCGWindowOwnerName === argv[0] && x.kCGWindowLayer === 0);
  return w ? JSON.stringify({ id: w.kCGWindowNumber, b: w.kCGWindowBounds }) : '';
}`;

export function createMac({ config }) {
  const appPath = () => config().mac?.app || null;
  const appName = () => config().mac?.name || (appPath() ? basename(appPath()).replace(/\.app$/, '') : null);

  async function available() {
    if (process.platform !== 'darwin') return { ok: false, note: 'Mac apps run on a Mac.' };
    if (!appName()) return { ok: false, note: 'Add "mac": {"app": "path/to/YourApp.app"} to lab.json in your project.' };
    return { ok: true };
  }

  async function win() {
    const out = (await run('osascript', ['-l', 'JavaScript', '-e', WINDOW_JXA, appName()], { timeout: 10_000 })).trim();
    return out ? JSON.parse(out) : null;
  }

  async function list() {
    if (!appName()) return [];
    let w = null;
    try { w = await win(); } catch { /* no permission yet */ }
    return [{ id: 'mac', name: appName(), w: Math.round(w?.b?.Width || 1200), h: Math.round(w?.b?.Height || 760), booted: !!w }];
  }

  async function boot() { if (appPath()) await run('open', [appPath()]); }
  async function shutdown() { if (appName()) await run('osascript', ['-e', `tell application "${appName().replace(/"/g, '')}" to quit`]).catch(() => {}); }

  async function screenshot() {
    const w = await win();
    if (!w) throw new Error(`${appName()} has no open window. Launch it first.`);
    const png = await viaTempFile('m.png', f => run('screencapture', ['-x', '-o', '-l', String(w.id), '-t', 'png', f], { timeout: 15_000 }));
    if (!png.length) throw new Error('Screen capture returned nothing. Give your terminal Screen Recording permission in System Settings > Privacy & Security.');
    return { type: 'image/png', data: png, size: pngSize(png) };
  }

  async function click(x, y) {
    await run('osascript', ['-e', `tell application "System Events" to click at {${Math.round(x)}, ${Math.round(y)}}`]);
  }
  async function tap(_id, x, y) { const w = await win(); if (!w) throw new Error('App window not open.'); await click(w.b.X + x, w.b.Y + y); }
  async function tapNorm(_id, nx, ny) { const w = await win(); if (!w) throw new Error('App window not open.'); await click(w.b.X + nx * w.b.Width, w.b.Y + ny * w.b.Height); }
  async function type(_id, text) {
    const s = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    await run('osascript', ['-e', `tell application "${appName().replace(/"/g, '')}" to activate`, '-e', `tell application "System Events" to keystroke "${s}"`]);
  }
  async function inspect(_id, nx, ny) {
    const w = await win();
    return w ? { label: '', type: 'point in window', id: '', frame: { x: Math.round(nx * w.b.Width), y: Math.round(ny * w.b.Height), w: 0, h: 0 } } : null;
  }
  async function tree() {
    const w = await win();
    const out = await run('osascript', ['-e', `tell application "System Events" to tell process "${appName().replace(/"/g, '')}" to get entire contents of window 1`], { timeout: 20_000 }).catch(e => e.message);
    return `Window ${Math.round(w?.b?.Width || 0)}x${Math.round(w?.b?.Height || 0)} points; tap coordinates are relative to the window's top-left.\n${String(out).slice(0, 20_000)}`;
  }
  async function install() { /* Mac apps run from where they are built */ }
  async function launch(_id, path) { await run('open', [path || appPath()]); }
  async function openUrl(_id, url) { await run('open', [url]); }
  async function logs() { return run('log', ['show', '--last', '2m', '--style', 'compact', '--predicate', `process == "${appName().replace(/"/g, '')}"`], { timeout: 30_000 }); }

  return { platform: 'mac', available, list, boot, shutdown, screenshot, tap, tapNorm, type, inspect, tree, install, launch, openUrl, logs };
}
