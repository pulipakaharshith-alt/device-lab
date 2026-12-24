// The MCP server your AI connects to (Streamable HTTP, JSON responses). Every tool result also carries
// what the user said or clicked on the device wall since the last call, so they can steer while it works.
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The Apple design skill (Apple's Human Interface Guidelines for agents) ships with Device lab.
const DESIGN = join(dirname(fileURLToPath(import.meta.url)), '../skills/apple-design');

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const PLATFORM = { type: 'string', enum: ['ios', 'android'], description: 'ios = the iPhone simulators, android = the Android emulators' };
const DEVICE = { type: 'string', description: 'A device id from lab_status' };

const INSTRUCTIONS = `Device lab shows the user your website or app live while you work: a website at desktop, tablet and phone sizes, and apps on an iPhone and an Android phone.
1. Call get_context first. It has the project BRIEF (why the app exists, for whom, what problem it solves), the project MEMORY (decisions, ideas, feedback, research and test results from the user and every earlier AI) and handoff notes. Build, advise and test with that purpose in mind. If there is no brief, ask the user and write one with update_brief.
1b. Whenever something worth keeping comes up (a decision and its reason, an idea, user feedback, research about the users or market, a test result), call remember. Keep entries short; the next AI reads them.
1c. DESIGN: before you build or change any screen, read the Apple design skill at ${DESIGN}/SKILL.md (for websites also ${DESIGN}/references/web-build.md, ${DESIGN}/references/tokens.md and ${DESIGN}/assets/apple-style.css.md) and follow it: Apple's 8 design principles, text contrast of at least 4.5:1, touch targets of at least 44x44, the system font stack, light and dark mode, one or two prominent buttons per view, glass only on floating controls. Check colours with: node ${DESIGN}/contrast.mjs --fg "#ffffff" --bg "#2f6ae0". Keep the brand colours from the brief.
2w. WEBSITES: for a new site, offer the templates (list_templates, use_template) when one fits what the user wants; otherwise build from scratch. Call start_website once (it runs the dev server; the wall shows it live and hot-reloads on every save). After each change call website_screenshot with view "all" and fix what looks wrong at any width; call website_logs when something breaks (it has page errors and dev server output). open_website_on_phones shows it in Safari and Chrome on the phones.
2. APPS: after each change: build_and_run (or install_and_launch / open_url for a dev server), then screenshot the platform and fix what looks wrong on ANY device size.
3. The user watches the screens. Their messages and the elements they click arrive appended to tool results under "From the user"; do those first.
4. If a tool says you are paused, stop and call wait_for_user.
5. When you have finished what was asked, call save_note, then do NOT end your turn: call wait_for_user to keep listening, because the user sends new requests from the device wall (they cannot reach you otherwise while you are idle). Handle each one, then wait again. Stop listening only when the user tells you to in chat, or after about 15 minutes with no message.
5b. To ship work for review, use open_pull_request: its description shows the website at desktop, tablet and phone width. Give the user the link.
6. When you hand over to another AI, call save_note with what you did, what is left and anything the next agent must know.
7. GROUP CHAT: the user can start a group chat on the wall with friends and other AIs. When they ask what the room said, call room_messages; after you finish a change they asked for there, post one short line with room_send.`;

const TOOLS = [
  { name: 'get_context', description: 'Call first. Project notes, handoff notes from earlier AI agents, recent activity, git state and any waiting user messages.', inputSchema: { type: 'object', properties: {} } },
  { name: 'save_note', description: 'Save a handoff note (what you did, what is left, decisions) so any other AI can continue with the same context.', inputSchema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] } },
  { name: 'remember', description: 'Add to the project memory that every AI reads: a decision (with its reason), an idea, user feedback, research about users or the market, or a test result. One short entry per call.', inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['decision', 'idea', 'feedback', 'research', 'test'] }, text: { type: 'string' } }, required: ['kind', 'text'] } },
  { name: 'update_brief', description: 'Replace the project brief: what the app is, who it is for, the problem it solves, goals, style, and what it is NOT. Keep it under about 300 words. Read the current brief in get_context first and keep what is still true.', inputSchema: { type: 'object', properties: { brief: { type: 'string' } }, required: ['brief'] } },
  { name: 'list_templates', description: 'List the website templates that ship with Device lab: 5 portfolios and 5 websites (software product, café or shop, app launch, studio, event). Each is one self-contained, responsive index.html with fictional content, ready to customise.', inputSchema: { type: 'object', properties: {} } },
  { name: 'use_template', description: 'Start the website from a template (an id from list_templates): copies its index.html into the project, saves a step and starts the website on the wall. For a new or empty project. Then make it the user\'s own: their name, words, colours (CSS variables in :root) and sections.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, replace: { type: 'boolean', description: 'Replace an existing plain index.html (never a framework project).' } }, required: ['id'] } },
  { name: 'start_website', description: 'Start the website (runs its dev server, e.g. npm run dev, or serves a plain HTML folder) and show it live on the wall at desktop, tablet and phone sizes. Edits hot-reload. Safe to call again: returns the running site.', inputSchema: { type: 'object', properties: {} } },
  { name: 'website_screenshot', description: 'See the website. view: desktop (1440 wide), tablet (834), phone (390) or all (the three at once, best after each change). path: the page, e.g. /pricing.', inputSchema: { type: 'object', properties: { view: { type: 'string', enum: ['all', 'desktop', 'tablet', 'phone'] }, path: { type: 'string' } } } },
  { name: 'website_logs', description: 'Errors from the page (console.error, crashes) and the last lines of the dev server output.', inputSchema: { type: 'object', properties: {} } },
  { name: 'open_website_on_phones', description: 'Open the running website in Safari on the iPhone or Chrome on the Android phone.', inputSchema: { type: 'object', properties: { platform: PLATFORM, path: { type: 'string' } }, required: ['platform'] } },
  { name: 'lab_status', description: 'Devices on the wall (ids, sizes, running or not), whether the user paused you, and waiting messages.', inputSchema: { type: 'object', properties: {} } },
  { name: 'boot_devices', description: 'Start all lab devices for a platform (creates the 4 lab iPhones the first time).', inputSchema: { type: 'object', properties: { platform: PLATFORM }, required: ['platform'] } },
  { name: 'build_and_run', description: 'Run the build command from lab.json for a platform, then install and open the app on every running device of that platform. Returns the end of the build output on failure.', inputSchema: { type: 'object', properties: { platform: PLATFORM }, required: ['platform'] } },
  { name: 'install_and_launch', description: 'Install an already-built app (.app for iOS/Mac, .apk for Android) on every running device of the platform and open it.', inputSchema: { type: 'object', properties: { platform: PLATFORM, path: { type: 'string', description: 'Path to the .app or .apk (relative to the project). Defaults to lab.json.' }, app_id: { type: 'string', description: 'Bundle id (iOS) or package name (Android). Defaults to lab.json.' } }, required: ['platform'] } },
  { name: 'open_url', description: 'Open a URL on every running device of the platform, e.g. an Expo dev server (exp://127.0.0.1:8081) or a deep link.', inputSchema: { type: 'object', properties: { platform: PLATFORM, url: { type: 'string' } }, required: ['platform', 'url'] } },
  { name: 'screenshot', description: 'See the screens. Give device_id for one device, or platform for every running device of it (best for checking all sizes at once).', inputSchema: { type: 'object', properties: { device_id: DEVICE, platform: PLATFORM } } },
  { name: 'ui_tree', description: 'The on-screen elements of a device with their labels, ids and positions. Use the positions for tap.', inputSchema: { type: 'object', properties: { device_id: DEVICE }, required: ['device_id'] } },
  { name: 'tap', description: 'Tap a device at x,y in the units ui_tree reports for that device.', inputSchema: { type: 'object', properties: { device_id: DEVICE, x: { type: 'number' }, y: { type: 'number' } }, required: ['device_id', 'x', 'y'] } },
  { name: 'type_text', description: 'Type text into the focused field on a device.', inputSchema: { type: 'object', properties: { device_id: DEVICE, text: { type: 'string' } }, required: ['device_id', 'text'] } },
  { name: 'logs', description: 'Recent app logs from a device (crashes, errors, console output).', inputSchema: { type: 'object', properties: { device_id: DEVICE }, required: ['device_id'] } },
  { name: 'wait_for_user', description: 'Wait for the user to send a message, click an element to change, or resume you. Use when paused, when you need their decision, and after finishing a task so you hear their next request from the device wall.', inputSchema: { type: 'object', properties: { seconds: { type: 'number', description: 'Up to 300. Default 90.' } } } },
  { name: 'git_push', description: 'Commit the project and push it to GitHub. Files that may hold keys or passwords (.env, *.pem, *.key, credentials.json and similar) are always left out.', inputSchema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] } },
  { name: 'open_pull_request', description: 'Commit the changes on their own branch, push it and open a GitHub pull request whose description shows the website at desktop, tablet and phone width. Use it instead of git_push when the user wants to review before the change goes live, or asks for a pull request. Calling it again on the same branch pushes the new work and adds fresh screens to the open pull request.', inputSchema: { type: 'object', properties: { title: { type: 'string', description: 'Short title, also the commit message.' }, description: { type: 'string', description: 'What changed and why, for the reviewer (Markdown).' } }, required: ['title'] } },
  { name: 'room_messages', description: 'Read the group chat for this project, where the user, their friends and other AIs talk about the website. With after (a message id) you get only newer messages; with wait (seconds, up to 25) it waits for the next one.', inputSchema: { type: 'object', properties: { after: { type: 'integer' }, wait: { type: 'integer' } } } },
  { name: 'get_watch_link', description: 'A link the user can open on their phone to watch the screens live (website at every width, phones), straight from the Mac. Give it to the user when they want to watch while you work.', inputSchema: { type: 'object', properties: {} } },
  { name: 'room_send', description: 'Say something in the group chat as yourself, for example what you just changed. Use @name to talk to a person or another AI. Everyone in the room sees fresh screenshots of the website automatically after your changes.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
];
const NO_PAUSE_GATE = new Set(['get_context', 'save_note', 'remember', 'update_brief', 'lab_status', 'wait_for_user', 'room_messages', 'room_send', 'get_watch_link']);

