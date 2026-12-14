// Passing a Cloudflare check in a real browser, inside Lumina.
//
// Cloudflare doesn't trust Lumina's built-in browser: its "Verify you are human" box spins and starts over. It
// also rejects a real browser that has a debugging connection open. So the site opens in an ordinary Microsoft
// Edge (or Chrome) page, in a profile of Lumina's own (never your personal one; never signed in or synced), laid
// exactly inside Lumina's check panel, and Lumina leaves it alone: it only watches the window's title and moves
// the window with the panel. Once the site's own page shows, the page closes, and Lumina reads that one site's
// pass from the profile with the browser started invisibly for a moment. Lumina's requests then carry that pass
// with the browser's User-Agent, which is what Cloudflare checks it against.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

export interface RealPass {
  /** The browser's User-Agent: requests with this pass must use it. */
  userAgent: string;
  cookies: { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean }[];
  browser: string;
}

/** Edge (on every Windows PC), else Chrome. '' if neither is installed. */
export function findRealBrowser(): string {
  const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const local = process.env['LOCALAPPDATA'] ?? '';
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ]
      : process.platform === 'darwin'
        ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find((p) => !!p && fs.existsSync(p)) ?? '';
}

/**
 * A DevTools connection to the browser. Edge's launcher hands off to a second process, so a pipe doesn't
 * survive; instead the browser picks a random local port and writes it, with a secret path, into the profile
 * folder (DevToolsActivePort), which only Lumina reads. A minimal WebSocket client (Electron's Node has none).
 */
