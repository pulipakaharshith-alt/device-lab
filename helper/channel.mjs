#!/usr/bin/env node
// Device lab channel bridge for Claude Code.
//
// Claude Code starts this as a stdio MCP server. It passes every tool call through to the
// Device lab app (http://127.0.0.1:4545/mcp) and, as a Claude Code "channel", pushes the
// user's messages from the device wall into the session, so Claude acts on them even while idle.
//
//   claude mcp add device-lab -- node /path/to/device-lab/helper/channel.mjs
//   claude --dangerously-load-development-channels server:device-lab
//
// Messages are only announced here; they stay queued in the lab until Claude's next device-lab
// tool call collects them, so nothing is lost if the channel is not switched on.
// No dependencies; needs Node 18+. stdout carries only JSON-RPC: log to stderr.

import { createInterface } from 'node:readline';

const BASE = (process.env.DEVICE_LAB_URL || 'http://127.0.0.1:4545').replace(/\/$/, '');
const CHANNEL_NOTE = 'Messages from the user on the Device lab wall arrive as <channel source="device-lab"> events. '
  + 'Treat each one as a request from the user: do it with the device-lab tools, check the screens, then save_note. '
  + 'You do not need to call wait_for_user to keep listening; new wall messages wake you.';

let sid = null;          // the lab's MCP session id
let clientInit = null;   // the initialize params Claude Code sent, replayed when the lab comes back
let ready = false;       // Claude Code finished initializing

const out = msg => process.stdout.write(JSON.stringify(msg) + '\n');
const log = (...a) => process.stderr.write(`[device-lab channel] ${a.join(' ')}\n`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function post(msg) {
  const r = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(sid ? { 'mcp-session-id': sid } : {}) },
    body: JSON.stringify(msg),
    signal: AbortSignal.timeout(15 * 60_000), // builds can be slow
  });
  if (msg.method === 'initialize' && r.headers.get('mcp-session-id')) sid = r.headers.get('mcp-session-id');
  if (r.status === 202) return null;
  const body = await r.text();
  if (!r.ok) throw new Error(`Device lab answered ${r.status}: ${body.slice(0, 200)}`);
  return JSON.parse(body);
}

/** Opens a session with the lab. Returns the lab's initialize result, or null if the lab is not running. */
async function connect() {
  try {
    const res = await post({ jsonrpc: '2.0', id: 'bridge-init', method: 'initialize', params: clientInit });
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return res?.result || null;
  } catch (e) { sid = null; return null; }
}

async function onMessage(msg) {
  const { id, method, params = {} } = msg;
  const reply = result => out({ jsonrpc: '2.0', id, result });
  if (id === undefined || id === null) {          // notification from Claude Code
    if (method === 'notifications/initialized') ready = true;
    return;
  }
  try {
    if (method === 'initialize') {
      clientInit = params;
      const lab = await connect();
      const instructions = [lab?.instructions || 'The Device lab app is not open yet. Ask the user to open it; its tools appear here once it is running.', CHANNEL_NOTE].join('\n\n');
      return reply({
        protocolVersion: lab?.protocolVersion || params.protocolVersion,
        capabilities: { tools: { listChanged: true }, experimental: { 'claude/channel': {} } },
        serverInfo: { name: 'device-lab', version: lab?.serverInfo?.version || '0.1.0' },
        instructions,
      });
    }
    if (method === 'ping') return reply({});
    if (!sid && !(await connect())) {
      if (method === 'tools/list') return reply({ tools: [] });
      if (method === 'tools/call') return reply({ isError: true, content: [{ type: 'text', text: 'The Device lab app is not running. Ask the user to open it, then try again.' }] });
      return reply({});
    }
    let res;
    try { res = await post(msg); }
    catch (e) {
      // The lab refused the connection, so the call never reached it: wait for it to restart, then send it once more.
      if (e.cause?.code !== 'ECONNREFUSED') throw e;
      sid = null;
      for (let i = 0; i < 30 && !(await connect()); i++) await sleep(1000);
      if (!sid) throw new Error('The Device lab app stopped. Ask the user to open it again.');
      res = await post(msg);
    }
    out(res || { jsonrpc: '2.0', id, result: {} });
  } catch (e) {
    if (method === 'tools/call') sid = null; // reconnect next time (the lab may have restarted)
    out({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
}

// Watch the lab's inbox and announce new wall messages to Claude Code.
async function watchInbox() {
  let after = 0;
  for (;;) {
    try {
      // The lab came up after Claude Code started: connect and tell Claude Code to fetch the tools again.
      if (!sid && clientInit && ready && await connect()) out({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      const r = await fetch(`${BASE}/api/inbox?after=${after}&wait=25`, { signal: AbortSignal.timeout(40_000) });
      const { received, messages } = await r.json();
      if (received < after) { after = received; continue; } // the lab restarted and counts from 0 again
      if (!messages.length || !ready) { continue; }
      after = Math.max(after, ...messages.map(m => m.n));
      // If Claude is busy, its next tool call usually collects the message first: give it a moment.
      await sleep(4000);
      const again = await (await fetch(`${BASE}/api/inbox?after=${Math.min(...messages.map(m => m.n)) - 1}&wait=0`)).json();
      const still = again.messages.filter(m => m.n <= after);
      if (!still.length) continue;
      out({
        jsonrpc: '2.0',
        method: 'notifications/claude/channel',
        params: {
          content: 'The user sent this from the Device lab wall:\n' + still.map(m => `- ${m.text}`).join('\n')
            + '\n\nDo it now with the device-lab tools. The same text also comes back with your next device-lab tool result: it is one request, not two. If you already handled it, ignore this.',
          meta: { from: 'device_wall' },
        },
      });
    } catch {
      await sleep(3000); // lab not running
    }
  }
}

createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return log('bad JSON from client'); }
  for (const m of Array.isArray(msg) ? msg : [msg]) onMessage(m);
}).on('close', () => process.exit(0));

watchInbox();
log(`bridging to ${BASE}`);
