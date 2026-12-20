# Remote mode

Use Device lab from Claude on the web or the Claude app on your phone, while your Mac does the work.

Your Mac connects **out** to Device lab's relay and asks it for work. Nothing on your Mac is opened to the
internet: no port, no tunnel, no screen sharing. Claude reaches your lab through a private connector link.

```
 Claude (phone or web)  ──►  connector link  ──►  Device lab relay  ◄──  your Mac asks for work
                                                                         runs it on its own lab
                                                                         and sends back the answer
```

## Turn it on

1. Open Device Lab on your Mac and pick your app (step 2 of the setup window).
2. Under **5. Use it from Claude on your phone**, press **Turn on Remote mode**.
3. Press **Copy link**.
4. In Claude (on the web, or the Claude app): **Settings, Connectors, Add custom connector**. Name it
   `Device lab`, paste the link and save. No sign-in is needed: the link itself is the key.
5. In a chat, turn on the Device lab connector and ask for what you want, for example
   *"Use Device lab: make a landing page for my bakery and show me how it looks on a phone."*

Claude Code works too: `claude mcp add --transport http device-lab "<your link>"`.

## What you see on your phone

- **Screenshots in the chat.** After each change Claude looks at the website at desktop, tablet and phone
  width with `website_screenshot`, so the pictures show up right in your conversation.
- **The live view.** Ask Claude for the live view (`get_watch_link`). It gives you a link that streams the
  screens from your Mac. This needs **Watch on your phone** turned on in the app (step 4).
- **The wall on your Mac** shows everything the remote Claude does, marked *(remote)*. **Pause** works the
  same as for an AI on your Mac.

## Keeping the Mac awake

While Remote mode is on, the Mac does not go to sleep on its own (the display can still turn off).

Closing the lid normally puts any Mac to sleep, and then Claude can't reach it. Press
**Allow with the lid closed** to keep it awake with the lid closed. macOS asks for your password once. It
installs a rule (`/etc/sudoers.d/device-lab`) that allows only `pmset -a disablesleep 0` and
`pmset -a disablesleep 1`, nothing else. With the lid closed the Mac stays awake only when:

- Remote mode is on,
- the Mac is plugged in and above 20% battery,
- and it isn't hot.

Otherwise it sleeps as usual. Quitting Device Lab, turning Remote mode off and every start of the app
let the Mac sleep again. A small background check (`~/Library/LaunchAgents/com.findvyb.devicelab.sleepguard.plist`)
also does that once a minute if Device Lab is not running (for example after a crash) or the Mac is on battery.
**Let it sleep with the lid closed** removes the rule and the check.

Don't leave a closed, awake Mac in a bag.

## Your link

- Anyone with the link can use your lab while Remote mode is on, so keep it to yourself.
- **New link** makes a new one at once; the old one stops working. Paste the new one into Claude.
- **Turn off** stops it. Claude then gets *"The Mac with Device lab is not connected right now"*.

## Long steps

Claude's connector waits about 100 seconds for one step. A longer step (a full iPhone build) answers
*"Still running on the Mac"* with a `call_id`, and Claude picks up the result with `get_remote_result`.
`wait_for_user` waits at most about 80 seconds in remote mode.

## Privacy

The relay passes each request and answer through and keeps it for at most 2 hours, so a slow step can be
picked up. Answers include screenshots of your website. The relay never sees your files, only what the
tools return. Your link and the Mac's key are stored as hashes on the server, and on your Mac in
`~/.devicelab/remote.json` (readable only by you).

Remote mode is free while it is new. The relay's source is in [server/remote](../server/remote/index.ts).
