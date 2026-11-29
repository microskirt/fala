import { KEYS, readKey, writeKey } from '@/lib/storage.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/*
 * Fala has no accounts of its own. The user's SoundCloud OAuth token is kept
 * in this browser's localStorage and attached to every API call. The server
 * forwards it to SoundCloud and stores nothing.
 */

export function getToken() {
  return readKey(KEYS.token) || '';
}

export function setToken(token) {
  writeKey(KEYS.token, token || null);
}

/*
 * The refresh token is what keeps a sign-in alive past SoundCloud's one-hour
 * access token. It is stored beside the token and rotated on every use, so a
 * copy that has already been spent is worth nothing.
 */
export function getRefreshToken() {
  return readKey(KEYS.refreshToken) || '';
}

export function setRefreshToken(token) {
  writeKey(KEYS.refreshToken, token || null);
}

/*
 * SoundCloud tokens last an hour. A tab left open longer than that would fail
 * every request until it was reloaded, so a rejected token is renewed once and
 * the request is tried again. The handler is registered by the auth context,
 * which owns the refresh token; this module stays free of that dependency.
 */
let renewHandler = null;

export function setRenewHandler(fn) {
  renewHandler = fn;
}

async function request(path, { method = 'GET', body, headers, signal, retried } = {}) {
  const token = getToken();
  const res = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? JSON_HEADERS : {}),
      ...(token ? { 'X-SC-Token': token } : {}),
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  /*
   * One renewal, one retry. The auth routes are excluded: a rejected refresh
   * means the session is over, and retrying it would loop.
   */
  if (res.status === 401 && !retried && renewHandler && !path.startsWith('/api/auth/')) {
    const fresh = await renewHandler().catch(() => null);
    if (fresh) return request(path, { method, body, headers, signal, retried: true });
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    err.code = data && data.code;
    throw err;
  }
  return data;
}

export const api = {
  get: (path, opts) => request(path, opts),
  post: (path, body, opts) => request(path, { ...opts, method: 'POST', body: body ?? {} }),
  put: (path, body, opts) => request(path, { ...opts, method: 'PUT', body: body ?? {} }),
  patch: (path, body, opts) => request(path, { ...opts, method: 'PATCH', body: body ?? {} }),
  del: (path, body, opts) => request(path, { ...opts, method: 'DELETE', body }),
};

/* --------------------------------- formatting -------------------------------- */

export function formatCount(n) {
  const num = Number(n) || 0;
  if (num < 1000) return String(num);
  const trim = (v) => (v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, ''));
  if (num < 1_000_000) return `${trim(num / 1000)}K`;
  if (num < 1_000_000_000) return `${trim(num / 1_000_000)}M`;
  return `${trim(num / 1_000_000_000)}B`;
}

export function formatDuration(ms) {
  if (!ms || ms < 0) return '0:00';
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatLongDuration(ms) {
  if (!ms) return '';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

export function timeAgo(input) {
  if (!input) return '';
  const date = new Date(input);
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return '';
  const sec = Math.round(diff / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day} day${day === 1 ? '' : 's'} ago`;
  const mon = Math.round(day / 30);
  if (mon < 12) return `${mon} month${mon === 1 ? '' : 's'} ago`;
  const yr = Math.round(mon / 12);
  return `${yr} year${yr === 1 ? '' : 's'} ago`;
}

/*
 * How long ago something happened, in the largest unit that still reads
 * naturally. Unlike timeAgo this also handles a date in the future, which a
 * signed difference would otherwise round to "just now".
 */
export function formatRelativeDate(input) {
  if (!input) return '';
  const time = new Date(input).getTime();
  if (Number.isNaN(time)) return '';

  const diff = Date.now() - time;
  const future = diff < 0;
  const sec = Math.round(Math.abs(diff) / 1000);
  const wrap = (n, unit) => {
    const label = `${n} ${unit}${n === 1 ? '' : 's'}`;
    return future ? `in ${label}` : `${label} ago`;
  };

  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return wrap(min, 'minute');
  const hr = Math.round(min / 60);
  if (hr < 24) return wrap(hr, 'hour');
  const day = Math.round(hr / 24);
  if (day < 30) return wrap(day, 'day');
  const mon = Math.round(day / 30);
  if (mon < 12) return wrap(mon, 'month');
  return wrap(Math.round(mon / 12), 'year');
}

export function formatDate(input) {
  if (!input) return '';
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

export function artwork(url, size = 't500x500') {
  if (!url) return null;
  return String(url).replace(/-large\.(jpg|png|jpeg|webp)$/i, `-${size}.$1`);
}

export function avatarUrl(url, size = 't120x120') {
  return artwork(url, size);
}

export function initials(name) {
  return String(name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}

/*
 * The address bar mirrors SoundCloud: a song lives at /artist/song, a playlist
 * at /artist/sets/playlist and a person at /artist. SoundCloud already hands
 * out those permalinks, so the path is taken from there instead of being built
 * from ids that say nothing to a reader.
 */
export function scPath(obj) {
  const raw = obj?.permalink_url;
  if (!raw) return null;
  try {
    const path = new URL(raw, 'https://soundcloud.com').pathname.replace(/\/+$/, '');
    if (!path || path === '/') return null;
    return path.startsWith('/') ? path : `/${path}`;
  } catch {
    return null;
  }
}

export function trackPath(track) {
  if (!track) return '/';
  return scPath(track) || `/track/${track.id}`;
}

/*
 * The name shown for a song in a list. SoundCloud stores the song's own artist
 * credit apart from the account that uploaded it, and the two often differ.
 * The credit is what the song page shows under the title, so lists use the
 * same name; the link beside it still goes to the uploader, because that is
 * the account the track actually belongs to.
 */
export function trackArtistName(track) {
  const credit = String(track?.publisher_metadata?.artist || '').trim();
  return credit || track?.user?.username || '';
}

