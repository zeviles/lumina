# Lumina

An anime player for PC with a liquid-glass interface, AniList sync, and Mihon-style extension repositories.

- **AniList login and sync.** Your lists, progress and scores come from AniList, so they stay the same on every device. Progress updates automatically when you finish an episode (the threshold is adjustable).
- **Hover previews.** Hover over any anime to see its description, score, genres and airing info. After a second, a muted trailer plays.
- **Sub / Dub switch** in the top bar, on every anime page and inside the player. It remembers your choice.
- **18+ filter.** One switch in Settings hides or shows adult titles and 18+ extensions everywhere.
- **Extensions and repositories.** Add a repository by URL, then install, update or uninstall its extensions. They're sorted into **General** and **18+**.
- **Offline downloads.** Download single episodes or every unwatched episode, HLS or MP4, with subtitles. Two download at a time.
- **Player** with HLS/MP4, subtitles, quality picker, speed, resume, skip OP and auto-next.

## Run it

**Windows:** run `Lumina-0.1.0-portable.exe`. No install needed. The first launch takes a few seconds while it unpacks.

**From source:**

```bash
npm install
npm start            # build and launch
npm run dist:win     # build Windows .exe files into release/
```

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
electron/main.ts      window, AniList login, repos, extension host, media proxy, downloads
electron/extHost.ts   sandboxed extension runner (utility process)
src/                  React UI: pages/, player/, components/, lib/anilist.ts
sample-repo/          the built-in repository
```

## Known limitations

- ASS/SSA subtitle styling isn't supported yet. VTT and SRT work.
- HLS streams with a separate audio playlist download only the video playlist.
- An interrupted download has to be restarted.
- Android is the next step: the UI is web-based, so it can be wrapped for Android using the same extensions.
