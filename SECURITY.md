# Security

Device lab runs on your own Mac. The helper listens only on 127.0.0.1, the GitHub login is kept encrypted
in the macOS keychain and never written into a project, and files that may hold keys (`.env` and similar)
are never committed by Device lab. A push also stops if such a file is already in a commit it would upload
(for example one you made outside Device lab). Device lab can't remove a file that was already pushed
before: if that happened, replace the keys in it.

Remote mode (off unless you turn it on) lets Claude reach your lab through a private link. Your Mac connects
out to Device lab's relay; nothing on the Mac is opened to the internet. Anyone with the link can use your lab
while Remote mode is on, so keep it to yourself, and press **New link** if it leaked. Keeping the Mac awake
with the lid closed installs a sudoers rule that allows only `pmset -a disablesleep 0` and `1`. Details in
[docs/REMOTE.md](docs/REMOTE.md).

## Report a problem

Please do not open a public issue for a security problem. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) for this repository instead. We aim to
reply within a few days.
