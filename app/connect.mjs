// "Connect" buttons: adds Device lab to each AI app's MCP settings. Each file is backed up once before the first change.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const HOME = homedir();
const URL_ = 'http://127.0.0.1:4545/mcp';
const run = (cmd, args) => new Promise(res => execFile(cmd, args, { timeout: 30_000 }, (err, out, e) => res({ ok: !err, out: String(out || ''), err: String(e || (err && err.message) || '') })));

function backup(file) { if (existsSync(file) && !existsSync(file + '.devicelab.bak')) copyFileSync(file, file + '.devicelab.bak'); }
function readJson(file) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } }
function writeJson(file, obj) { mkdirSync(dirname(file), { recursive: true }); backup(file); writeFileSync(file, JSON.stringify(obj, null, 2) + '\n'); }

function claudeBin() {
  return [join(HOME, '.claude/local/claude'), join(HOME, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find(existsSync) || null;
}

/** stdio command that runs the bridge with the app's own runtime, so users need no Node install. */
function stdio(appExe, bridge) { return { command: appExe, args: [bridge], env: { ELECTRON_RUN_AS_NODE: '1' } }; }

function jsonAgent(id, name, file, entry, present) {
  return {
    id, name,
    present: () => present(),
    connected: () => !!readJson(file).mcpServers?.['device-lab'],
    connect: () => { const j = readJson(file); j.mcpServers = { ...(j.mcpServers || {}), 'device-lab': entry() }; writeJson(file, j); return `Added to ${file}. Restart ${name} to load it.`; },
  };
}

export function agentList({ appExe, bridge, channel }) {
  const codexFile = join(HOME, '.codex/config.toml');
  const claudeDesktop = join(HOME, 'Library/Application Support/Claude/claude_desktop_config.json');
  const cursorFile = join(HOME, '.cursor/mcp.json');
  // Antigravity keeps its MCP list here at the time of writing; if your version differs, use its "View raw config".
  const antigravityFile = join(HOME, '.gemini/antigravity/mcp_config.json');
  return [
    {
      id: 'claude-code', name: 'Claude Code',
      present: () => !!claudeBin(),
      // Connected means the channel bridge, which lets wall messages wake Claude. An older HTTP entry counts as not connected.
      connected: async () => { const b = claudeBin(); if (!b) return false; const r = await run(b, ['mcp', 'get', 'device-lab']); return r.ok && /channel\.mjs/.test(r.out); },
      connect: async () => {
        const b = claudeBin();
        if (!b) throw new Error('Claude Code is not installed.');
        await run(b, ['mcp', 'remove', '--scope', 'user', 'device-lab']); // replace an older entry, if any
        const r = await run(b, ['mcp', 'add', '--scope', 'user', '-e', 'ELECTRON_RUN_AS_NODE=1', 'device-lab', '--', appExe, channel]);
        if (!r.ok) throw new Error(r.err.slice(0, 300));
        return 'Connected. Start Claude Code with: claude --dangerously-load-development-channels server:device-lab (so messages from the wall wake it).';
      },
    },
    {
      id: 'codex', name: 'Codex',
      present: () => existsSync(join(HOME, '.codex')),
      connected: () => existsSync(codexFile) && /\[mcp_servers\.device-lab\]/.test(readFileSync(codexFile, 'utf8')),
      connect: () => {
        mkdirSync(dirname(codexFile), { recursive: true });
        backup(codexFile);
        const prev = existsSync(codexFile) ? readFileSync(codexFile, 'utf8') : '';
        const block = `\n[mcp_servers.device-lab]\ncommand = ${JSON.stringify(appExe)}\nargs = [${JSON.stringify(bridge)}]\nenv = { ELECTRON_RUN_AS_NODE = "1" }\n`;
        writeFileSync(codexFile, prev.replace(/\s*$/, '\n') + block);
        return 'Added to ~/.codex/config.toml. Restart Codex to load it.';
      },
    },
    jsonAgent('claude-desktop', 'Claude Desktop', claudeDesktop, () => stdio(appExe, bridge), () => existsSync(dirname(claudeDesktop))),
    jsonAgent('cursor', 'Cursor', cursorFile, () => ({ url: URL_ }), () => existsSync(join(HOME, '.cursor'))),
    jsonAgent('antigravity', 'Antigravity', antigravityFile, () => stdio(appExe, bridge), () => existsSync(join(HOME, '.gemini'))),
  ];
}

export async function agentStates(ctx) {
  return Promise.all(agentList(ctx).map(async a => ({ id: a.id, name: a.name, present: await a.present(), connected: await a.connected() })));
}
export async function connectAgent(ctx, id) {
  const a = agentList(ctx).find(x => x.id === id);
  if (!a) throw new Error(`Unknown AI app ${id}`);
  return a.connect();
}
