/*
 * Fala Write Bridge.
 *
 * SoundCloud's api-v2 answers a preflight from any origin other than
 * soundcloud.com without an Access-Control-Allow-Origin header, so a page on
 * Fala's origin cannot send a like, repost, follow or comment: the browser
 * refuses the request before it leaves. A service worker with the host in
 * host_permissions is not subject to that rule, so it can perform the write.
 *
 * Doing it here rather than on the Fala server is the point. The request leaves
 * from the user's own browser, on the user's own address, with the browser's own
 * TLS and header fingerprint, so SoundCloud's bot check sees ordinary traffic and
 * does not put a captcha in front of it.
 *
 * The page supplies the OAuth token on every call. Nothing is stored here.
 */

const API = 'https://api-v2.soundcloud.com';
const GRAPH = 'https://graph.soundcloud.com/graphql';
const DEFAULT_CLIENT_ID = 'zQBXL76oebJv6L1OhUMMtNEmdG6Th0wF';
const VERSION = '1.1.1';

// Local development is allowed without a click, because that is where Fala is
// first run. Any other site has to be approved in the popup, so a page the user
// never chose cannot borrow the bridge.
const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

/*
 * The writes Fala performs, and nothing else. A page that guesses at this API
 * still cannot use the extension as a general purpose proxy, and the allowlist
 * keeps the token from being spent on something the user did not ask for.
 */
const WRITE_ROUTES = [
  { method: 'PUT', re: /^\/(?:me|users\/\d+)\/track_likes\/\d+$/ },
  { method: 'DELETE', re: /^\/(?:me|users\/\d+)\/track_likes\/\d+$/ },
  { method: 'PUT', re: /^\/(?:me|users\/\d+)\/playlist_likes\/\d+$/ },
  { method: 'DELETE', re: /^\/(?:me|users\/\d+)\/playlist_likes\/\d+$/ },
  { method: 'PUT', re: /^\/me\/track_reposts\/\d+$/ },
  { method: 'DELETE', re: /^\/me\/track_reposts\/\d+$/ },
  { method: 'PUT', re: /^\/me\/track_reposts\/\d+\/caption$/ },
  { method: 'POST', re: /^\/me\/followings\/\d+$/ },
  { method: 'DELETE', re: /^\/me\/followings\/\d+$/ },
  { method: 'POST', re: /^\/tracks\/\d+\/comments$/ },
  { method: 'DELETE', re: /^\/comments\/\d+$/ },
  { method: 'POST', re: /^\/playlists$/ },
  { method: 'PUT', re: /^\/playlists\/\d+$/ },
  { method: 'DELETE', re: /^\/playlists\/\d+$/ },
  { method: 'POST', re: /^\/playlists\/\d+\/tracks$/ },
  { method: 'DELETE', re: /^\/playlists\/\d+\/tracks\/\d+$/ },
];

async function approvedOrigins() {
  const { approvedOrigins: list = [] } = await chrome.storage.local.get('approvedOrigins');
  return Array.isArray(list) ? list : [];
}

async function originAllowed(origin) {
  if (!origin) return false;
  if (LOCAL_ORIGIN.test(origin)) return true;
  return (await approvedOrigins()).includes(origin);
}

function senderOrigin(sender) {
  if (sender?.origin) return sender.origin;
  try {
    return sender?.url ? new URL(sender.url).origin : '';
  } catch {
    return '';
  }
}

