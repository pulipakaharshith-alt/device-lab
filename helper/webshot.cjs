// Screenshot of a web page with Electron, used when Chrome is not installed:
//   electron webshot.cjs <url> <width> <height> <out.png>
const { app, BrowserWindow } = require('electron');
const { writeFileSync } = require('node:fs');

const [url, w, h, out] = process.argv.slice(-4);
app.dock?.hide();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: Number(w), height: Number(h), useContentSize: true, webPreferences: { backgroundThrottling: false } });
  const done = code => { try { win.destroy(); } catch (_) {} app.exit(code); };
  setTimeout(() => done(2), 40_000);
  try {
    await win.loadURL(url);
    await new Promise(r => setTimeout(r, 1500));
    writeFileSync(out, (await win.webContents.capturePage()).toPNG());
    done(0);
  } catch (e) { console.error(e.message); done(1); }
});
