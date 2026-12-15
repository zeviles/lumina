// Work to finish when the window closes (desktop). The window waits for all of it together, 4 seconds at most.
const jobs = new Set<() => Promise<unknown>>();
let listening = false;
export function beforeClose(fn: () => Promise<unknown>): () => void {
  jobs.add(fn);
  if (!listening && window.lumina.onClosing) {
    listening = true;
    window.lumina.onClosing(() => Promise.allSettled([...jobs].map((j) => j())));
  }
  return () => void jobs.delete(fn);
}
