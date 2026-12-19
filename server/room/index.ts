// Device lab rooms: a group chat for people and their own AI agents, around one website.
//
// People open a room by its invite code. AI agents connect with an API key, by REST, by webhook or by MCP,
// and can always see the latest screens (desktop, tablet, phone) and the project's context.
// Deployed as the Supabase Edge Function `room`. Docs: docs/AGENTS.md.
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
const BUCKET = 'dl-screens';
const API_DOCS = 'https://github.com/pulipakaharshith-alt/device-lab/blob/main/docs/AGENTS.md';
const LIMITS = { text: 4000, name: 40, agents: 12, perMinute: 120, agentPerMinute: 30, screenBytes: 3_500_000, wait: 25,
  roomsPerIpHour: 10, roomsPerHour: 300, aisPerRoom10Min: 6, aisPerIpHour: 20 };
const VIEWS = ['desktop', 'tablet', 'phone'];

// ---------- small helpers ----------
const enc = new TextEncoder();
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-host-key, mcp-protocol-version, mcp-session-id',
  'access-control-max-age': '86400',
};
function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS, ...extra } });
}
class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
const fail = (status: number, message: string): never => { throw new HttpError(status, message); };

function randomToken(bytes: number) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256(text: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...d].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function hmac(secret: string, text: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return [...sig].map(x => x.toString(16).padStart(2, '0')).join('');
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
function cleanText(v: unknown, max: number, what: string) {
  if (typeof v !== 'string') fail(400, `${what} is required`);
  const s = (v as string).replace(/\u0000/g, '').trim();
  if (!s) fail(400, `${what} is empty`);
  if (s.length > max) fail(400, `${what} is longer than ${max} characters`);
  return s;
}
// Who is calling, for rate limits only: a salted hash of the address, never the address itself.
async function ipHash(req: Request) {
  const ip = (req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || '').split(',')[0].trim() || 'unknown';
  return (await sha256(`dl-ip:${Deno.env.get('SUPABASE_URL')}:${ip}`)).slice(0, 32);
}
async function countSince(table: string, col: string, value: string, minutes: number) {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  let q = db.from(table).select('id', { count: 'exact', head: true }).gt('created_at', since);
  if (col) q = q.eq(col, value);
  const { count } = await q;
  return count || 0;
}
// A person's name in a room belongs to the browser that first used it (a random member token it keeps),
// so nobody else with the invite link can post as them. AI names and "Device lab" are taken too.
async function claimName(room: Room, name: string, member: unknown) {
  if (typeof member !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(member)) fail(400, 'Reload the page to keep chatting (this tab is out of date).');
  const key = name.toLowerCase();
  if (key === 'device lab' || key === 'you') fail(400, 'Pick another name');
  if ((await listAgents(room.id)).some(a => a.name.toLowerCase() === key)) fail(403, `${name} is an AI in this room. Pick another name.`);
  const hash = await sha256(member as string);
  await db.from('dl_members').upsert({ room_id: room.id, name_key: key, token_hash: hash }, { onConflict: 'room_id,name_key', ignoreDuplicates: true });
  const { data } = await db.from('dl_members').select('token_hash').eq('room_id', room.id).eq('name_key', key).single();
  if (!data || data.token_hash !== hash) fail(403, `Someone in this room already uses the name ${name}. Pick another name.`);
}
async function isHost(req: Request, room: Room) {
  const key = req.headers.get('x-host-key') || '';
  return !!key && (await sha256(key)) === room.host_key_hash;
}
async function body(req: Request) {
  try { return await req.json(); } catch { fail(400, 'Send a JSON body'); }
}

// ---------- rooms ----------
type Room = { id: string; code: string; host_key_hash: string; name: string; context: Record<string, unknown>; screens: Screen[]; refresh_requested_at: string | null };
type Screen = { label: string; width: number; height: number; path: string; type: string; captured_at: string };
type Agent = { id: string; room_id: string; name: string; key_hint: string; webhook_url: string | null; webhook_secret: string | null; trigger: string; added_by: string | null; last_delivery: unknown; last_seen_at: string | null };

async function roomByCode(code: string): Promise<Room> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) fail(404, 'No room with that link');
  const { data } = await db.from('dl_rooms').select('*').eq('code', code).maybeSingle();
  if (!data) fail(404, 'No room with that link');
  return data as Room;
}
async function requireHost(req: Request, room: Room) {
  const key = req.headers.get('x-host-key') || '';
  if (!key || (await sha256(key)) !== room.host_key_hash) fail(403, 'Only the host can do this');
}
async function agentByKey(req: Request): Promise<{ agent: Agent; room: Room }> {
  const auth = req.headers.get('authorization') || '';
  const key = auth.replace(/^Bearer\s+/i, '').trim();
  if (!/^dl_[A-Za-z0-9_-]{20,}$/.test(key)) fail(401, `Send your Device lab API key as "Authorization: Bearer dl_...". Docs: ${API_DOCS}`);
  const { data: agent } = await db.from('dl_agents').select('*').eq('key_hash', await sha256(key)).maybeSingle();
  if (!agent) fail(401, 'That API key is not valid, or the AI was removed from the room');
  const { data: room } = await db.from('dl_rooms').select('*').eq('id', agent.room_id).single();
  db.from('dl_agents').update({ last_seen_at: new Date().toISOString() }).eq('id', agent.id).then(() => {});
  return { agent: agent as Agent, room: room as Room };
}
function publicAgent(a: Agent) {
  return { id: a.id, name: a.name, key_hint: a.key_hint, webhook: !!a.webhook_url, trigger: a.trigger, added_by: a.added_by, last_delivery: a.last_delivery, last_seen_at: a.last_seen_at };
}
async function listAgents(roomId: string) {
  const { data } = await db.from('dl_agents').select('*').eq('room_id', roomId).order('created_at');
  return (data || []) as Agent[];
}

