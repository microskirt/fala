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
background page is not subject to CORS, so it performs the write from the user's
own browser, on the user's own address and fingerprint. SoundCloud sees ordinary
traffic and raises no captcha.

## Two builds

The two browsers need genuinely different plumbing, so there are two archives.

| Archive | Browser | How the page reaches it |
| --- | --- | --- |
| `fala-write-bridge.crx` | Chromium | `chrome.runtime.sendMessage`, addressed by extension id |
| `fala-write-bridge-firefox.xpi` | Firefox | a content script relaying `window.postMessage` |

The Firefox build is not a manifest tweak of the Chrome one, because Firefox does
not implement `externally_connectable` for web pages at all
([bug 1319168](https://bugzil.la/1319168)): a page there cannot call
`runtime.sendMessage` on an extension. It also has no `background.service_worker`,
so it uses `background.scripts`. Neither can be expressed in one manifest, hence
the two directories.

`web/src/lib/writes.js` hides the difference: it tries the Chrome transport when
`chrome.runtime` exists, the Firefox relay when the content script's marker is
present, and otherwise falls back to the server route.

## Installing

### Chromium

Load `fala-write-bridge.crx`. The extension id is pinned by the key in
`manifest.json`, so it stays `npkaepadgcjdgnaeekdhacfmgnhnfclm` across releases
and the web app can address it directly.

### Firefox

Load `fala-write-bridge-firefox.xpi`. It is a plain zip with no signature,
because Firefox verifies add-on signatures against Mozilla's store rather than a
key we hold, and a local build cannot carry one. That means:

- on a normal release build, Firefox will refuse it until
  `xpinstall.signatures.required` is `false` (Developer Edition, Nightly, or an
  enterprise policy) or the add-on is signed through AMO;
- `about:debugging` → *This Firefox* → *Load Temporary Add-on* accepts it
  unsigned, but the add-on is removed when the browser closes.

Its id is `fala-write-bridge@fala.zeta.moe`, which is what a store listing would
also use.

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

The two background scripts keep that policy duplicated on purpose. A route one
build allows and the other refuses would be a security difference between two
installs of the same product, so the lists are meant to be changed together.

The Firefox relay is the only part that listens to page traffic. It requires the
`fala-bridge` marker on a request, and posts its answer with `targetOrigin` set
to the asking origin, so the token in a reply is never broadcast to another
frame. The background page still does the real authorisation.

## Looking like the real client

Running from the user's own browser is not enough on its own. A service worker's
`fetch` does not look like a page's XHR: measured with a stand-in server, it
sends `Origin: chrome-extension://…`, no `Referer`, `Sec-Fetch-Site: none`, and
no cookies. SoundCloud's own client sends `Origin: https://soundcloud.com`, a
`Referer`, `Sec-Fetch-Site: same-site`, and its `datadome` cookie. DataDome
scores requests on exactly those differences, so the first build was still
challenged even though the address and TLS were the reader's own.

The Chrome build corrects it two ways:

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

**The Firefox build cannot do the header part.** Firefox supports
`declarativeNetRequest` for blocking but not its `modifyHeaders` action, and a
`webRequest` listener that rewrites `Origin`/`Referer` was measured not to take
effect on an extension's own fetch either. Both were tested rather than assumed.
So the Firefox build gets the cookie (which is the larger signal) but still
sends an extension origin. It is closer than the first build and not equal to
Chrome.

## Rebuilding

The icons and both archives are generated, not checked in by hand.

```sh
node tools/make-icons.mjs   # redraws icons/icon{16,48,128}.png
node tools/pack-crx.mjs     # rebuilds fala-write-bridge.crx
node tools/pack-xpi.mjs     # rebuilds fala-write-bridge-firefox.xpi
```

`pack-crx.mjs` needs `signing-key.pem` beside it. That key is deliberately not
in the repository: whoever holds it can sign an update that the browser will
accept as Fala. A release signed with a different key also gets a different
extension id, which would need `EXTENSION_ID` in `web/src/lib/writes.js`
updated to match.

The packers write the zip with fixed timestamps so the same sources give the
same bytes. `pack-crx.mjs` also verifies that the public half of the key matches
`manifest.json`'s `key` before it finishes, so a stale key cannot silently ship
an extension under the wrong id. `pack-xpi.mjs` refuses to build a manifest that
still carries Chrome-only keys, so the Firefox archive cannot regress into one
Firefox will not load.
