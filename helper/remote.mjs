// Remote mode: Claude on the web or on your phone uses this Mac's Device lab through a secret connector link.
// This Mac connects OUT to Device lab's relay and asks for work; nothing on the Mac is opened to the internet.
// Each request is run against the same MCP server local AIs use, so the wall shows what the remote AI does
// and Pause works the same. Docs: docs/REMOTE.md.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const REMOTE_API = process.env.DEVICE_LAB_REMOTE_API || 'https://vkqjltadljwgotxrirxr.supabase.co/functions/v1/remote';
const STORE = process.env.DEVICE_LAB_REMOTE_STORE || join(homedir(), '.devicelab', 'remote.json');
// Claude's connector gives up on one request after a couple of minutes, and the relay waits about 100 s.
const MAX_WAIT_FOR_USER = 80;

/** lab: { emit }, mcp: the object createMcp returned (handle, info). */
export function createRemote(lab, mcp) {
  let cfg = null, loop = null, abort = null, connected = false, lastCall = 0, error = '', calls = 0, running = 0;

  async function load() {
    if (cfg) return cfg;
    try { cfg = JSON.parse(await readFile(STORE, 'utf8')); } catch { cfg = {}; }
    return cfg;
  }
  async function save() {
    await mkdir(join(homedir(), '.devicelab'), { recursive: true });
    await writeFile(STORE, JSON.stringify(cfg, null, 1), { mode: 0o600 });
  }
  async function api(path, { method, body, signal } = {}) {
    const r = await fetch(REMOTE_API + path, {
      method: method || (body ? 'POST' : 'GET'), signal,
      headers: { 'content-type': 'application/json', ...(cfg?.link_id ? { 'x-link-id': cfg.link_id, authorization: `Bearer ${cfg.mac_key}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || `Remote server answered ${r.status}`); e.status = r.status; throw e; }
    return j;
  }
  async function ensureLink() {
    await load();
    if (cfg.link_id && cfg.mac_key && cfg.connector_url) return;
    const j = await fetch(REMOTE_API + '/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const b = await j.json().catch(() => ({}));
    if (!j.ok) throw new Error(b.error || `Remote server answered ${j.status}`);
    Object.assign(cfg, { link_id: b.link_id, mac_key: b.mac_key, connector_url: b.connector_url });
    await save();
  }

  async function run(c) {
    running++;
    let body = c.body;
    try {
      // wait_for_user must answer before the relay gives up on the request.
      const msg = JSON.parse(body);
      for (const m of Array.isArray(msg) ? msg : [msg]) {
        if (m?.method === 'tools/call' && m.params?.name === 'wait_for_user') {
          m.params.arguments = { ...(m.params.arguments || {}), seconds: Math.min(Number(m.params.arguments?.seconds) || 60, MAX_WAIT_FOR_USER) };
        }
      }
      body = JSON.stringify(msg);
    } catch { /* the MCP server answers the parse error */ }
    let r;
    try { r = await mcp.handle({ method: c.method || 'POST', headers: c.session_id ? { 'mcp-session-id': c.session_id } : {}, remote: true }, body); }
    catch (e) { r = { status: 500, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: e.message } }) }; }
    lastCall = Date.now(); calls++;
    for (let i = 0; i < 3; i++) {
      try { await api('/mac/result', { body: { id: c.id, status: r.status, headers: r.headers || {}, body: r.body || '' } }); break; }
      catch (e) { if (e.status === 401) break; await new Promise(ok => setTimeout(ok, 1000 * (i + 1))); }
    }
    running--;
  }

  async function poll() {
    let backoff = 1000;
    while (cfg?.on) {
      try {
        if (!connected) {
          await ensureLink();
          await api('/mac/hello', { body: mcp.info() });
          if (!connected) lab.emit('system', 'Remote mode is on: Claude on the web or your phone can use this lab');
          connected = true; error = '';
        }
        abort = new AbortController();
        const t = setTimeout(() => abort.abort(), 40_000);
        const j = await api('/mac/next?wait=25', { signal: abort.signal }).finally(() => clearTimeout(t));
        for (const c of j.calls || []) run(c);
        backoff = 1000;
      } catch (e) {
        if (!cfg?.on) break;
        if (e.status === 401) { // the link was removed on the server: make a new one
          Object.assign(cfg, { link_id: null, mac_key: null, connector_url: null }); await save();
          error = 'The remote link was reset. Copy the new link into Claude.';
        } else if (e.name !== 'AbortError') error = `Can't reach the remote server: ${e.message}`;
        if (connected && e.name !== 'AbortError') { connected = false; }
        await new Promise(ok => setTimeout(ok, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
    connected = false; loop = null;
  }

  async function start() {
    await load();
    cfg.on = true; await save();
    if (!loop) loop = poll();
    // Wait briefly so the caller gets the link.
    for (let i = 0; i < 40 && !cfg.connector_url && !error; i++) await new Promise(ok => setTimeout(ok, 100));
    return status();
  }
  async function stop() {
    await load();
    if (cfg.on) lab.emit('system', 'Remote mode is off');
    cfg.on = false; await save();
    abort?.abort(); connected = false;
    return status();
  }
  // A new link: the old one stops working at once.
  async function rotate() {
    await ensureLink();
    const j = await api('/link/rotate', { body: {} });
    cfg.connector_url = j.connector_url; await save();
    lab.emit('system', 'Made a new remote link; the old one no longer works');
    return status();
  }
  function status() {
    return { on: !!cfg?.on, url: cfg?.on ? cfg.connector_url || null : null, connected, last_call_at: lastCall || null, calls, running, error: cfg?.on ? error : '' };
  }
  async function resume() { await load(); if (cfg.on && !loop) loop = poll(); }

  return { start, stop, rotate, status, resume };
}