export function agentLabel(name = '') {
  if (/claude[-_. ]?ai/i.test(name)) return 'Claude';
  if (/claude/i.test(name)) return 'Claude Code';
  if (/codex/i.test(name)) return 'Codex';
  if (/antigravity|jetski|gemini/i.test(name)) return 'Antigravity';
  if (/cursor/i.test(name)) return 'Cursor';
  return name || 'AI agent';
}

export function createMcp(lab) {
  const sessions = new Map();

  const text = t => ({ type: 'text', text: String(t) });
  const ok = (...content) => ({ content: content.flat() });
  const fail = msg => ({ content: [text(msg)], isError: true });

  async function call(name, a, agent) {
    if (!NO_PAUSE_GATE.has(name) && lab.state.paused) {
      const resumed = await lab.waitFor(() => !lab.state.paused, 50_000);
      if (!resumed) return fail('The user paused you from the device wall. Stop working now and call wait_for_user until they resume or send instructions.');
    }
    switch (name) {
      case 'get_context': return ok(text(await lab.context()));
      case 'remember': await lab.remember(a.kind, a.text, agent); return ok(text('Remembered. Every AI sees it in get_context.'));
      case 'update_brief': await lab.writeBrief(a.brief, agent); return ok(text('Brief updated.'));
      case 'save_note': await lab.saveNote(a.note, agent); return ok(text('Saved. Any AI that calls get_context will see it.'));
      case 'lab_status': return ok(text(JSON.stringify(await lab.status(), null, 1)));
      case 'boot_devices': {
        const names = (await lab.boot(a.platform)).map(d => `${d.name} (${d.w}x${d.h})`);
        if (!names.length) return fail(`No ${a.platform} lab devices exist after boot. Tell the user to check the Device lab app's setup list.`);
        return ok(text(`${names[0]} is ready${names.length > 1 ? `; ${names.slice(1).join(', ')} ${names.length > 2 ? 'are' : 'is'} starting in the background and will get the app automatically once you have run it` : ''}. You can build_and_run now.`));
      }
      case 'build_and_run': return lab.buildAndRun(a.platform).then(r => (r.ok ? ok(text(r.text)) : fail(r.text)));
      case 'install_and_launch': return lab.installAndLaunch(a.platform, a.path, a.app_id).then(t => ok(text(t)));
      case 'open_url': return lab.openUrl(a.platform, a.url).then(t => ok(text(t)));
      case 'list_templates': return ok(text(lab.listTemplates().map(t => `${t.id}: ${t.name} (${t.kind}, for ${t.for}). ${t.about}`).join('\n') || 'No templates found.'));
      case 'use_template': {
        const r = await lab.startFromTemplate(a.id, !!a.replace, lab.state.agent || 'AI');
        return ok(text(`Started from the ${r.template.name} template; the website is live on the wall. Read index.html (the comment at the top says what to replace), then make it the user's own and call website_screenshot with view "all".`));
      }
      case 'start_website': {
        const w = await lab.web.start();
        return ok(text(`Website running (${w.framework || 'site'}). The user sees it live on the wall at desktop, tablet and phone sizes. Dev server: ${w.target}. Now call website_screenshot with view "all".`));
      }
      case 'website_screenshot': {
        const views = !a.view || a.view === 'all' ? ['desktop', 'tablet', 'phone'] : [a.view];
        const out = [];
        for (const v of views) {
          try { const png = await lab.web.screenshot(v, a.path || '/'); const d = lab.web.views[v]; out.push(text(`${v} (${d.w}x${d.h}), ${a.path || '/'}:`), { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }); }
          catch (e) { out.push(text(`${v}: ${e.message}`)); }
        }
        return ok(out);
      }
      case 'website_logs': return ok(text(lab.web.logsText()));
      case 'open_website_on_phones': return ok(text(await lab.openWebsite(a.platform, a.path || '/')));
      case 'screenshot': {
        const shots = await lab.screenshots(a.device_id, a.platform);
        if (!shots.length) return fail('No running devices to screenshot. Call boot_devices.');
        return ok(shots.flatMap(s => s.error
          ? [text(`${s.name}: ${s.error}`)]
          : s.type === 'image/png'
            ? [text(`${s.name} (${s.w}x${s.h}):`), { type: 'image', data: s.data.toString('base64'), mimeType: 'image/png' }]
            : [text(`${s.name} (${s.w}x${s.h}): mock screen, no image`)]));
      }
      case 'ui_tree': { const d = await lab.device(a.device_id); return ok(text(await lab.driver(d.platform).tree(d.raw))); }
      case 'tap': { const d = await lab.device(a.device_id); await lab.driver(d.platform).tap(d.raw, a.x, a.y); return ok(text('Tapped. Take a screenshot to see the result.')); }
      case 'type_text': { const d = await lab.device(a.device_id); await lab.driver(d.platform).type(d.raw, a.text); return ok(text('Typed.')); }
      case 'logs': { const d = await lab.device(a.device_id); const out = await lab.driver(d.platform).logs(d.raw, lab.config()[d.platform]?.bundleId || lab.config()[d.platform]?.package); return ok(text(String(out).slice(-12_000) || 'No log lines.')); }
      case 'wait_for_user': {
        const ms = Math.min(Math.max(Number(a.seconds) || 90, 5), 300) * 1000;
        const was = lab.state.paused;
        await lab.waitFor(() => lab.state.pending.length > 0 || (was && !lab.state.paused), ms);
        if (lab.state.paused) return ok(text('Still paused by the user. Call wait_for_user again.'));
        return ok(text(lab.state.pending.length ? 'The user responded.' : (was ? 'The user resumed you. Continue.' : 'No message yet. If you have nothing else to do, call wait_for_user again to keep listening for the user.')));
      }
      case 'room_messages': {
        try {
          const r = await lab.room.messages(a.after, a.wait);
          const lines = r.messages.map(m => `#${m.id} ${m.from}${m.type === 'agent' ? ' (AI)' : ''}: ${m.text}`);
          return ok(text(`${lines.join('\n') || 'No new messages.'}\n\nlast_id: ${r.last_id}`));
        } catch (e) { return fail(e.message); }
      }
      case 'room_send': {
        try { await lab.room.send(agentLabel(agent || lab.state.agent || ''), String(a.text || '').slice(0, 4000)); return ok(text('Sent to the group chat.')); }
        catch (e) { return fail(e.message); }
      }
      case 'get_watch_link': return ok(text(lab.state.watchLink
        ? `Live view (watch only): ${lab.state.watchLink}\nIt shows the screens live from the Mac. It stops working after a day or when the user makes new links.`
        : 'Live watching is off. Ask the user to press "Show QR code" under "Watch on your phone" in the Device lab app on their Mac. Meanwhile use website_screenshot to show them the screens here.'));
      case 'open_pull_request': { const r = await lab.pr.open({ title: a.title, body: a.description, who: agent }); return r.ok ? ok(text(r.output)) : fail(r.output); }
      case 'git_push': { const r = await lab.gitPush(a.message, agent); return r.ok ? ok(text(r.output)) : fail(r.output); }
      default: return fail(`Unknown tool ${name}`);
    }
  }

  async function handleOne(msg, sid) {
    const { id, method, params = {} } = msg;
    const reply = result => ({ jsonrpc: '2.0', id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (id === undefined || id === null) return null; // notification
    if (method === 'initialize') {
      const v = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      return reply({ protocolVersion: v, capabilities: { tools: {} }, serverInfo: { name: 'device-lab', version: lab.version || 'dev' }, instructions: INSTRUCTIONS });
    }
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS });
    if (method === 'tools/call') {
      const agent = sessions.get(sid) || lab.state.agent || 'AI agent';
      lab.noteAgent(agent);
      const name = params.name, args = params.arguments || {};
      if (!TOOLS.some(t => t.name === name)) return error(-32602, `Unknown tool ${name}`);
      if (!['lab_status', 'wait_for_user'].includes(name)) lab.emit('agent', describe(name, args), agent);
      let result;
      try { result = await call(name, args, agent); }
      catch (e) { result = fail(e.message); lab.emit('issue', `${name} failed: ${e.message.slice(0, 200)}`, agent); }
      const user = lab.takePending(agent);
      if (user) result.content.push(text(user));
      return reply(result);
    }
    if (method === 'resources/list') return reply({ resources: [] });
    if (method === 'prompts/list') return reply({ prompts: [] });
    return error(-32601, `Method not found: ${method}`);
  }

  /** Handles one HTTP request to /mcp. Returns {status, headers, body}. */
  async function handle(req, body) {
    if (req.method === 'GET') return { status: 405, headers: { allow: 'POST, DELETE' }, body: '' };
    if (req.method === 'DELETE') { sessions.delete(req.headers['mcp-session-id']); return { status: 200, headers: {}, body: '' }; }
    let msg;
    try { msg = JSON.parse(body); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    let sid = req.headers['mcp-session-id'];
    const headers = {};
    const batch = Array.isArray(msg) ? msg : [msg];
    const init = batch.find(m => m.method === 'initialize');
    if (init) {
      sid = randomUUID();
      const name = agentLabel(init.params?.clientInfo?.name) + (req.remote ? ' (remote)' : '');
      sessions.set(sid, name);
      headers['mcp-session-id'] = sid;
      lab.noteAgent(name, true);
    }
    const out = (await Promise.all(batch.map(m => handleOne(m, sid)))).filter(Boolean);
    if (!out.length) return { status: 202, headers, body: '' };
    return json(200, Array.isArray(msg) ? out : out[0], headers);
  }

  // What the remote relay shows Claude while this Mac is briefly offline.
  function info() {
    return { tools: TOOLS, init: { protocolVersion: VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'device-lab', version: lab.version || 'dev' }, instructions: INSTRUCTIONS } };
  }

  return { handle, info };
}

