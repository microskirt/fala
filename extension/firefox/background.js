/*
 * Fala Write Bridge, Firefox build.
 *
 * This is the Firefox counterpart of ../background.js. Firefox does not
 * implement externally_connectable for web pages (bug 1319168), so a page cannot
 * call runtime.sendMessage on the extension there. content.js runs in the page
 * instead and relays window.postMessage traffic here.
 *
 * The difference that matters is WHERE the request is made. The Chrome build's
 * service worker performs the fetch itself. Firefox does not apply
 * declarativeNetRequest rules to a request an extension makes from its own
 * background page: measured against a stand-in server, even a harmless extra
 * header set by a rule was absent from the wire, and Origin stayed
 * `moz-extension://…`. A content script's fetch is treated as a page request and
 * the rules DO apply to it, which is why the request is made there.
 *
 * So this file decides what may be sent and content.js sends it. The policy stays
 * in one place; the content script is only a transport. The route list and the
 * origin check below are copied from the Chrome build on purpose, so two installs
 * of the same product cannot disagree about what the bridge will do.
 */

const API = 'https://api-v2.soundcloud.com';
const GRAPH = 'https://graph.soundcloud.com/graphql';
const DEFAULT_CLIENT_ID = 'zQBXL76oebJv6L1OhUMMtNEmdG6Th0wF';
const VERSION = '1.1.1';

// Local development is allowed without a click, because that is where Fala is
// first run. Any other site has to be approved in the popup.
const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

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

const api = typeof browser !== 'undefined' ? browser : chrome;

async function approvedOrigins() {
  const { approvedOrigins: list = [] } = await api.storage.local.get('approvedOrigins');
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

/*
 * The reader's own datadome verdict, once they have solved a challenge in Fala.
 *
 * The challenge is solved inside Fala's modal, and that solution used to be
 * stored on the server only. This build then had nothing to send, so DataDome
 * challenged it again, the page opened the modal again, and the reader was
 * asked to solve a check they had just solved. Holding the verdict here is what
 * lets a bridge write inherit it.
 *
 * The value is never read back out except to build one request's Cookie header,
 * and clearing it is the same call with no value.
 */
async function storedVerdict() {
  const { ddCookie } = await api.storage.local.get('ddCookie');
  return typeof ddCookie === 'string' ? ddCookie : '';
}

async function rememberVerdict(raw) {
  const value = String(raw || '')
    .replace(/^datadome=/i, '')
    .split(';')[0]
    .trim();
  if (!value) {
    await api.storage.local.remove('ddCookie');
    return { ok: true, cleared: true };
  }
  await api.storage.local.set({ ddCookie: value });
  return { ok: true };
}

/*
 * The Cookie header for one write: whatever the jar holds, with the fresher
 * verdict substituted for `datadome` when Fala has one.
 *
 * A content script's fetch is cross-site from Fala's origin, so the browser
 * withholds a SameSite=Lax cookie. Setting the header at the network layer
 * sidesteps SameSite entirely.
 *
 * The substitution replaces rather than appends. Two values for one cookie name
 * in a single header leave DataDome to guess which is meant, and guessing wrong
 * is a challenge.
 */
async function cookieHeaderFor(url) {
  let jar = [];
  try {
    jar = await api.cookies.getAll({ url: url.origin + '/' });
  } catch {
    jar = [];
  }

  const verdict = await storedVerdict();
  const others = jar
    .filter((c) => c.name !== 'datadome')
    .map((c) => `${c.name}=${c.value}`);

  if (verdict) others.push(`datadome=${verdict}`);
  else {
    const fromJar = jar.find((c) => c.name === 'datadome');
    if (fromJar) others.push(`datadome=${fromJar.value}`);
  }

  return others.join('; ');
}

/*
 * Session rules for exactly one write, scoped to the asking tab and removed when
 * it settles.
 *
 * The tab scope is not cosmetic. The response rewrite below would break a real
 * soundcloud.com tab's own credentialed requests if it leaked there, so the rule
 * must never apply outside the Fala tab that asked for it.
 *
 * Two rules are needed, not one. The request rewrite makes DataDome see a normal
 * client. The response rewrite is what lets the page read the reply at all:
 * Firefox compares Access-Control-Allow-Origin against the page's real origin
 * before any of this, and SoundCloud only ever allows soundcloud.com. With
 * `credentials: 'omit'` a wildcard is a valid answer, so no per-origin value is
 * needed.
 */
let ruleSeq = 0;

async function installRules(tabId, url, cookieHeader) {
  const base = 1000 + (ruleSeq++ % 1000) * 2;

  const condition = {
    urlFilter: `||${url.hostname}`,
    tabIds: [tabId],
    resourceTypes: ['xmlhttprequest', 'other'],
  };

  const requestHeaders = [
    { header: 'Origin', operation: 'set', value: 'https://soundcloud.com' },
    { header: 'Referer', operation: 'set', value: 'https://soundcloud.com/' },
    { header: 'Sec-Fetch-Site', operation: 'set', value: 'same-site' },
    { header: 'Sec-Fetch-Mode', operation: 'set', value: 'cors' },
    { header: 'Sec-Fetch-Dest', operation: 'set', value: 'empty' },
  ];
  if (cookieHeader) requestHeaders.push({ header: 'Cookie', operation: 'set', value: cookieHeader });

  await api.declarativeNetRequest.updateSessionRules({
    addRules: [
      {
        id: base,
        priority: 1,
        action: { type: 'modifyHeaders', requestHeaders },
        condition,
      },
      {
        id: base + 1,
        priority: 2,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [
            { header: 'Access-Control-Allow-Origin', operation: 'set', value: '*' },
          ],
        },
        condition,
      },
    ],
  });

  return base;
}

