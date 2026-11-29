/*
 * The relay that makes the bridge reachable from a page in Firefox.
 *
 * Firefox does not implement externally_connectable for web pages, so the page
 * cannot call runtime.sendMessage on the extension the way it can in Chrome.
 * This script runs in the page instead: it listens for a window.postMessage
 * request, forwards it to the background page, and posts the answer back.
 *
 * The security of that arrangement rests on two checks:
 *
 *   - the request must carry `target: 'fala-bridge'`, so an unrelated library
 *     posting messages to itself is ignored, and
 *   - the answer is posted with `targetOrigin` set to the requesting origin,
 *     so the OAuth token in the reply is never broadcast to another frame.
 *
 * The background page does the real authorisation: it checks the origin against
 * the allowlist in its storage and refuses writes that are not on its route
 * list, so this file being permissive would not widen what can be done.
 */
(() => {
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const MARK = 'fala-bridge';
  let dead = false;

  // A DOM marker the page can read. Content scripts run in an isolated world,
  // so this is the only way the page can tell the relay is present at all,
  // which is what makes a failure here diagnosable from the page side.
  const mark = () => {
    if (document.documentElement) document.documentElement.setAttribute('data-fala-bridge', '1');
  };
  mark();
  document.addEventListener('DOMContentLoaded', mark, { once: true });

  // On update Firefox can leave this script in a page whose extension context
  // is gone. Every API call would throw, so stop quietly and let a reload pick
  // up the new version.
  function alive() {
    try {
      return !dead && !!api.runtime?.id;
    } catch {
      dead = true;
      return false;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (dead) return;

    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.target !== MARK) return;
    if (msg.type !== 'fala:ping' && msg.type !== 'fala:write') return;

    if (!alive()) {
      dead = true;
      window.postMessage(
        { target: MARK, id: msg.id, reply: { ok: false, code: 'unreachable', error: 'The bridge was reloaded. Refresh the page.' } },
        event.origin || '*'
      );
      return;
    }

    Promise.resolve(api.runtime.sendMessage({ channel: MARK, ...msg }))
      .then((reply) => {
        window.postMessage({ target: MARK, id: msg.id, reply }, event.origin || '*');
      })
      .catch((err) => {
        window.postMessage(
          {
            target: MARK,
            id: msg.id,
            reply: { ok: false, code: 'unreachable', error: String(err?.message || err) },
          },
          event.origin || '*'
        );
      });
  });
})();