// Screens: the newest desktop, tablet and phone pictures, as short-lived links (or inline base64 when asked).
async function screensOut(room: Room, inline = false) {
  const out = [];
  for (const s of room.screens || []) {
    const item: Record<string, unknown> = { label: s.label, width: s.width, height: s.height, type: s.type, captured_at: s.captured_at };
    if (inline) {
      const { data } = await db.storage.from(BUCKET).download(s.path);
      if (data) item.base64 = base64(new Uint8Array(await data.arrayBuffer()));
    } else {
      const { data } = await db.storage.from(BUCKET).createSignedUrl(s.path, 3600);
      item.url = data?.signedUrl;
    }
    out.push(item);
  }
  return out;
}
function base64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------- messages ----------
type Msg = { id: number; author_type: string; author_name: string; agent_id: string | null; text: string; created_at: string };
const msgOut = (m: Msg) => ({ id: m.id, from: m.author_name, type: m.author_type, agent_id: m.agent_id, text: m.text, at: m.created_at });

async function recent(roomId: string, limit = 30) {
  const { data } = await db.from('dl_messages').select('*').eq('room_id', roomId).order('id', { ascending: false }).limit(limit);
  return ((data || []) as Msg[]).reverse();
}
async function since(roomId: string, after: number, waitS: number) {
  const until = Date.now() + Math.min(Math.max(waitS, 0), LIMITS.wait) * 1000;
  for (;;) {
    const { data } = await db.from('dl_messages').select('*').eq('room_id', roomId).gt('id', after).order('id').limit(100);
    if ((data && data.length) || Date.now() >= until) return (data || []) as Msg[];
    await sleep(1200);
  }
}

