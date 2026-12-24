<div align="center">

# Device lab

**Watch your AI build your website, live, at every screen size.**

Claude Code, Codex, Cursor, Antigravity or any MCP AI writes the code. You watch it happen on desktop, tablet and phone
side by side, click anything to change it, and undo any step. Free, and it runs on your own Mac.

[**Download for Mac**](https://github.com/pulipakaharshith-alt/device-lab/releases/latest/download/Device-Lab-arm64.dmg) · [Try the live demo](https://findvyb.com/devicelab) · [Quick start](#quick-start) · [Templates](#templates) · [Full guide](docs/GUIDE.md)

[![Tests](https://github.com/pulipakaharshith-alt/device-lab/actions/workflows/test.yml/badge.svg)](https://github.com/pulipakaharshith-alt/device-lab/actions/workflows/test.yml)
![Free](https://img.shields.io/badge/price-free-2ea44f)
![macOS](https://img.shields.io/badge/macOS-Apple%20silicon-000000?logo=apple)
![MCP](https://img.shields.io/badge/works%20with-any%20MCP%20AI-6e56cf)
[![License: PolyForm Shield](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-blue)](LICENSE.md)

<img src="docs/images/wall.png" alt="The Device lab wall: one website shown at desktop, tablet and phone widths, with the AI's steps listed on the right" width="900">

</div>

## Why

AI coding tools write a website in minutes, but you only see the result one screen at a time, after the fact.
Device lab puts every width on one wall while the AI works, so you catch the broken phone layout the moment it
appears, and tell the AI what to fix by clicking on it.

## What you can do

| | |
|---|---|
| **See every width at once** | Desktop (1440), tablet (834) and phone (390) side by side, with live reload as the AI saves. |
| **Click to change** | Turn on Edit, click any element on any screen, type what should change. Your AI gets the element, the file and your words. |
| **Steer the AI** | Type a message, or press **Pause AI** and it stops at its next step. |
| **Undo anything** | Every save is a step. **See what changed** shows the lines; **Go back here** restores the files. |
| **Start from a template** | 10 original portfolio and website templates. Pick one and your AI makes it yours. |
| **Switch AIs freely** | Claude Code, Codex, Cursor and Antigravity share the same notes, so when one runs out of credits another carries on. |
| **Push to GitHub** | Sign in with GitHub, untick anything you want to keep, push. Files like `.env` are never committed, and a push stops if one is already in a commit it would upload. |
| **Pull requests with screens** | Tick **Open a pull request** when you push, or ask your AI to. The change goes on its own branch, and the pull request shows the website at desktop, tablet and phone width, so a reviewer sees it without running it. |
| **Use it from Claude on your phone** | Remote mode: Claude on the web or the Claude app uses the lab on your Mac through a private link, with screenshots in the chat. The Mac can stay awake with the lid closed while plugged in. |
| **Group chat with friends and their AIs** | Start a chat for your website, invite friends with a link and add any AI (Claude, ChatGPT, Grok, Gemini, Cursor, your own bot) with an API key, webhook or MCP. Every AI sees the screens and the project. |
| **Watch from your phone** | Scan a QR code and see the wall on your phone, peer to peer. |
| **iPhone and Android (optional)** | Building a phone app? Add simulators and emulators to the same wall. Websites never need Xcode. |

## Quick start

Prefer the terminal, or not on a Mac? Run it from source. **Websites need only Node 20+ and git.** No Xcode, no Android Studio.

```sh
git clone https://github.com/pulipakaharshith-alt/device-lab.git
cd device-lab
node helper/lab.mjs start --project ~/code/my-site
open http://127.0.0.1:4545
```

`~/code/my-site` can be an existing project (Next.js, Vite, Astro, SvelteKit, Nuxt, Remix, plain HTML and more are
detected for you) or an empty folder: the wall then offers templates and ideas.

Then connect your AI. For Claude Code, from the `device-lab` folder:

```sh
claude mcp add device-lab -- node "$PWD/helper/channel.mjs"
claude --dangerously-load-development-channels server:device-lab
```

<details>
<summary>Codex, Cursor, Antigravity and other MCP AIs</summary>

| AI | Setup |
|---|---|
| Codex | In `~/.codex/config.toml`: `[mcp_servers.device-lab]` with `command = "node"` and `args = ["/full/path/to/device-lab/helper/mcp-stdio.mjs"]` |
| Cursor, Antigravity, Claude Desktop | MCP config: `{"mcpServers": {"device-lab": {"command": "node", "args": ["/full/path/to/device-lab/helper/mcp-stdio.mjs"]}}}` |
| Anything else | Any AI that speaks MCP over stdio, or over HTTP at `http://127.0.0.1:4545/mcp`, works. |

</details>

Now ask your AI: *"Build me a landing page for my bakery and check it at every width."*

**No Mac handy?** Try everything with mock phones on any computer: `node helper/lab.mjs start --project /tmp/try --mock`.

## Templates

Ten original, hand-built starting points. Each is one self-contained `index.html`: no fonts, images or scripts from
the internet, readable contrast, 44 px tap targets, and checked at 390, 834 and 1440 px.

<img src="docs/images/templates.png" alt="The template gallery showing five website templates" width="900">

| Portfolios | Websites |
|---|---|
| **Minimal**: designers and creatives | **Software product**: hero, features, pricing, FAQ |
| **Developer**: projects, tech tags, open source | **Café or local shop**: menu, hours, map, booking |
| **Photographer**: filterable gallery and booking | **Mobile app launch**: phone mockup, reviews, download |
| **Writer**: editorial articles and newsletter | **Studio or agency**: work, process, team, contact |
| **Case studies**: problem, role and results | **Event**: countdown, speakers, schedule, tickets |

Pick one on the wall (**Templates**), or ask your AI: *"Start from the café template and make it about my shop."*
Browse them all in the [live demo](https://findvyb.com/devicelab).

<img src="docs/images/template-on-wall.png" alt="The Software product template shown at desktop, tablet and phone widths on the wall" width="900">

## How it works

```
 Your AI (Claude Code, Codex, Cursor...)
        │  MCP tools: start_website, website_screenshot, use_template, wait_for_user...
        ▼
 Device lab helper on 127.0.0.1  ──►  your own dev server (npm run dev)
        │
        ▼
 The wall in your browser: every width, steps, click to change, push
```

- The helper starts your project's own dev server and shows it through a local preview at three widths.
- Your AI uses MCP tools to start the site, take screenshots at any width, read errors and wait for your messages.
- Everything stays on your machine. The helper listens on 127.0.0.1 only. No account, no cloud, no AI costs.
- Two exceptions, each only if you turn it on: the group chat (the room, its messages and the shared screenshots live on Device lab's server so friends and their AIs can join) and Remote mode (Claude's requests and the answers pass through Device lab's relay).

The [full guide](docs/GUIDE.md) covers every tool, `lab.json` options, phone apps, safety and project memory.

## Group chat

Press **Group chat** next to Activity and Steps, then **Start the group chat**.

- **Invite friends**: copy the link. They open it in any browser, see the website at every width and chat with you.
- **Add an AI**: name it, and you get an API key plus ready-to-paste setup for Claude Code, Cursor, any MCP client, a webhook or plain REST. Say `@name` in the chat to ask it something.
- **Screens and context**: the wall shares desktop, tablet and phone screenshots with the project brief, notes, errors and recent activity, and again after each change. Any AI in the room can ask for fresh ones.

Connecting an AI: [docs/AGENTS.md](docs/AGENTS.md).

## Remote mode

Build from Claude on your phone while your Mac does the work. In the Mac app, press **Turn on Remote mode**,
copy the link, and add it in Claude under **Settings, Connectors, Add custom connector**. Your Mac connects
out to Device lab's relay; nothing on it is opened to the internet. Details, keeping the Mac awake with the
lid closed, and privacy: [docs/REMOTE.md](docs/REMOTE.md).

## Mac app

**[Download Device Lab for Mac](https://github.com/pulipakaharshith-alt/device-lab/releases/latest/download/Device-Lab-arm64.dmg)** (free, Apple silicon: M1 or newer)

1. Open the DMG and drag **Device Lab** to Applications.
2. Open it. It's signed and notarized by Apple, so it opens like any other Mac app.
3. The setup window checks Node and Git (all a website needs) and gives one button for anything missing.
   iPhone and Android are optional, under *Also build iPhone or Android apps*.
4. Pick your project (or **Sign in with GitHub** and open a repo), press **Connect** next to your AI, and open the wall.

All releases are on the [Releases page](https://github.com/pulipakaharshith-alt/device-lab/releases). To build the app
yourself, see [docs/MAINTAINERS.md](docs/MAINTAINERS.md).

## Contributing

Bug reports and ideas are very welcome: [open an issue](https://github.com/pulipakaharshith-alt/device-lab/issues/new/choose).
Before a pull request, read [CONTRIBUTING.md](CONTRIBUTING.md) and run the end-to-end suite:

```sh
node test/e2e.mjs   # needs Playwright with Chromium
```

Found a security problem? Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

Device lab is free to use under the [PolyForm Shield License 1.0.0](LICENSE.md). Use it for anything, change it and
share it, but you may not use it to build a product that competes with Device lab. It is source available, not
open source. The Device lab and VYB names are not licensed. See [NOTICE.md](NOTICE.md).

Copyright (c) 2026 UNYFO, Inc.

<div align="center">

**Made by [VYB](https://findvyb.com).** Want all your AI agents and your Mac working from inside your phone's keyboard? [Get VYB](https://findvyb.com).

</div>
