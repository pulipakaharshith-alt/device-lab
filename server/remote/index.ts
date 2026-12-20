// Device lab remote mode: lets Claude on the web or your phone use the Device lab running on your Mac.
//
// The Mac connects OUT to this relay and asks for work (a long poll); nothing on the Mac is opened to the
// internet. Claude talks to a secret connector URL (…/remote/c/<secret>/mcp). Each MCP request is queued,
// the Mac picks it up, runs it against its own local Device lab and posts the answer back.
// Deployed as the Supabase Edge Function `remote`. Docs: docs/REMOTE.md.
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
const BASE = `${Deno.env.get('SUPABASE_URL')}/functions/v1/remote`;
const DOCS = 'https://github.com/pulipakaharshith-alt/device-lab/blob/main/docs/REMOTE.md';
// How long one request waits for the Mac. Claude's connector gives up on a request after a couple of
// minutes, so longer work (a full app build) answers "still running" and is picked up with get_remote_result.
const WAIT_MS = 100_000;
// A Mac that has not asked for work this recently is asleep, offline or has Remote mode off.
const ONLINE_MS = 45_000;
// A queued call the Mac did not take this quickly means it went away.
const PICKUP_MS = 20_000;
const LIMITS = { linksPerIpHour: 30, body: 8_000_000 };

const enc = new TextEncoder();
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-link-id, mcp-protocol-version, mcp-session-id',
  'access-control-expose-headers': 'mcp-session-id',
  'access-control-max-age': '86400',
};
function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS, ...extra } });
}
class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
const fail = (status: number, message: string): never => { throw new HttpError(status, message); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function randomToken(bytes: number) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256(text: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...d].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function ipHash(req: Request) {
  const ip = (req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || '').split(',')[0].trim() || 'unknown';
  return (await sha256(`dl-ip:${Deno.env.get('SUPABASE_URL')}:${ip}`)).slice(0, 32);
}
const connectorUrl = (secret: string) => `${BASE}/c/${secret}/mcp`;

// Old calls are only needed until Claude has read them.
async function cleanup() {
  await db.from('dl_remote_calls').delete().lt('created_at', new Date(Date.now() - 2 * 3600_000).toISOString());
}

// ---------- the Mac side ----------
type Link = { id: string; tools: unknown; init: unknown; last_seen_at: string | null };

async function macLink(req: Request): Promise<Link> {
  const id = req.headers.get('x-link-id') || '';
  const key = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!/^[0-9a-f-]{36}$/.test(id) || !key) fail(401, 'Missing link id or key');
  const { data } = await db.from('dl_remote_links').select('id, mac_key_hash, tools, init, last_seen_at').eq('id', id).maybeSingle();
  if (!data || data.mac_key_hash !== await sha256(key)) fail(401, 'This remote link is no longer valid. Turn Remote mode off and on again.');
  return data as Link;
}

async function createLink(req: Request) {
  const ip = await ipHash(req);
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await db.from('dl_remote_links').select('id', { count: 'exact', head: true }).eq('creator_ip_hash', ip).gt('created_at', since);
  if ((count || 0) >= LIMITS.linksPerIpHour) fail(429, 'Too many new remote links from this network. Try again in an hour.');
  const secret = randomToken(32), macKey = randomToken(32);
  const { data, error } = await db.from('dl_remote_links')
    .insert({ secret_hash: await sha256(secret), mac_key_hash: await sha256(macKey), creator_ip_hash: ip })
    .select('id').single();
  if (error) fail(500, error.message);
  cleanup().catch(() => {});
  return json({ link_id: data!.id, secret, mac_key: macKey, connector_url: connectorUrl(secret) });
}

async function rotate(req: Request) {
  const link = await macLink(req);
  const secret = randomToken(32);
  await db.from('dl_remote_links').update({ secret_hash: await sha256(secret) }).eq('id', link.id);
  return json({ secret, connector_url: connectorUrl(secret) });
}

async function hello(req: Request) {
  const link = await macLink(req);
  const b = await req.json().catch(() => ({}));
  await db.from('dl_remote_links').update({ tools: b.tools ?? null, init: b.init ?? null, last_seen_at: new Date().toISOString() }).eq('id', link.id);
  return json({ ok: true });
}

async function next(req: Request, url: URL) {
  const link = await macLink(req);
  const wait = Math.min(Math.max(Number(url.searchParams.get('wait')) || 25, 0), 25) * 1000;
  const end = Date.now() + wait;
  await db.from('dl_remote_links').update({ last_seen_at: new Date().toISOString() }).eq('id', link.id);
  for (;;) {
    const { data, error } = await db.rpc('dl_remote_claim', { p_link: link.id, p_max: 8 });
    if (error) fail(500, error.message);
    if (data?.length || Date.now() >= end) {
      return json({ calls: (data || []).map((c: Record<string, unknown>) => ({ id: c.id, session_id: c.session_id, method: c.method, body: c.body })) });
    }
    if (req.signal.aborted) return json({ calls: [] });
    await sleep(400);
  }
}

