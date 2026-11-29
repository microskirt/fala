/*
 * Fala Write Bridge, Firefox build.
 *
 * This file is the Firefox counterpart of background.js. Firefox does not
 * implement externally_connectable for web pages (bug 1319168), so a page
 * cannot call runtime.sendMessage on an extension there. Instead content.js is
 * injected into every page and relays window.postMessage traffic to this
 * background page.
 *
 * The policy below is copied verbatim from background.js on purpose. Keeping
 * the two in step matters more than avoiding the duplication: a route the
 * Chrome build allows and the Firefox build refuses, or the reverse, would be a
 * security difference between two installs of the same product.
 */
const API = 'https://api-v2.soundcloud.com';
const GRAPH = 'https://graph.soundcloud.com/graphql';
const DEFAULT_CLIENT_ID = 'zQBXL76oebJv6L1OhUMMtNEmdG6Th0wF';
const VERSION = '1.0.0';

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
  try {
    /*
     * `include` is what carries the reader's own `datadome` cookie, the verdict
     * DataDome already reached about this browser when a check was solved on
     * soundcloud.com. See the Chrome build for the full reasoning; the two are
     * meant to stay in step.
     */
    res = await fetch(url.toString(), {
      method,
      headers,
      body: hasBody ? JSON.stringify(msg.body) : undefined,
      credentials: 'include',
    });
    text = await res.text();
  } catch (err) {
    return { ok: false, code: 'network', error: `SoundCloud could not be reached: ${err?.message || err}` };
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
 * content.js only ever forwards a request here; the answer goes back to it and
 * it posts the answer into the page. The reply is the return value, which
 * Firefox turns into the promise content.js awaits.
 */
api.runtime.onMessage.addListener((msg, sender) => {
  /*
   * The promise must be returned, not merely started. Firefox uses the
   * listener's return value as the reply, so an async function that is invoked
   * but not returned answers `undefined` straight away and the page sees a
   * null reply no matter what the body later resolves to.
   */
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

    if (msg.type === 'fala:write') return handleWrite(msg, sender);

    return { ok: false, error: `Unknown message type: ${String(msg.type)}` };
  })().catch((err) => ({ ok: false, error: String(err?.message || err) }));
});
