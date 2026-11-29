import { api } from '@/api.js';

/*
 * SoundCloud's own sign-in, the conventional login: a username, a password and
 * a one-time code, all typed on SoundCloud's page rather than here.
 *
 * Fala never sees the password. The flow is OAuth's authorization code with
 * PKCE: this page makes a random verifier, sends only its hash to SoundCloud,
 * and SoundCloud sends the code back to `/auth/callback`. The code is useless
 * without the verifier, so a code read by anyone else cannot be spent.
 *
 * The values below are the ones SoundCloud's own web client uses. They are
 * build-time overridable, because a deployment that SoundCloud has registered
 * its own redirect URI for should not have to patch this file.
 */

const CLIENT_ID =
  import.meta.env.VITE_SC_AUTH_CLIENT_ID || 'cmBYJoehwPPHLkKD9pjZXL0lIPgeYNb2';
const APP_ID = import.meta.env.VITE_SC_AUTH_APP_ID || '46941';
const AUTH_UI_HOST = 'https://secure.soundcloud.com';

/*
 * The verifier, nonce and redirect URI are kept for the round trip only. They
 * live in sessionStorage so a second tab cannot pick up a verifier that belongs
 * to the first, and they are cleared as soon as the code is exchanged.
 */
const SESSION_KEY = 'fala.sc_signin';

function base64url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  // Hex keeps it in the unreserved alphabet SoundCloud expects for a verifier.
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, length);
}

async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/*
 * A stable per-browser id. SoundCloud groups sign-ins by device, and a fresh
 * value on every attempt reads as a new device each time.
 */
function deviceId() {
  const KEY = 'fala.sc_device';
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return saved;
    const next = crypto.randomUUID();
    localStorage.setItem(KEY, next);
    return next;
  } catch {
    return crypto.randomUUID();
  }
}

export function defaultRedirectUri() {
  return `${window.location.origin}/auth/callback`;
}

/*
 * Builds the address to send the browser to. The state is base64 JSON because
 * that is the shape SoundCloud's client sends; the nonce inside it is compared
 * again after the round trip, so a callback from somewhere else is refused.
 */
export async function beginSignIn() {
  const verifier = randomString(64);
  const challenge = await challengeFor(verifier);
  const nonce = randomString(24);
  const redirectUri = defaultRedirectUri();

  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ verifier, nonce, redirectUri }));
  } catch {}

  const params = new URLSearchParams({
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: btoa(JSON.stringify({ nonce, client_id: CLIENT_ID })),
    client_id: CLIENT_ID,
    device_id: deviceId(),
    origin: window.location.origin,
    app_id: APP_ID,
    tracking: 'local',
  });

  return `${AUTH_UI_HOST}/web-auth?${params.toString()}`;
}

export function readSignInSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearSignInSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {}
}

/*
 * Spends the code. The exchange goes through our own server so the request is
 * not at the mercy of CORS, and so the token never has to be read by a third
 * party. The verifier is what proves this page started the sign-in.
 */
export async function exchangeCode(code, redirectUri, verifier) {
  const out = await api.post('/api/auth/exchange', { code, redirectUri, codeVerifier: verifier });
  if (!out?.token) throw new Error('SoundCloud did not return a token');
  return out;
}