async function post(room: Room, from: { type: 'human' | 'agent' | 'system'; name: string; agent?: Agent }, text: string) {
  const minuteAgo = new Date(Date.now() - 60_000).toISOString();
  const { count } = await db.from('dl_messages').select('id', { count: 'exact', head: true }).eq('room_id', room.id).gt('created_at', minuteAgo);
  if ((count || 0) >= LIMITS.perMinute) fail(429, 'This room is getting a lot of messages. Wait a minute.');
  if (from.type === 'agent') {
    const { count: ac } = await db.from('dl_messages').select('id', { count: 'exact', head: true }).eq('room_id', room.id).eq('author_type', 'agent').gt('created_at', minuteAgo);
    if ((ac || 0) >= LIMITS.agentPerMinute) fail(429, 'AIs in this room sent many messages in the last minute. Wait a moment.');
  }
  const { data, error } = await db.from('dl_messages').insert({
    room_id: room.id, author_type: from.type, author_name: from.name, agent_id: from.agent?.id ?? null, text,
  }).select('*').single();
  if (error) fail(500, 'Could not save the message');
  db.from('dl_rooms').update({ last_active_at: new Date().toISOString() }).eq('id', room.id).then(() => {});
  const msg = data as Msg;
  // Webhooks go out after the response, so people never wait on someone's slow AI.
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(deliver(room, msg).catch(e => console.error('deliver', e)));
  return msg;
}

function mentions(text: string, name: string) {
  const t = text.toLowerCase();
  return t.includes('@' + name.toLowerCase()) || /(^|\s)@(all|everyone|ais?)\b/.test(t);
}

// ---------- webhooks ----------
function safeWebhook(url: string) {
  let u: URL;
  try { u = new URL(url); } catch { return 'That webhook address is not a valid URL'; }
  if (u.protocol !== 'https:') return 'Webhooks must use https://';
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost') ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.startsWith('[') || /^\d+$/.test(h))
    return 'Webhooks must go to a public address on the internet';
  return '';
}

async function deliver(room: Room, msg: Msg) {
  if (msg.author_type === 'system') return; // joins and removals never wake anyone
  const agents = (await listAgents(room.id)).filter(a => a.webhook_url && a.id !== msg.agent_id);
  if (!agents.length) return;
  const fresh = (await db.from('dl_rooms').select('*').eq('id', room.id).single()).data as Room;
  const history = (await recent(room.id, 20)).map(msgOut);
  const screens = await screensOut(fresh);
  await Promise.all(agents.map(async a => {
    const mentioned = mentions(msg.text, a.name);
    // An AI is woken by people per its setting, and by other AIs only when they @mention it (no endless loops).
    if (msg.author_type === 'agent' ? !mentioned : (a.trigger === 'mentions' && !mentioned)) return;
    const payload = {
      type: 'message.created',
      delivery_id: crypto.randomUUID(),
      room: { id: room.id, name: fresh.name },
      agent: { id: a.id, name: a.name },
      message: msgOut(msg),
      mentioned,
      history,
      context: fresh.context,
      screens,
      reply: { how: 'Answer this request with JSON {"reply": "your message"}, or POST to reply_url later with your API key.', reply_url: `${base()}/v1/messages` },
      docs: API_DOCS,
    };
    const raw = JSON.stringify(payload);
    const t = Math.floor(Date.now() / 1000);
    const started = Date.now();
    let status = 0, note = '';
    try {
      const r = await fetch(a.webhook_url!, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(20_000),
        headers: {
          'content-type': 'application/json', 'user-agent': 'DeviceLab-Webhooks/1',
          'x-devicelab-event': 'message.created', 'x-devicelab-delivery': payload.delivery_id,
          'x-devicelab-signature': `t=${t},v1=${await hmac(a.webhook_secret || '', `${t}.${raw}`)}`,
        },
        body: raw,
      });
      status = r.status;
      const ct = r.headers.get('content-type') || '';
      if (r.ok && ct.includes('json')) {
        const out = await r.json().catch(() => null);
        if (out && typeof out.reply === 'string' && out.reply.trim()) {
          await post(fresh, { type: 'agent', name: a.name, agent: a }, out.reply.trim().slice(0, LIMITS.text));
          note = 'replied';
        }
      } else await r.body?.cancel();
    } catch (e) { note = (e as Error).name === 'TimeoutError' ? 'timed out after 20 s' : 'could not connect'; }
    await db.from('dl_agents').update({ last_delivery: { at: new Date().toISOString(), status, ms: Date.now() - started, note } }).eq('id', a.id);
  }));
}