async function removeRules(base) {
  if (base == null) return;
  try {
    await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: [base, base + 1] });
  } catch {
    /* A rule that is already gone is not a problem. */
  }
}

async function clearAllRules() {
  try {
    const rules = await api.declarativeNetRequest.getSessionRules();
    if (rules.length) {
      await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: rules.map((r) => r.id) });
    }
  } catch {
    /* Older builds without getSessionRules simply skip this. */
  }
}

/*
 * Decides whether a write may happen and, if so, returns exactly what content.js
 * should send. Every refusal the Chrome build can produce is produced here too.
 */
async function prepare(msg, sender) {
  const origin = senderOrigin(sender);
  if (!(await originAllowed(origin))) {
    return {
      ok: false,
      code: 'origin',
      error: `This site (${origin || 'unknown'}) is not allowed to use the Fala bridge. Open the Fala Write Bridge extension and approve it.`,
    };
  }

  const token = typeof msg.token === 'string' ? msg.token.trim() : '';
  if (!token) return { ok: false, code: 'token', error: 'Connect your SoundCloud account first.' };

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
      return { ok: false, code: 'route', error: `The bridge does not allow ${method} ${url.pathname}.` };
    }
    if (!url.searchParams.get('client_id')) {
      url.searchParams.set('client_id', msg.clientId || DEFAULT_CLIENT_ID);
    }
  }

  const tabId = sender?.tab?.id;
  if (tabId == null) {
    return { ok: false, code: 'unreachable', error: 'The bridge could not identify the tab.' };
  }

  const hasBody = msg.body !== undefined && msg.body !== null;
  const cookieHeader = await cookieHeaderFor(url);

  let ruleBase;
  try {
    ruleBase = await installRules(tabId, url, cookieHeader);
  } catch (err) {
    /*
     * Without the rules the request would go out as `moz-extension://…` and be
     * challenged, so this is reported as a bridge failure rather than attempted.
     * The page falls back to the server, which is the honest outcome.
     */
    return {
      ok: false,
      code: 'unreachable',
      error: `The bridge could not prepare the request: ${err?.message || err}`,
    };
  }

  const headers = {
    Authorization: `OAuth ${token}`,
    Accept: 'application/json, text/plain, */*',
  };
  if (hasBody) headers['Content-Type'] = 'application/json';

  return {
    ok: true,
    ruleBase,
    url: url.toString(),
    method,
    headers,
    body: hasBody ? JSON.stringify(msg.body) : undefined,
  };
}

/*
 * Turns whatever came back into the same reply shape the Chrome build produces,
 * so the page needs no Firefox-specific handling.
 */
function interpret(status, text) {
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
      status,
      captchaUrl: (data && typeof data === 'object' && data.url) || null,
      error: 'SoundCloud asked for a captcha check. Solve it on soundcloud.com and try again.',
    };
  }

  if (status === 401) {
    return { ok: false, code: 'token', status: 401, error: 'SoundCloud rejected the token. Sign in again.' };
  }

  if (status < 200 || status >= 300) {
    const message =
      (data && typeof data === 'object' && (data.error || data.message)) || `SoundCloud responded ${status}`;
    return { ok: false, status, error: String(message), data };
  }

  return { ok: true, status, data };
}

async function finish(msg) {
  await removeRules(msg.ruleBase);

  if (msg.error) {
    return { ok: false, code: 'network', error: `SoundCloud could not be reached: ${msg.error}` };
  }

  return interpret(Number(msg.status) || 0, typeof msg.text === 'string' ? msg.text : '');
}

/*
 * content.js only ever forwards a request here; the answer goes back to it and it
 * posts the answer into the page. The promise must be RETURNED, not merely
 * started: Firefox uses the listener's return value as the reply, so an async
 * function that is invoked but not returned answers `undefined` immediately and
 * the page sees a null reply no matter what the body later resolves to.
 */
api.runtime.onMessage.addListener((msg, sender) => {
  return (async () => {
    if (!msg || typeof msg !== 'object' || msg.channel !== 'fala-bridge') {
      return { ok: false, error: 'The bridge received a message it did not understand.' };
    }

    if (msg.type === 'fala:ping') {
      const origin = senderOrigin(sender);
      return {
        ok: true,
        version: VERSION,
        id: api.runtime.id,
        origin,
        approved: await originAllowed(origin),
      };
    }

    if (msg.type === 'fala:cookie') {
      const origin = senderOrigin(sender);
      if (!(await originAllowed(origin))) {
        return { ok: false, code: 'origin', error: 'This site is not allowed to use the Fala bridge.' };
      }
      return rememberVerdict(msg.cookie);
    }

    if (msg.type === 'fala:prepare') return prepare(msg, sender);
    if (msg.type === 'fala:finish') return finish(msg);

    return { ok: false, error: `Unknown message type: ${String(msg.type)}` };
  })().catch((err) => ({ ok: false, error: String(err?.message || err) }));
});

// A rule left behind by a crashed write is harmless (it is tab-scoped) but
// pointless, so the session starts clean.
api.runtime.onStartup.addListener(clearAllRules);
api.runtime.onInstalled.addListener(clearAllRules);
