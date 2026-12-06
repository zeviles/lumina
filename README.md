# Lumina

An anime player for Windows and Android with a liquid-glass interface, AniList sync, and Mihon-style extension repositories.
Your progress syncs between devices through your AniList account.

- **AniList login and sync.** Your lists, progress and scores come from AniList, so they stay the same on every device. Progress updates automatically when you finish an episode (the threshold is adjustable).
- **Hover previews.** Hover over any anime to see its description, score, genres and airing info. After a second, a muted trailer plays.
- **Sub / Dub switch** in the top bar, on every anime page and inside the player. It remembers your choice.
- **18+ filter.** One switch in Settings hides or shows adult titles and 18+ extensions everywhere.
- **Extensions and repositories.** Add a repository by URL, then install, update or uninstall its extensions. They're sorted into **General** and **18+**.
- **Offline downloads.** Download single episodes or every unwatched episode, HLS or MP4, with subtitles. Two download at a time.
- **Player** with HLS/MP4, subtitles, quality picker, speed, resume, skip OP and auto-next.

## Install

- **Windows:** run `Lumina-0.1.0-setup.exe`. It installs for your user (no admin needed) and adds Start-menu and desktop shortcuts. You can uninstall it from Windows Settings → Apps. `Lumina-0.1.0-portable.exe` runs without installing.
- **Android 8+:** copy `Lumina-0.1.0.apk` to your phone, open it, and allow "Install unknown apps" for your browser or file manager when asked.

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
npm run dist:android   # Android APK (needs Node 24+, JDK 21 and the Android SDK)
```

The APK is signed with `android/lumina-release.jks`, configured in `android/keystore.properties`. Both files are git-ignored. **Back them up.** Android only installs an update if it's signed with the same key.

## Log in with AniList (one-time setup)

1. Go to <https://anilist.co/settings/developer> and click **Create New Client**.
2. Set the Redirect URL to `https://anilist.co/api/v2/oauth/pin`.
3. In Lumina, open **Settings**, paste the **Client ID**, and click **Log in with AniList**.

## Repositories and extensions

A repository is an `index.json`:

```json
{
  "name": "My repo",
  "extensions": [
    { "id": "my-source", "name": "My Source", "version": "1.0.0", "lang": "en",
      "nsfw": false, "script": "my-source.js", "icon": "icon.png",
      "description": "Shown in the extension list" }
  ]
}
```

`nsfw: true` puts the extension in the 18+ group, which is hidden unless **Show 18+ content** is on.
You can add a repository as a direct `index.json` URL, a GitHub repo link (`https://github.com/you/repo` reads `index.json` from the default branch), or a local folder path.

An extension is a JavaScript file:

```js
module.exports = {
  // Optional: fields shown in the extension's settings dialog
  settings: [{ key: 'server', label: 'Server URL', type: 'text' }],

  // ctx = { audio: 'sub' | 'dub', settings: { ...values the user saved } }
  async search(query, ctx) {
    return [{ id: 'abc', title: 'Some Anime', cover: 'https://…', year: 2024 }];
  },
  async getEpisodes(id, ctx) {
    return [{ id: 'ep1', number: 1, title: 'Episode 1', audio: ['sub', 'dub'] }];
  },
  async getStreams(episodeId, ctx) {
    return [{
      url: 'https://…/master.m3u8', type: 'hls',      // or 'mp4'
      quality: '1080p', audio: ctx.audio,
      headers: { Referer: 'https://…' },             // optional, added to every request
      subtitles: [{ url: 'https://…/en.vtt', lang: 'en', label: 'English' }],  // VTT or SRT
    }];
  },
};
```

Extensions run in a sandbox in a separate process. They get `fetch`, `URL`, timers and text encoding, but no file system or `require`. Only add repositories you trust.

The app includes a sample repository with two extensions:
- **Jellyfin**: streams and downloads from your own Jellyfin server. It uses the Japanese audio track for SUB and English for DUB.
- **Internet Archive**: public-domain cartoons from archive.org.

Lumina doesn't host or provide any content. What you can watch depends on the repositories you add.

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

- ASS/SSA subtitle styling isn't supported yet. VTT and SRT work.
- HLS streams with a separate audio playlist download only the video playlist.
- An interrupted download has to be restarted.
- The apps aren't code-signed, so Windows SmartScreen and Android ask you to confirm the install.
