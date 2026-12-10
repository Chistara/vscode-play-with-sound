# Security Policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Report them privately through GitHub's
[private vulnerability reporting](https://github.com/Chistara/vscode-play-with-sound/security/advisories/new)
("Report a vulnerability" on the Security tab). We will acknowledge the report, investigate, and coordinate a fix and
disclosure with you.

## Scope

The extension runs `ffmpeg` and `ffprobe` on files you open, and it may serve those files on a loopback port
(`127.0.0.1`) behind a random per-file token. Reports about either are in scope. So is any way the player page
could load content you did not open.

## Supported versions

Only the latest released version receives fixes.
