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

