# Fala Write Bridge

A small browser extension that lets Fala like, repost, follow and comment on
SoundCloud.

## Why it exists

SoundCloud's `api-v2.soundcloud.com` only reflects `soundcloud.com` in its
`Access-Control-Allow-Origin` header. A page on Fala's origin cannot send a
write: the browser stops the preflight before the request leaves. That is why
writes normally go through Fala's server, which then has to survive SoundCloud's
bot check.

This extension holds `api-v2.soundcloud.com` in its `host_permissions`. A
service worker is not subject to CORS, so it performs the write from the user's
own browser, on the user's own address and fingerprint. SoundCloud sees ordinary
traffic and raises no captcha.

## Installing

Load `fala-write-bridge.crx` in a Chromium-based browser. The extension id is
pinned by the key in `manifest.json`, so it stays
`npkaepadgcjdgnaeekdhacfmgnhnfclm` across releases and the web app can address
it directly.

On first use, open the extension and allow the site Fala is served from.
`localhost` and `127.0.0.1` are allowed without asking.

## What it will do

Only the writes Fala performs are allowed, matched against an explicit route
list in `background.js`:

- track and playlist likes
- track reposts and their captions
- follows
- comments, and comment deletion
- playlist create, update, delete, and adding or removing tracks
- comment likes, through the GraphQL gateway

Everything else is refused, so the extension cannot be borrowed as a general
purpose proxy, and a token cannot be spent on something the user did not ask
for. Nothing is stored: the page passes the OAuth token on every call.

## Rebuilding

The icons and the CRX are generated, not checked in by hand.

```sh
node tools/make-icons.mjs   # redraws icons/icon{16,48,128}.png
node tools/pack-crx.mjs     # rebuilds fala-write-bridge.crx
```

`pack-crx.mjs` needs `signing-key.pem` beside it. That key is deliberately not
in the repository: whoever holds it can sign an update that the browser will
accept as Fala. A release signed with a different key also gets a different
extension id, which would need `EXTENSION_ID` in `web/src/lib/writes.js`
updated to match.

The packer writes the zip with fixed timestamps and verifies that the public
half of the key matches `manifest.json`'s `key` before it finishes, so a stale
key cannot silently ship an extension under the wrong id.
