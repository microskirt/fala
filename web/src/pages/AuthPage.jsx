import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, AlertCircle, ShieldCheck, ExternalLink, Loader2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext.jsx';
import { useToast } from '@/context/ToastContext.jsx';
import { BrandMark } from '@/components/Brand.jsx';
import { Button } from '@/components/ui/button.jsx';

export function AuthPage() {
  const navigate = useNavigate();
  const { signIn, isAuthed } = useAuth();
  const toast = useToast();

  const [error, setError] = useState('');
  const [pairing, setPairing] = useState(null);
  const cancelRef = useRef(null);

  useEffect(() => {
    if (isAuthed) navigate({ to: '/', replace: true });
  }, [isAuthed, navigate]);

  /* Drop a pending sign-in if the page goes away. */
  useEffect(() => () => cancelRef.current?.abort(), []);

  /*
   * Starts SoundCloud's own sign-in. There is no redirect: the server asks for
   * a short code, this page shows it, and the listener approves it on
   * SoundCloud's site. The password and any two-factor code are typed there, so
   * nothing secret ever passes through this app.
   */
  const startSignIn = async () => {
    setError('');
    const controller = new AbortController();
    cancelRef.current = controller;

    try {
      const account = await signIn({
        signal: controller.signal,
        onCode: ({ code, activateUrl }) => setPairing({ code, activateUrl }),
      });
      toast.success(`Connected as @${account.permalink}`);
      navigate({ to: '/', replace: true });
    } catch (err) {
      if (err?.name !== 'AbortError') setError(err.message || 'Could not sign in with SoundCloud');
    } finally {
      cancelRef.current = null;
      setPairing(null);
    }
  };

  const cancelSignIn = () => {
    cancelRef.current?.abort();
    cancelRef.current = null;
    setPairing(null);
  };

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      {/* Pitch side */}
      <div className="relative hidden flex-col justify-between overflow-hidden border-r bg-card/40 p-10 lg:flex">
        <div
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            background:
              'radial-gradient(60% 50% at 20% 10%, color-mix(in srgb, var(--primary) 22%, transparent), transparent 70%), radial-gradient(50% 45% at 85% 85%, color-mix(in srgb, var(--info) 16%, transparent), transparent 70%)',
          }}
        />
        <Link to="/" className="relative flex items-center gap-2.5">
          <BrandMark size={36} className="shrink-0 rounded-lg" />
          <span className="leading-tight">
            <span className="block text-base font-semibold tracking-tight">Fala</span>
            <span className="block text-xs text-muted-foreground">A working SoundCloud</span>
          </span>
        </Link>

        <div className="relative max-w-md">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            SoundCloud, with a cleaner interface.
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            Fala is a front-end for SoundCloud. You sign in with your real account, so your
            likes, reposts, comments and playlists are the real ones.
          </p>
        </div>
      </div>

      {/* Form side */}
      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-6">
            <h1 className="text-2xl font-semibold tracking-tight">Connect SoundCloud</h1>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Sign in with your SoundCloud account. Your password is typed on SoundCloud's own
              page and never reaches Fala.
            </p>
          </div>

          {error ? (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          {pairing ? (
            <div className="rounded-xl border bg-muted/40 p-4">
              <p className="text-sm leading-relaxed text-muted-foreground">
                Open SoundCloud's sign-in page and approve the code below. This page finishes on
                its own once you do.
              </p>

              <a
                href={pairing.activateUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition hover:opacity-90"
              >
                Open SoundCloud sign-in <ExternalLink size={15} />
              </a>

              <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3">
                <span className="font-mono text-2xl font-semibold tracking-[0.3em]">
                  {pairing.code}
                </span>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 size={13} className="animate-spin" /> Waiting
                </span>
              </div>

              <button
                type="button"
                onClick={cancelSignIn}
                className="mt-3 w-full text-center text-xs text-muted-foreground underline-offset-4 hover:underline"
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              <Button type="button" size="lg" className="w-full" onClick={startSignIn}>
                Sign in with SoundCloud <ArrowRight size={16} />
              </Button>

              <p className="mt-3 text-center text-xs leading-relaxed text-muted-foreground">
                You approve the sign-in on SoundCloud's own page. Your password and any two-factor
                code are entered there, never here.
              </p>
            </>
          )}

          <p className="mt-5 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground/80">
            <ShieldCheck size={14} className="mt-0.5 shrink-0" />
            <span>
              You can disconnect at any time from Settings. To revoke access fully, sign out of
              SoundCloud or change your password.
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}
