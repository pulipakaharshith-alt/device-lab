// The setup checklist: what this Mac needs, and one-click fixes for each item.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HOME = homedir();
const SDK = process.env.ANDROID_HOME || join(HOME, 'Library/Android/sdk');
const STUDIO = '/Applications/Android Studio.app';

const sh = (cmd, args, opts = {}) => new Promise(res => {
  execFile(cmd, args, { timeout: opts.timeout ?? 60_000, maxBuffer: 32 * 1024 * 1024, env: opts.env ?? process.env }, (err, out, errOut) =>
    res({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') }));
});
/** Streams a long command's output lines to `progress`; resolves true on success. */
const stream = (cmd, args, progress, env = process.env) => new Promise(res => {
  const p = spawn(cmd, args, { env });
  const take = b => String(b).split(/\r|\n/).map(s => s.trim()).filter(Boolean).forEach(l => progress(l.slice(0, 160)));
  p.stdout.on('data', take); p.stderr.on('data', take);
  p.on('error', e => { progress(e.message); res(false); });
  p.on('close', code => res(code === 0));
});
const adminShell = script => sh('osascript', ['-e', `do shell script ${JSON.stringify(script)} with administrator privileges`], { timeout: 30 * 60_000 });
export const which = async c => { const r = await sh('/usr/bin/which', [c], { timeout: 5000 }); return r.ok ? r.out.trim() : null; };

/* ---------- checks ---------- */
// Websites need only Node and git. iPhone and Android are optional extras for people who build phone apps.
async function node() {
  const r = await sh('node', ['--version'], { timeout: 10_000 });
  const major = Number((r.out.match(/v(\d+)/) || [])[1]) || 0;
  const ok = major >= 20;
  return { id: 'node', title: 'Node.js', group: 'web', ok, detail: ok ? `Installed (${r.out.trim()})` : r.ok ? `${r.out.trim()} is too old: websites need Node 20 or newer.` : 'Runs your website while you build it. Free, about 100 MB.', action: 'Install' };
}
async function git() {
  // macOS has a git placeholder that only prompts to install Apple's Command Line Tools; check the real thing.
  const ok = (await sh('xcode-select', ['-p'], { timeout: 10_000 })).ok && (await sh('git', ['--version'], { timeout: 10_000 })).ok;
  return { id: 'git', title: 'Git', group: 'web', ok, detail: ok ? 'Installed' : "Keeps every step your AI takes so you can go back, and pushes to GitHub. Apple's small Command Line Tools, not the full Xcode.", action: 'Install' };
}

async function xcode() {
  const ok = existsSync('/Applications/Xcode.app') || /Xcode/.test((await sh('xcode-select', ['-p'])).out);
  return { id: 'xcode', title: 'Xcode', group: 'ios', optional: true, ok, detail: ok ? 'Installed' : 'Free from the Mac App Store. It is a large download, so start it now.', action: 'Get Xcode' };
}
async function xcodeReady() {
  const sel = (await sh('xcode-select', ['-p'])).out;
  const ok = /Xcode/.test(sel) && (await sh('xcodebuild', ['-checkFirstLaunchStatus'])).ok && (await sh('xcodebuild', ['-license', 'check'])).ok;
  return { id: 'xcodeReady', title: 'Finish Xcode setup', group: 'ios', optional: true, ok, needs: 'xcode', detail: ok ? 'Ready' : 'Accepts the Xcode license and installs its extra parts. Your Mac will ask for your password once.', action: 'Finish setup' };
}
async function iosRuntime() {
  const r = await sh('xcrun', ['simctl', 'list', 'runtimes', '-j']);
  let ok = false;
  try { ok = JSON.parse(r.out).runtimes.some(x => x.isAvailable && /iOS/.test(x.name)); } catch { /* no simctl yet */ }
  return { id: 'iosRuntime', title: 'iPhone simulators', group: 'ios', optional: true, ok, needs: 'xcodeReady', detail: ok ? 'Ready' : 'Downloads the iPhone simulator software from Apple (several GB).', action: 'Download' };
}
async function taps() {
  const ok = !!(await which('idb'));
  return { id: 'taps', title: 'Tapping and click-to-change on iPhone', group: 'ios', ok, optional: true, needs: 'iosRuntime', detail: ok ? 'Ready' : 'Lets your AI tap the iPhone screens, and lets you click an element to change it.', action: 'Install' };
}
// Low disk means low swap: with phones running, macOS then pages hard, which on some Macs ends in a crash and restart.
async function disk() {
  const kb = Number(((await sh('df', ['-k', '/'])).out.trim().split('\n')[1] || '').split(/\s+/)[3]) || 0;
  const gb = Math.round(kb / 2 ** 20);
  const ok = !kb || gb >= 15;
  return { id: 'disk', title: 'Free disk space', group: 'phones', ok, optional: true, detail: ok ? `${gb} GB free` : `Only ${gb} GB free. Phones need room to swap memory; with less than 15 GB your Mac can slow down or even restart. Free up space before starting phones.`, action: 'Free up space' };
}
async function android() {
  const hasStudio = existsSync(STUDIO);
  const tools = existsSync(join(SDK, 'emulator/emulator')) && existsSync(join(SDK, 'platform-tools/adb'));
  let avds = false;
  try { avds = readdirSync(join(HOME, '.android/avd')).some(f => /^Lab_.*\.avd$/.test(f)); } catch { /* none */ }
  const ok = tools && avds;
  const detail = ok ? 'Ready: Android devices' : !hasStudio ? 'Install Android Studio (free) first, then press Set up.' : 'Downloads the Android emulator and makes 4 test devices.';
  return { id: 'android', title: 'Android devices', group: 'android', ok, optional: true, detail, action: hasStudio ? 'Set up' : 'Get Android Studio' };
}

export async function runChecks() {
  if (process.platform !== 'darwin') return [{ id: 'mac', title: 'A Mac', ok: false, detail: 'Device lab runs on a Mac with Apple silicon.' }];
  return Promise.all([node(), git(), xcode(), xcodeReady(), iosRuntime(), taps(), android(), disk()]);
}

/* ---------- fixes ---------- */
export async function fix(id, progress, { shell, helperDir }) {
  switch (id) {
    case 'node': {
      const brew = await which('brew');
      if (brew) { progress('Installing Node.js with Homebrew…'); const ok = await stream(brew, ['install', 'node'], progress); progress(ok ? 'Done.' : 'Did not finish; see the lines above.'); return ok; }
      await shell.openExternal('https://nodejs.org/en/download');
      progress('Opened nodejs.org: download the macOS installer (LTS), run it, then press Check again.');
      return true;
    }
    case 'git':
      await sh('xcode-select', ['--install']);
      progress('A window from Apple asks to install the Command Line Tools: press Install. It takes a few minutes.');
      return true;
    case 'disk': {
      progress('Removing simulators for iOS versions that are no longer installed…');
      await sh('xcrun', ['simctl', 'delete', 'unavailable'], { timeout: 120_000 });
      await shell.openExternal('x-apple.systempreferences:com.apple.settings.Storage');
      progress('Done. Storage settings are open: empty the Trash and remove large files you no longer need, then press Check again.');
      return true;
    }
    case 'xcode':
      await shell.openExternal('macappstore://apps.apple.com/app/xcode/id497799835');
      progress('Opened the App Store. Install Xcode, open it once, then come back here.');
      return true;
    case 'xcodeReady': {
      progress('Waiting for your password…');
      const r = await adminShell('xcode-select -s /Applications/Xcode.app/Contents/Developer && xcodebuild -license accept && xcodebuild -runFirstLaunch');
      progress(r.ok ? 'Xcode is set up.' : `Did not finish: ${r.err.slice(0, 200)}`);
      return r.ok;
    }
    case 'iosRuntime':
      progress('Downloading iPhone simulators from Apple…');
      return stream('xcodebuild', ['-downloadPlatform', 'iOS'], progress);
    case 'taps': {
      const brew = await which('brew');
      if (!brew) {
        await shell.openExternal('https://brew.sh');
        progress('This needs Homebrew first. Follow the one-line install on brew.sh, then press Install again.');
        return false;
      }
      progress('Installing the iPhone control tool…');
      // Newer Homebrew refuses formulas from third-party taps until the tap is trusted; older Homebrew has no `trust`.
      let log = '';
      const tee = l => { log += l + '\n'; progress(l); };
      const tapOk = await stream(brew, ['tap', 'facebook/fb'], progress)
        && (await stream(brew, ['trust', 'facebook/fb'], progress), true);
      let a = tapOk && await stream(brew, ['install', 'idb-companion'], tee);
      // Homebrew builds idb from source on new macOS and refuses if the Command Line Tools are older than Xcode.
      if (tapOk && !a && /Command Line Tools/i.test(log)) {
        if (await updateCommandLineTools(progress)) a = await stream(brew, ['install', 'idb-companion'], progress);
        else return false;
      }
      // A private Python environment for idb, so macOS's "externally managed" pip rule can't block it.
      // Apple's own Python (from Xcode) is preferred: idb's client is known to work on it.
      const py = existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';
      const venv = join(homedir(), '.devicelab/idb');
      const b = a && await stream(py, ['-m', 'venv', venv], progress)
        && await stream(join(venv, 'bin/python3'), ['-m', 'pip', 'install', '--upgrade', 'pip', 'fb-idb'], progress);
      progress(b ? 'Done.' : 'Install did not finish; see the lines above.');
      return b;
    }
    case 'android':
      return setupAndroid(progress, shell, helperDir);
    default:
      return false;
  }
}

/** Installs Apple's newest Command Line Tools through Software Update (asks for the password once). */
async function updateCommandLineTools(progress) {
  progress('Your Command Line Tools are older than Xcode. Looking for Apple\'s update…');
  const list = await sh('softwareupdate', ['--list'], { timeout: 5 * 60_000 });
  const labels = [...(list.out + list.err).matchAll(/Label:\s*(Command Line Tools[^\n]*)/g)].map(m => m[1].trim());
  if (!labels.length) {
    progress('Apple has no Command Line Tools update listed. Download "Command Line Tools for Xcode" from developer.apple.com/download/all, install it, then press Install again.');
    return false;
  }
  const label = labels.sort().at(-1);
  progress(`Installing ${label} (asks for your password, takes a few minutes)…`);
  const r = await adminShell(`softwareupdate --install ${JSON.stringify(label)} --verbose`);
  progress(r.ok ? 'Command Line Tools updated. Installing the iPhone control tool…' : `Did not finish: ${r.err.slice(0, 300)}`);
  return r.ok;
}

async function setupAndroid(progress, shell, helperDir) {
  if (!existsSync(STUDIO)) {
    await shell.openExternal('https://developer.android.com/studio');
    progress('Download Android Studio, open it once and finish its setup, then press Set up again.');
    return false;
  }
  const env = { ...process.env, JAVA_HOME: join(STUDIO, 'Contents/jbr/Contents/Home'), ANDROID_HOME: SDK };
  let sdkmanager = join(SDK, 'cmdline-tools/latest/bin/sdkmanager');
  if (!existsSync(sdkmanager)) {
    progress('Getting the Android command-line tools…');
    if (!(await installCmdlineTools(progress))) return false;
    sdkmanager = join(SDK, 'cmdline-tools/latest/bin/sdkmanager');
  }
  const arch = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
  const image = `system-images;android-35;google_apis;${arch}`;
  progress('Accepting Android licenses…');
  await new Promise(res => { const p = spawn(sdkmanager, ['--licenses'], { env }); p.stdin.write('y\n'.repeat(20)); p.stdin.end(); p.on('close', res); p.on('error', res); });
  progress('Downloading the emulator and an Android system image (a few GB)…');
  if (!(await stream(sdkmanager, ['--install', 'platform-tools', 'emulator', image], progress, env))) return false;
  // A disk-full run can leave packages half unpacked while sdkmanager thinks they are installed: reinstall them.
  const parts = [
    ['emulator', ['emulator/emulator', 'emulator/lib/hardware-properties.ini']],
    ['platform-tools', ['platform-tools/adb']],
  ];
  for (const [pkg, files] of parts) {
    if (files.every(f => existsSync(join(SDK, f)))) continue;
    progress(`${pkg} looks incomplete; reinstalling it…`);
    rmSync(join(SDK, pkg), { recursive: true, force: true });
    if (!(await stream(sdkmanager, ['--install', pkg], progress, env))) return false;
  }
  progress('Making 4 Android devices…');
  try {
    process.env.ANDROID_HOME = SDK;
    process.env.JAVA_HOME = env.JAVA_HOME;
    const mod = await import(pathToFileURL(join(helperDir, 'drivers/android.mjs')).href);
    await mod.createAndroidDevices(progress);
    return true;
  } catch (e) { progress(e.message); return false; }
}

/** Finds the newest Mac command-line tools in Google's repository list and unpacks them into the SDK. */
async function installCmdlineTools(progress) {
  try {
    const base = 'https://dl.google.com/android/repository/';
    const xml = await (await fetch(base + 'repository2-3.xml')).text();
    // Packages are listed as cmdline-tools;<version> (older lists also had ;latest). Take the newest stable one.
    const blocks = [...xml.matchAll(/<remotePackage path="cmdline-tools;([^"]+)">([\s\S]*?)<\/remotePackage>/g)]
      .filter(m => m[1] === 'latest' || /^[\d.]+$/.test(m[1]))
      .sort((x, y) => (x[1] === 'latest' ? 1e9 : parseFloat(x[1])) - (y[1] === 'latest' ? 1e9 : parseFloat(y[1])));
    const block = blocks.length ? blocks[blocks.length - 1][2] : '';
    // Newer zips are per chip (mac_arm64 / mac_x86_64); older ones are a single mac zip.
    const chip = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    const url = (block.match(new RegExp(`<url>(commandlinetools-mac_${chip}-[^<]+\\.zip)</url>`)) || block.match(/<url>(commandlinetools-mac-[^<]+\.zip)<\/url>/) || [])[1];
    if (!url) throw new Error('Could not find the Mac command-line tools download.');
    const zip = join(tmpdir(), url);
    writeFileSync(zip, Buffer.from(await (await fetch(base + url)).arrayBuffer()));
    const out = join(tmpdir(), 'devicelab-cmdline');
    rmSync(out, { recursive: true, force: true });
    const r = await sh('ditto', ['-x', '-k', zip, out], { timeout: 120_000 });
    if (!r.ok) throw new Error(r.err);
    mkdirSync(join(SDK, 'cmdline-tools'), { recursive: true });
    rmSync(join(SDK, 'cmdline-tools/latest'), { recursive: true, force: true });
    renameSync(join(out, 'cmdline-tools'), join(SDK, 'cmdline-tools/latest'));
    return true;
  } catch (e) { progress(`Could not get the command-line tools: ${e.message}`); return false; }
}