class Pipe {
  private id = 0;
  private buf = Buffer.alloc(0);
  private sock: net.Socket | null = null;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<(method: string, params: any, sessionId?: string) => void>();
  private ready: Promise<void>;
  constructor(profileDir: string, isAlive: () => boolean) {
    this.ready = this.connect(profileDir, isAlive);
    this.ready.catch(() => {});
  }
  private async connect(profileDir: string, isAlive: () => boolean) {
    const file = path.join(profileDir, 'DevToolsActivePort');
    let port = 0;
    let wsPath = '';
    for (let i = 0; i < 100 && isAlive(); i++) {
      try {
        const [p, w] = fs.readFileSync(file, 'utf8').split(/\r?\n/);
        if (+p > 0 && w) {
          port = +p;
          wsPath = w;
          break;
        }
      } catch {
        /* not yet */
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!port) throw new Error('the browser did not start');
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(port, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      sock.once('error', reject);
      sock.once('connect', () => {
        sock.write(`GET ${wsPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let head = Buffer.alloc(0);
      const onData = (d: Buffer) => {
        head = Buffer.concat([head, d]);
        const i = head.indexOf('\r\n\r\n');
        if (i < 0) return;
        sock.off('data', onData);
        if (!/^HTTP\/1\.1 101/.test(head.subarray(0, i).toString())) return reject(new Error('DevTools refused the connection'));
        this.buf = head.subarray(i + 4);
        sock.on('data', (c: Buffer) => this.onBytes(c));
        resolve();
      };
      sock.on('data', onData);
    });
    sock.on('error', () => {});
    sock.on('close', () => this.closed.forEach((f) => f()));
    this.sock = sock;
    this.onBytes(Buffer.alloc(0));
  }
  private onBytes(c: Buffer) {
    this.buf = Buffer.concat([this.buf, c]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        len = Number(b.readBigUInt64BE(2));
        off = 10;
      }
      if (b.length < off + len) return;
      const op = b[0] & 0x0f;
      const payload = b.subarray(off, off + len);
      this.buf = b.subarray(off + len);
      // DevTools sends whole text frames (no fragmentation); ping gets a pong.
      if (op === 9) this.frame(10, payload);
      if (op !== 1) continue;
      try {
        const m = JSON.parse(payload.toString('utf8'));
        if (m.method) {
          for (const l of this.listeners) l(m.method, m.params, m.sessionId);
          continue;
        }
        const w = m.id != null ? this.waiting.get(m.id) : undefined;
        if (!w) continue;
        this.waiting.delete(m.id);
        if (m.error) w.reject(new Error(m.error.message));
        else w.resolve(m.result);
      } catch {
        /* not for us */
      }
    }
  }
  private frame(op: number, data: Buffer) {
    if (!this.sock || this.sock.destroyed) return;
    const mask = crypto.randomBytes(4);
    const len = data.length;
    const head = len < 126 ? Buffer.from([0x80 | op, 0x80 | len]) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    if (len >= 126 && len < 65536) {
      head[0] = 0x80 | op;
      head[1] = 0x80 | 126;
      head.writeUInt16BE(len, 2);
    } else if (len >= 65536) {
      head[0] = 0x80 | op;
      head[1] = 0x80 | 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    const body = Buffer.alloc(len);
    for (let i = 0; i < len; i++) body[i] = data[i] ^ mask[i & 3];
    this.sock.write(Buffer.concat([head, mask, body]));
  }
  private closed: (() => void)[] = [];
  onClose(f: () => void) {
    this.closed.push(f);
    this.ready.catch(() => f());
  }
  on(l: (method: string, params: any, sessionId?: string) => void) {
    this.listeners.add(l);
  }
  close() {
    this.sock?.destroy();
  }
  async send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 10_000): Promise<T> {
    await this.ready;
    const id = ++this.id;
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => (this.waiting.delete(id), reject(new Error(`${method} timed out`))), timeoutMs);
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(t), resolve(v)),
        reject: (e) => (clearTimeout(t), reject(e)),
      });
      this.frame(1, Buffer.from(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })));
    });
  }
}

/** Lumina's in-app panel for a check. */
export interface InAppView {
  /** The check is over (passed, failed or canceled): close the panel. */
  close(): void;
}
/** What Lumina's panel can do to the check. */
export interface InAppControl {
  /** Puts the check page exactly over this area of the screen (DIP). null: Lumina is minimised, so it is too. */
  place(area: { x: number; y: number; width: number; height: number } | null): void;
  cancel(): void;
}

const running = new Map<string, Promise<RealPass>>();
const active = new Set<() => void>();
/** Closes every check that is still open (Lumina is quitting). */
export function closeRealBrowserChecks() {
  for (const stop of [...active]) stop();
}
/** One check at a time: they share one profile. */
let queue: Promise<unknown> = Promise.resolve();

export interface RealCheckOptions {
  timeoutMs?: number;
  /** Lumina's panel; gets the controls for the page. */
  show?: (host: string, control: InAppControl) => InAppView | null;
  /** Lumina's window handle (HWND): the check page is attached to it. */
  owner?: bigint;
}

const ON_CHECK = /just a moment|verif|attention required|un instant|einen moment|un momento|security check|^$/i;
type Area = { x: number; y: number; width: number; height: number };

// ───── The check window, watched and moved from outside ─────
// Cloudflare notices a browser that has a debugging connection open, so while the check is on screen Lumina
// doesn't talk to the browser at all. A small PowerShell helper (Windows' own) reports the window's title and
// moves or closes the window, like a window manager would.
const WINDOW_HELPER = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic;
public class LuminaWin {
  public delegate bool EP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EP f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW")] static extern IntPtr SetLong(IntPtr h, int i, IntPtr v);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetLong(IntPtr h, int i);
  // Makes the check page part of Lumina's window: owned by it (stays on top of Lumina, minimises with it) and
  // without a taskbar button of its own, so it never shows up as another window or tab.
  public static void Adopt(IntPtr h, long owner) {
    ShowWindow(h, 0);
    if (owner != 0) SetLong(h, -8, new IntPtr(owner));
    long ex = GetLong(h, -20).ToInt64();
    ex = (ex & ~0x40000L) | 0x80L;
    SetLong(h, -20, new IntPtr(ex));
    SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0037);
    ShowWindow(h, 4);
  }
  public static IntPtr Find(uint[] pids, out string title) {
    IntPtr found = IntPtr.Zero; string t = "";
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
      if (Array.IndexOf(pids, p) >= 0 && IsWindowVisible(h)) { var sb = new StringBuilder(400); GetWindowText(h, sb, 400);
        if (sb.Length > 0) { found = h; t = sb.ToString(); return false; } }
      return true; }, IntPtr.Zero);
    title = t; return found;
  }
}
"@
$prof = $env:LUMINA_CF_PROFILE
$owner = [int64]0; [void][int64]::TryParse("$env:LUMINA_CF_OWNER", [ref]$owner)
$adopted = [IntPtr]::Zero
$pids = @(); $lastPids = [DateTime]::MinValue; $last = $null
$stdin = New-Object IO.StreamReader([Console]::OpenStandardInput())
$read = $stdin.ReadLineAsync()
while ($true) {
  if (([DateTime]::Now - $lastPids).TotalMilliseconds -gt 500) {
    $pids = [uint32[]]@(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' or Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($prof) } | ForEach-Object { $_.ProcessId })
    $lastPids = [DateTime]::Now
  }
  $title = ''
  $h = if ($pids.Count) { [LuminaWin]::Find($pids, [ref]$title) } else { [IntPtr]::Zero }
  if ($h -ne [IntPtr]::Zero -and $h -ne $adopted) { [LuminaWin]::Adopt($h, $owner); $adopted = $h }
  $now = "$($pids.Count)|$h|$title"
  $tab = [char]9
  if ($now -ne $last) { [Console]::Out.WriteLine("W" + $tab + $pids.Count + $tab + [int64]$h + $tab + $title); [Console]::Out.Flush(); $last = $now }
  while ($read.IsCompleted) {
    $cmd = $read.Result
    if ($cmd -eq $null) { exit }
    $a = $cmd.Split(' ')
    if ($h -ne [IntPtr]::Zero) {
      if ($a[0] -eq 'place') { [void][LuminaWin]::ShowWindow($h, 9); [void][LuminaWin]::SetWindowPos($h, [IntPtr]::Zero, [int]$a[1], [int]$a[2], [int]$a[3], [int]$a[4], 0x0040); [void][LuminaWin]::SetForegroundWindow($h) }
      elseif ($a[0] -eq 'min') { [void][LuminaWin]::ShowWindow($h, 6) }
      elseif ($a[0] -eq 'close') { [void][LuminaWin]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
    }
    $read = $stdin.ReadLineAsync()
  }
  Start-Sleep -Milliseconds 150
}
`;

/** Reads the site's pass from the profile, with the browser started invisibly (no window) for a moment. */
async function readPass(exe: string, profileDir: string, host: string): Promise<RealPass | null> {
  fs.rmSync(path.join(profileDir, 'DevToolsActivePort'), { force: true });
  const proc = spawn(exe, [`--user-data-dir=${profileDir}`, '--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--no-first-run', '--disable-sync', '--disable-features=msImplicitSignin', 'about:blank'], {
    stdio: 'ignore',
  });
  proc.on('error', () => {});
  let over = false;
  const pipe = new Pipe(profileDir, () => !over);
  const covers = (d: string) => host === d.replace(/^\./, '') || host.endsWith(d.startsWith('.') ? d : '.' + d);
  try {
    const { cookies } = await pipe.send<{ cookies: any[] }>('Storage.getCookies', {}, undefined, 15_000);
    if (!cookies.some((c) => c.name === 'cf_clearance' && covers(String(c.domain)))) return null;
    const { userAgent, product } = await pipe.send<{ userAgent: string; product: string }>('Browser.getVersion');
    return {
      // The windowed browser that earned the pass says "Chrome" where this invisible one says "HeadlessChrome".
      userAgent: userAgent.replace('HeadlessChrome', 'Chrome'),
      browser: product.replace('HeadlessChrome', 'Chrome'),
      cookies: cookies
        .filter((c) => covers(String(c.domain)))
        .map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path || '/', expires: c.expires, httpOnly: !!c.httpOnly, secure: !!c.secure })),
    };
  } catch {
    return null;
  } finally {
    over = true;
    await pipe.send('Browser.close', {}, undefined, 3000).catch(() => {});
    setTimeout(() => pipe.close(), 2000);
  }
}

/**
 * Opens `url` in a real browser laid inside Lumina's check panel, waits until the site's own page shows (the
 * check passed, by itself or with your tick), then collects the pass. Rejects if it's canceled, the window is
 * closed, or nothing happens for `timeoutMs`.
 */
export function passInRealBrowser(url: string, profileDir: string, opts: RealCheckOptions = {}): Promise<RealPass> {
  const { timeoutMs = 4 * 60_000, show } = opts;
  const host = new URL(url).hostname;
  const busy = running.get(host);
  if (busy) return busy;
  const exe = findRealBrowser();
  if (!exe) return Promise.reject(new Error('no Edge or Chrome on this computer'));
  const job = (queue = queue.catch(() => {}).then(() => run())) as Promise<RealPass>;
  running.set(host, job);
  job.finally(() => running.delete(host)).catch(() => {});
  return job;

  function run() {
    return new Promise<RealPass>((resolve, reject) => {
      let done = false;
      let want: Area | null | undefined; // undefined: the panel hasn't said where it is yet
      let gotArea: () => void = () => {};
      const firstArea = new Promise<void>((r) => (gotArea = r));
      let helper: ReturnType<typeof spawn> | null = null;
      let hasWindow = false;
      const tell = (line: string) => {
        if (helper?.stdin?.writable) helper.stdin.write(line + '\n');
      };
      const applyPlace = () => {
        if (!hasWindow || want === undefined) return;
        if (!want) return tell('min');
        tell(`place ${Math.round(want.x)} ${Math.round(want.y)} ${Math.round(want.width)} ${Math.round(want.height)}`);
      };
      const control: InAppControl = {
        place: (area) => {
          if (done) return;
          want = area;
          gotArea();
          applyPlace();
        },
        cancel: () => finish(new Error('the check was canceled')),
      };
      const view = show?.(host, control) ?? null;
      const finish = (err: Error | null, pass?: RealPass) => {
        if (done) return;
        done = true;
        active.delete(quit);
        clearTimeout(giveUp);
        view?.close();
        if (err) tell('close');
        setTimeout(() => helper?.kill(), err ? 1500 : 0);
        if (err) reject(err);
        else resolve(pass!);
      };
      const quit = () => finish(new Error('Lumina is closing'));
      active.add(quit);
      const giveUp = setTimeout(() => finish(new Error('the check took too long')), timeoutMs);

      // Open the page right where the panel is (a moment for the panel to say where; else the screen's middle).
      void Promise.race([firstArea, new Promise((r) => setTimeout(r, 1200))]).then(() => {
        if (done) return;
        const at = want ?? { x: 200, y: 120, width: 500, height: 620 };
        fs.mkdirSync(profileDir, { recursive: true });
        const proc = spawn(
          exe,
          [
            `--user-data-dir=${profileDir}`,
            '--no-first-run',
            '--no-default-browser-check',
            // Never sign this profile in to your Microsoft/Google account, and never sync it.
            '--disable-sync',
            '--disable-features=msImplicitSignin,msEdgeSignInPrompt,msEdgeSidebarV2',
            `--window-size=${Math.round(at.width)},${Math.round(at.height)}`,
            `--window-position=${Math.round(at.x)},${Math.round(at.y)}`,
            `--app=${url}`,
          ],
          { stdio: 'ignore' },
        );
        proc.on('error', (e) => finish(new Error(`couldn't open ${path.basename(exe)} (${e.message})`)));

        // The script goes in as an argument; stdin carries the commands, one per line.
        const script = path.join(path.dirname(profileDir), 'cf-window-helper.ps1');
        fs.writeFileSync(script, '﻿' + WINDOW_HELPER.replace(/\r?\n/g, '\r\n'));
        helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
          stdio: ['pipe', 'pipe', process.env.LUMINA_CF_DEBUG ? 'inherit' : 'ignore'],
          windowsHide: true,
          env: { ...process.env, LUMINA_CF_PROFILE: profileDir, LUMINA_CF_OWNER: opts.owner ? String(opts.owner) : '' },
        });
        helper.on('error', () => {});
        let buf = '';
        let gone = false;
        let seen = false;
        let collecting = false;
        helper.stdout!.setEncoding('utf8');
        helper.stdout!.on('data', (chunk: string) => {
          buf += chunk;
          let i: number;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).replace(/\r$/, '');
            buf = buf.slice(i + 1);
            if (!line.startsWith('W\t') || done) continue;
            const [, n, hwnd, ...rest] = line.split('\t');
            const title = rest.join('\t');
            const windowNow = hwnd !== '0';
            if (windowNow && !hasWindow) {
              hasWindow = true;
              applyPlace();
            }
            hasWindow = windowNow;
            if (windowNow) seen = true;
            if (process.env.LUMINA_CF_DEBUG) console.log('[cf-real] window:', n, hwnd, JSON.stringify(title));
            if (seen && n === '0' && !collecting) {
              finish(new Error('the check was closed before it finished'));
              return;
            }
            // The site's own page is showing: the check passed. Close the page (the browser saves its cookies),
            // then collect the pass.
            if (windowNow && !ON_CHECK.test(title) && !collecting) {
              collecting = true;
              tell('close');
              void (async () => {
                // Wait for the browser to be gone (its cookie store saved), up to 8 s.
                for (let k = 0; k < 32 && !done; k++) {
                  await new Promise((r) => setTimeout(r, 250));
                  if (gone) break;
                }
                if (done) return;
                const pass = await readPass(exe, profileDir, host);
                if (pass) finish(null, pass);
                else finish(new Error("the check passed but its pass couldn't be read"));
              })();
            }
            if (collecting && n === '0') gone = true;
          }
        });
      });
    });
  }
}
