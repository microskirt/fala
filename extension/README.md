# Fala Write Bridge

A small Chromium extension that lets Fala like, repost, follow and comment on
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

Load `fala-write-bridge.crx`. The extension id is pinned by the key in
`manifest.json`, so it stays `npkaepadgcjdgnaeekdhacfmgnhnfclm` across releases
and the web app can address it directly.

On first use, open the extension and allow the site Fala is served from.
`localhost` and `127.0.0.1` are allowed without asking.

## What it will do

Only the writes Fala performs are allowed, matched against an explicit route
list in the background script:

- track and playlist likes
- track reposts and their captions
- follows
- comments, and comment deletion
- playlist create, update, delete, and adding or removing tracks
- comment likes, through the GraphQL gateway

Everything else is refused, so the extension cannot be borrowed as a general
purpose proxy, and a token cannot be spent on something the user did not ask
for. Nothing is stored: the page passes the OAuth token on every call.

## Looking like the real client

Running from the user's own browser is not enough on its own. A service worker's
`fetch` does not look like a page's XHR: measured with a stand-in server, it
sends `Origin: chrome-extension://…`, no `Referer`, `Sec-Fetch-Site: none`, and
no cookies. SoundCloud's own client sends `Origin: https://soundcloud.com`, a
`Referer`, `Sec-Fetch-Site: same-site`, and its `datadome` cookie. DataDome
scores requests on exactly those differences, so the first build was still
challenged even though the address and TLS were the reader's own.

It corrects that two ways:

- `rules.json` is a declarativeNetRequest ruleset that rewrites `Origin` and
  `Referer`, sets the `Sec-Fetch-*` headers to what a page sends, and drops
  `Sec-Fetch-Storage-Access`, which only an extension produces. `fetch` cannot
  set `Referer` or `Cookie` itself; those are forbidden header names, which is
  why this is a ruleset rather than headers passed to `fetch`.
- The write uses `credentials: 'include'`, so the browser attaches the reader's
  own `datadome` cookie. That cookie is DataDome's verdict on this browser,
  earned when the person solved a check on soundcloud.com, and sending it means
  a write inherits a session SoundCloud already accepted. `omit` was throwing
  away the one piece of evidence that the traffic was a real person.

The result, captured from a stand-in for api-v2 with a planted cookie, is that
the request now matches the real client: `Origin: https://soundcloud.com`,
`Referer: https://soundcloud.com/`, `Sec-Fetch-Site: same-site`, and the cookie
attached, with no extension origin on the wire.

## Rebuilding

The icons and the archive are generated, not checked in by hand.

```sh
node tools/make-icons.mjs   # redraws icons/icon{16,48,128}.png
node tools/pack-crx.mjs     # rebuilds fala-write-bridge.crx
```

`pack-crx.mjs` needs `signing-key.pem` beside it. That key is deliberately not
in the repository: whoever holds it can sign an update that the browser will
accept as Fala. A release signed with a different key also gets a different
extension id, which would need `EXTENSION_ID` in `web/src/lib/writes.js`
updated to match.

The packer writes the zip with fixed timestamps so the same sources give the
same bytes. It also verifies that the public half of the key matches
`manifest.json`'s `key` before it finishes, so a stale key cannot silently ship
an extension under the wrong id.

## Releasing

Raise `version` in `manifest.json` and `VERSION` in `background.js` together on
every release that a reader is meant to install. Chrome treats a CRX with the
same version as the installed one as already present, so a rebuild that keeps
`1.0.0` cannot replace an earlier `1.0.0`. The popup reads its number from the
manifest, so it needs no edit.

The extension id is derived from the signing key, not the version, so it does
not change between releases and `EXTENSION_ID` in `web/src/lib/writes.js` stays
as it is.
