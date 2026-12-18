# Shipping Device lab (maintainers)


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


## Releasing the Mac app

GitHub builds it: **Actions > Release Mac app > Run workflow**, with a new tag like `v0.1.1` (bump `version` in
`app/package.json` first). It builds on an Apple silicon runner, checks that the helper runs from inside the
packaged app, and attaches `Device-Lab-arm64.dmg` to the release. The download link
`releases/latest/download/Device-Lab-arm64.dmg` always points at the newest one.

Without Apple secrets the app is ad-hoc signed, so the first open needs **Open Anyway** in System Settings.
To remove that step, join the Apple Developer Program and add these repository secrets: `CSC_LINK` (Developer ID
Application certificate as base64 .p12), `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and
`APPLE_TEAM_ID`. The next release is then signed and notarized automatically.
