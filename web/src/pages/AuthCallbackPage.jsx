import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext.jsx';
import { clearSignInSession, readSignInSession } from '@/lib/scAuth.js';
import { BrandMark } from '@/components/Brand.jsx';
import { Button } from '@/components/ui/button.jsx';

/*
 * Where SoundCloud sends the browser back after its own sign-in.
 *
 * The page has one job: check that this browser started the sign-in, spend the
 * code for a token, and leave. Nothing is rendered that a listener has to act
 * on unless something went wrong, in which case the reason is shown and they
 * can start again.
 */
function readState(raw) {
  if (!raw) return null;
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const { finishSignIn } = useAuth();
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    // React runs effects twice in development; the code can only be spent once.
    if (started.current) return;
    started.current = true;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = readState(params.get('state'));

    if (params.get('error')) {
      setError(params.get('error_description') || params.get('error'));
      return;
    }
    if (!code) {
      setError('SoundCloud did not send a sign-in code.');
      return;
    }

    const session = readSignInSession();
    if (!session?.verifier) {
      setError('This sign-in started in another tab, or the browser cleared it. Start again.');
      return;
    }
    /*
     * The nonce is what ties the callback to the request this browser made. A
     * state that does not carry it did not come from our own sign-in.
     */
    if (!state?.nonce || state.nonce !== session.nonce) {
      setError('That sign-in did not start here. Start again from this browser.');
      return;
    }

    (async () => {
      try {
        await finishSignIn({
          code,
          redirectUri: session.redirectUri,
          codeVerifier: session.verifier,
        });
        clearSignInSession();
        navigate({ to: '/', replace: true });
      } catch (err) {
        clearSignInSession();
        setError(err.message || 'SoundCloud did not accept the sign-in.');
      }
    })();
  }, [finishSignIn, navigate]);

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-md text-center">
        <BrandMark size={44} className="mx-auto rounded-xl" />
        <h1 className="mt-5 text-xl font-semibold tracking-tight">
          {error ? 'Sign-in did not finish' : 'Finishing sign-in'}
        </h1>

        {error ? (
          <>
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-left text-sm text-destructive">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
            <Button asChild className="mt-5 w-full" size="lg">
              <Link to="/login">Back to sign in</Link>
            </Button>
          </>
        ) : (
          <p className="mt-3 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 size={16} className="animate-spin" />
            Checking the code with SoundCloud...
          </p>
        )}
      </div>
    </div>
  );
}
