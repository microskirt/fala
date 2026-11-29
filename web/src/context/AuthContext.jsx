import { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { api, getToken, setToken, getRefreshToken, setRefreshToken, setRenewHandler } from '../api.js';
import { signInWithSoundCloud, tokenExpiresAt } from '../lib/scAuth.js';
import { useTheme } from './ThemeContext.jsx';

/*
 * Auth here is only ever the user's real SoundCloud account. Fala never
 * creates accounts and never stores passwords. The token lives in this browser
 * and is forwarded by the proxy.
 */

const AuthContext = createContext(null);

/* Renew a little early, so a request cannot expire while it is in flight. */
const REFRESH_MARGIN_MS = 60_000;

export function AuthProvider({ children }) {
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const { setTheme } = useTheme();

  /*
   * Renewal is single use and rotates the refresh token, so two tabs renewing at
   * once would spend the same token twice and one would be logged out. This
   * guard keeps renewal to one in flight per tab, which is the common case; the
   * stored replacement is always what the next attempt reads.
   */
  const renewing = useRef(null);

  const renew = useCallback(async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return null;
    if (renewing.current) return renewing.current;

    renewing.current = (async () => {
      try {
        const out = await api.post('/api/auth/refresh', { refreshToken });
        if (!out?.token) return null;
        setToken(out.token);
        if (out.refreshToken) setRefreshToken(out.refreshToken);
        return out.token;
      } catch {
        return null;
      } finally {
        renewing.current = null;
      }
    })();

    return renewing.current;
  }, []);

  /*
   * Every request goes through the same client, so renewal is registered there
   * once. A 401 then repairs itself instead of surfacing as a broken page.
   */
  useEffect(() => {
    setRenewHandler(renew);
    return () => setRenewHandler(null);
  }, [renew]);

  /*
   * A token that has already lapsed is renewed before it is used. Without this
   * a tab left open overnight would look signed in and then fail every request
   * until it was reloaded twice.
   */
  const usableToken = useCallback(async () => {
    const token = getToken();
    if (!token) return '';
    const expiresAt = tokenExpiresAt(token);
    if (expiresAt && expiresAt - Date.now() > REFRESH_MARGIN_MS) return token;

    const renewed = await renew();
    return renewed || token;
  }, [renew]);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setAccount(null);
      setLoading(false);
      return null;
    }
    try {
      await usableToken();
      const res = await api.get('/api/session');
      setAccount(res?.account || null);
      return res?.account || null;
    } catch {
      setAccount(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [usableToken]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const connect = useCallback(
    async (token) => {
      const clean = String(token || '').trim();
      if (!clean) throw new Error('Paste your SoundCloud oauth_token');
      setToken(clean);
      try {
        const res = await api.get('/api/session');
        if (!res?.account) {
          setToken('');
          throw new Error('SoundCloud did not accept that token. Make sure you copied oauth_token.');
        }
        setAccount(res.account);
        return res.account;
      } catch (err) {
        setToken('');
        setAccount(null);
        throw err;
      }
    },
    []
  );

  const disconnect = useCallback(async () => {
    setToken('');
    setRefreshToken('');
    setAccount(null);
  }, []);

  /*
   * Signs in through SoundCloud's own page. `onCode` is called as soon as there
   * is a code to show, because the listener has to approve it elsewhere; the
   * promise settles once the token arrives.
   */
  const signIn = useCallback(
    async ({ onCode, signal } = {}) => {
      const out = await signInWithSoundCloud({ onCode, signal });
      setToken(out.token);
      setRefreshToken(out.refreshToken || '');
      try {
        const res = await api.get('/api/session');
        if (!res?.account) {
          setToken('');
          setRefreshToken('');
          throw new Error('SoundCloud accepted the sign-in but returned no account.');
        }
        setAccount(res.account);
        return res.account;
      } catch (err) {
        setToken('');
        setRefreshToken('');
        setAccount(null);
        throw err;
      }
    },
    []
  );

  const applyTheme = useCallback(
    (next) => {
      setTheme(next);
    },
    [setTheme]
  );

  const value = useMemo(
    () => ({
      account,
      user: account,
      loading,
      isAuthed: !!account,
      connect,
      signIn,
      disconnect,
      logout: disconnect,
      refresh,
      renew,
      setTheme: applyTheme,
    }),
    [account, loading, connect, signIn, disconnect, refresh, renew, applyTheme]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