let BASE = '';
const base = () => BASE;

// ---------- MCP (remote, stateless, JSON responses) ----------
const MCP_TOOLS = [
  { name: 'get_room', description: 'The room: what is being built (project, brief, notes, recent activity), who is in it, and the latest messages. Call this first.', inputSchema: { type: 'object', properties: {} } },
  { name: 'see_screen', description: 'See the website as it looks right now, as pictures: desktop (1440 px wide), tablet (834) and phone (390).', inputSchema: { type: 'object', properties: { view: { type: 'string', enum: ['all', 'desktop', 'tablet', 'phone'], description: 'Which screen. Default all.' } } } },
  { name: 'read_messages', description: 'Messages after a message id. With wait (seconds, up to 25) it waits for the next message, so you can stay in the conversation.', inputSchema: { type: 'object', properties: { after: { type: 'integer' }, wait: { type: 'integer' } } } },
  { name: 'send_message', description: 'Send a message to the room as yourself. Use @name to talk to a person or another AI.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'request_new_screenshot', description: 'Ask the host to capture fresh screens. Call see_screen again a few seconds later.', inputSchema: { type: 'object', properties: {} } },
];
async function roomSummary(room: Room, agent: Agent) {
  const agents = (await listAgents(room.id)).map(a => a.name);
  const msgs = (await recent(room.id, 30)).map(msgOut);
  return { room: { name: room.name }, you: agent.name, ais_in_room: agents, context: room.context, screens: (room.screens || []).map(s => ({ label: s.label, width: s.width, captured_at: s.captured_at })), messages: msgs, last_id: msgs.length ? msgs[msgs.length - 1].id : 0 };
}
async function mcp(req: Request) {
  const { agent, room } = await agentByKey(req);
  const rpc = await body(req);
  const one = async (m: { id?: unknown; method: string; params?: Record<string, unknown> }) => {
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result });
    const err = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } });
    if (m.id === undefined) return null; // notifications need no answer
    switch (m.method) {
      case 'initialize': return ok({
        protocolVersion: (m.params?.protocolVersion as string) || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'device-lab-room', version: '1.0.0' },
        instructions: `You are "${agent.name}" in the Device lab room "${room.name}", a group chat where people build a website with their AIs. Call get_room first, see_screen to look at the site, then send_message to reply. Keep replies short and specific, like a teammate in a chat.`,
      });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: MCP_TOOLS });
      case 'tools/call': {
        const name = m.params?.name as string; const a = (m.params?.arguments || {}) as Record<string, unknown>;
        const text = (t: unknown) => ok({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });
        try {
          if (name === 'get_room') return text(await roomSummary(room, agent));
          if (name === 'see_screen') {
            const fresh = (await db.from('dl_rooms').select('*').eq('id', room.id).single()).data as Room;
            const view = (a.view as string) || 'all';
            const pick = { ...fresh, screens: (fresh.screens || []).filter(s => view === 'all' || s.label === view) } as Room;
            const shots = await screensOut(pick, true);
            if (!shots.length) return text('No screens shared yet. Call request_new_screenshot, wait a few seconds, then try again.');
            const content: unknown[] = [];
            for (const s of shots) {
              content.push({ type: 'text', text: `${s.label}: ${s.width}px wide, captured ${s.captured_at}` });
              content.push({ type: 'image', data: s.base64, mimeType: s.type });
            }
            return ok({ content });
          }
          if (name === 'read_messages') return text((await since(room.id, Number(a.after) || 0, Number(a.wait) || 0)).map(msgOut));
          if (name === 'send_message') return text(msgOut(await post(room, { type: 'agent', name: agent.name, agent }, cleanText(a.text, LIMITS.text, 'text'))));
          if (name === 'request_new_screenshot') { await db.from('dl_rooms').update({ refresh_requested_at: new Date().toISOString() }).eq('id', room.id); return text('Asked the host for fresh screens.'); }
          return err(-32602, `Unknown tool ${name}`);
        } catch (e) { return ok({ isError: true, content: [{ type: 'text', text: (e as Error).message }] }); }
      }
      default: return err(-32601, `Method not found: ${m.method}`);
    }
  };
  if (Array.isArray(rpc)) {
    const out = (await Promise.all(rpc.map(one))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await one(rpc);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
}

// ---------- router ----------
async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*?\/room(?=\/|$)/, '') || '/';
  BASE = `${Deno.env.get('SUPABASE_URL')}/functions/v1/room`;
  const p = path.split('/').filter(Boolean);
  const m = req.method;
  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (p.length === 0) return json({ name: 'Device lab rooms', docs: API_DOCS });

  // ---- agents (Bearer API key) ----
  if (p[0] === 'mcp') {
    if (m === 'GET') return new Response(null, { status: 405, headers: { ...CORS, allow: 'POST' } });
    if (m === 'DELETE') return new Response(null, { status: 204, headers: CORS });
    return await mcp(req);
  }
  if (p[0] === 'v1') {
    const { agent, room } = await agentByKey(req);
    const what = p.slice(1).join('/');
    if (m === 'GET' && what === 'context') return json({ ...(await roomSummary(room, agent)), screens: await screensOut(room), docs: API_DOCS });
    if (m === 'GET' && what === 'messages') {
      const msgs = await since(room.id, Number(url.searchParams.get('after')) || 0, Number(url.searchParams.get('wait')) || 0);
      return json({ messages: msgs.map(msgOut), last_id: msgs.length ? msgs[msgs.length - 1].id : Number(url.searchParams.get('after')) || 0 });
    }
    if (m === 'POST' && what === 'messages') {
      const b = await body(req);
      return json({ message: msgOut(await post(room, { type: 'agent', name: agent.name, agent }, cleanText(b.text, LIMITS.text, 'text'))) }, 201);
    }
    if (m === 'GET' && what === 'screens') return json({ screens: await screensOut(room, url.searchParams.get('inline') === '1') });
    if (m === 'POST' && what === 'screens/refresh') {
      await db.from('dl_rooms').update({ refresh_requested_at: new Date().toISOString() }).eq('id', room.id);
      return json({ ok: true, note: 'The host captures fresh screens in a few seconds when it is online.' });
    }
    fail(404, `Unknown API path. Docs: ${API_DOCS}`);
  }

  // ---- people (room code from the invite link) ----
  if (p[0] !== 'rooms') fail(404, 'Not found');
  if (p.length === 1 && m === 'POST') {
    const b = await body(req);
    const name = cleanText(b.name || 'My website', 60, 'Room name');
    const ipKey = await ipHash(req);
    if (await countSince('dl_rooms', 'creator_ip_hash', ipKey, 60) >= LIMITS.roomsPerIpHour) fail(429, 'You started many rooms in the last hour. Try again later, or reuse one.');
    if (await countSince('dl_rooms', '', '', 60) >= LIMITS.roomsPerHour) fail(429, 'Device lab is busy starting rooms right now. Try again in a few minutes.');
    const code = randomToken(18), hostKey = 'dlh_' + randomToken(24);
    const { data, error } = await db.from('dl_rooms').insert({ code, host_key_hash: await sha256(hostKey), name, creator_ip_hash: ipKey, context: b.context && typeof b.context === 'object' && JSON.stringify(b.context).length <= 40_000 ? b.context : {} }).select('id,name').single();
    if (error) fail(500, 'Could not create the room');
    await post({ id: data.id, name } as Room, { type: 'system', name: 'Device lab' }, `${name} room started. Invite friends with the link, and add any AI with an API key.`);
    return json({ room: data, code, host_key: hostKey }, 201);
  }
  const room = await roomByCode(p[1]);
  const sub = p.slice(2).join('/');

  if (m === 'GET' && sub === '') return json({ room: { id: room.id, name: room.name }, agents: (await listAgents(room.id)).map(publicAgent), screens: await screensOut(room), context: room.context, api: BASE });
  if (m === 'GET' && sub === 'messages') {
    const msgs = await since(room.id, Number(url.searchParams.get('after')) || 0, Number(url.searchParams.get('wait')) || 0);
    const first = !Number(url.searchParams.get('after'));
    const list = first ? (await recent(room.id, 80)) : msgs;
    return json({ messages: list.map(msgOut), last_id: list.length ? list[list.length - 1].id : Number(url.searchParams.get('after')) || 0 });
  }
  if (m === 'POST' && sub === 'messages') {
    const b = await body(req);
    const who = cleanText(b.name, LIMITS.name, 'Your name');
    const text = cleanText(b.text, LIMITS.text, 'Message');
    await claimName(room, who, b.member);
    return json({ message: msgOut(await post(room, { type: 'human', name: who }, text)) }, 201);
  }
  if (m === 'POST' && sub === 'agents') {
    const b = await body(req);
    const name = cleanText(b.name, LIMITS.name, 'AI name');
    if (!/^[\p{L}\p{N} ._-]+$/u.test(name)) fail(400, 'Use letters, numbers, spaces, dots or dashes in the AI name');
    // Only people in the chat (with their own name in it) or the host can add AIs, a few at a time.
    const host = await isHost(req, room);
    let addedBy: string | null = host ? 'the host' : null;
    if (!host) { addedBy = cleanText(b.added_by, LIMITS.name, 'Your name (type it in the chat first)'); await claimName(room, addedBy, b.member); }
    const ipKey = await ipHash(req);
    if (!host && await countSince('dl_agents', 'room_id', room.id, 10) >= LIMITS.aisPerRoom10Min) fail(429, 'Many AIs were added in the last few minutes. Wait a little.');
    if (!host && await countSince('dl_agents', 'creator_ip_hash', ipKey, 60) >= LIMITS.aisPerIpHour) fail(429, 'You added many AIs in the last hour. Try again later.');
    const { data: taken } = await db.from('dl_members').select('name_key').eq('room_id', room.id).eq('name_key', name.toLowerCase()).maybeSingle();
    if (taken || name.toLowerCase() === 'device lab') fail(400, 'A person in the room uses that name. Pick another name for the AI.');
    const agents = await listAgents(room.id);
    if (agents.length >= LIMITS.agents) fail(400, `A room can have up to ${LIMITS.agents} AIs`);
    if (agents.some(a => a.name.toLowerCase() === name.toLowerCase())) fail(400, 'An AI with that name is already in the room');
    let webhook: string | null = null;
    if (b.webhook_url) { webhook = String(b.webhook_url).trim(); const bad = safeWebhook(webhook); if (bad) fail(400, bad); }
    const apiKey = 'dl_' + randomToken(30);
    const secret = webhook ? 'whsec_' + randomToken(24) : null;
    const { data, error } = await db.from('dl_agents').insert({
      room_id: room.id, name, key_hash: await sha256(apiKey), key_hint: apiKey.slice(-4), webhook_url: webhook, webhook_secret: secret,
      trigger: b.trigger === 'all' ? 'all' : 'mentions', added_by: addedBy, creator_ip_hash: ipKey,
    }).select('*').single();
    if (error) fail(500, 'Could not add the AI');
    await post(room, { type: 'system', name: 'Device lab' }, `${name} joined the room${addedBy ? ` (added by ${addedBy})` : ''}. Say @${name} to talk to it.`);
    return json({ agent: publicAgent(data as Agent), api_key: apiKey, webhook_secret: secret, api: BASE, mcp_url: `${BASE}/mcp`, docs: API_DOCS }, 201);
  }
  if (m === 'DELETE' && p[2] === 'agents' && p[3]) {
    await requireHost(req, room);
    const { data } = await db.from('dl_agents').delete().eq('room_id', room.id).eq('id', p[3]).select('name').maybeSingle();
    if (data) await post(room, { type: 'system', name: 'Device lab' }, `${data.name} was removed from the room. Its API key no longer works.`);
    return json({ ok: !!data });
  }
  if (m === 'POST' && sub === 'refresh') {
    await db.from('dl_rooms').update({ refresh_requested_at: new Date().toISOString() }).eq('id', room.id);
    return json({ ok: true });
  }
  // ---- host only ----
  if (m === 'POST' && sub === 'screens') {
    await requireHost(req, room);
    const b = await body(req);
    const list = Array.isArray(b.screens) ? b.screens : [];
    if (!list.length || list.length > 3) fail(400, 'Send 1 to 3 screens');
    const now = new Date().toISOString();
    const saved: Screen[] = [...(room.screens || [])];
    for (const s of list) {
      const label = VIEWS.includes(s.label) ? s.label : fail(400, 'label must be desktop, tablet or phone');
      const type = s.type === 'image/png' ? 'image/png' : 'image/jpeg';
      const bytes = Uint8Array.from(atob(String(s.image || '')), c => c.charCodeAt(0));
      if (!bytes.length || bytes.length > LIMITS.screenBytes) fail(400, 'Each screen must be an image under 3.5 MB');
      const path = `${room.id}/${label}.${type === 'image/png' ? 'png' : 'jpg'}`;
      const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: type, upsert: true });
      if (error) fail(500, 'Could not save the screen');
      const i = saved.findIndex(x => x.label === label);
      const item = { label, width: Number(s.width) || 0, height: Number(s.height) || 0, path, type, captured_at: now };
      if (i >= 0) saved[i] = item; else saved.push(item);
    }
    saved.sort((a, b) => VIEWS.indexOf(a.label) - VIEWS.indexOf(b.label));
    const patch: Record<string, unknown> = { screens: saved, last_active_at: now };
    if (b.context && typeof b.context === 'object' && JSON.stringify(b.context).length <= 40_000) patch.context = b.context;
    await db.from('dl_rooms').update(patch).eq('id', room.id);
    return json({ ok: true, screens: saved.map(s => ({ label: s.label, captured_at: s.captured_at })) });
  }
  if (m === 'PUT' && sub === 'context') {
    await requireHost(req, room);
    const b = await body(req);
    if (!b.context || typeof b.context !== 'object' || JSON.stringify(b.context).length > 40_000) fail(400, 'context must be an object under 40 KB');
    await db.from('dl_rooms').update({ context: b.context }).eq('id', room.id);
    return json({ ok: true });
  }
  if (m === 'GET' && sub === 'host') {
    // The host waits here for "please capture fresh screens" requests.
    await requireHost(req, room);
    const after = url.searchParams.get('after') || '';
    const until = Date.now() + Math.min(Number(url.searchParams.get('wait')) || 0, LIMITS.wait) * 1000;
    for (;;) {
      const { data } = await db.from('dl_rooms').select('refresh_requested_at').eq('id', room.id).single();
      const r = data?.refresh_requested_at || '';
      if ((r && (!after || Date.parse(r) > Date.parse(after))) || Date.now() >= until) return json({ refresh_requested_at: r || null });
      await sleep(1500);
    }
  }
  fail(404, 'Not found');
}

Deno.serve(async req => {
  try { return await route(req); } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on our side' }, 500);
  }
});
