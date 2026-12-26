# Lumina

An anime player and manga reader for Windows and Android, with a purple liquid-glass interface, AniList sync, and Mihon-style extension repositories.
Your progress syncs between devices through your AniList account.

- **Anime and manga.** Switch between them on Home, Discover and Library. Manga has its own reader with webtoon, left-to-right, right-to-left and two-page modes.
- **AniList login and sync.** Log in through your browser. Lists, progress, scores and dates come from AniList. Changes made offline wait in a queue and are sent when you're back online.
- **Tracker editor** on every title: status, progress, score, start and finish dates, and rewatch count.
- **Sources.** Browse an extension's Popular and Latest lists, search one source or all of them at once, and link a source title to AniList.
- **Library.** Categories (with hidden ones behind your PIN), filters, an Updates tab for new episodes and chapters, and a History tab.
- **18+ filter.** One switch hides adult titles and 18+ extensions everywhere. Turning it on can require a PIN. You can blur adult covers and hide any genre or tag.
- **Extensions and repositories.** Add a repository by link, then install, update, disable or uninstall extensions. They're grouped into **General** and **18+**. Each has an error log.
- **Offline downloads** of episodes (HLS or MP4, with subtitles) and chapters. Interrupted downloads resume where they stopped, nothing downloads twice, and failed ones can be retried one by one, per title, or all at once.
- **Sync between your devices.** Type one code once (Settings → Your devices) and library, history, progress, categories, extensions and settings stay the same everywhere. Only one device needs to be on: each leaves its latest end-to-end encrypted copy on the sync relays for the others. Works in the background on Android, and minimised or in the tray on Windows.
- **The whole series, put together.** In Auto, sources that each have a part are combined into one full list, for watching, reading and downloading. Lumina compares it with AniList, says what is missing and looks for it in your repositories.
- **Auto source.** Lumina checks your sources at once and plays the best quality that really works, or you pick the server yourself. Your place carries over. With Dub selected it never switches to Sub on its own.
- **Player** with speeds from 0.25× to 2.5×, aspect modes, frame stepping, ASS/SRT/VTT subtitles (size and delay), loading your own subtitle file, AniSkip intro/outro skipping, seek-bar previews, swipe gestures and auto-next.
- **Watch parties** for up to 10 people, in sync. Lost connections are picked up again, and when the leader leaves the next person leads.
- **Trailers** for anime and manga, found automatically when AniList has none.
- **Auto-sort.** Puts titles into the categories you made, going by their names (Manhwa, Isekai, Movies, 2024…).
- **Appearance.** Animated backgrounds, frosted glass, your own picture or looping video, colors taken from the show you're on, card glow, pure black (OLED) mode, glass opacity, blur strength, accent color, and window transparency on Windows/macOS.
- **Update prompts.** When a new version is published, Lumina asks whether to update now, later, or skip that version. Updates are checksum-verified before they install.
- **Encrypted backups** of your library, history, categories, repositories and settings.
- **Keyboard shortcuts:** Ctrl+K search, Alt+1…9 sections, Alt+← back, Ctrl+B collapse the sidebar. In the player: Space, ←/→, [ / ] speed, , / . frame step, Z / X subtitle delay, A aspect, N next.

## Install

