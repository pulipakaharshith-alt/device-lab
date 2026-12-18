// Works out how to build a project by looking at its files, so nobody has to write lab.json.
// lab.json, when present, overrides anything detected here.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const read = p => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const json = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

function appId(gradleDir) {
  for (const f of ['build.gradle.kts', 'build.gradle']) {
    const m = read(join(gradleDir, f)).match(/applicationId\s*=?\s*["']([\w.]+)["']/);
    if (m) return m[1];
  }
  const manifest = read(join(gradleDir, 'src/main/AndroidManifest.xml')).match(/package="([\w.]+)"/);
  return manifest ? manifest[1] : undefined;
}

function xcodeProject(dir) {
  let files = [];
  try { files = readdirSync(dir); } catch { return null; }
  const ws = files.find(f => f.endsWith('.xcworkspace'));
  const proj = files.find(f => f.endsWith('.xcodeproj'));
  if (!ws && !proj) return null;
  const name = (ws || proj).replace(/\.(xcworkspace|xcodeproj)$/, '');
  return { flag: ws ? `-workspace ${q(join(dir, ws))}` : `-project ${q(join(dir, proj))}`, scheme: name };
}

/** Returns {kind, ios?, android?, mac?, devUrl?, devCommand?} or {kind: 'unknown'}. */
export function detect(dir) {
  const pkg = json(join(dir, 'package.json'));
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };

  if (deps.expo) {
    // Expo: run the dev server and open it on every device; edits hot-reload everywhere at once.
    return {
      kind: 'expo',
      devCommand: 'npx expo start --port 8081',
      devUrl: { ios: 'exp://127.0.0.1:8081', android: 'exp://10.0.2.2:8081' },
      note: 'Expo project: the lab starts the dev server and opens it in Expo Go on each device.',
    };
  }

  // Websites: a dev server (Next.js, Vite, Astro, SvelteKit, Nuxt…) or a plain folder with index.html.
  const FRAMEWORKS = [['next', 'Next.js'], ['astro', 'Astro'], ['@sveltejs/kit', 'SvelteKit'], ['nuxt', 'Nuxt'], ['@remix-run/dev', 'Remix'], ['@react-router/dev', 'React Router'], ['gatsby', 'Gatsby'], ['@angular/cli', 'Angular'], ['react-scripts', 'Create React App'], ['vite', 'Vite'], ['parcel', 'Parcel'], ['@11ty/eleventy', 'Eleventy'], ['webpack-dev-server', 'webpack']];
  const fw = FRAMEWORKS.find(([d]) => deps[d]);
  const script = pkg?.scripts?.dev ? 'dev' : pkg?.scripts?.start ? 'start' : null;
  const appDirs = ['ios', 'android', 'pubspec.yaml'].some(f => existsSync(join(dir, f)));
  // A website with ios/ or android/ folders (Capacitor, Ionic) is still a website: show it.
  if (fw && script && !existsSync(join(dir, 'pubspec.yaml'))) {
    const pm = existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir, 'yarn.lock')) ? 'yarn' : existsSync(join(dir, 'bun.lockb')) || existsSync(join(dir, 'bun.lock')) ? 'bun' : 'npm';
    return {
      kind: 'web',
      web: { framework: fw[1], command: `[ -d node_modules ] || ${pm} install; ${pm} run ${script}` },
      note: `${fw[1]} website: the lab runs "${pm} run ${script}" and shows it at desktop, tablet and phone sizes.`,
    };
  }
  if (!pkg && !appDirs && existsSync(join(dir, 'index.html'))) {
    return { kind: 'web', web: { framework: 'HTML', static: true }, note: 'Plain HTML website: the lab serves this folder and reloads on every save.' };
  }

  if (existsSync(join(dir, 'pubspec.yaml'))) {
    const out = { kind: 'flutter' };
    if (existsSync(join(dir, 'ios'))) out.ios = { build: 'flutter build ios --simulator --debug', app: 'build/ios/iphonesimulator/Runner.app' };
    if (existsSync(join(dir, 'android'))) out.android = { build: 'flutter build apk --debug', apk: 'build/app/outputs/flutter-apk/app-debug.apk', package: appId(join(dir, 'android/app')) };
    if (existsSync(join(dir, 'macos'))) out.mac = { build: 'flutter build macos --debug', app: `build/macos/Build/Products/Debug/${basename(dir)}.app` };
    return out;
  }

  const out = { kind: 'native' };
  const x = xcodeProject(dir) || xcodeProject(join(dir, 'ios'));
  if (x) {
    out.ios = {
      build: `xcodebuild ${x.flag} -scheme ${q(x.scheme)} -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath .lab/build build`,
      app: `.lab/build/Build/Products/Debug-iphonesimulator/${x.scheme}.app`,
    };
  }
  const gradle = ['', 'android'].map(s => join(dir, s)).find(d => existsSync(join(d, 'gradlew')));
  if (gradle) {
    const rel = gradle === dir ? '.' : 'android';
    out.android = {
      build: `cd ${q(rel)} && ./gradlew assembleDebug`,
      apk: join(rel, 'app/build/outputs/apk/debug/app-debug.apk'),
      package: appId(join(gradle, 'app')),
    };
  }
  if (!out.ios && !out.android) return { kind: 'unknown', note: 'No website, Expo, Flutter, Xcode or Gradle project found here. Ask your AI to create one, or add lab.json.' };
  return out;
}

/** Detected settings with lab.json on top. */
export function projectConfig(dir) {
  const found = detect(dir);
  const own = json(join(dir, 'lab.json')) || {};
  const merged = { ...found, ...own };
  for (const p of ['ios', 'android', 'mac', 'devUrl', 'web']) if (found[p] || own[p]) merged[p] = { ...(found[p] || {}), ...(own[p] || {}) };
  return merged;
}
