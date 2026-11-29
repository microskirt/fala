import { api, getToken } from '@/api.js';

/*
 * Write actions take a different road from everything else in Fala.
 *
 * SoundCloud's api-v2 answers a cross-origin preflight from any site other than
 * soundcloud.com without an Access-Control-Allow-Origin header, so a like, a
 * repost, a follow or a comment cannot be sent straight from this page: the
 * browser stops the request before it leaves. That is why writes have always
 * gone through our server, which then has to survive SoundCloud's bot check.
 *
 * The Fala Write Bridge extension has the API host in its host_permissions, and
 * a service worker is not subject to CORS, so it can perform the write from the
 * user's own browser. That is both simpler and more robust: the request leaves
 * from the user's address with the browser's own fingerprint, so no captcha is
 * raised in the first place.
 *
 * Every function here tries the bridge and falls back to the existing server
 * route, so Fala keeps working unchanged for anyone who has not installed it.
 */

export const EXTENSION_ID = 'npkaepadgcjdgnaeekdhacfmgnhnfclm';

const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

/*
 * The bridge is a Chromium extension, reached the way Chromium lets a page reach
 * one: addressed by the id pinned in manifest.json, answered through a callback.
 *
 * There is no Firefox path. Firefox does not implement externally_connectable
 * for web pages at all (bug 1319168), so reaching it needed a content script
 * relaying postMessage, a second background page and a second archive. That
 * build could not match the request headers either, because Firefox supports
 * declarativeNetRequest for blocking but not modifyHeaders, so it was removed
 * rather than shipped as a permanently weaker version.
 */

function canReachExtension() {
  return typeof chrome !== 'undefined' && !!chrome?.runtime?.sendMessage;
}

function sendToExtension(message, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    // A missing extension, or one that has been removed, never calls back at
    // all, so the wait is bounded rather than left to hang the click.
    const timer = setTimeout(() => done({ ok: false, code: 'timeout' }), timeoutMs);

    try {
      chrome.runtime.sendMessage(EXTENSION_ID, message, (response) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          done({ ok: false, code: 'unreachable', error: chrome.runtime.lastError.message });
          return;
        }
        done(response || { ok: false, code: 'empty' });
      });
    } catch (err) {
      clearTimeout(timer);
      done({ ok: false, code: 'unreachable', error: String(err?.message || err) });
    }
  });
}

let bridgeStatus = null;

/*
 * Asked once per page load. `approved:false` means the extension is installed
 * but this site has not been allowed in its popup yet, which is a state worth
 * reporting rather than silently falling back on every click.
 */
export async function detectBridge() {
  /*
   * Only a bridge that is present and approved is cached.
   *
   * Caching "not approved" was a real bug. A reader who opened Fala and then
   * clicked Allow in the extension popup kept the old answer for the life of
   * the tab, so every write quietly took the server route and behaved exactly
   * as it did before the extension existed. The same applied to a ping that
   * lost a race with a cold service worker. Re-asking costs one message, and
   * only while the answer is not already a yes.
   */
  if (bridgeStatus) return bridgeStatus;
  if (!canReachExtension()) {
    /*
     * Not cached either. This is a typeof and a property read, so repeating it
     * costs nothing, and an extension that becomes reachable later in the tab's
     * life is picked up on the next click rather than after a reload.
     */
    return { available: false, reason: 'no-extension-api' };
  }
  const res = await sendToExtension({ type: 'fala:ping' }, 2_000);
  const status = res?.ok
    ? {
        available: true,
        approved: !!res.approved,
        version: res.version || null,
        id: res.id || null,
        transport: 'chrome',
      }
    : { available: false, reason: res?.code || 'no-response' };
  if (status.available && status.approved) bridgeStatus = status;
  return status;
}

export function resetBridgeDetection() {
  bridgeStatus = null;
}

/* Used by Settings so a stale result is not shown after a reinstall. */
export function peekBridge() {
  return bridgeStatus;
}

function isLocalPage() {
  return typeof location !== 'undefined' && LOCAL_ORIGIN.test(location.origin);
}

/*
 * True when the bridge should be tried. A local page is allowed by the worker
 * without approval, so it counts as ready; anywhere else has to be approved.
 */
async function bridgeReady() {
  const status = await detectBridge();
  if (!status.available) return false;
  if (status.approved) return true;
  return isLocalPage();
}

class BridgeError extends Error {
  constructor(message, code, extra) {
    super(message);
    this.code = code;
    Object.assign(this, extra || {});
  }
}

/*
 * Runs one write through the bridge. `fallback` is the server call to make when
 * the bridge cannot be used at all; a bridge that answers with a real SoundCloud
 * refusal is not retried on the server, because it would be refused there too.
 */
