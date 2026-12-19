/* Device lab rooms: a group chat for you, your friends and everyone's own AI agents, around one website.
   Used by the device wall (findvyb.com/devicelab and the Mac app) and by the invite page (/devicelab/room).
   Talks to the `room` Supabase Edge Function; see docs/AGENTS.md for the API the AIs use. */
(function () {
  'use strict';
  const API = 'https://vkqjltadljwgotxrirxr.supabase.co/functions/v1/room';
  const INVITE = 'https://findvyb.com/devicelab/room#';
  const DOCS = 'https://github.com/pulipakaharshith-alt/device-lab/blob/main/docs/AGENTS.md';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const ago = iso => { if (!iso) return ''; const s = Math.max(0, (Date.now() - new Date(iso)) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(iso).toLocaleDateString(); };
  const time = iso => new Date(iso).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  // Light formatting for AI replies: `code`, **bold**, and links. Everything else stays plain text.
  const fmt = t => esc(t).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/(https:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');

  async function call(path, opts = {}) {
    const r = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: Object.assign({'content-type': 'application/json'}, opts.headers || {}), body: opts.body ? JSON.stringify(opts.body) : undefined, signal: opts.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('Request failed (' + r.status + ')'));
    return j;
  }

  const CSS = `
.dlr{display:flex;flex-direction:column;min-height:0;flex:1;color:var(--ink,#0a0c14)}
.dlr-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:0 18px 8px}
.dlr-head .dlr-name{font-weight:700;font-size:15px;flex:1 1 100%;overflow-wrap:anywhere}
.dlr-btn{min-height:40px;padding:0 14px;border-radius:20px;border:0;background:light-dark(#e4ebfa,#1f2a4a);color:light-dark(#1a3fa8,#cfe0ff);font-weight:600;font-size:14px;cursor:pointer}
.dlr-btn.primary{background:#0b6fe0;color:#fff}
.dlr-btn:disabled{opacity:.55;cursor:default}
.dlr-ais{display:flex;flex-wrap:wrap;gap:6px;padding:0 18px 8px}
.dlr-chip{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 10px;border-radius:16px;border:1px solid var(--line,#e2e6ef);background:transparent;color:var(--ink,#0a0c14);font-size:13px;cursor:pointer}
.dlr-chip i{width:8px;height:8px;border-radius:50%;background:#9aa3b5}.dlr-chip i.on{background:#21a366}.dlr-chip i.bad{background:#e0533d}
.dlr-shots{padding:0 18px 10px}
.dlr-shots .seg{display:inline-flex;gap:4px;background:var(--card,#f4f6fb);border-radius:12px;padding:4px;margin-bottom:8px}
.dlr-shots .seg button{min-height:36px;padding:0 12px;border:0;border-radius:9px;background:transparent;color:var(--mute,#545b6b);font-weight:600;font-size:14px}
.dlr-shots .seg button[aria-pressed=true]{background:var(--bg,#fff);color:var(--ink,#0a0c14);box-shadow:0 1px 2px rgba(0,0,0,.12)}
.dlr-shots .frame{border:1px solid var(--line,#e2e6ef);border-radius:12px;overflow:auto;max-height:46vh;background:var(--card,#f4f6fb)}
@media(max-width:600px){.dlr-shots .frame{max-height:30vh}}
.dlr-shots img{display:block;width:100%;height:auto}
.dlr-shots .meta{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;color:var(--mute,#545b6b);font-size:13px;margin-top:6px}
.dlr-list{list-style:none;margin:0;padding:4px 18px 12px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:2px;min-height:120px}
.dlr-list li{display:flex;flex-direction:column;align-items:flex-start;margin-top:8px}
.dlr-list li small{font-size:12px;margin:0 12px 3px;color:var(--mute,#545b6b)}
.dlr-list li small .ai{display:inline-block;font-size:10.5px;font-weight:700;padding:0 5px;border-radius:5px;margin-left:4px;background:light-dark(#efe6fb,#2d2246);color:light-dark(#5b2bb5,#d4c2ff)}
.dlr-list .b{max-width:86%;padding:8px 13px;border-radius:19px 19px 19px 6px;background:light-dark(#e9e9eb,#26252a);font-size:15px;line-height:1.38;overflow-wrap:anywhere;white-space:pre-wrap}
.dlr-list li.agent .b{background:light-dark(#f1ebfb,#2a2440)}
.dlr-list li.me{align-items:flex-end}
.dlr-list li.me .b{background:#0b6fe0;color:#fff;border-radius:19px 19px 6px 19px}
.dlr-list li.me .b a{color:#fff}
.dlr-list li.system{align-items:center}
.dlr-list li.system .b{background:none;color:var(--mute,#545b6b);font-size:13px;text-align:center;padding:2px 8px;max-width:92%}
.dlr-list li.same{margin-top:0}.dlr-list li.same small{display:none}
.dlr-list code{font:13px ui-monospace,Menlo,monospace;background:rgba(127,127,127,.18);padding:1px 4px;border-radius:5px}
.dlr-form{display:flex;align-items:center;gap:8px;padding:10px 14px 14px;border-top:1px solid var(--line,#e2e6ef)}
.dlr-form input{flex:1;min-width:0;min-height:44px;padding:0 16px;border-radius:22px;border:1px solid light-dark(#c9ccd3,#3a3a3e);background:var(--bg,#fff);color:var(--ink,#0a0c14);font-size:16px}
.dlr-form input:focus{outline:none;border-color:#0b6fe0}
.dlr-form .send{width:44px;height:44px;flex:none;border-radius:50%;border:0;padding:0;background:#0b6fe0;color:#fff;display:grid;place-items:center}
.dlr-form .send:disabled{background:light-dark(#c9ccd3,#3a3a3e)}
.dlr-form .send svg{width:20px;height:20px}
.dlr-err{color:light-dark(#b4231a,#ff9b8f);font-size:13px;padding:0 18px 6px;font-weight:600}
.dlr-start{padding:8px 18px 18px;display:flex;flex-direction:column;gap:12px;align-items:flex-start}
.dlr-start p{margin:0;color:var(--mute,#545b6b);font-size:15px;line-height:1.45}
.dlr-dlg{border:0;border-radius:18px;padding:22px;width:min(560px,calc(100vw - 24px));max-height:calc(100vh - 32px);background:var(--bg,#fff);color:var(--ink,#0a0c14);box-shadow:0 20px 60px rgba(0,0,0,.35)}
.dlr-dlg::backdrop{background:rgba(5,8,16,.55)}
.dlr-dlg h2{font-size:22px;margin:0 0 6px}
.dlr-dlg p{color:var(--mute,#545b6b);margin:0 0 14px;font-size:15px;line-height:1.45}
.dlr-dlg label{display:block;font-weight:600;font-size:14px;margin:0 0 6px}
.dlr-dlg input[type=text],.dlr-dlg input[type=url],.dlr-dlg select{width:100%;min-height:44px;border-radius:12px;border:1.5px solid var(--line,#e2e6ef);background:var(--bg,#fff);color:var(--ink,#0a0c14);padding:0 12px;font-size:16px;margin-bottom:14px}
.dlr-dlg .row{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:6px}
.dlr-dlg .hint{font-size:13px;color:var(--mute,#545b6b);margin:-8px 0 14px}
.dlr-code{position:relative;margin:0 0 12px}
.dlr-code pre{margin:0;padding:12px 64px 12px 12px;border-radius:12px;background:light-dark(#f4f6fb,#0b0f1c);font:12.5px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-all;user-select:all}
.dlr-code button{position:absolute;right:6px;top:6px;min-height:36px;padding:0 10px;border-radius:9px;border:0;background:#0b6fe0;color:#fff;font-weight:600;font-size:13px}
.dlr-tabs{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0 10px}
.dlr-tabs button{min-height:36px;padding:0 12px;border-radius:9px;border:1px solid var(--line,#e2e6ef);background:transparent;color:var(--ink,#0a0c14);font-size:13.5px;font-weight:600}
.dlr-tabs button[aria-pressed=true]{background:var(--ink,#0a0c14);color:var(--bg,#fff)}
.dlr-warn{background:light-dark(#fff6e0,#3a2e10);color:light-dark(#6b4a00,#ffe3a3);padding:10px 12px;border-radius:12px;font-size:14px;margin:0 0 12px}
`;
  function addCss() { if (document.getElementById('dlr-css')) return; const s = document.createElement('style'); s.id = 'dlr-css'; s.textContent = CSS; document.head.appendChild(s); }
  const SEND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>';

  function copy(text, btn) {
    const done = () => { if (btn) { const t = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = t; }, 1400); } };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallback());
    else fallback();
    function fallback() { const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); done(); } catch (_) {} ta.remove(); }
  }

  /* mount(el, opts)
     opts.code       room code (from the invite link)
     opts.hostKey    only the host has it: lets it remove AIs and share screens
     opts.onShare    host only: async () => screens were captured and sent (wall or helper does the capture)
     opts.showScreens  show the latest screens above the chat (the invite page)
     opts.onLeave    optional: show a "Leave" link (host can start over) */
  function mount(el, opts) {
    addCss();
    const me = () => localStorage.getItem('dl.room.name') || '';
    // This browser's secret for its name in this room, so nobody else can post as you.
    const member = () => { const k = 'dl.room.member.' + opts.code; let t = localStorage.getItem(k); if (!t) { t = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem(k, t); } return t; };
    const st = { code: opts.code, hostKey: opts.hostKey || '', last: 0, agents: [], room: null, screens: [], view: 'desktop', stop: false, ctrl: null, lastFrom: '', lastAt: '' };
    el.innerHTML = '<div class="dlr">' +
      '<div class="dlr-head"><span class="dlr-name" data-name>Group chat</span>' +
      '<button class="dlr-btn" type="button" data-invite>Invite friends</button>' +
      '<button class="dlr-btn" type="button" data-add>Add an AI</button>' +
      (opts.onShare ? '<button class="dlr-btn" type="button" data-share>Share screen</button>' : '') +
      (opts.onLeave ? '<button class="dlr-btn" type="button" data-leave>New room</button>' : '') + '</div>' +
      '<div class="dlr-ais" data-ais></div>' +
      (opts.showScreens ? '<div class="dlr-shots" data-shots></div>' : '') +
      '<div class="dlr-err" data-err hidden></div>' +
      '<ol class="dlr-list" data-list aria-live="polite" aria-label="Group chat messages"></ol>' +
      '<form class="dlr-form" data-form><input data-text autocomplete="off" aria-label="Message the room" placeholder="' + (me() ? 'Message everyone, or @name an AI' : 'Type your name to join') + '">' +
      '<button class="send" type="submit" aria-label="Send" title="Send" disabled>' + SEND + '</button></form></div>';
    const q = s => el.querySelector(s);
    const list = q('[data-list]'), input = q('[data-text]'), sendBtn = q('.send');
    const err = m => { const e = q('[data-err]'); e.textContent = m || ''; e.hidden = !m; };

    function add(m) {
      const li = document.createElement('li');
      const mine = m.type === 'human' && m.from === me();
      li.className = m.type + (mine ? ' me' : '');
      if (m.type !== 'system' && m.from === st.lastFrom && m.at && st.lastAt && (new Date(m.at) - new Date(st.lastAt)) < 120000) li.classList.add('same');
      st.lastFrom = m.type === 'system' ? '' : m.from; st.lastAt = m.at;
      li.innerHTML = (m.type === 'system' ? '' : '<small>' + esc(mine ? 'You' : m.from) + (m.type === 'agent' ? '<span class="ai">AI</span>' : '') + ' · ' + esc(time(m.at)) + '</small>') + '<div class="b">' + (m.type === 'agent' ? fmt(m.text) : esc(m.text)) + '</div>';
      const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      list.appendChild(li);
      while (list.children.length > 300) list.firstChild.remove();
      if (atBottom || mine) list.scrollTop = list.scrollHeight;
    }

    async function loadRoom() {
      try {
        const r = await call('/rooms/' + st.code);
        st.room = r.room; st.agents = r.agents; st.screens = r.screens || [];
        q('[data-name]').textContent = r.room.name;
        drawAis(); drawShots(); err('');
      } catch (e) { err(e.message); }
    }
    function drawAis() {
      const box = q('[data-ais]');
      box.innerHTML = st.agents.map(a => {
        const d = a.last_delivery; const bad = d && (d.status === 0 || d.status >= 400);
        const on = (a.last_seen_at && Date.now() - new Date(a.last_seen_at) < 10 * 60000) || (d && d.status >= 200 && d.status < 300);
        return '<button type="button" class="dlr-chip" data-ai="' + esc(a.id) + '" title="' + esc(a.name + ' details') + '"><i class="' + (bad ? 'bad' : on ? 'on' : '') + '"></i>' + esc(a.name) + '</button>';
      }).join('');
    }
    function drawShots() {
      const box = q('[data-shots]'); if (!box) return;
      if (!st.screens.length) { box.innerHTML = '<p class="meta">No screens shared yet. <button class="dlr-btn" type="button" data-fresh>Ask for fresh screens</button></p>'; return; }
      if (!st.screens.some(s => s.label === st.view)) st.view = st.screens[0].label;
      const s = st.screens.find(x => x.label === st.view);
      box.innerHTML = '<div class="seg" role="group" aria-label="Screen size">' + st.screens.map(x => '<button type="button" data-view="' + x.label + '" aria-pressed="' + (x.label === st.view) + '">' + x.label.charAt(0).toUpperCase() + x.label.slice(1) + '</button>').join('') + '</div>' +
        '<div class="frame"><img alt="' + esc('The website at ' + s.label + ' width') + '" src="' + esc(s.url) + '"></div>' +
        '<div class="meta"><span>' + esc(s.width + ' px wide, shared ' + ago(s.captured_at)) + '</span><button class="dlr-btn" type="button" data-fresh>Ask for fresh screens</button></div>';
    }

    async function poll() {
      try {
        const first = await call('/rooms/' + st.code + '/messages');
        first.messages.forEach(add); st.last = first.last_id; list.scrollTop = list.scrollHeight;
      } catch (e) { err(e.message); }
      while (!st.stop) {
        try {
          st.ctrl = new AbortController();
          const r = await call('/rooms/' + st.code + '/messages?after=' + st.last + '&wait=25', { signal: st.ctrl.signal });
          r.messages.forEach(add);
          if (r.messages.length) st.last = r.last_id;
          if (r.messages.some(m => m.type === 'system' || m.type === 'agent')) loadRoom();
          err('');
        } catch (e) { if (st.stop) return; err(navigator.onLine === false ? 'You are offline. Messages will catch up.' : ''); await new Promise(r => setTimeout(r, 3000)); }
      }
    }

    input.addEventListener('input', () => { sendBtn.disabled = !input.value.trim(); });
    q('[data-form]').addEventListener('submit', async e => {
      e.preventDefault();
      const text = input.value.trim(); if (!text) return;
      if (!me()) { localStorage.setItem('dl.room.name', text.slice(0, 40)); input.value = ''; sendBtn.disabled = true; input.placeholder = 'Message everyone, or @name an AI'; add({ type: 'system', text: 'You are ' + me() + ' in this chat. Write @ and an AI\'s name to ask it something.' }); return; }
      input.value = ''; sendBtn.disabled = true;
      try { await call('/rooms/' + st.code + '/messages', { body: { name: me(), text, member: member() } }); err(''); }
      catch (e2) {
        input.value = text; sendBtn.disabled = false;
        if (/Pick another name/.test(e2.message)) { localStorage.removeItem('dl.room.name'); input.value = ''; sendBtn.disabled = true; input.placeholder = 'Type your name to join'; }
        err(e2.message);
      }
    });

    el.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b || !el.contains(b)) return;
      if (b.hasAttribute('data-invite')) return inviteDialog();
      if (b.hasAttribute('data-add')) return addDialog();
      if (b.hasAttribute('data-leave')) { st.stop = true; if (st.ctrl) st.ctrl.abort(); return opts.onLeave(); }
      if (b.hasAttribute('data-share')) { b.disabled = true; const t = b.textContent; b.textContent = 'Sharing…'; try { await opts.onShare(); b.textContent = 'Shared'; } catch (e3) { err(e3.message); b.textContent = t; } setTimeout(() => { b.textContent = t; b.disabled = false; }, 1500); return; }
      if (b.dataset.ai) return aiDialog(st.agents.find(a => a.id === b.dataset.ai));
      if (b.dataset.view) { st.view = b.dataset.view; return drawShots(); }
      if (b.hasAttribute('data-fresh')) { b.disabled = true; b.textContent = 'Asked'; try { await call('/rooms/' + st.code + '/refresh', { body: {} }); } catch (_) {} setTimeout(loadRoom, 9000); setTimeout(loadRoom, 20000); }
    });

    function dialog(html) {
      const d = document.createElement('dialog'); d.className = 'dlr-dlg'; d.innerHTML = html; document.body.appendChild(d);
      d.addEventListener('close', () => d.remove());
      d.addEventListener('click', e => { if (e.target === d) d.close(); const c = e.target.closest('[data-copy]'); if (c) copy(c.closest('.dlr-code').querySelector('pre').textContent, c); if (e.target.closest('[data-close]')) d.close(); });
      d.showModal(); return d;
    }
    const codeBlock = t => '<div class="dlr-code"><pre>' + esc(t) + '</pre><button type="button" data-copy>Copy</button></div>';

    function inviteDialog() {
      dialog('<h2>Invite friends</h2><p>Anyone with this link can read and write in this room, see the shared screens and add their own AI. Send it only to people you trust.</p>' +
        codeBlock(INVITE + st.code) + '<div class="row"><button class="dlr-btn primary" type="button" data-close>Done</button></div>');
    }

    function addDialog() {
      if (!me() && !st.hostKey) { err('Type your name in the chat first, then add an AI.'); input.focus(); return; }
      const d = dialog('<h2>Add an AI to the room</h2><p>Any AI can join: Claude, ChatGPT, Grok, Gemini, Cursor, OpenClaw or your own bot. It gets an API key, sees the shared screens and the project, and talks here like everyone else.</p>' +
        '<form data-addform><label for="dlrAiName">Its name in the chat</label><input type="text" id="dlrAiName" required maxlength="40" placeholder="Grok" autocomplete="off">' +
        '<label for="dlrHook">Webhook (optional)</label><input type="url" id="dlrHook" placeholder="https://your-bot.example/devicelab" autocomplete="off">' +
        '<p class="hint">For bots on a server: we POST each message to this address and post its reply. Leave empty for MCP or the API.</p>' +
        '<label for="dlrTrig">Wake it on</label><select id="dlrTrig"><option value="mentions">Only when someone writes @its name</option><option value="all">Every message</option></select>' +
        '<div class="dlr-err" data-adderr hidden style="padding:0 0 10px"></div>' +
        '<div class="row"><button class="dlr-btn" type="button" data-close>Cancel</button><button class="dlr-btn primary" type="submit">Add to room</button></div></form>');
      d.querySelector('[data-addform]').addEventListener('submit', async e => {
        e.preventDefault();
        const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
        const fe = d.querySelector('[data-adderr]');
        try {
          const r = await call('/rooms/' + st.code + '/agents', { headers: st.hostKey ? { 'x-host-key': st.hostKey } : {}, body: { name: d.querySelector('#dlrAiName').value.trim(), webhook_url: d.querySelector('#dlrHook').value.trim() || undefined, trigger: d.querySelector('#dlrTrig').value, added_by: me() || undefined, member: member() } });
          d.close(); keyDialog(r); loadRoom();
        } catch (e4) { fe.textContent = e4.message; fe.hidden = false; btn.disabled = false; }
      });
    }

    function keyDialog(r) {
      const name = r.agent.name, key = r.api_key, mcp = r.mcp_url;
      const prompt = 'You are "' + name + '" in a Device lab group chat, where friends build a website together with their AIs. Use the device-lab-room tools: call get_room first, then see_screen to look at the website at desktop, tablet and phone sizes. Reply with send_message, and keep listening with read_messages (after = the last id, wait = 25). Answer when someone writes @' + name + '. Be short and specific, like a teammate in a chat.';
      const tabs = {
        'Claude Code': 'claude mcp add --transport http device-lab-room ' + mcp + ' \\\n  --header "Authorization: Bearer ' + key + '"',
        'Cursor, Claude Desktop, others': JSON.stringify({ mcpServers: { 'device-lab-room': { url: mcp, headers: { Authorization: 'Bearer ' + key } } } }, null, 2),
        'Any code (REST)': '# What the room is building, the latest messages and screen links\ncurl -H "Authorization: Bearer ' + key + '" ' + r.api + '/v1/context\n\n# Say something\ncurl -X POST -H "Authorization: Bearer ' + key + '" -H "content-type: application/json" \\\n  -d \'{"text":"Hi, I can see the site."}\' ' + r.api + '/v1/messages\n\n# Wait for new messages (up to 25 s)\ncurl -H "Authorization: Bearer ' + key + '" "' + r.api + '/v1/messages?after=0&wait=25"',
      };
      if (r.webhook_secret) tabs.Webhook = 'Webhook secret (to check the X-DeviceLab-Signature header):\n' + r.webhook_secret + '\n\nEach message that wakes ' + name + ' is POSTed with the chat history, the context and screen links.\nReply with JSON {"reply": "your message"}, or POST to /v1/messages later.';
      const all = 'Device lab room: ' + (st.room ? st.room.name : '') + '\nAI name: ' + name + '\nAPI key: ' + key + '\nMCP server (HTTP): ' + mcp + '\nREST API: ' + r.api + '\n' + (r.webhook_secret ? 'Webhook secret: ' + r.webhook_secret + '\n' : '') + 'Docs: ' + DOCS + '\n\nInstructions for the AI:\n' + prompt;
      const d = dialog('<h2>' + esc(name) + ' is in the room</h2><div class="dlr-warn">Copy the key now. It is shown only once, and anyone with it can talk in this room as ' + esc(name) + '.</div>' +
        '<label>API key</label>' + codeBlock(key) +
        '<label>Connect it</label><div class="dlr-tabs" role="group" aria-label="How to connect">' + Object.keys(tabs).map((t, i) => '<button type="button" data-tab="' + esc(t) + '" aria-pressed="' + (i === 0) + '">' + esc(t) + '</button>').join('') + '</div>' +
        '<div data-tabbody>' + codeBlock(tabs[Object.keys(tabs)[0]]) + '</div>' +
        '<label>Then tell your AI</label>' + codeBlock(prompt) +
        '<div class="row"><button class="dlr-btn" type="button" data-all>Copy everything</button><button class="dlr-btn primary" type="button" data-close>Done</button></div>');
      d.addEventListener('click', e => {
        const t = e.target.closest('[data-tab]');
        if (t) { d.querySelectorAll('[data-tab]').forEach(x => x.setAttribute('aria-pressed', String(x === t))); d.querySelector('[data-tabbody]').innerHTML = codeBlock(tabs[t.dataset.tab]); }
        const a = e.target.closest('[data-all]'); if (a) copy(all, a);
      });
    }

    function aiDialog(a) {
      if (!a) return;
      const d0 = a.last_delivery;
      const how = a.webhook ? 'Webhook, woken by ' + (a.trigger === 'all' ? 'every message' : '@' + a.name) : 'MCP or API';
      const last = d0 ? 'Last webhook: ' + (d0.status ? 'HTTP ' + d0.status : 'no answer') + (d0.note ? ', ' + d0.note : '') + ', ' + ago(d0.at) : (a.last_seen_at ? 'Last seen ' + ago(a.last_seen_at) : 'Not connected yet');
      const d = dialog('<h2>' + esc(a.name) + '</h2><p>' + esc(how) + '. Key ending in …' + esc(a.key_hint) + (a.added_by ? '. Added by ' + esc(a.added_by) : '') + '.</p><p>' + esc(last) + '.</p>' +
        '<div class="dlr-err" data-rmerr hidden style="padding:0 0 10px"></div><div class="row">' +
        (st.hostKey ? '<button class="dlr-btn" type="button" data-rm style="color:#b4231a">Remove from room</button>' : '') + '<button class="dlr-btn primary" type="button" data-close>Done</button></div>');
      const rm = d.querySelector('[data-rm]');
      if (rm) rm.addEventListener('click', async () => {
        if (rm.dataset.sure !== '1') { rm.dataset.sure = '1'; rm.textContent = 'Tap again to remove'; return; }
        try { await call('/rooms/' + st.code + '/agents/' + a.id, { method: 'DELETE', headers: { 'x-host-key': st.hostKey } }); d.close(); loadRoom(); }
        catch (e5) { const fe = d.querySelector('[data-rmerr]'); fe.textContent = e5.message; fe.hidden = false; }
      });
    }

    loadRoom(); poll();
    const timer = setInterval(() => { if (!document.hidden) loadRoom(); }, 30000);
    return { reload: loadRoom, destroy() { st.stop = true; clearInterval(timer); if (st.ctrl) st.ctrl.abort(); el.innerHTML = ''; } };
  }

  /* Host helpers: start a room, and keep its screens fresh. */
  async function create(name, context) { return call('/rooms', { body: { name, context } }); }
  async function share(code, hostKey, screens, context) { return call('/rooms/' + code + '/screens', { headers: { 'x-host-key': hostKey }, body: { screens, context } }); }
  // Waits for "fresh screens please" from anyone in the room or any AI, and calls capture() each time.
  function watchRefresh(code, hostKey, capture) {
    let stop = false, after = new Date().toISOString();
    (async () => {
      while (!stop) {
        try {
          const r = await call('/rooms/' + code + '/host?wait=25&after=' + encodeURIComponent(after), { headers: { 'x-host-key': hostKey } });
          if (r.refresh_requested_at && Date.parse(r.refresh_requested_at) > Date.parse(after)) { after = r.refresh_requested_at; await capture().catch(() => {}); }
        } catch (_) { await new Promise(res => setTimeout(res, 5000)); }
      }
    })();
    return () => { stop = true; };
  }

  window.DLRoom = { API, INVITE, mount, create, share, watchRefresh, call };
})();
