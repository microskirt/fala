import { api } from '@/api.js';

/*
 * SoundCloud's own sign-in, driven from this page.
 *
 * A redirect back to Fala cannot work: SoundCloud's web client only accepts its
 * own callback address, and registering another client needs an Artist Pro
 * subscription. So this uses the same out-of-band flow SoundCloud's own API CLI
 * uses. The server asks for a short code, the listener approves it on
 * SoundCloud's site, and the page polls until a token comes back.
 *
 * The password and any two-factor code are typed on SoundCloud's page. Fala
 * never sees them, and the only secret that crosses back is a token.
 */

/* How long to keep asking before giving up. The code itself lapses in ten. */
const POLL_BUDGET_MS = 10 * 60 * 1000;

/*
 * When an access token stops working, in milliseconds since the epoch. The token
 * is a JWT, so its own `exp` is the truth; an unreadable one is treated as due
 * for renewal rather than trusted.
 */
export function tokenExpiresAt(token) {
  try {
    const payload = String(token).split('.')[1];
    if (!payload) return 0;
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const exp = JSON.parse(json)?.exp;
    return Number.isFinite(exp) ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * Asks the server for a code, then calls `onCode` so the page can show it. The
 * returned promise settles when the listener approves, and rejects only for a
 * reason worth telling them about.
 */
export async function signInWithSoundCloud({ onCode, signal } = {}) {
  const start = await api.post('/api/auth/pairing/start');
  if (!start?.code) throw new Error('SoundCloud did not hand out a sign-in code.');

  onCode?.({ code: start.code, activateUrl: start.activateUrl });

  const interval = Math.max(1000, Number(start.intervalSeconds || 3) * 1000);
  const deadline = Date.now() + POLL_BUDGET_MS;

  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException('Sign-in cancelled', 'AbortError');
    await sleep(interval);
    if (signal?.aborted) throw new DOMException('Sign-in cancelled', 'AbortError');

    let out;
    try {
      out = await api.post('/api/auth/pairing/poll', {
        code: start.code,
        pollToken: start.pollToken,
      });
    } catch (err) {
      /*
       * An expired code can never succeed, so it ends the attempt. Anything
       * else is treated as a blip and the loop keeps asking; the alternative is
       * throwing away a sign-in the listener has almost finished.
       */
      if (err?.status === 410 || err?.code === 'PAIRING_EXPIRED') throw err;
      continue;
    }

    if (out?.status === 'ready' && out.token) return out;
  }

  throw new Error('That sign-in timed out. Start again.');
}
