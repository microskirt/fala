/*
 * The relay that makes the bridge reachable from a page in Firefox, and the
 * place the write is actually performed.
 *
 * Two jobs, and the second one is not obvious.
 *
 * The relay exists because Firefox does not implement externally_connectable for
 * web pages (bug 1319168), so a page cannot call runtime.sendMessage on the
 * extension the way it can in Chrome. This script listens for a
 * window.postMessage request, forwards it to the background page, and posts the
 * answer back. The security of that arrangement rests on the request carrying
 * `target: 'fala-bridge'`, and on the answer being posted with `targetOrigin` set
 * to the asking origin so the OAuth token in a reply is never broadcast to
 * another frame. The background page does the real authorisation.
 *
 * The fetch happens here rather than in the background for one measured reason.
 * Firefox does not apply declarativeNetRequest rules to a request an extension
 * makes from its own background page: against a stand-in server, a harmless
 * extra header set by a rule never arrived, and Origin stayed
 * `moz-extension://…`. A content script's fetch is treated as a page request and
 * the rules do apply. So the background decides WHAT may be sent, and this file
 * sends it.
 *
 * `credentials: 'omit'` is deliberate. The response rewrite sets
 * `Access-Control-Allow-Origin: *`, which is only valid for a request without
 * credentials. The cookie is still sent, because the background reads it from
 * the jar and sets the header through the same rule; `omit` only stops the
 * browser adding its own, which a cross-site fetch would withhold anyway.
 */
(() => {
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const MARK = 'fala-bridge';
  let dead = false;

  // A DOM marker the page can read. Content scripts run in an isolated world, so
  // this is the only way the page can tell the relay is present at all, which is
  // what makes a failure here diagnosable from the page side.
  const mark = () => {
    if (document.documentElement) document.documentElement.setAttribute('data-fala-bridge', '1');
  };
  mark();
  document.addEventListener('DOMContentLoaded', mark, { once: true });

  // On update Firefox can leave this script in a page whose extension context is
  // gone. Every API call would throw, so stop quietly and let a reload pick up
  // the new version.
  function alive() {
    try {
      return !dead && !!api.runtime?.id;
    } catch {
      dead = true;
      return false;
    }
  }

  /*
   * One write, end to end. The background hands back a prepared request; this
   * performs it and reports the raw outcome, because the reply body has to cross
   * back through the background to be interpreted in one place.
   */
  async function performWrite(msg) {
    const prep = await api.runtime.sendMessage({ channel: MARK, ...msg, type: 'fala:prepare' });
    if (!prep || !prep.ok) return prep;

    let status = 0;
    let text = '';
    let error = '';

    try {
      const res = await fetch(prep.url, {
        method: prep.method,
        headers: prep.headers,
        body: prep.body,
        credentials: 'omit',
      });
      status = res.status;
      text = await res.text();
    } catch (err) {
      error = String(err?.message || err);
    }

    // The rules are always removed, even when the fetch failed, so a leftover
    // rewrite cannot affect a later request in the same tab.
    return api.runtime.sendMessage({
      channel: MARK,
      type: 'fala:finish',
      ruleBase: prep.ruleBase,
      status,
      text,
      error,
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (dead) return;

    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.target !== MARK) return;
    if (msg.type !== 'fala:ping' && msg.type !== 'fala:write' && msg.type !== 'fala:cookie') return;

    const reply = (value) =>
      window.postMessage({ target: MARK, id: msg.id, reply: value }, event.origin || '*');

    if (!alive()) {
      dead = true;
      reply({ ok: false, code: 'unreachable', error: 'The bridge was reloaded. Refresh the page.' });
      return;
    }

    const work = msg.type === 'fala:write' ? performWrite(msg) : api.runtime.sendMessage({ channel: MARK, ...msg });

    Promise.resolve(work)
      .then(reply)
      .catch((err) => reply({ ok: false, code: 'unreachable', error: String(err?.message || err) }));
  });
})();
