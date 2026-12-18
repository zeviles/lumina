import { ipcMain, WebContentsView, type BrowserWindow, type Session } from 'electron';

/**
 * Lumina's own browser (desktop): an ordinary web page laid over a frame in Lumina's window, for opening a source's
 * site, doing its check or logging in there yourself. It shares the cookies of the requests extensions make, so a
 * visit counts for the source too. Pages get no access to Lumina or the computer: sandboxed, no preload, no
 * permissions, no downloads, no pop-up windows.
 */
interface Deps {
  win: () => BrowserWindow | null;
  session: () => Session;
  /** The site answered normally here, or gave a Cloudflare pass: earlier "blocked" notes about it no longer hold. */
  visited: (url: string) => void;
  /** Closed after opening an extension's site: hand its cookies (a login, say) to the extension. */
  closed: (urls: string[], extId: string) => Promise<void>;
}

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

const isWeb = (u: string) => /^https?:\/\//i.test(u);
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return '';
  }
};
const siteOf = (host: string) => host.split('.').slice(-2).join('.');

/** Where the frame is, kept for a page that is created just after the frame said so. */
let area: Area | null = null;
let open: { view: WebContentsView; owner: BrowserWindow; start: string; extId: string; error: string } | null = null;

/** The site on screen in the browser right now ('' when closed): no hidden check may run on it at the same time. */
export const browsingHost = () => (open && !open.view.webContents.isDestroyed() ? hostOf(open.view.webContents.getURL()) : '');

export function setupSiteBrowser(d: Deps) {
  const tell = (extra: object = {}) => {
    if (!open || open.owner.isDestroyed() || open.view.webContents.isDestroyed()) return;
    const wc = open.view.webContents;
    open.owner.webContents.send('browser:state', {
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoadingMainFrame(),
      back: wc.navigationHistory.canGoBack(),
      forward: wc.navigationHistory.canGoForward(),
      error: open.error,
      ...extra,
    });
  };

  const place = () => {
    if (!open || open.owner.isDestroyed()) return;
    if (area) {
      const z = open.owner.webContents.getZoomFactor() || 1; // Lumina's UI scale
      const x = Math.round(area.x * z);
      const y = Math.round(area.y * z);
      open.view.setBounds({ x, y, width: Math.round((area.x + area.width) * z) - x, height: Math.round((area.y + area.height) * z) - y });
    }
    open.view.setVisible(!!area);
  };

  const close = async () => {
    area = null;
    const was = open;
    if (!was) return;
    open = null;
    const wc = was.view.webContents;
    const last = wc.isDestroyed() ? '' : wc.getURL();
    if (!was.owner.isDestroyed()) was.owner.contentView.removeChildView(was.view);
    if (!wc.isDestroyed()) wc.close();
    // Only the extension's own site: logins on other pages are none of its business.
    const urls = [was.start];
    if (isWeb(last) && siteOf(hostOf(last)) === siteOf(hostOf(was.start))) urls.push(last);
    if (was.extId) await d.closed(urls, was.extId).catch(() => {});
  };

  const load = (url: string) => {
    if (!open) return;
    open.error = '';
    // Failures arrive as did-fail-load.
    void open.view.webContents.loadURL(url).catch(() => {});
  };

  const create = (owner: BrowserWindow, start: string, extId: string) => {
    const view = new WebContentsView({ webPreferences: { session: d.session(), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    view.setBackgroundColor('#ffffff');
    view.setVisible(false);
    owner.contentView.addChildView(view);
    open = { view, owner, start, extId, error: '' };
    const wc = view.webContents;
    const mine = () => open?.view === view;
    place();

    // Pop-ups: a link of the same site opens here, anything else (mostly ads) stays shut unless you open it.
    wc.setWindowOpenHandler(({ url }) => {
      if (mine() && isWeb(url)) {
        if (siteOf(hostOf(url)) === siteOf(hostOf(wc.getURL()))) load(url);
        else tell({ blocked: url });
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e) => !isWeb(e.url) && e.preventDefault());
    wc.on('will-redirect', (e) => !isWeb(e.url) && e.preventDefault());
    const update = () => mine() && tell();
    wc.on('did-start-navigation', (e) => {
      if (mine() && e.isMainFrame && !e.isSameDocument) open!.error = '';
    });
    wc.on('did-start-loading', update);
    wc.on('did-stop-loading', update);
    wc.on('did-navigate-in-page', update);
    wc.on('page-title-updated', update);
    wc.on('did-navigate', (_e, url, code) => {
      if (!mine()) return;
      if (code < 400 && isWeb(url)) d.visited(url);
      tell();
    });
    wc.on('did-fail-load', (_e, code, text, _url, main) => {
      // -3: replaced by another page before it finished.
      if (!mine() || !main || code === -3) return;
      open!.error = `This page couldn't be opened (${text || code}).`;
      tell();
    });
    wc.on('render-process-gone', () => {
      if (!mine()) return;
      open!.error = 'This page stopped working.';
      tell();
    });
    wc.on('before-input-event', (e, k) => {
      if (k.type !== 'keyDown' || !mine()) return;
      const key = k.key.toLowerCase();
      if (key === 'f5' || (k.control && key === 'r')) wc.reload();
      else if (k.alt && key === 'arrowleft') wc.navigationHistory.goBack();
      else if (k.alt && key === 'arrowright') wc.navigationHistory.goForward();
      else if (k.control && key === 'l') {
        owner.webContents.focus();
        tell({ focusAddress: true });
      } else return;
      e.preventDefault();
    });
    owner.once('closed', () => {
      if (mine()) open = null;
    });
  };

  const ses = d.session();
  // Pages here can't ask for the camera, location, notifications or to start other programs.
  ses.setPermissionRequestHandler((wc, _p, cb) => cb(!open || wc !== open.view.webContents));
  ses.on('will-download', (e, item, wc) => {
    if (!open || wc !== open.view.webContents) return;
    e.preventDefault();
    tell({ notice: `Lumina doesn't download files from websites (${item.getFilename()}).` });
  });
  ses.cookies.on('changed', (_e, c, _cause, removed) => {
    if (!open || removed || c.name !== 'cf_clearance' || open.view.webContents.isDestroyed()) return;
    const url = open.view.webContents.getURL();
    if (c.domain && siteOf(hostOf(url)) === siteOf(c.domain.replace(/^\./, ''))) d.visited(url);
  });

  ipcMain.handle('browser:open', async (_e, url: string, extId = '') => {
    if (!isWeb(String(url))) throw new Error('Only web addresses (http or https) can be opened');
    const owner = d.win();
    if (!owner || owner.isDestroyed()) return;
    if (open && (open.owner !== owner || open.view.webContents.isDestroyed())) await close();
    if (!open) create(owner, url, String(extId ?? ''));
    load(url);
  });
  ipcMain.handle('browser:close', close);
  ipcMain.handle('browser:clear', async () => {
    await close();
    await ses.clearStorageData();
    await ses.clearCache();
  });
  ipcMain.on('browser:area', (_e, r: Area | null) => {
    area = r;
    place();
  });
  ipcMain.on('browser:do', (_e, what: string) => {
    if (!open || open.view.webContents.isDestroyed()) return;
    const wc = open.view.webContents;
    if (what === 'back') wc.navigationHistory.goBack();
    else if (what === 'forward') wc.navigationHistory.goForward();
    else if (what === 'stop') wc.stop();
    else if (what === 'reload') wc.reload();
  });
}
