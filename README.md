# Device lab

A device wall where your AI builds a website or an app and you watch every step live: a website at
desktop, tablet and phone widths side by side, and apps on an iPhone and an Android phone. (Mac and Windows apps are planned for later.) You can pause the AI, type instructions,
or click any element on any screen and say what should change. Any AI that speaks MCP (Claude Code,
Codex, Antigravity, Cursor) can drive it, and they all share the same notes, so when one runs out
of credits another carries on.

Everything runs on **your own Mac**: no cloud Macs, no AI costs for us. Free.

**Websites first.** A website needs only Node and git: no Xcode, no Android Studio, minutes to set up.
Phone apps are an optional extra for people who build them.

## For users: the Mac app

1. Download **Device Lab.dmg**, drag it to Applications, open it.
2. Follow the checklist. Each missing piece has one button:
   - **Node.js** and **Git**: all a website needs. Node installs with Homebrew or from nodejs.org; Git is Apple's small Command Line Tools.
   - Under **Also build iPhone or Android apps** (optional, closed by default):
   - **Xcode**: opens the App Store (a large download).
   - **Finish Xcode setup**: accepts the license; your Mac asks for your password once.
   - **iPhone simulators**: downloads them from Apple.
   - **Tapping and click-to-change** (optional): installs Meta's idb (needs Homebrew).
   - **Android devices** (optional): after Android Studio is installed, downloads the emulator and makes 4 devices.
3. **Your app**: *Start something new* (one click makes `~/Device Lab/<name>`, ready for git), *Open from GitHub* (paste a repo link; it is cloned into `~/Device Lab/`), or choose any folder. Recent apps are one click away. The build is detected automatically: websites (Next.js, Vite, Astro, SvelteKit, Nuxt, plain HTML…), Expo/React Native, Flutter, Xcode or Gradle. No `lab.json` needed. An empty project shows ideas on the wall ("a landing page for my product"…): one click puts it in the message box for your AI.
   - **Push to GitHub** on the wall pushes to the repo. A new app with no repo yet gets a private one made in the user's account.
   - **Sign in with GitHub** (setup window, section 2) uses GitHub's device login: Device lab shows a code, the user types it on github.com and presses Authorize. Nothing else to install. Then their repos are listed to open (private ones too), and pushes go out as them. The token is kept encrypted in the Mac keychain, given to git only for the clone or push command, never written into a repo, and removed from the helper's environment so dev servers and builds never see it. Without sign-in, GitHub CLI (`gh auth login`) still works as before.
   - To turn sign-in on in a build: create a GitHub OAuth App (GitHub → Settings → Developer settings → OAuth Apps → New, any homepage and callback URL, then tick **Enable Device Flow**) and put its **Client ID** in `app/config.json` as `githubClientId`. The client ID is not secret; no client secret is needed.
   - **Phones per platform** (1, 2 or 4): 2 means the smallest and largest of each platform, and is the default on 8 GB Macs. Phones start one after another: the first is ready for the AI, the rest follow and get the app automatically. They keep running when you close the lab, so the next start is instant; **Stop all phones** frees the memory.
4. **Connect your AI**: one button each for Claude Code, Codex, Claude Desktop, Cursor and Antigravity.
5. **Open the device wall**, and ask your AI to build.
6. **Watch on your phone**: press "Show QR code" and scan it. Video goes straight from the Mac to the phone over WebRTC.

No Node, no terminal: the app runs the helper with its own built-in runtime.

## For us: shipping it

**Phone page** (`web/`): put the Supabase URL and anon key in `CONFIG` at the top of `web/watch.html`, then deploy the `web/` folder to Vercel on our domain so the page is at `https://OUR-DOMAIN/watch`.

**Supabase**: project `device-lab` (vkqjltadljwgotxrirxr), already filled in `web/watch.html` and `app/config.json`. Only Realtime *broadcast* is used, to introduce the Mac and the phone (no tables). It works with the anon key as long as Realtime allows public channels (Project Settings > Realtime). Each pairing uses an unguessable channel name made from a secret that never leaves the QR link.

