// Runs inside the website shown on the Device lab wall. It reports page errors to your AI and, in Edit mode,
// lets you click any element to ask for a change. It is added by the preview only, never to your code.
(() => {
  if (window.__deviceLab) return;
  window.__deviceLab = true;
  const inFrame = window.parent !== window;
  const me = document.currentScript;
  // The demo on findvyb.com has no lab behind it: no error reports, no reload channel.
  const base = me && me.src && !('demo' in me.dataset) ? new URL(me.src).origin : '';

  // ---- errors to the AI ----
  const send = text => { try { if (base) navigator.sendBeacon(base + '/__devicelab/log', JSON.stringify({ text: String(text).slice(0, 1200) })); } catch (_) {} };
  const show = v => { try { return v instanceof Error ? (v.stack || v.message) : typeof v === 'object' ? JSON.stringify(v) : String(v); } catch (_) { return String(v); } };
  const origError = console.error;
  console.error = function (...a) { send(a.map(show).join(' ')); return origError.apply(this, a); };
  addEventListener('error', e => send(e.error ? show(e.error) : `${e.message} at ${e.filename}:${e.lineno}`));
  addEventListener('unhandledrejection', e => send('Unhandled promise rejection: ' + show(e.reason)));

  // Plain HTML sites served by the lab reload when a file changes.
  try { if (base) { const es = new EventSource(base + '/__devicelab/reload'); es.onmessage = () => location.reload(); } } catch (_) {}

  if (!inFrame) return;
  const post = m => window.parent.postMessage(Object.assign({ devicelab: true }, m), '*');
  const here = () => location.protocol === 'about:' ? '/' : location.pathname + location.search;
  const where = () => post({ type: 'nav', path: here(), title: document.title });
  addEventListener('load', where); addEventListener('popstate', where);
  for (const k of ['pushState', 'replaceState']) { const o = history[k]; history[k] = function (...a) { const r = o.apply(this, a); setTimeout(where, 0); return r; }; }

  // ---- Edit mode: highlight what is under the pointer, click to pick it ----
  let edit = false, box = null, tag = null;
  function ensureBox() {
    if (box) return;
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #2f6ae0;background:rgba(47,106,224,.08);border-radius:4px;transition:all .06s ease-out;display:none';
    tag = document.createElement('div');
    tag.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;background:#2f6ae0;color:#fff;font:600 12px/1.2 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;padding:4px 7px;border-radius:6px;display:none;max-width:70vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    document.documentElement.append(box, tag);
  }
  // Framework parts (Next.js router, React boundaries, providers) are not the user's components.
  const INTERNAL = /^(Fragment|Suspense|StrictMode|Profiler|Root|ServerRoot|Head|HotReload|AppRouter|Router)$|Boundary|Router|Provider|Consumer|Context|Handler|SegmentView|Template|ReactDev|DevRoot|DevOverlay/;
  function component(el) {
    // React: the nearest named components; Vue and Svelte (dev builds) also give the source file.
    const out = { names: [], file: '' };
    try {
      const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
      for (let f = key && el[key]; f && out.names.length < 3; f = f.return) {
        const t = f.type;
        const n = t && typeof t !== 'string' && (t.displayName || t.name);
        if (n && /^[A-Z]/.test(n) && !INTERNAL.test(n) && !out.names.includes(n)) out.names.push(n);
        if (!out.file && f._debugSource) out.file = f._debugSource.fileName.replace(/^.*?\/(src|app|pages|components)\//, '$1/') + ':' + f._debugSource.lineNumber;
      }
    } catch (_) {}
    try {
      for (let e = el; e && !out.file; e = e.parentElement) {
        const v = e.__vueParentComponent;
        if (v && v.type) { const n = v.type.__name || v.type.name; if (n && !out.names.includes(n)) out.names.push(n); if (v.type.__file) out.file = v.type.__file.replace(/^.*?\/src\//, 'src/'); }
        if (e.__svelte_meta) out.file = e.__svelte_meta.loc.file + ':' + e.__svelte_meta.loc.line;
      }
    } catch (_) {}
    return out;
  }
  function selector(el) {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 4 && e !== document.body; e = e.parentElement) {
      let p = e.localName;
      if (e.id) { parts.unshift(p + '#' + e.id); break; }
      const cls = [...e.classList].filter(c => c.length < 30 && !/\d{3,}|__|^css-|^sc-|^jsx-/.test(c)).slice(0, 2);
      if (cls.length) p += '.' + cls.join('.');
      parts.unshift(p);
    }
    return parts.join(' > ');
  }
  function describe(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const c = component(el);
    const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    return {
      tag: el.localName, id: el.id || '', text, selector: selector(el), components: c.names, file: c.file,
      href: el.getAttribute('href') || '', role: el.getAttribute('role') || '',
      color: cs.color, background: cs.backgroundColor, font: cs.fontSize + ' ' + cs.fontWeight,
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    };
  }
  function label(el) {
    const c = component(el);
    const t = (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return (c.names[0] ? c.names[0] + ' · ' : '') + '<' + el.localName + '>' + (t ? ' “' + t + '”' : '');
  }
  function hover(e) {
    if (!edit) return;
    const el = e.target;
    if (!el || el === document.documentElement || el === document.body) { box.style.display = tag.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
    tag.textContent = label(el);
    Object.assign(tag.style, { display: 'block', left: Math.max(4, r.left) + 'px', top: (r.top > 30 ? r.top - 26 : r.bottom + 6) + 'px' });
  }
  function pick(e) {
    if (!edit) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    if (e.type !== 'click') return;
    post({ type: 'pick', x: e.clientX, y: e.clientY, vw: innerWidth, vh: innerHeight, path: here(), element: describe(e.target) });
  }
  for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit']) addEventListener(t, pick, true);
  addEventListener('mousemove', hover, true);
  addEventListener('message', e => {
    if (e.source !== window.parent || !e.data || !e.data.devicelab) return;
    if (e.data.type === 'mode') { edit = !!e.data.edit; ensureBox(); if (!edit) box.style.display = tag.style.display = 'none'; document.documentElement.style.cursor = edit ? 'crosshair' : ''; }
    if (e.data.type === 'where') where();
  });
  post({ type: 'ready' });
})();
