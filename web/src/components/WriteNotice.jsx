import { useEffect, useState } from 'react';
import { ExternalLink, Puzzle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext.jsx';
import { detectBridge } from '@/lib/writes.js';
import { KEYS, readKey, writeKey } from '@/lib/storage.js';
import { Modal } from '@/components/Modal.jsx';
import { Button } from '@/components/ui/button.jsx';

/*
 * A one-time notice after the first successful sign-in.
 *
 * Without the extension every write (like, repost, follow, comment, playlist
 * change) goes through Fala's server, where SoundCloud's bot check frequently
 * refuses it. That failure is confusing when nothing has explained it, so it is
 * said once, up front, with the fix.
 *
 * Shown at most once per browser. It is skipped entirely when the bridge is
 * already installed and allowed, because then the warning is not true: writes
 * are leaving from this browser already.
 */
const RELEASES = 'https://github.com/microskirt/fala/releases/';

export function WriteNotice() {
  const { isAuthed } = useAuth();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!isAuthed) return undefined;
    if (readKey(KEYS.writeNoticeSeen)) return undefined;

    let cancelled = false;
    (async () => {
      /*
       * The bridge check is a message round trip with a timeout, so the modal
       * waits for it rather than flashing open and then closing again.
       */
      const bridge = await detectBridge().catch(() => null);
      if (cancelled) return;

      if (bridge?.available && bridge?.approved) {
        // Nothing to warn about, and nothing to warn about next time either.
        writeKey(KEYS.writeNoticeSeen, '1');
        return;
      }
      setOpen(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthed]);

  const dismiss = () => {
    writeKey(KEYS.writeNoticeSeen, '1');
    setOpen(false);
  };

  return (
    <Modal
      open={open}
      onClose={dismiss}
      title="Writes work better with the extension"
      footer={
        <>
          <Button variant="outline" onClick={dismiss}>
            Maybe later
          </Button>
          <Button asChild onClick={dismiss}>
            <a href={RELEASES} target="_blank" rel="noreferrer">
              Get the extension <ExternalLink size={14} />
            </a>
          </Button>
        </>
      }
    >
      <div className="space-y-3 leading-relaxed text-muted-foreground">
        <p className="flex items-start gap-2.5">
          <Puzzle size={16} className="mt-0.5 shrink-0 text-primary" />
          <span>
            Liking, reposting, following and playlist changes go through Fala's server. SoundCloud's
            bot check often refuses those requests, so they can fail even when everything looks
            fine.
          </span>
        </p>
        <p>
          Installing the <span className="font-medium text-foreground">Fala Write Bridge</span>{' '}
          makes those actions run in your own browser instead, where SoundCloud treats them as
          ordinary traffic. It is available for Chromium and Firefox, and needs no account beyond
          the one you already use here.
        </p>
        <p className="text-xs text-muted-foreground/80">
          You can install it later from Settings, or from the releases page at any time.
        </p>
      </div>
    </Modal>
  );
}