async function viaBridge({ method, path, body, host }, fallback) {
  if (!(await bridgeReady())) return fallback();

  const token = getToken();
  if (!token) throw new BridgeError('Connect your SoundCloud account first', 'token');

  const res = await sendToExtension({
    type: 'fala:write',
    method,
    path,
    body,
    host,
    token,
  });

  if (res?.ok) return res.data ?? null;

  switch (res?.code) {
    case 'token':
      throw new BridgeError(res.error || 'SoundCloud rejected the token.', 'token', { status: 401 });
    case 'captcha':
      // The bridge is a real browser, so this is rare. Let the existing modal
      // handle it against the server, which is the path that knows the cookie.
      throw new BridgeError(res.error || 'SoundCloud asked for a captcha check.', 'captcha', {
        status: 403,
        data: { url: res.captchaUrl || null },
      });
    case 'origin':
    case 'route':
    case 'unreachable':
    case 'no-extension-api':
    case 'timeout':
    case 'empty':
      return fallback();
    default:
      throw new BridgeError(res?.error || 'The write was refused.', 'upstream', {
        status: res?.status,
        data: res?.data,
      });
  }
}

/* ------------------------------- comments -------------------------------- */

// Mirrors the server's slimComment so the optimistic row renders identically.
function slimComment(c) {
  if (!c) return null;
  return {
    id: c.id,
    source: 'soundcloud',
    body: c.body,
    timestamp_ms: c.timestamp ?? null,
    created_at: c.created_at,
    user: c.user
      ? {
          id: c.user.id,
          username: c.user.username,
          permalink: c.user.permalink,
          avatar_url: c.user.avatar_url,
        }
      : null,
  };
}

const COMMENT_LIKE_MUTATION = `
mutation LikeTrackComment($commentUrn: String!, $trackUrn: String!) {
  upsertInteraction(input: {
    targetUrn: $commentUrn
    parentUrn: $trackUrn
    interactionTypeUrn: "sc:interactiontype:reaction"
    interactionTypeValueUrn: "sc:interactiontypevalue:like"
  }) { __typename }
}`;

const COMMENT_UNLIKE_MUTATION = `
mutation UnlikeTrackComment($commentUrn: String!, $trackUrn: String!) {
  removeInteraction(input: {
    targetUrn: $commentUrn
    parentUrn: $trackUrn
    interactionTypeUrn: "sc:interactiontype:reaction"
    interactionTypeValueUrn: "sc:interactiontypevalue:like"
  })
}`;

/* --------------------------------- writes -------------------------------- */

export function setTrackLike(userId, trackId, on) {
  return viaBridge(
    { method: on ? 'PUT' : 'DELETE', path: `/users/${userId}/track_likes/${trackId}` },
    () => api.put(`/api/tracks/${trackId}/like`, { on })
  ).then(() => ({ liked: !!on }));
}

export function setPlaylistLike(userId, playlistId, on) {
  return viaBridge(
    { method: on ? 'PUT' : 'DELETE', path: `/users/${userId}/playlist_likes/${playlistId}` },
    () => api.put(`/api/playlists/${playlistId}/like`, { on })
  ).then(() => ({ liked: !!on }));
}

/*
 * A repost caption is a second write. If it is refused the repost still stands,
 * and the caller is told the note was dropped rather than shown a failure for
 * the whole action.
 */
export async function setRepost(trackId, on, caption) {
  await viaBridge(
    { method: on ? 'PUT' : 'DELETE', path: `/me/track_reposts/${trackId}` },
    () => api.put(`/api/tracks/${trackId}/repost`, { on, caption: undefined })
  );

  const note = typeof caption === 'string' ? caption.trim() : '';
  if (!on || !note) return { reposted: !!on, captionSaved: null };

  try {
    await viaBridge(
      { method: 'PUT', path: `/me/track_reposts/${trackId}/caption`, body: { caption: note } },
      () => api.put(`/api/tracks/${trackId}/repost`, { on, caption: note })
    );
    return { reposted: true, captionSaved: true };
  } catch {
    return { reposted: true, captionSaved: false };
  }
}

export function setFollow(userId, on) {
  return viaBridge(
    { method: on ? 'POST' : 'DELETE', path: `/me/followings/${userId}` },
    () => api.put(`/api/users/${encodeURIComponent(userId)}/follow`, { on })
  ).then(() => ({ following: !!on }));
}

export async function addComment(trackId, body, timestampMs) {
  const payload = { comment: { body } };
  if (timestampMs != null) payload.comment.timestamp = Math.round(timestampMs);

  const data = await viaBridge(
    { method: 'POST', path: `/tracks/${trackId}/comments`, body: payload },
    () => api.post(`/api/tracks/${trackId}/comments`, { body, timestamp_ms: timestampMs ?? null })
  );

  // The server route wraps its result; the bridge returns the raw comment.
  const comment = data?.comment ?? data;
  return { comment: slimComment(comment) ?? comment };
}

export function deleteComment(commentId) {
  return viaBridge(
    { method: 'DELETE', path: `/comments/${commentId}` },
    () => api.del(`/api/comments/${encodeURIComponent(commentId)}`)
  ).then(() => ({ ok: true }));
}

export function setCommentLike(trackId, commentId, on) {
  return viaBridge(
    {
      method: 'POST',
      host: 'graph',
      path: '/graphql',
      body: {
        query: on ? COMMENT_LIKE_MUTATION : COMMENT_UNLIKE_MUTATION,
        variables: {
          commentUrn: `soundcloud:comments:${commentId}`,
          trackUrn: `soundcloud:tracks:${trackId}`,
        },
      },
    },
    () =>
      api.put(`/api/tracks/${trackId}/comments/${encodeURIComponent(commentId)}/like`, { on: !!on })
  ).then(() => ({ liked: !!on }));
}