**TURN (optional)**: most connections go directly from Mac to phone. Some networks (strict office or mobile networks) need a relay; add one in `turn` in `app/config.json` and `CONFIG.turn` in `watch.html`, e.g. `{"urls": "turn:…", "username": "…", "credential": "…"}`. Only those connections cost bandwidth.

**The app** (`app/`), on a Mac:
```sh
cd app
npm install
# fill in app/config.json: watchUrl, supabaseUrl, supabaseAnonKey
# set appId in package.json to our own reverse-domain id
export APPLE_ID=…  APPLE_APP_SPECIFIC_PASSWORD=…  APPLE_TEAM_ID=…   # for notarization
npm run dist        # signs with our Developer ID, notarizes, writes dist/Device Lab-0.1.0-arm64.dmg
```
`npm start` runs it unpackaged for development.

## Testing everything

```sh
node test/e2e.mjs
```

Clicks through the whole product with mock phones on throwaway projects, in about a minute: the website
preview (start, every width, reload, live reload, open in browser), click-to-change, messages, pause,
Steps (see what changed, go back), Push (secret files left out, only ticked files pushed), the iPhone,
Android and Both tabs, every MCP tool an AI uses, an empty project, and every button of the setup window.
Needs Playwright (`npm i -g playwright`). Run it before each release. It does not cover real simulators,
Xcode, the Electron main process, or real GitHub sign-in: test those on a Mac by hand.

## Setup for AIs (draft)

`SETUP.md` is a step-by-step setup an AI can run for someone: Homebrew, Node, Xcode, the iPhone simulator,
idb, Android, Device lab itself and connecting their AI. It is not published yet; once tested on a clean Mac
it goes to findvyb.com/devicelab/setup.md so anyone can hand it to their AI.

## Start (developers, without the app)

Needs a Mac with Apple silicon, Node 18+ and git. Xcode (iPhone) and Android Studio (Android) are optional.

```sh
node helper/lab.mjs start --project ~/code/my-site
open http://127.0.0.1:4545
```

Try it without Xcode or Android, on any computer:

```sh
node helper/lab.mjs start --project /tmp/try --mock
```

## Connect your AI

| AI | How |
|---|---|
| Claude Code | `claude mcp add device-lab -- node /path/to/device-lab/helper/channel.mjs`, then start Claude with `claude --dangerously-load-development-channels server:device-lab` |
| Codex | in `~/.codex/config.toml`: `[mcp_servers.device-lab]` `command = "node"` `args = ["/path/to/device-lab/helper/mcp-stdio.mjs"]` |
| Antigravity | MCP config: `{"mcpServers": {"device-lab": {"command": "node", "args": ["/path/to/device-lab/helper/mcp-stdio.mjs"]}}}` |

Then ask your AI: *"Call get_context, boot the iPhones, build and run, and check every screen."*

**Why the extra flag for Claude Code.** An MCP server can't talk to an AI that is idle; it only answers tool calls. So a message you send from the wall reaches the AI on its next lab tool call. `channel.mjs` is a stdio bridge to the lab that is also a Claude Code [channel](https://code.claude.com/docs/en/channels): it pushes each wall message into the Claude session, which wakes Claude even when it's idle. Channels are a research preview. Self-built channels need the `--dangerously-load-development-channels` flag, a claude.ai login, and, on Team or Enterprise plans, an admin to switch channels on. Without the flag the bridge still works as a normal MCP server: messages wait for Claude's next lab tool call, and the AI is told to keep calling `wait_for_user` when it finishes. Messages are only announced through the channel, never taken from the queue, so nothing is lost either way.

## Live website preview

Open a website project (Next.js, Vite, Astro, SvelteKit, Nuxt, Remix, Gatsby, Angular, Create React App,
or a plain folder with `index.html`) and the wall opens on the **Website** tab:

- The AI calls `start_website`; the lab runs the dev server (`npm run dev`, or pnpm, yarn or bun from the
  lockfile, installing first if needed) and shows the site at **desktop (1440), tablet (834) and phone (390)**
  widths at once. Every save hot-reloads in all three, and each file the AI saves shows in the feed.
- **Edit: click to change** works on the site: hover highlights any element, click it and type what should
  change. Your AI gets the element, its text, a CSS selector, its current colours and font, and for React the
  component name (Vue and Svelte dev builds also give the source file).
- Errors in the page (`console.error`, crashes) and from the dev server show on the wall and reach the AI
  through `website_logs`.
- `website_screenshot` lets the AI see the site at every width (Chrome headless, or Electron when Chrome is
  missing). `open_website_on_phones` opens it in Safari on the iPhone and Chrome on the Android phone.

The wall shows the site through a preview on port 4546 (the lab's port + 1) that adds a small script for
click-to-change and error reports. Your code is never changed. Override the command in `lab.json`:
`{"web": {"command": "npm run dev", "url": "http://localhost:3000"}}`.

## Steps: go back to any version

Every burst of saves becomes a step (open **Steps** next to Activity on the wall). **Go back here** puts the
files back as they were at that step, and the site or app reloads. Going back is a step too, so it can be undone.
Your AI is told what was undone so it doesn't redo it.

Steps live in a private history in `~/.devicelab/history/`, never in your project's git: your commits,
branches and staged files are untouched. Dependencies, build output and files with keys (`.env`, `*.pem`,
`*.key`…) are never saved in it.

## Design: Apple's guidelines for every AI

Device lab ships the [apple-design skill](https://github.com/dickwu/apple-design-skill) (MIT) in
`skills/apple-design`. The MCP instructions tell every connected AI to read it before it builds or changes a
screen and to follow it: Apple's 8 design principles, 4.5:1 text contrast, 44 × 44 touch targets, the system
font, light and dark mode, one or two prominent buttons per view. `node skills/apple-design/contrast.mjs
--fg "#ffffff" --bg "#2f6ae0"` checks a colour pair. In this repository Claude Code also finds it as a skill
(`.claude/skills/apple-design`).

## Project memory: every AI knows why you're building it

Two files in the project's `.lab/` folder, committed with the code, so every AI (the one building, one giving a second opinion, one testing) starts from the same purpose:

- **`.lab/brief.md`**: what the app is, who it's for, the problem it solves, goals, style. It starts from what you type under *Start a new app*. AIs keep it up to date with the `update_brief` tool and ask you if it's missing.
- **`.lab/memory.md`**: a running log of decisions (with reasons), ideas, feedback, research and test results. AIs add to it with `remember`, and every message you send from the wall is recorded as a request.
- `.lab/context.md` stays the handoff note between AIs (`save_note`).

`get_context` gives all of it to the AI first; `GET /api/memory` returns it as one text for advisor and tester AIs.

## Tell it how to build: `lab.json` in your app folder

```json
{
  "ios": {
    "build": "xcodebuild -scheme MyApp -sdk iphonesimulator -derivedDataPath .lab/build build",
    "app": ".lab/build/Build/Products/Debug-iphonesimulator/MyApp.app"
  },
  "android": {
    "build": "./gradlew assembleDebug",
    "apk": "app/build/outputs/apk/debug/app-debug.apk",
    "package": "com.me.myapp"
  },
  "mac": { "build": "xcodebuild -scheme MyMacApp build", "app": "build/Release/MyMacApp.app" },
  "devUrl": { "ios": "exp://127.0.0.1:8081", "android": "exp://10.0.2.2:8081" }
}
```

For Expo / React Native, run `npx expo start` and set `devUrl`. Every save then hot-reloads on all
screens at once (the simulators need Expo Go or your dev client installed).

## One-time setup per platform

- **iPhone:** Xcode with an iOS simulator runtime. The lab creates 4 simulators on first start
  (SE, regular, Pro, Pro Max) named `Lab · …`, so your own simulators are untouched.
  For taps, typing and click-to-edit, install idb (the app does this for you): `brew tap facebook/fb && brew trust facebook/fb && brew install idb-companion && /usr/bin/python3 -m venv ~/.devicelab/idb && ~/.devicelab/idb/bin/pip install fb-idb`.
- **Android:** Android Studio with an arm64 system image, then `node helper/lab.mjs android:create`
  to make 4 devices (small, regular, XL, foldable). They run headless.
- **Mac app:** set `"mac": {"app": "..."}` in `lab.json`. Give your terminal **Screen Recording** and
  **Accessibility** permission (System Settings > Privacy & Security) so the lab can show and click the window.
- **Windows:** not on a Mac. Planned as a cloud machine.

## What the AI gets (MCP tools)

`get_context`, `save_note`, `remember`, `update_brief`, `lab_status`, `start_website`, `website_screenshot`
(desktop, tablet, phone or all), `website_logs`, `open_website_on_phones`, `boot_devices`, `build_and_run`,
`install_and_launch`, `open_url`, `screenshot` (one device or every device of a platform), `ui_tree`, `tap`,
`type_text`, `logs`, `wait_for_user`, `git_push`.

Whatever you type or click on the wall is added to the AI's next tool result. **Pause** makes every
tool answer "paused" until you resume, so the AI stops at its next step.

## Shared context between AIs

- `.lab/context.md` in your project: handoff notes every AI writes with `save_note` and reads with `get_context`.
- `.lab/activity.jsonl`: everything that happened on the wall.
- Keep project rules in `AGENTS.md` (Codex and Antigravity read it; point `CLAUDE.md` at it for Claude).

Add `.lab/build` to `.gitignore`; you may keep `.lab/context.md` in git so the notes travel with the code.

## Safety

The helper and the website preview listen on 127.0.0.1 only and refuse requests from other websites.

- **Phone links.** *Drive* (your own phone: tap, pause, message the AI) and *Watch* (to show others: screens
  and feed only). The Drive key never goes through the pairing server; the phone proves it has it over the
  encrypted peer-to-peer channel, and the Mac refuses every control message from a phone that hasn't. Both
  links stop working after 24 hours, or at once with **New links**.
- **Push to GitHub** shows the changed files first, so you can untick any. Files that may hold keys or
  passwords (`.env`, `*.pem`, `*.key`, `credentials.json`, service-account JSON and similar) are never
  committed, by you or by the AI's `git_push`. It runs the build
command from your `lab.json` and git in your project folder, nothing else.

## Status

Tested on Linux: the helper with `--mock` (MCP over HTTP and stdio, the wall, taps, click-to-edit,
pause, handoff), the phone link over real WebRTC (video, taps, edit, steer, pause), project detection,
the Connect buttons (against a throwaway home folder), and the Electron app starting and running the
helper with its built-in runtime. Website preview, tested with a plain HTML site and a Vite + React site:
detection, start, hot reload through the preview (page state kept), click-to-change with the React
component name, page errors, file edits in the feed, and `website_screenshot` at all three widths.
Not tested yet: dev servers that listen on IPv6 only (common on Macs; handled, but this test machine has no
IPv6), Next.js, and opening the site on real simulators.

**Run on a real Mac (MacBook Air, Xcode 27.2, iOS 27.2):** the setup checklist (Xcode, simulators, idb via its
own Python environment, Android SDK and 4 emulators), new app in `~/Device Lab`, Claude Code over MCP, Expo app
built and shown on an iPhone 17 simulator with Expo Go installed automatically, and taps from the wall.

**Not yet run on a real Mac:** Android on the wall, the Mac app window, click-to-change on a real app, phone
watching across networks (the page still has to be deployed), and signing and notarization.

## License

Free to use, under the [PolyForm Shield License 1.0.0](LICENSE.md): use it for anything, change it, share
it, but don't use it to make a product that competes with Device lab. See [NOTICE.md](NOTICE.md).
Copyright (c) 2026 UNYFO, Inc.
