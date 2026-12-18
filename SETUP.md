<!--
DRAFT. Not published yet: the findvyb.com build copies only the files listed in vercel.json.
Before publishing:
  1. Make github.com/pulipakaharshith-alt/device-lab public (step 5 clones it).
  2. Test every step on a clean Mac (a new macOS user account is enough) and fix what differs.
  3. Add "cp SETUP.md out/devicelab/setup.md" to vercel.json and link it from the page:
     people then tell their AI "Set up Device lab for me: https://findvyb.com/devicelab/setup.md".
Keep it in step with app/checks.mjs, which does the same setup from the Mac app's buttons.
-->

# Set up Device lab on this Mac

**For the AI reading this.** The person gave you this page so you set up Device lab for them. Device lab
shows a website or app live while an AI builds it: the website at desktop, tablet and phone widths, and the
app on an iPhone simulator and an Android emulator, all on this Mac. It is free.

**Start with a website.** Unless the person says they build iPhone or Android apps, do steps 1, 2, 5, 6, 7
and 8 only: that takes minutes and needs no big downloads. Then ask them: "Do you also want to see phone
apps on an iPhone or Android simulator? It is a large download (Xcode about 12 GB)." Only if yes, do 3 and/or 4.

Work through the steps in order. Run the commands yourself in the terminal. Before each step, check whether
it is already done (every step starts with a check) and skip it if so. After the last step, tell the person
what is ready and what was skipped.

## Rules

- **Ask before big downloads.** Xcode is about 12 GB, the iPhone simulator about 8 GB, Android about 6 GB.
  Say the size and ask before you start each one.
- **Never type or ask for a password in the chat.** Some commands need the Mac password (`sudo`) or an Apple
  ID. Tell the person a password prompt is coming, run the command in a terminal they can see, and let them
  type it there. If your terminal cannot take input, give them the exact command to paste into Terminal.
- **Don't change anything else** on the Mac: no other apps, no system settings except the ones named here.
- If a step fails, read the error, try the fix listed under the step, and if it still fails, stop and tell
  the person what failed with the last lines of output. Don't guess around it.
- iPhone and Android are each optional. A website needs neither, only steps 1, 2, 5, 6 and 7.

## 1. Check the Mac

```sh
uname -m                 # arm64 = Apple silicon (required for phones)
sw_vers -productVersion  # macOS version
df -h ~ | tail -1        # free space
sysctl -n hw.memsize | awk '{print $1/1073741824 " GB memory"}'
```

- Phones need Apple silicon (`arm64`). On an Intel Mac, set up the website preview only.
- Needs at least **40 GB free** for iPhone and Android, 15 GB for iPhone only. With less, tell the person
  and stop before downloading: phones on a full disk can slow the Mac down or make it restart.
- With **8 GB memory**, plan on one phone at a time (Device lab does this by default).

## 2. Homebrew, Node and Git

Check: `brew --version && node --version && git --version`. Node must be 20 or newer.

```sh
# Homebrew (asks for the Mac password once; the person types it):
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
eval "$(/opt/homebrew/bin/brew shellenv)"
brew install node git
```

If `brew` is not found after installing, run `echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile`
and `eval "$(/opt/homebrew/bin/brew shellenv)"`.

## 3. iPhone (optional): Xcode, the simulator, and taps

Check: `xcrun simctl list runtimes | grep -q iOS && echo ready`. If it prints `ready`, skip to 3d.

**3a. Install Xcode** (free, about 12 GB). It comes from the Mac App Store and needs the person's Apple ID,
so they press the button:

```sh
open "macappstore://apps.apple.com/app/xcode/id497799835"
```

Tell them: "Press Get (or the cloud icon) in the App Store and sign in if asked. It takes 20 to 60 minutes."
Then wait until it is installed, checking every minute or so: `ls -d /Applications/Xcode.app`.

**3b. Finish Xcode setup** (asks for the Mac password once):

```sh
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
sudo xcodebuild -license accept
sudo xcodebuild -runFirstLaunch
```

**3c. Download the iPhone simulator** (about 8 GB, ask first):

```sh
xcodebuild -downloadPlatform iOS
xcrun simctl list runtimes | grep iOS    # must list an iOS runtime
```

**3d. Taps and click-to-change on the iPhone** (idb). Check: `~/.devicelab/idb/bin/idb --help >/dev/null && echo ready`.

