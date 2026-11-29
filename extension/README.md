# Fala Write Bridge

A small browser extension that lets Fala like, repost, follow and comment on
SoundCloud.

## Why it exists

SoundCloud's `api-v2.soundcloud.com` only reflects `soundcloud.com` in its
`Access-Control-Allow-Origin` header. A page on Fala's origin cannot send a
write: the browser stops the preflight before the request leaves. That is why
writes normally go through Fala's server, which then has to survive SoundCloud's
bot check.

This extension holds `api-v2.soundcloud.com` in its `host_permissions` and
performs the write from the user's own browser, on the user's own address and
fingerprint. SoundCloud sees ordinary traffic and raises no captcha.

## Two builds

The browsers need genuinely different plumbing, so there are two archives.

| Archive | Browser | How the page reaches it |
| --- | --- | --- |
| `fala-write-bridge.crx` | Chromium | `chrome.runtime.sendMessage`, addressed by extension id |
| `fala-write-bridge-firefox.xpi` | Firefox | a content script relaying `window.postMessage` |

Firefox does not implement `externally_connectable` for web pages (bug 1319168),
so a page there cannot call the extension directly. The Firefox build injects a
content script instead, which is also where it performs the fetch — see below.

### Installing

**Chromium:** load `fala-write-bridge.crx`. The extension id is pinned by the key
in `manifest.json`, so it stays `npkaepadgcjdgnaeekdhacfmgnhnfclm` across
releases and the web app can address it directly.

**Firefox:** the XPI is unsigned, because signing needs Mozilla's add-on store
and a key we do not hold. In release Firefox, set
`xpinstall.signatures.required` to `false`, or use Developer Edition, Nightly or
ESR, then install `fala-write-bridge-firefox.xpi` from `about:addons`.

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

The route lists in `background.js` and `firefox/background.js` are duplicated on
purpose. A route one build allows and the other refuses would be a security
difference between two installs of the same product, so they are meant to be
changed together.

## Looking like the real client

Running from the user's own browser is not enough on its own. An extension's
`fetch` does not look like a page's XHR: measured with a stand-in server, it
sends `Origin: chrome-extension://…`, no `Referer`, `Sec-Fetch-Site: none`, and
no cookies. SoundCloud's own client sends `Origin: https://soundcloud.com`, a
`Referer`, `Sec-Fetch-Site: same-site`, and its `datadome` cookie. DataDome
scores requests on exactly those differences, so the first build was still
challenged even though the address and TLS were the reader's own.

Both builds correct that with declarativeNetRequest rules that rewrite `Origin`
and `Referer`, set the `Sec-Fetch-*` headers to what a page sends, and attach the
reader's own `datadome` cookie. `fetch` cannot set `Referer` or `Cookie` itself —
they are forbidden header names — which is why this is a ruleset rather than
headers passed to `fetch`.

The `datadome` cookie matters most. It is DataDome's verdict on this browser,
earned when the person solved a check on soundcloud.com, so sending it means a
write inherits a session SoundCloud already accepted instead of arriving as a
stranger.

### Where the verdict comes from

A verdict can be earned in two places, and the extension has to be able to use
both.

- **A check solved on soundcloud.com.** The browser already holds the cookie, so
  `credentials: 'include'` on the Chromium side (or a read of the jar on the
  Firefox side) carries it with no extra work.
- **A check solved inside Fala's modal.** That solution is posted to Fala's
  server, which keeps it for its own writes — but a bridge write is performed by
  the extension, and the server's copy cannot help there.

The second case was a real bug. The extension sent nothing, DataDome challenged
it, the modal reopened, and the reader was asked to solve a check they had just
solved — forever. So the page now hands the solved value to the extension
(`fala:cookie`), which keeps it in `storage.local` and pins it onto each write.
"Forget" clears both copies, so a stale verdict cannot outlive a reset.

Chromium pins it with a per-write session rule that `set`s the `Cookie` header,
rather than writing the cookie jar. A host-only copy of a cookie that already
exists domain-wide would leave one request carrying two values for the same
name, and DataDome left guessing. `set` is exact, and the rule is removed as
soon as the write settles.

### Chromium

The CRX uses a static ruleset (`rules.json`) for the `Origin`, `Referer` and
`Sec-Fetch-*` rewrites, and the service worker's own fetch carries
`credentials: 'include'`, so the browser attaches whatever cookie it holds. When
Fala holds a fresher verdict, a session rule overrides the `Cookie` header for
that one write. Verified against a stand-in for api-v2: `Origin:
https://soundcloud.com`, `Referer: https://soundcloud.com/`, `Sec-Fetch-Site:
same-site`, exactly one `datadome` value on the wire, and no extension origin.

### Firefox, and why it is shaped differently

Firefox supports declarativeNetRequest, but **not for a request an extension
makes from its own background page**. Measured against a stand-in server, a
harmless extra header set by a rule never arrived on a background fetch, and
`Origin` stayed `moz-extension://…`. A content script's fetch is treated as a
page request and the rules *do* apply, so the Firefox build performs the write
in `content.js` rather than in the background. The background still decides what
may be sent; the content script is only the transport.

Three Firefox-specific pieces follow from that:

- **Per-tab session rules.** The rules are installed for the one write, scoped to
the asking tab with `tabIds`, and removed when it settles. A response rewrite
that leaked to a real soundcloud.com tab would break that tab's own credentialed
requests.
- **A response rewrite.** Firefox checks `Access-Control-Allow-Origin` against
the page's real origin, and SoundCloud only ever allows `soundcloud.com`. The
rules rewrite the reply's `Access-Control-Allow-Origin` to `*`, which is valid
because the write uses `credentials: 'omit'`.
- **An explicit `Cookie` header.** A content-script fetch from Fala's origin is
cross-site, so the browser withholds a `SameSite=Lax` cookie. The background
reads the jar with the `cookies` permission, substitutes the verdict Fala holds
for `datadome` when there is one, and sets the whole header at the network
layer. Substituting rather than appending matters: two values for one cookie
name is itself a reason to be challenged.

Verified by installing the shipped XPI and driving it against the live
api-v2.soundcloud.com with a bogus token: the reply was `401` with `code:
token`, which means the request reached SoundCloud and was refused only on the
token — not stopped locally by CORS or an extension origin.

## Rebuilding

The icons and both archives are generated, not checked in by hand.

```sh
node tools/make-icons.mjs   # redraws icons/icon{16,48,128}.png
node tools/pack-crx.mjs     # rebuilds fala-write-bridge.crx from extension/
node tools/pack-xpi.mjs     # rebuilds fala-write-bridge-firefox.xpi from firefox/
```

`pack-crx.mjs` needs `signing-key.pem` beside it. That key is deliberately not
in the repository: whoever holds it can sign an update that the browser will
accept as Fala. A release signed with a different key also gets a different
extension id, which would need `EXTENSION_ID` in `web/src/lib/writes.js`
updated to match.

Both packers write the zip with fixed timestamps so the same sources give the
same bytes. The CRX packer also verifies that the public half of the key matches
`manifest.json`'s `key` before it finishes, so a stale key cannot silently ship
an extension under the wrong id.

## Releasing

Raise the version in all four places together on every release a reader is meant
to install:

- `manifest.json` and `firefox/manifest.json`
- `VERSION` in `background.js` and `firefox/background.js`

Chrome treats a CRX with the same version as the installed one as already
present, so a rebuild that keeps the old number cannot replace it. The popups
read their number from the manifest, so they need no edit.

Neither id changes between releases: the Chromium id derives from the signing
key, and the Firefox id is fixed in `browser_specific_settings.gecko.id`.