async function result(req: Request) {
  const link = await macLink(req);
  const raw = await req.text();
  if (raw.length > LIMITS.body) fail(413, 'Result too large');
  const b = JSON.parse(raw || '{}');
  const { error } = await db.from('dl_remote_calls')
    .update({ status: 'done', http_status: Number(b.status) || 200, resp_headers: b.headers || {}, response: typeof b.body === 'string' ? b.body : '', done_at: new Date().toISOString() })
    .eq('id', Number(b.id)).eq('link_id', link.id);
  if (error) fail(500, error.message);
  return json({ ok: true });
}

async function removeLink(req: Request) {
  const link = await macLink(req);
  await db.from('dl_remote_links').delete().eq('id', link.id);
  return json({ ok: true });
}

// ---------- the Claude side (the connector) ----------
const RESULT_TOOL = {
  name: 'get_remote_result',
  description: 'Get the result of a Device lab step that was still running on the Mac (a long build). Give the call_id from the "still running" message. Waits up to about 90 seconds.',
  inputSchema: { type: 'object', properties: { call_id: { type: 'integer' } }, required: ['call_id'] },
};
const REMOTE_NOTE = `\n\nREMOTE: you reach this Device lab over the internet; it runs on the user's Mac. The user is often on their phone: after each change, look with website_screenshot (view "all") and describe what changed in one or two lines, so they see the result in this chat. For the live view, call get_watch_link and give them the link. wait_for_user waits at most about 80 seconds here. If a step answers "still running", call get_remote_result with its call_id.`;

