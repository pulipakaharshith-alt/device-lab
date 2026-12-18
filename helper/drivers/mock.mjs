// Pretend devices for trying the helper on any computer (`--mock`). Screens are drawn as SVG and react to taps.
const SETS = {
  ios: [['iPhone SE', 375, 667], ['iPhone 16', 393, 852], ['iPhone 16 Pro', 402, 874], ['iPhone 16 Pro Max', 440, 956]],
  android: [['Galaxy S25', 360, 780], ['Pixel 9', 412, 915], ['Pixel 9 Pro XL', 448, 998], ['Pixel 9 Pro Fold', 700, 760]],
  mac: [['Pulse gym (Mac)', 1200, 760]],
};
const ROWS = ['Sunrise yoga', 'HIIT 30', 'Spin', 'Strength basics'];

export function createMock(platform, { emit, onReady }) {
  const devs = SETS[platform].map(([name, w, h], i) => ({ id: `${platform}-${i}`, name, w, h, booted: false, booked: new Set(), last: null }));
  const find = id => { const d = devs.find(x => x.id === id); if (!d) throw new Error(`No device ${id}`); return d; };
  const rowAt = (d, y) => { const top = d.h * 0.22, rh = 74; const i = Math.floor((y - top) / rh); return i >= 0 && i < ROWS.length ? i : -1; };

  function svg(d) {
    const top = d.h * 0.22;
    const rows = ROWS.map((n, i) => {
      const y = top + i * 74, on = d.booked.has(i);
      return `<rect x="16" y="${y}" width="${d.w - 32}" height="64" rx="16" fill="#fff" stroke="#e6e6e0"/>` +
        `<text x="32" y="${y + 38}" font-family="Helvetica" font-size="17" fill="#111">${n}</text>` +
        `<rect x="${d.w - 112}" y="${y + 14}" width="80" height="36" rx="12" fill="${on ? '#e6e6e0' : '#ff6f59'}"/>` +
        `<text x="${d.w - 72}" y="${y + 38}" font-family="Helvetica" font-size="15" fill="${on ? '#111' : '#fff'}" text-anchor="middle">${on ? 'Booked' : 'Book'}</text>`;
    }).join('');
    const dot = d.last ? `<circle cx="${d.last.x}" cy="${d.last.y}" r="16" fill="rgba(255,111,89,.45)" stroke="#fff" stroke-width="2"/>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${d.w}" height="${d.h}" viewBox="0 0 ${d.w} ${d.h}">` +
      `<rect width="100%" height="100%" fill="#fafaf7"/>` +
      `<text x="20" y="${d.h * 0.12}" font-family="Helvetica" font-weight="700" font-size="30" fill="#111">Pulse gym</text>` +
      `<text x="20" y="${d.h * 0.12 + 26}" font-family="Helvetica" font-size="15" fill="#6b6b6b">Mock ${d.name} · ${d.w}×${d.h}</text>` +
      rows + dot + `</svg>`;
  }

  const api = {
    platform,
    async available() { return { ok: true }; },
    async list() { return devs.map(({ id, name, w, h, booted }) => ({ id, name, w, h, booted })); },
    async boot(ids) {
      const off = devs.filter(d => !d.booted && (!ids || ids.includes(d.id)));
      const one = d => { d.booted = true; emit('system', `Started mock ${d.name}`); onReady?.(platform, d.id); };
      if (off[0]) one(off[0]);
      off.slice(1).forEach((d, i) => setTimeout(() => one(d), 300 * (i + 1)));
    },
    async stop(id) { find(id).booted = false; },
    async shutdown() { for (const d of devs) d.booted = false; },
    async screenshot(id) { const d = find(id); return { type: 'image/svg+xml', data: Buffer.from(svg(d)), size: { w: d.w, h: d.h } }; },
    async tap(id, x, y) {
      const d = find(id); d.last = { x, y };
      const i = rowAt(d, y);
      if (i >= 0 && x > d.w - 120) { if (d.booked.has(i)) d.booked.delete(i); else d.booked.add(i); }
    },
    async tapNorm(id, nx, ny) { const d = find(id); return api.tap(id, nx * d.w, ny * d.h); },
    async swipe() {},
    async type() {},
    async inspect(id, nx, ny) {
      const d = find(id), x = nx * d.w, y = ny * d.h, i = rowAt(d, y);
      if (y < d.h * 0.16) return { label: 'Pulse gym', id: 'app_title', type: 'StaticText', frame: { x: 20, y: Math.round(d.h * 0.12 - 30), w: 160, h: 36 } };
      if (i < 0) return null;
      return x > d.w - 120
        ? { label: d.booked.has(i) ? 'Booked' : 'Book', id: `book_${i}`, type: 'Button', frame: { x: d.w - 112, y: Math.round(d.h * 0.22 + i * 74 + 14), w: 80, h: 36 } }
        : { label: ROWS[i], id: `class_${i}`, type: 'StaticText', frame: { x: 32, y: Math.round(d.h * 0.22 + i * 74 + 20), w: 200, h: 24 } };
    },
    async tree(id) {
      const d = find(id);
      return `Screen ${d.w}x${d.h} points.\nStaticText "Pulse gym" id=app_title\n` + ROWS.map((n, i) => `StaticText "${n}" id=class_${i}\nButton "${d.booked.has(i) ? 'Booked' : 'Book'}" id=book_${i} at x=${d.w - 112} y=${Math.round(d.h * 0.22 + i * 74 + 14)} w=80 h=36`).join('\n');
    },
    async install() {},
    async hasApp() { return true; },
    async launch() {},
    async openUrl() {},
    async logs() { return 'mock: no logs'; },
  };
  return api;
}
