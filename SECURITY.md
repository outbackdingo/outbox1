# Security policy

## Reporting a vulnerability

Keep security reports private. Check the [Security tab](https://github.com/0xpratzyy/orangepost/security) for a “Report a vulnerability” button. If it is unavailable, use the contact links on the [maintainer’s profile](https://github.com/0xpratzyy) to request a private channel. Keep technical details out of public issues.

In your private report, include the affected version, steps to reproduce the problem and its impact. Remove API keys, tokens and personal data before sharing logs.

## Supported versions

Only the latest commit on `main` is supported. Fixes are not backported.

## Scope notes

Orangepost runs in your own Cloudflare account. Keep `ADMIN_TOKEN` secret (32 characters minimum), do not rotate `UNSUB_SECRET` unless you accept that old unsubscribe links stop working, and treat API keys (`ob_...`) like passwords. Attachment URLs are fetched only over https from public hosts.
