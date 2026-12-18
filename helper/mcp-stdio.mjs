#!/usr/bin/env node
// For AI apps that start MCP servers as a command (Codex, Antigravity and others): passes each message
// to the running device lab helper over HTTP and prints the answer.
import readline from 'node:readline';

const URL_ = process.env.DEVICE_LAB_URL || `http://127.0.0.1:${process.env.DEVICE_LAB_PORT || 4545}/mcp`;
let session = null;
let chain = Promise.resolve();

const out = obj => process.stdout.write(JSON.stringify(obj) + '\n');

readline.createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  // initialize must finish before anything else so the session id is known; later calls may overlap.
  const isInit = !Array.isArray(msg) && msg.method === 'initialize';
  const go = async () => {
    try {
      const r = await fetch(URL_, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
        body: line,
      });
      const sid = r.headers.get('mcp-session-id');
      if (sid) session = sid;
      const body = (await r.text()).trim();
      if (body) process.stdout.write(body + '\n');
    } catch {
      if (!Array.isArray(msg) && msg.id != null) {
        out({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `The device lab helper is not running at ${URL_}. Start it on your Mac: node device-lab/helper/lab.mjs start --project <your app folder>` } });
      }
    }
  };
  if (isInit) chain = chain.then(go);
  else chain.then(go);
});