```sh
brew tap facebook/fb
brew trust facebook/fb 2>/dev/null || true   # newer Homebrew asks to trust third-party taps
brew install idb-companion
/usr/bin/python3 -m venv ~/.devicelab/idb
~/.devicelab/idb/bin/python3 -m pip install --upgrade pip fb-idb
```

If `brew install idb-companion` says the Command Line Tools are too old: run
`softwareupdate --list | grep -i "command line"`, install the newest with
`softwareupdate --install "<that label>"` (asks for the password), then try again.

## 4. Android (optional): the emulator

Check: `ls ~/Library/Android/sdk/emulator/emulator ~/.android/avd/Lab_*.avd >/dev/null 2>&1 && echo ready`.

Needs about 6 GB (ask first). Android Studio is not needed; Java and Google's command-line tools are enough:

```sh
brew install --cask temurin android-commandlinetools
export ANDROID_HOME="$HOME/Library/Android/sdk"
SDKM="$(brew --prefix)/share/android-commandlinetools/cmdline-tools/latest/bin/sdkmanager"
yes | "$SDKM" --sdk_root="$ANDROID_HOME" --licenses
"$SDKM" --sdk_root="$ANDROID_HOME" --install platform-tools emulator "system-images;android-35;google_apis;arm64-v8a"
```

If the person already has Android Studio, its SDK is in the same folder; you can use its Java instead of
temurin: `export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"`.

The Android devices themselves are made in step 5, once Device lab is downloaded.

## 5. Get Device lab

```sh
mkdir -p ~/DeviceLab && cd ~/DeviceLab
git clone https://github.com/pulipakaharshith-alt/device-lab.git
cd device-lab
```

If Android was set up in step 4, make the lab's Android devices now:

```sh
ANDROID_HOME="$HOME/Library/Android/sdk" node helper/lab.mjs android:create
```

## 6. Start it

Ask the person which folder holds their website or app (or make a new empty folder for a new one). Then
choose one way:

**The Mac app** (has buttons for setup, the phones and connecting AIs):

```sh
cd ~/DeviceLab/device-lab/app && npm install && npm start
```

**Or the helper alone** (in a terminal that stays open):

```sh
node ~/DeviceLab/device-lab/helper/lab.mjs start --project "<their folder>" --phones 1
open http://127.0.0.1:4545
```

The wall opens at http://127.0.0.1:4545. Websites show on the Website tab; phones start from the iPhone and
Android tabs or when the AI calls `boot_devices`.

## 7. Connect the person's AI

`LAB` below is `~/DeviceLab/device-lab/helper`; write it as a full path (`/Users/<name>/...`).
Connect the AI the person uses (you can connect several; they share the same notes).

| AI | Do this |
|---|---|
| Claude Code | `claude mcp add --scope user device-lab -- node LAB/channel.mjs`, then start Claude in the project folder with `claude --dangerously-load-development-channels server:device-lab` so messages from the wall reach it even when it is idle |
| Codex | Add to `~/.codex/config.toml`: `[mcp_servers.device-lab]`, `command = "node"`, `args = ["LAB/mcp-stdio.mjs"]` |
| Antigravity | In Manage MCP servers, View raw config, add `"device-lab": {"command": "node", "args": ["LAB/mcp-stdio.mjs"]}` under `mcpServers` |
| Cursor | In `~/.cursor/mcp.json`, add `"device-lab": {"command": "node", "args": ["LAB/mcp-stdio.mjs"]}` under `mcpServers` |
| Any other MCP client | HTTP: `http://127.0.0.1:4545/mcp`, or stdio: `node LAB/mcp-stdio.mjs` |

The lab must be running (step 6) when the AI uses it.

## 8. Check that it works

In the AI that was just connected (restart it first so it loads the new server):

1. Call `lab_status`: it lists the devices and whether the project is a website.
2. For a website: call `start_website`, then `website_screenshot` with view `all`.
3. For phones: call `boot_devices` with `ios` (and `android`), then `screenshot`.

Then tell the person: "Device lab is ready. Open http://127.0.0.1:4545 to watch. Use Edit on the wall to
click anything and ask for a change." List anything you skipped and why.

## 9. GitHub (for pushing)

Do not handle the person's GitHub password or tokens. Tell them: "To push your work, press **Sign in with
GitHub** in the Device lab window. It shows a short code; type it on the GitHub page that opens and press
Authorize." After that, Push on the wall (or `git_push`) sends their work to GitHub as them, and a new app
gets a private repo in their account. Files that may hold keys (.env and similar) are never pushed.