const rpc = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const toolText = (id: unknown, text: string, isError = false) => rpc(id, { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
const OFFLINE = 'The Mac with Device lab is not connected right now (asleep, offline, the app is closed, or Remote mode is off). Ask the user to open Device lab on their Mac and turn on Remote mode, then try again.';

// Adjust what the Mac answered, for the remote client.
function adapt(msg: Record<string, unknown>, out: Record<string, unknown>) {
  const r = out?.result as Record<string, unknown> | undefined;
  if (!r) return out;
  if (msg.method === 'tools/list' && Array.isArray(r.tools)) r.tools = [...r.tools, RESULT_TOOL];
  if (msg.method === 'initialize' && typeof r.instructions === 'string') r.instructions += REMOTE_NOTE;
  return out;
}

async function waitDone(callId: number, until: number, pickupBy?: number) {
  let delay = 200;
  for (;;) {
    const { data } = await db.from('dl_remote_calls').select('status, http_status, resp_headers, response').eq('id', callId).maybeSingle();
    if (!data) return { gone: true } as const;
    if (data.status === 'done') return { done: data } as const;
    if (pickupBy && data.status === 'queued' && Date.now() > pickupBy) {
      await db.from('dl_remote_calls').delete().eq('id', callId).eq('status', 'queued');
      return { missed: true } as const;
    }
    if (Date.now() > until) return { timeout: true } as const;
    await sleep(delay);
    delay = Math.min(delay + 100, 700);
  }
}

async function connector(req: Request, secret: string) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method === 'GET') return new Response('', { status: 405, headers: { ...CORS, allow: 'POST, DELETE' } });
  const { data: link } = await db.from('dl_remote_links').select('id, tools, init, last_seen_at').eq('secret_hash', await sha256(secret)).maybeSingle();
  if (!link) return json({ error: 'This Device lab link is no longer valid. Copy the new link from the Device lab app on your Mac.' }, 404);
  if (req.method === 'DELETE') return new Response('', { status: 200, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const raw = await req.text();
  if (raw.length > 2_000_000) return json({ error: 'Request too large' }, 413);
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  const batch = (Array.isArray(msg) ? msg : [msg]) as Record<string, unknown>[];
  if (!batch.some(m => m && m.id !== undefined && m.id !== null)) return new Response(null, { status: 202, headers: CORS });
  const one = !Array.isArray(msg) ? batch[0] : null;
  const sid = req.headers.get('mcp-session-id') || '';
  if (Math.random() < 0.02) cleanup().catch(() => {});

  // get_remote_result is answered here, from a call the Mac already finished (or is finishing).
  const p = (one?.params || {}) as Record<string, unknown>;
  if (one?.method === 'tools/call' && p.name === RESULT_TOOL.name) {
    const callId = Number((p.arguments as Record<string, unknown>)?.call_id);
    const { data: own } = await db.from('dl_remote_calls').select('id').eq('id', callId).eq('link_id', link.id).maybeSingle();
    if (!own) return json(toolText(one.id, `No step with call_id ${callId}. It may have expired (results are kept for 2 hours).`, true));
    const w = await waitDone(callId, Date.now() + 90_000);
    if ('timeout' in w) return json(toolText(one.id, `Still running on the Mac (call_id ${callId}). Call get_remote_result again.`));
    if (!('done' in w)) return json(toolText(one.id, 'That step was lost because the Mac disconnected. Try it again.', true));
    let out: Record<string, unknown>;
    try { out = JSON.parse(w.done.response || '{}'); } catch { return json(toolText(one.id, 'The Mac sent an unreadable answer.', true)); }
    return json({ ...out, id: one.id });
  }

  const online = link.last_seen_at && Date.now() - Date.parse(link.last_seen_at) < ONLINE_MS;
  if (!online) {
    // Answer what we can from the Mac's last known tool list, so the connector can still be added.
    const outs = batch.filter(m => m.id !== undefined && m.id !== null).map(m => {
      if (m.method === 'initialize') {
        const init = (link.init || { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'device-lab', version: 'remote' }, instructions: 'Device lab on the user\'s Mac.' }) as Record<string, unknown>;
        const v = (m.params as Record<string, unknown>)?.protocolVersion;
        return adapt(m, rpc(m.id, { ...init, ...(typeof v === 'string' ? { protocolVersion: v } : {}) }));
      }
      if (m.method === 'ping') return rpc(m.id, {});
      if (m.method === 'tools/list') return adapt(m, rpc(m.id, { tools: Array.isArray(link.tools) ? link.tools : [] }));
      if (m.method === 'tools/call') return toolText(m.id, OFFLINE, true);
      return { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: OFFLINE } };
    });
    const headers: Record<string, string> = {};
    if (batch.some(m => m.method === 'initialize')) headers['mcp-session-id'] = `remote-${randomToken(12)}`;
    return json(one ? outs[0] : outs, 200, headers);
  }

  const { data: call, error } = await db.from('dl_remote_calls').insert({ link_id: link.id, session_id: sid || null, body: raw }).select('id').single();
  if (error) return json({ error: error.message }, 500);
  const w = await waitDone(call!.id, Date.now() + WAIT_MS, Date.now() + PICKUP_MS);
  if ('missed' in w || 'gone' in w) {
    const outs = batch.filter(m => m.id !== undefined && m.id !== null).map(m => m.method === 'tools/call' ? toolText(m.id, OFFLINE, true) : { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: OFFLINE } });
    return json(one ? outs[0] : outs);
  }
  if ('timeout' in w) {
    const outs = batch.filter(m => m.id !== undefined && m.id !== null).map(m => m.method === 'tools/call'
      ? toolText(m.id, `Still running on the Mac (call_id ${call!.id}). This step takes a while (for example a full build). Call get_remote_result with call_id ${call!.id} to get its result.`)
      : { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'The Mac is taking too long to answer. Try again.' } });
    return json(one ? outs[0] : outs);
  }
  const d = w.done;
  const headers: Record<string, string> = {};
  const rh = (d.resp_headers || {}) as Record<string, string>;
  if (rh['mcp-session-id']) headers['mcp-session-id'] = rh['mcp-session-id'];
  if (!d.response) return new Response(null, { status: d.http_status || 202, headers: { ...CORS, ...headers } });
  let out: unknown;
  try { out = JSON.parse(d.response); } catch { return json({ error: 'The Mac sent an unreadable answer.' }, 502); }
  if (one && out && typeof out === 'object' && !Array.isArray(out)) out = adapt(one, out as Record<string, unknown>);
  else if (Array.isArray(out)) out = out.map(o => adapt(batch.find(m => m.id === (o as Record<string, unknown>).id) || {}, o));
  return json(out, d.http_status || 200, headers);
}

Deno.serve(async req => {
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^.*?\/remote(?=\/|$)/, '') || '/';
    const c = path.match(/^\/c\/([A-Za-z0-9_-]{20,80})\/mcp\/?$/);
    if (c) return await connector(req, c[1]);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method === 'POST' && path === '/link') return await createLink(req);
    if (req.method === 'DELETE' && path === '/link') return await removeLink(req);
    if (req.method === 'POST' && path === '/link/rotate') return await rotate(req);
    if (req.method === 'POST' && path === '/mac/hello') return await hello(req);
    if (req.method === 'GET' && path === '/mac/next') return await next(req, url);
    if (req.method === 'POST' && path === '/mac/result') return await result(req);
    if (req.method === 'GET' && path === '/') return json({ service: 'Device lab remote mode', docs: DOCS });
    return json({ error: 'Not found', docs: DOCS }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong' }, 500);
  }
});
