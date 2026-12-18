# Security

Device lab runs on your own Mac. The helper listens only on 127.0.0.1, the GitHub login is kept encrypted
in the macOS keychain and never written into a project, and files that may hold keys (`.env` and similar)
are never pushed.

## Report a problem

Please do not open a public issue for a security problem. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) for this repository instead. We aim to
reply within a few days.
