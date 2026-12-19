# Security

Device lab runs on your own Mac. The helper listens only on 127.0.0.1, the GitHub login is kept encrypted
in the macOS keychain and never written into a project, and files that may hold keys (`.env` and similar)
are never committed by Device lab. A push also stops if such a file is already in a commit it would upload
(for example one you made outside Device lab). Device lab can't remove a file that was already pushed
before: if that happened, replace the keys in it.

## Report a problem

Please do not open a public issue for a security problem. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) for this repository instead. We aim to
reply within a few days.