- **Windows:** run `Lumina-<version>-setup.exe`. It installs for your user (no admin needed) and adds Start-menu and desktop shortcuts. You can uninstall it from Windows Settings → Apps. `Lumina-<version>-portable.exe` runs without installing.
- **Android 8+:** download `Lumina-<version>.apk` from [Releases](https://github.com/zeviles/lumina/releases/latest) on your phone, open it, and allow "Install unknown apps" for your browser or file manager when asked.

On Android:
- A long-press on an anime shows the preview.
- In the player, tap to show the controls and double-tap the left or right side to skip 10 seconds.
- The player switches to fullscreen landscape.
- Downloads keep running in the background, with a notification.

## Build from source

```bash
npm install
npm start              # run the desktop app
npm run dist:win       # Windows installer + portable exe (works on Linux too, no Wine needed)
npm run dist:android   # Android APK (needs JDK 21 and the Android SDK)
```

The APK is signed with `android/lumina-release.jks`, configured in `android/keystore.properties`. Both files are git-ignored. **Back them up.** Android only installs an update if it's signed with the same key.

## Log in with AniList (one-time setup)

1. Go to <https://anilist.co/settings/developer> and click **Create New Client**.
2. Set the Redirect URL to `http://127.0.0.1:47561/callback`.
3. In Lumina, open **Settings**, paste the **Client ID**, and click **Log in with AniList**. Your browser opens AniList; approve, then return to Lumina.

The same Client ID works on your PC and phone. If your client still uses the old redirect `https://anilist.co/api/v2/oauth/pin`, use **Log in with the in-app window instead** in Settings.

## Repositories and extensions

A repository is an `index.json`:

```json
{
  "name": "My repo",
  "maintainer": "you",
  "website": "https://…",
  "version": 2,
  "extensions": [
    { "id": "my-source", "name": "My Source", "version": "1.0.0", "lang": "en",
      "type": "anime", "nsfw": false, "script": "my-source.js", "icon": "icon.png",
      "sha256": "…hex digest of my-source.js…",
      "description": "Shown in the extension list" }
  ]
}
```

- `type` is `anime`, `manga` or `multi`.
- `nsfw: true` puts the extension in the 18+ group, which is hidden unless **Show 18+ content** is on.
- If `sha256` is present, Lumina checks the downloaded script against it and refuses to install a mismatch. `node scripts/update-repo-index.mjs path/to/index.json` fills the digests in.
- You can add a repository as a direct link to any `.json` index, a GitHub repo, tree or file link, or a local folder path. For a folder or GitHub repo link, Lumina tries `index.json`, then `index.min.json`, then (for GitHub) the `repo` branch's `index.min.json`. Lumina checks your repositories for extension updates.

**Aniyomi repositories work on PC.** Add an Aniyomi repository link (its `index.min.json`) and its anime extensions get an **Install** button. Lumina downloads the APK and runs it through the **Aniyomi bridge** (`aniyomi-bridge/`), a Java process based on [aniyomi-extensions-tester](https://github.com/Claudemirovsky/aniyomi-extensions-tester) (MPL-2.0):

- On first load, dex2jar converts the APK's Android code to a `.jar`, cached next to it in `extensions/apk/`.
- A small Android compatibility layer and Aniyomi's source API let the extension run unchanged.
- Popular, Latest, Search (with the extension's filters), details, episodes and video links are translated to Lumina's extension format.
- Extensions built for Aniyomi extension-lib 12–16 load (lib 16 "hosters" included). Sites behind a Cloudflare challenge don't work yet, and neither do Aniyomi extension settings.
- Build it with JDK 17–21 as `JAVA_HOME`: `npm run build:bridge`. This makes the jar and a trimmed Java runtime in `build/jre`; the Windows installer ships both. In development, Java on `PATH` or `JAVA_HOME` is used if `build/jre` is missing.

Mihon/Tachiyomi (manga) APKs, and APKs on Android, are still listed only, with a **Download APK** button.

An extension is a JavaScript file. Every method is optional except the ones your content type needs; `ctx` is always the last argument:

```js
module.exports = {
  // Fields shown in the extension's settings dialog
  settings: [{ key: 'server', label: 'Server URL', type: 'text' }],

  // ctx = { audio: 'sub' | 'dub', settings: { ...values the user saved } }
  async getPopular(page, ctx) { return { items: [{ id: 'abc', title: 'Some Title', cover: 'https://…' }], hasNextPage: true }; },
  async getLatest(page, ctx) { return { items: [], hasNextPage: false }; },
  async getFilters(ctx) { return [{ key: 'genre', label: 'Genre', type: 'select', options: [{ value: 'action', label: 'Action' }] }]; },
  async search(query, page, filters, ctx) { return { items: [], hasNextPage: false }; },   // returning a plain array also works
  async getDetails(id, ctx) { return { id, title: '…', cover: '…', description: '…', genres: [], status: 'ONGOING' }; },

  // Anime
  async getEpisodes(id, ctx) { return [{ id: 'ep1', number: 1, title: 'Episode 1', audio: ['sub', 'dub'] }]; },
  async getStreams(episodeId, ctx) {
    return [{
      url: 'https://…/master.m3u8', type: 'hls',      // or 'mp4'
      quality: '1080p', audio: ctx.audio,
      headers: { Referer: 'https://…' },             // optional, added to every request
      subtitles: [{ url: 'https://…/en.ass', lang: 'en', label: 'English' }],  // VTT, SRT or ASS
    }];
  },

  // Manga
  async getChapters(id, ctx) { return [{ id: 'c1', number: 1, title: 'Chapter 1', group: 'Scans', date: 1704067200000 }]; },
  async getPages(chapterId, ctx) { return [{ url: 'https://…/1.jpg', headers: { Referer: 'https://…' } }]; },
};
```

Extensions run in a sandbox (a separate process on PC, an isolated frame on Android). They get `fetch`, `URL`, timers and text encoding, but no file system or `require`. Only add repositories you trust.

The app includes a sample repository:
- **Jellyfin** (anime): streams and downloads from your own Jellyfin server. It uses the Japanese audio track for SUB and English for DUB.
- **Komga** (manga): reads from your own Komga server.
- **Internet Archive** (anime) and **Internet Archive Comics** (manga): public-domain and openly licensed works from archive.org.

Lumina doesn't host or provide any content. What you can watch or read depends on the repositories you add.

## App updates

Installed copies check an **update source** when they start and every 6 hours, and show a popup when there's a newer version: **Update now**, **Later** or **Skip this version**. Nothing installs without a yes.

- **Windows (installer):** downloads the new setup, checks its sha256, installs silently and reopens Lumina.
- **Windows (portable):** downloads the new portable .exe next to the old one and starts it.
- **Android:** downloads the APK, checks it, and opens Android's install screen. The first time, Android asks you to allow Lumina to install apps. The new APK must be signed with the same key, or Android refuses it.
- **macOS / Linux:** opens the release page.

The update source is set in **Settings → App updates**, or baked in at build time with `"lumina": { "updateFeed": "owner/repo" }` in `package.json` (or the `LUMINA_UPDATE_FEED` environment variable). It can be:

- a **GitHub repository**, `owner/repo`: Lumina reads the latest release and picks the asset whose name ends in `setup.exe`, `portable.exe` or `.apk`. GitHub's asset checksums are used when available. Attach a `latest.json` to the release and it's used instead.
- a **link to a `latest.json`** hosted anywhere.

To publish a version:

1. Bump `version` in `package.json` and `versionCode`/`versionName` in `android/app/build.gradle`.
2. Build the installers (`bash scripts/build-win-installer.sh`, `npm run dist:android`) and copy the APK to `release/Lumina-<version>.apk`.
3. Write the release notes in `release/NOTES.md`, then run `node scripts/make-update-manifest.mjs` to create `release/latest.json` with checksums.
4. Create a GitHub release tagged `v<version>` and attach the setup .exe, the portable .exe, the APK and `latest.json`.

## Project layout

```
electron/main.ts      desktop: window, AniList login, repos, extension host, media proxy, downloads
electron/extHost.ts   desktop: sandboxed extension runner (utility process)
src/platform/android.ts   Android: the same API on Capacitor (extensions run in a sandboxed iframe)
android/app/src/main/java/app/lumina/player/
    LuminaNativePlugin.java  AniList login, player mode, downloads bridge
    MediaServer.java         local stream proxy + offline file server (127.0.0.1)
    Downloader.java          MP4/HLS downloads   DownloadService.java  background notification
src/                  shared React UI: pages/, player/, components/, lib/anilist.ts
sample-repo/          the built-in repository
installer.nsi         Windows installer script
```

## Known limitations

- Video uses the built-in HTML5 player with hls.js, not mpv/ExoPlayer, so formats are limited to what Chromium/Android WebView can play. Subtitle tracks embedded inside MKV files aren't read.
- Spoken words (subtitles written down from an English Dub on your device) can mishear a word, and need one download of 132 MB. Other dub languages keep the source's subtitles.
- Signs are drawn in their place only if the source's file says where that is (ASS). Otherwise they show small at the top. Text that is part of the video itself can't be changed.
- Your library is stored as a JSON file, not a database.
- The lock uses a PIN; fingerprint/face unlock isn't supported.
- HLS streams with a separate audio playlist download only the video playlist. An interrupted download has to be restarted.
- The apps aren't code-signed, so Windows SmartScreen and Android ask you to confirm the install.
- Versions before 0.3.0 have no updater; install 0.3.0 by hand once.