async function handleWrite(msg, sender) {
  const origin = senderOrigin(sender);
  if (!(await originAllowed(origin))) {
    return {
      ok: false,
      code: 'origin',
      error: `This site (${origin || 'unknown'}) is not allowed to use the Fala bridge. Open the Fala Write Bridge extension and approve it.`,
    };
  }

  const token = typeof msg.token === 'string' ? msg.token.trim() : '';
  if (!token) {
    return { ok: false, code: 'token', error: 'Connect your SoundCloud account first.' };
  }

  const method = String(msg.method || 'GET').toUpperCase();
  const graph = msg.host === 'graph';

  let url;
  try {
    url = new URL(String(msg.path || ''), graph ? GRAPH : API);
  } catch {
    return { ok: false, code: 'path', error: 'That request path is not valid.' };
  }

  if (graph) {
    if (method !== 'POST' || url.pathname !== '/graphql') {
      return { ok: false, code: 'route', error: `The bridge does not allow ${method} ${url.pathname} on the graph host.` };
    }
  } else {
    const allowed = WRITE_ROUTES.some((r) => r.method === method && r.re.test(url.pathname));
    if (!allowed) {
      return {
        ok: false,
        code: 'route',
        error: `The bridge does not allow ${method} ${url.pathname}.`,
      };
    }
    if (!url.searchParams.get('client_id')) {
      url.searchParams.set('client_id', msg.clientId || DEFAULT_CLIENT_ID);
    }
  }

  const headers = {
    Authorization: `OAuth ${token}`,
    Accept: 'application/json, text/plain, */*',
  };
  const hasBody = msg.body !== undefined && msg.body !== null;
  if (hasBody) headers['Content-Type'] = 'application/json';

  let res;
  let text;

  /*
   * A verdict solved in Fala is pinned onto this one request.
   *
   * `include` still carries whatever the cookie jar holds, which is the right
   * thing for someone who already solved a check on soundcloud.com. The rule
   * only takes over when Fala holds a fresher verdict, and because it `set`s the
   * header rather than adding to it, the request cannot go out with two values
   * for one cookie name.
   *
   * There is no `cache: 'no-store'` on the fetch either. It adds
   * `cache-control: no-cache` and `pragma: no-cache`, which a page's own XHR
   * never sends; writes are not cached anyway, so dropping it removes two more
   * extension-only tells.
   */
  const verdict = await storedVerdict();
  if (verdict) {
    try {
      await installCookieRule(verdict);
    } catch {
      /* Without the rule the request still goes, just without the verdict. */
    }
  }

  try {
    res = await fetch(url.toString(), {
      method,
      headers,
      body: hasBody ? JSON.stringify(msg.body) : undefined,
      credentials: 'include',
    });
    text = await res.text();
  } catch (err) {
    return { ok: false, code: 'network', error: `SoundCloud could not be reached: ${err?.message || err}` };
  } finally {
    if (verdict) await removeCookieRule();
  }

  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (typeof text === 'string' && text.includes('captcha-delivery')) {
    return {
      ok: false,
      code: 'captcha',
      status: res.status,
      captchaUrl: (data && typeof data === 'object' && data.url) || null,
      error: 'SoundCloud asked for a captcha check. Solve it on soundcloud.com and try again.',
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      code: 'token',
      status: 401,
      error: 'SoundCloud rejected the token. Sign in again.',
    };
  }

  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && (data.error || data.message)) ||
      `SoundCloud responded ${res.status}`;
    return { ok: false, status: res.status, error: String(message), data };
  }

  return { ok: true, status: res.status, data };
}

/*
 * The reader's datadome verdict, once they have solved a challenge in Fala.
 *
 * The challenge is solved inside Fala's modal, and that solution used to be
 * stored on the server only. This extension's own fetch then had nothing to
 * send, so DataDome challenged it again, the page opened the modal again, and
 * the reader was asked to solve a check they had just solved. Holding the
 * verdict here is what lets a bridge write inherit it.
 *
 * It is pinned onto the request with a per-write session rule rather than
 * written into the cookie jar. Writing the jar would need host permission for
 * soundcloud.com itself, and a host-only copy of a cookie that already exists
 * domain-wide makes one request carry two values for the same name, leaving
 * DataDome to guess. A rule that `set`s the header is exact.
 */
const COOKIE_RULE_ID = 9001;
const COOKIE_HOSTS = ['api-v2.soundcloud.com', 'graph.soundcloud.com'];

async function storedVerdict() {
  const { ddCookie } = await chrome.storage.local.get('ddCookie');
  return typeof ddCookie === 'string' ? ddCookie : '';
}

async function rememberVerdict(raw) {
  const value = String(raw || '')
    .replace(/^datadome=/i, '')
    .split(';')[0]
    .trim();
  if (!value) {
    await chrome.storage.local.remove('ddCookie');
    return { ok: true, cleared: true };
  }
  await chrome.storage.local.set({ ddCookie: value });
  return { ok: true };
}

async function installCookieRule(value) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [COOKIE_RULE_ID],
    addRules: [
      {
        id: COOKIE_RULE_ID,
        priority: 3,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'Cookie', operation: 'set', value: `datadome=${value}` }],
        },
        condition: { requestDomains: COOKIE_HOSTS, resourceTypes: ['xmlhttprequest', 'other'] },
      },
    ],
  });
}

async function removeCookieRule() {
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [COOKIE_RULE_ID] });
  } catch {
    /* A rule that is already gone is not a problem. */
  }
}

chrome.runtime.onMessageExternal.addListener((msg, sender, respond) => {
  (async () => {
    if (!msg || typeof msg !== 'object') {
      respond({ ok: false, error: 'The bridge received a message it did not understand.' });
      return;
    }

    if (msg.type === 'fala:ping') {
      const origin = senderOrigin(sender);
      respond({
        ok: true,
        version: VERSION,
        id: chrome.runtime.id,
        origin,
        approved: await originAllowed(origin),
      });
      return;
    }

    if (msg.type === 'fala:cookie') {
      const origin = senderOrigin(sender);
      if (!(await originAllowed(origin))) {
        respond({ ok: false, code: 'origin', error: 'This site is not allowed to use the Fala bridge.' });
        return;
      }
      respond(await rememberVerdict(msg.cookie));
      return;
    }

    if (msg.type === 'fala:write') {
      respond(await handleWrite(msg, sender));
      return;
    }

    respond({ ok: false, error: `Unknown message type: ${String(msg.type)}` });
  })().catch((err) => {
    respond({ ok: false, error: String(err?.message || err) });
  });

  // Keeps the channel open for the async work above.
  return true;
});