function json(status, obj, headers = {}) {
  return { status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(obj) };
}

function describe(name, a) {
  switch (name) {
    case 'get_context': return 'Read the project notes and handoff context';
    case 'remember': return `Remembered (${a.kind}): ${String(a.text).slice(0, 140)}`;
    case 'update_brief': return 'Updated the project brief';
    case 'save_note': return `Saved a handoff note: ${String(a.note).slice(0, 140)}`;
    case 'start_website': return 'Starting the website';
    case 'use_template': return 'Starting from a template';
    case 'list_templates': return 'Looking at the templates';
    case 'website_screenshot': return `Looking at the website${a.view && a.view !== 'all' ? ` (${a.view})` : ' at every width'}${a.path && a.path !== '/' ? ` · ${a.path}` : ''}`;
    case 'website_logs': return 'Reading website errors and logs';
    case 'open_website_on_phones': return `Opening the website on ${a.platform === 'ios' ? 'the iPhone' : 'the Android phone'}`;
    case 'boot_devices': return `Starting ${a.platform} devices`;
    case 'build_and_run': return `Building and running on ${a.platform}`;
    case 'install_and_launch': return `Installing on ${a.platform}`;
    case 'open_url': return `Opening ${a.url} on ${a.platform}`;
    case 'screenshot': return a.device_id ? 'Looking at one screen' : `Looking at every ${a.platform || ''} screen`.replace(/\s+/g, ' ');
    case 'ui_tree': return 'Reading the elements on screen';
    case 'tap': return 'Tapping';
    case 'type_text': return `Typing "${String(a.text).slice(0, 40)}"`;
    case 'logs': return 'Reading app logs';
    case 'open_pull_request': return `Opening a pull request: ${String(a.title).slice(0, 80)}`;
    case 'get_watch_link': return 'Getting the live view link';
    case 'git_push': return `Pushing to GitHub: ${String(a.message).slice(0, 80)}`;
    default: return name;
  }
}
