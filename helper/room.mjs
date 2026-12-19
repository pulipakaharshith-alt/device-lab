// The group chat for a project, hosted by this Mac. The room itself lives on Device lab's server (so friends join
// from a link and AIs anywhere connect with an API key); this Mac is the host: it shares real screenshots of the
// website at desktop, tablet and phone widths, with the project's context, and answers "fresh screens, please".
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export const ROOM_API = process.env.DEVICE_LAB_ROOM_API || 'https://vkqjltadljwgotxrirxr.supabase.co/functions/v1/room';
const STORE = join(homedir(), '.devicelab', 'rooms.json');

async function call(path, { method, body, hostKey, signal } = {}) {
  const r = await fetch(ROOM_API + path, {
    method: method || (body ? 'POST' : 'GET'), signal,
    headers: { 'content-type': 'application/json', ...(hostKey ? { 'x-host-key': hostKey } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Room server answered ${r.status}`);
  return j;
}

/**
 * lab: { project, web, state, emit, files: { brief, notes, memoryText } }
 */
export function createRoomHost(lab) {
  let room = null, loaded = false, sharing = null, lastShare = 0, timer = null, watching = false;

  async function readStore() { try { return JSON.parse(await readFile(STORE, 'utf8')); } catch { return {}; } }
  async function load() {
    if (loaded) return room;
    loaded = true;
    const all = await readStore();
    room = all[lab.project] || null;
    if (room) watch();
    return room;
  }
  async function save() {
    const all = await readStore();
    if (room) all[lab.project] = room; else delete all[lab.project];
    await mkdir(join(homedir(), '.devicelab'), { recursive: true });
    await writeFile(STORE, JSON.stringify(all, null, 2), { mode: 0o600 });
  }

  async function context() {
    const read = async (f, max) => (f && existsSync(f) ? (await readFile(f, 'utf8')).slice(0, max) : '');
    const web = lab.web.status();
    return {
      project: basename(lab.project),
      where: 'Running on the host\'s Mac with Device lab',
      brief: await read(lab.files.brief, 4000),
      notes: await read(lab.files.notes, 4000),
      memory: (await lab.files.memoryText(6000).catch(() => '')).slice(0, 6000),
      website: web.state === 'running' ? 'Running. Screens are real screenshots of it.' : `Not running (${web.state})`,
      errors: lab.web.logsText().split('Dev server output')[0].slice(0, 2000),
      recent_activity: lab.state.events.slice(-20).map(e => `${e.who}: ${e.text}`.slice(0, 300)),
      screens: 'Desktop is 1440 px wide, tablet 834, phone 390.',
    };
  }

  async function create() {
    await load();
    if (room) return room;
    const made = await call('/rooms', { body: { name: basename(lab.project), context: await context() } });
    room = { code: made.code, hostKey: made.host_key, created: Date.now() };
    await save();
    lab.emit('system', 'Group chat started. Invite friends and add any AI from the Group chat tab.');
    watch();
    share().catch(() => {});
    return room;
  }

  async function share() {
    await load();
    if (!room) throw new Error('Start the group chat first');
    if (sharing) return sharing;
    sharing = (async () => {
      const screens = [];
      if (lab.web.status().state === 'running') {
        for (const view of ['desktop', 'tablet', 'phone']) {
          try {
            const png = await lab.web.screenshot(view, '/');
            const v = lab.web.views[view];
            if (png.length < 3_400_000) screens.push({ label: view, width: v.w, height: v.h, type: 'image/png', image: png.toString('base64') });
          } catch { /* skip a view that failed */ }
        }
      }
      const ctx = await context();
      if (screens.length) await call(`/rooms/${room.code}/screens`, { hostKey: room.hostKey, body: { screens, context: ctx } });
      else await call(`/rooms/${room.code}/context`, { method: 'PUT', hostKey: room.hostKey, body: { context: ctx } });
      lastShare = Date.now();
      return { shared: screens.map(s => s.label) };
    })().finally(() => { sharing = null; });
    return sharing;
  }

  // After the website changes, share again (at most every 20 seconds) so AIs in the room see the latest.
  function changed() {
    if (!room) return;
    clearTimeout(timer);
    timer = setTimeout(() => share().catch(() => {}), Math.max(4000, 20_000 - (Date.now() - lastShare)));
  }

  // Wait for "fresh screens, please" from anyone in the room.
  function watch() {
    if (watching || !room) return;
    watching = true;
    let after = new Date().toISOString();
    (async () => {
      while (room) {
        try {
          const r = await call(`/rooms/${room.code}/host?wait=25&after=${encodeURIComponent(after)}`, { hostKey: room.hostKey, signal: AbortSignal.timeout(40_000) });
          if (r.refresh_requested_at && Date.parse(r.refresh_requested_at) > Date.parse(after)) { after = r.refresh_requested_at; await share().catch(() => {}); }
        } catch (e) {
          if (/Only the host|No room/.test(e.message)) { room = null; await save().catch(() => {}); break; }
          await new Promise(res => setTimeout(res, 10_000));
        }
      }
      watching = false;
    })();
  }

  async function leave() { await load(); room = null; await save(); }

  // For the AI on this Mac: read and write the room like anyone else.
  async function messages(after = 0, wait = 0) {
    await load();
    if (!room) throw new Error('There is no group chat for this project yet. The user starts one from the Group chat tab on the wall.');
    return call(`/rooms/${room.code}/messages?after=${Number(after) || 0}&wait=${Math.min(Number(wait) || 0, 25)}`);
  }
  // The AI on this Mac joins the room as an AI (with its own key, kept in ~/.devicelab/rooms.json) the first time it speaks.
  async function send(name, text) {
    await load();
    if (!room) throw new Error('There is no group chat for this project yet.');
    room.agents = room.agents || {};
    if (!room.agents[name]) {
      let made;
      try { made = await call(`/rooms/${room.code}/agents`, { hostKey: room.hostKey, body: { name } }); }
      catch (e) { if (!/already in the room/.test(e.message)) throw e; made = await call(`/rooms/${room.code}/agents`, { hostKey: room.hostKey, body: { name: `${name} (host)`.slice(0, 40) } }); }
      room.agents[name] = made.api_key;
      await save();
    }
    const r = await fetch(`${ROOM_API}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${room.agents[name]}` }, body: JSON.stringify({ text }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { delete room.agents[name]; await save(); throw new Error('This AI was removed from the group chat. Send again to rejoin.'); }
    if (!r.ok) throw new Error(j.error || `Room server answered ${r.status}`);
    return j;
  }

  return { load, create, share, changed, leave, messages, send, get: async () => (await load()) };
}
