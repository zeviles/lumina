import { toast } from './toast';

/** Lumina's window back on screen, then Discord over it: its "Share Your Screen" lists open windows only. */
export async function streamOnDiscord(): Promise<void> {
  const there = await window.lumina.streamOnDiscord?.().catch(() => false);
  if (!there) toast("Discord isn't installed on this PC. In a browser: share your screen there and choose Lumina's window.", 'error');
}
