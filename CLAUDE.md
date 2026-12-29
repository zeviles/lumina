# Lumina — notes for Claude

Lumina is an anime player and manga reader for Windows (Electron) and Android (Capacitor). Current version is in `package.json` (1.0.16 at the time of writing). These notes travel with the repo so any Claude session on any machine starts with the same context.

## Repo
- `origin` is `https://github.com/zeviles/lumina` (public, default branch `main`).
- Main code: `src/` (React UI, `src/lib/` for logic), `electron/` (desktop main process, preload, extension host), `android/` (Capacitor project), `aniyomi-bridge/` (Java bridge for Aniyomi extensions), `scripts/` (build helpers), `sample-repo/` (sample extension repo).
- The working tree may have uncommitted changes. Check `git status` before assuming what is in `main`.

## Build and run
```bash
npm install
npm start              # build and run the desktop app
npm run lint           # oxlint with bug-catching rules only (hooks, unreachable code…)
npm run dist:win       # Windows installer and portable exe
npm run dist:android   # Android APK (needs JDK 21, Android SDK)
```
- Installer output goes to `release/`. Folders named `Lumina-<version>-windows` and `lumina-rust` sit outside the repo and are not part of the source.
- **Android app ID**: `app.lumina.anime` since 1.0.6. Up to 1.0.5 it was `app.lumina.player`; the key of 1.0.2 and older is lost, so those can't be updated in place. Their updater hands any APK to Android, so the new ID installs next to them and `MoveFromOld.tsx` guides through backup, restore and uninstall. Don't change the ID or the key again. The Java namespace stays `app.lumina.player`.
- The Android keystore (`android/lumina-release.jks`) and `android/keystore.properties` are git-ignored. Back them up. Android only updates an app signed with the same key.

## Releasing (from any computer or chat)
Only when the owner says to release. One release covers Windows and Android; a release without an APK leaves phones with nothing to install.
1. `git fetch`, start from the newest `main`, and check the newest release and `git branch -r`: another chat may be working on the same version.
2. Version in `package.json` and `package-lock.json`, notes in `release/notes-<version>.md` (the update prompt shows them).
3. Needs Node 24+, JDK 21 (`JAVA_HOME`), the Android SDK (`ANDROID_HOME`, platform 37) and `gh auth login`. A fresh clone also needs `npm run build:bridge`, or the Windows app is built without Aniyomi extensions (about 116 MB instead of 200).
4. **Signing key**: `lumina-release.jks` and `keystore.properties` go into `android/`. The owner has them in a folder named "Lumina signing key"; ask for it. **Never make a new key**, never commit it, never paste it in a chat. `apk-check.mjs` (used by `build-android.mjs` and `check-release.mjs`) refuses any other key, app ID or version code: with any of them wrong, phones can only go on by uninstalling, and the owner never wants that again.
5. Use a short folder path (such as `C:\lumina`): NSIS and the Java runtime fail on long ones.
6. One after the other, never at once: `npm run dist:android`, then `npm run dist:win` (it writes `latest.json`, which must list the APK), then `npm run check:release`.
7. Commit, push `main`, `gh release create v<version>` with setup, portable, APK and `latest.json`, then `node scripts/check-release.mjs --online`.

## Sync
- **Device sync** (Settings → Your devices, `src/lib/devices.ts` + `relay.ts`): a pairing code (both devices open) or a one-day invite (the other may be off) links devices. Messages go through public MQTT relays, sealed with the group key.
- **Store and forward**: each device leaves its latest sealed snapshot (`…/s/<device>/<piece>`) and the member list (`…/r`) as retained MQTT messages. Not every public broker keeps them, so they go to all; `Relay.kept` re-sends them to brokers that connect late. Removed device ids stay in `gone`; never reuse one.
- **Not every relay keeps messages** (measured: both EMQX names take a retained message and forget it; HiveMQ and test.mosquitto.org hold it). A snapshot or invite only counts as left once `Relay.isKept` got it back from a relay; until then it is retried every minute and at the next start. `SyncWorker.java` checks the same way.
- **What syncs**: every setting except those in `DEVICE_SETTINGS` (`state.ts`: text size, sidebar, background file, AniList client ID, update source), plus Auto/Manual per title. A changed switch goes out at once as a small `{t:'set'}` message. The newest change wins (stamps in `state.ts`), undoing included. 18+ isn't switched on from outside on a device with a PIN the sender doesn't know.
- **Background**: Android `SyncWorker.java` (WorkManager, 15 min, plus once on leaving the app) only carries sealed bytes. Desktop: `closeToTray`, and closing waits up to 10 s (window hidden) until a relay holds the last copy (`app:closing`).
- **Removals sync** (stamps in `state.ts`, `cloudSync.ts`): whatever is taken away (library, history, categories, repositories) must be stamped, or the other device brings it back.
- **The place** goes out as a small message of its own (`…/n/<device>`), not with the whole library. **Without linked devices, an invite or the pairing page there is no relay connection** (`needed`): code that wants one calls `begin` first, as `createInvite` does.
- **The pairing code never changes by itself** (updates, unlinking, being removed): only "New code" does it, after a question. Code, group and key also sit in the app's data file (`deviceLink`, `recoverDevices`) in case localStorage is lost. Never put that key in a backup file or in what syncs.
- **localStorage is written late** (Chromium, seconds to a minute): an app killed soon after linking comes back with the old state. `at` in the device store says when the link last changed, and `recoverDevices` takes the newer of localStorage and `deviceLink`.
- **Exact place** (`lib/spot.ts`): `WatchPos.t` and `ReadPos.page` + `y` (0 – 1 of the page, at the reading line a third of the way down). `noteSpot` writes it every second to a small file of its own (desktop `spot.json` through `store:spot`, Android the preference `spot`), `clearSpot` takes it away on a normal exit. One found by `takeSpot` at the start means an unexpected end: it's put in the store and `lib/lost.ts` offers to carry on. `carryOn(mediaId)` in `nav.ts` opens a title and starts it: `Units.tsx` picks it up with `takeCarry`.
- **Banners**: always `<Banner>` (`Cover.tsx`): blurred cover at once, banner over it, through the picture store (kept 1600 px wide). Home's is `Spotlight.tsx`; at most 600 px wide it shows the cover instead. A plain `<img src={bannerImage}>` leaves a hole when it fails.
- **Check Lumina** (`lib/checkup.ts`, Settings → Updates & help): add a step there for anything new that can break.
- **Incognito** (`lib/incognito.ts`) ends with the app (`initState`), is per device (`DEVICE_SETTINGS`) and never syncs. While it was a lasting, synced setting it silently stopped all saving and syncing for days. Don't make it last again. Meanwhile spots, history and finished episodes go to `lib/shelf.ts` (memory only: never write it to disk or sync it); turning it off asks (`components/Incognito.tsx`) and `keepIncognito` saves them, stamped now so other devices get them. New places that save progress must do the same.
- **Forgotten copies**: both `checkSnapshot` (`devices.ts`, every 30 min) and `SyncWorker.java` (every run) ask the relays for the last snapshot piece and leave it again when none has it. Until 1.0.8 only a 6-hour renewal did.
- **On without being opened**: Windows `startWithPc` (login item `Lumina`, started with `--hidden` into the tray; the uninstaller removes it), Android `syncPower` (battery saving exemption, only asked after a tap).
- **Own relay** (`relay-worker/`, not online yet): every group has its own hub (`roomOf`). The public relays are free test servers, and only HiveMQ's keeps messages; for many users put this one online and list it first in `relays.json`.
- **Relay list**: `relays.json` on GitHub `main` (raw.githubusercontent.com, jsDelivr as backup) lists the sync relays. Every copy re-reads it hourly, so a dead relay is replaced by editing that file, with no app release. `scripts/check-release.mjs --online` checks it.
- **AniList** (Settings → Log in with AniList): watch and read progress live on AniList. Offline changes queue and send when back online. Use the same Client ID on each device.

## Downloads
- **Engines**: `electron/main.ts` and `Downloader.java` (keep their rules the same) run two at a time; cancel and retry is pause and resume. The list lives in `src/lib/downloads.ts`.
- **Errors**: a request carries every server of the episode (`stream` + `others`, order in `downloadOrder`). 429/503 means fewer requests at once and a pause; a server that stays refused is left for the next. Links that run out halfway stop the download, and `heal` in `downloads.ts` retries with fresh links, then from another source (not for a hand-picked one). `resumeSig` decides whether saved pieces still fit. Some servers label video pieces `text/html`: look at the bytes, not the label.
- Android: one `Downloader` and `MediaServer` per process, not per screen (`LuminaNativePlugin.load`): the screen can be closed and opened again while downloads run. The list is written next to the old file and swapped in. `DownloadService` may only be stopped once its notification is up, and must stop in `onTimeout` (Android 15).
- **Sub and Dub** of an episode can have the same length, quality and server, so `resumeSig` can't tell them apart: both `start`s make it invalid when the audio changes. Up to 1.0.13 the two were joined into one file.
- **Whole series** (`src/lib/seriesDownload.ts`, dialog `SeriesDialog.tsx`, series listing `series.ts`): titles wait in `state.downloadQueue` (device only, not in backups). Video links expire, so an episode's links are only asked for when fewer than 4 downloads are active. Keeps 500 MB free.
- **Size prediction** (`sizeEstimate.ts`): measured from a few pieces of a real stream, else from your own downloads, else usual sizes. `bestVariant` (`hls.ts` and `Hls.java`, keep both the same) applies the quality cap.
- **Subtitles**: both downloaders convert every format with `subToVtt` (`electron/hls.ts`, `Hls.java`, keep both the same); ASS used to be saved broken. The ASS itself is packed into a `NOTE lumina-ass` at the end, so downloads keep their signs. Files you add to a download live in IndexedDB (`ownSubs.ts`), not in its folder. The subtitle delay is kept per show and source (`lumina.subDelay.v1`).
- **Deletion** (`downloadRules.ts`): planned dates, Keep, cleaning up finished ones, and scheduled clean-ups (`settings.dlSchedule`: all or watched, once/daily/weekly/monthly). Never deletes a title that is open or a download still running; overdue ones go at the next start.
- **Pause** is cancel (status `canceled`). Nothing started automatically (series queue, `downloadAhead`, back online, heal) may restart a paused one unless `dlAutoResume` is on: pass `{ auto: true }` from automatic paths.

## Network
- `src/lib/netFallback.ts`: GitHub raw files fall back to jsDelivr mirrors on DNS / connection errors (`getWithFallback`, `withMirrors`). Desktop also has DoH in `main.ts` and a public-DNS lookup in `updateDownload.ts`; Android OkHttp uses `FallbackDns.kt` (system DNS, then Cloudflare / Google DoH). Use these for anything new that fetches from GitHub. The next mirror is asked after 4 silent seconds; filter pages, 403 and certificate errors count as unreachable too. GitHub *release* files have no mirror.
- The Java bridge has its own `FallbackDns.kt` (same as Android's): Java doesn't use Chromium's DNS settings.

## Keeping extensions in
- Extensions are other people's code. `npm run check:sandbox` tries to break out of both places they run in on Windows; run it after touching `extHost.ts`, `Guard.kt`, their start flags in `main.ts`, or after an Electron or Java update.
- **JavaScript** (`extHost.ts`): a `vm` context alone is no wall, since every object handed in leads to the host's `Function`, and with it to `process` and the disk (possible up to 1.0.19). Closed by `--js-flags=--disallow-code-generation-from-strings` (the flag without `--js-flags`, and Node's `--permission`, do nothing in a utility process) and `lockDown()`. Never hand in the real `console` or anything that leads to a stream or `process`.
- **APKs** (`Guard.kt`): a Java security manager allows only the bridge's folder and the APK folder, and no programs, links or native code from an extension. It needs `-Djava.security.manager=allow` and Java 21 (24 removed it).
- **Android**: JavaScript extensions run in a sandboxed iframe; APKs run inside the app, as in Aniyomi, within the app's own Android sandbox.
- **Stuck**: a call that runs for 8 s has the host pinged; no answer in 10 s ends it. The call that waited longest is given up, the others are asked again on a new host (`restartIfStuck`).
- **Android's local server** (`MediaServer.java`) answers only the app's own page (Origin `https://localhost`) and players that send no Origin.
- **18+ off** goes by AniList's `isAdult`; its adult *tags* also sit weakly on One Piece and the like, so a tag only counts from 90% (`ADULT_RANK`).
- `components/Safe.tsx` catches a page, the player, the reader or a pop-up that throws. Put new top-level parts inside one: without it React empties the whole window.

## Extensions made for other apps (since 1.0.6)
- `src/lib/repoAny.ts` is the last resort for unknown repositories: loose JSON, other field names, lists of repositories, a look through a GitHub project. Known formats always go first.
- `src/lib/foreign.ts` recognises repositories, modules and lone scripts for Sora/Luna, Mangayomi/AnymeX (JavaScript only), Miru, Seanime and Stremio; `loadRepo` asks it first. Kinds that can never run here (CloudStream, Aidoku, Paperback, all-Dart Mangayomi) get a message that says so instead of "not a repository".
- `src/extRuntime/` makes them answer like Lumina extensions. It is bundled on its own into `bundle.txt` (`npm run build:runtime`, part of `build` and `dev`; git-ignored) and loaded as text inside the extension sandbox of each platform (`extHost.ts`, `RUNNER` in `android.ts`), never in the app itself.
- An installed one is its untouched script after a first line `/*lumina-format {…}*/` (`withMark` / `readMark`). `ExtMeta.format` and `info` must travel with it (repositories, sync in `cloudSync.ts`).

## Extension updates (`src/lib/repos.ts`)
- Checked at start, hourly, when back online or in front, and 10 minutes after a failure; "Check for updates" on the Extensions page does it by hand.
- **Extension API**: `Models.kt`, `Source.kt` and `HttpSource.kt` exist twice (`aniyomi-bridge`, `android/apkhost`); keep them the same. They match Mihon's extensions-lib 1.7. When Mihon adds to it, updated extensions fail with the missing class's name. `missingApi` (`ApiCheck.kt`) keeps the working version instead of installing such an update.
- `looksLikeRepoUrl` (`pbRepo.ts`) must not match files: Mihon's `index.pb` lists a `.jar` per extension, and taking those for repositories cost up to a minute per check.

## Progress offline and online
- Finishing an episode or chapter goes into `pendingSync` first (`auto`), then to AniList. `auto` items only move AniList forward, whatever changed there meanwhile; ones set by hand are sent as they are unless AniList is newer.
- `aniSeen` (`offlineProgress.ts`) is AniList's progress for downloaded titles, so Downloads knows it offline.
- Progress that arrives from a device without a login or connection is passed on to AniList (`queueFinishedElsewhere`).

## AniList login between devices (`devices.ts`)
- A linked device without a login asks (`ani?`); the one that has it needs your yes once per device, then answers (`ani!`) with the token sealed to a one-time ECDH key. Never put the token in a snapshot or any retained message. Logging out by hand sets `lumina.aniLoggedOut`, so it isn't fetched back.

## Start and saving
- **Never import `peerjs` at the top of a file**: loading it creates a WebRTC connection, and the first one blocks Windows for up to 4 s. Until 1.0.20 that was most of the start. `peerLib()` in `party.ts` loads it for a party. To find such things: CPU profile of the renderer from its first moment.
- **Desktop data** (`lumina.json`): `writeStoreSoon` for ordinary saves (off the main thread's hands, `.bak` at most once a minute), `writeStoreNow` only when closing.
- **Android data** (`StoreFiles.java`): one file per key in `files/store`, swapped in whole. Up to 1.0.20 it was Capacitor Preferences, one file rewritten for every change; `takeOver` moves that once and clears it after three days. Don't use `@capacitor/preferences` again.
- **The page's process can end** (Android frees memory): `MainActivity` recreates the screen. Every other WebView needs `onRenderProcessGone` returning true, or Android closes the app.
- **Pages of APK extensions** have addresses that stay the same (`ImageServer.register`, secret `img-salt`), only the port changes: both picture stores key them without it (`img <token>`).

## Watch parties (`src/lib/party.ts`)
- People keep a `seat` and the join `order`. The leader leaving hands over to the next in order; a leader silent for 20 s is replaced by the next one that is provably online (its own relay messages come back). Every change of leader raises `epoch`; the higher epoch wins, so an old leader coming back becomes a guest. Only "End party" ends it.
- Guests reconnect by themselves; their place is kept 3 minutes.
- **Only a person's actions are sent** (`attachPartyPlayer` in `Player.tsx`): the player also seeks by itself (after loading, over gaps). Sent on, those threw the whole party back to 0:00 and made everyone load again.
- **Catching up** (`partySync.ts`, pure and testable): jump only to what is already loaded, else play slightly faster; a jump that must load again is a last resort and waits longer each time. A guest that runs dry stays paused, only there, until a good stretch is loaded (`cushion` in `party.ts`).
- **Waiting for everyone** (`hostStall` in `party.ts`): anyone stalling pauses the whole party, every time (up to `HOLD_MAX_MS`, 60 s); only a connection failing `STALL_LIMIT` (12) times in 10 minutes is left to catch up alone. Since 1.0.4: it used to give up after 2 waits, and the party drifted apart.
- **Back into the screening**: the host only sends state on changes, so a guest who closed the player (Esc) is never reopened by itself. `backToScreening()` reopens it (notice after closing, button in `PartyPanel`); `attachPartyPlayer` counts the time since the last state.

## Series, covers and search
- **Seasons and watch order** (`story.ts`, loaded by `seasons.ts`): built from AniList's relations, never from "Season 2" in a name. Anything that shows a series uses `storyOf` / `nextInStory`.
- **AniList allows about 30 requests a minute**: lists use `CARD_FIELDS`, saved answers show first and are refreshed after.
- **Covers** go small to large (`images.ts`, `Cover.tsx`): only near the screen (`whenNear`), first the small one, sharper ones after every first one is there, and on a slow line (`slowLine`, measured) only up to medium. Always use `Cover` / `SourceImg` for pictures of titles, never a plain `<img>`. Everything else a page of covers loads (banners, MangaDex lookups) waits for `quiet()`: those lookups used to make manga covers slow.
- **Picture store** (`electron/pictures.ts`, `Pictures.java`): proxy addresses with `pic=cover` are kept on disk (shrunk to 480 px wide, up to `settings.coverSpace` MB), `pic=page` for a short while. One download per picture, shared by everyone who asks and shown while it arrives. On Android covers have a port of their own (`coverBase`), so they never wait behind pages.
- **Silent picture servers**: no answer after 2.5 s starts a second request beside the first (first to answer wins), and a body that stalls for 4 s is asked for again and carried on past the bytes already there (same length only). Same rules in both files.
- **Which title on a source is this one** (`titleMatch.ts`, pure): one place for all comparing. Words count in any order; season, part, film number and year must agree, however they are written; a title that fits another entry of the same series better (`rivals`) is refused. Measured on about 6,100 real site titles: up from 83 to 92 % found for anime and 92 to 96 % for manga, with fewer wrong picks. Measure again before changing a rule: most rules that find more also pick wrong seasons. `fitOf` and `knownAbout` remember their answers; comparing on the main thread once froze the app for seconds, so keep it cheap.
- **A special can be a season** (`carriesOn` in `story.ts`): "The Final Season Part 3" after "… Part 2" is the next part, whatever AniList calls its format. Its names must say so; other specials and OVAs stay in the watch order only.
- **Which episodes of an entry** (`episodeFit.ts`, pure): sites join parts, number on from season 1 (60 – 87) or list every season as one. `fitToPart` cuts the entry to the open title; `holds` refuses one of the wrong length (a live-action film) or with only later seasons. Everything that plays or links an entry must go through both. "The Final Chapters Special 2" and "Kanketsu-hen Kouhen" are a `half` of the ending, not a part of the season.
- **Saved links are checked too** (`savedLinks.ts`): at start, when a title opens, and before Auto, downloads and season cuts use them. One whose name is another entry's (`otherEntry`) or whose length is wrong (`rightEntry`) is dropped and looked up again: links from older versions put Season 2 under The Final Chapters. A link picked by hand has `by: 'you'` and is never changed; set it wherever the user picks.
- `findSeasonSlice` takes parts of the same season from the results of the title's own search first: asking for each earlier season by name took a slow source 50 s, and Auto gives a source 30.
- **Other names** (`otherNames.ts`): when AniList's names find nothing sure, MAL-Sync (the names sites themselves use) and MyAnimeList are asked by the title's public number, kept a month. Streaming services' names are left out: they list every season under the show's name.
- `searchFor` (`extensions.ts`) is the one way to look for a show on a source: its own names first, then other names and shorter pieces. It asks two names at a time (`gatherSearch`): sites that limit requests answer a burst with nothing.
- **Source search** tries the sources that worked before first (`lumina.sourceRecord.v1`) and stops when no other is known to do better. A source counts as down only after two failures in a row (`strike` in `extensions.ts`; searches that ran at the same time count as one), and empty answers are reused for 45 s only: one slow or empty answer used to make a source say "not there" for 10 minutes.

## Playback
- **Stream kinds**: `playableStreams` (`extensions.ts`) is the one place links pass through: torrents are left out (only torrents: `ONLY_TORRENTS` says so), unknown kinds are looked at, and DASH (`.mpd`) becomes `type: hls, dash: true`. `streamUrl` turns those into HLS playlists (`dash.ts`); use it, not `playableUrl`, for anything that opens a stream. DASH can be watched, not downloaded or cast.
- Both media proxies recognise a playlist by its first bytes when the server labels it plain text or a download. Request headers only a browser may set (`BROWSER_OWNED`) are dropped: Chromium refuses the whole request otherwise.
- A source also counts as failing when its lists work but its videos don't (`notePlayback`), except on a slow line. "It works" in `replaceSource.ts` means a hidden player showed a moving picture (`playCheck.ts`).
- **5-second rule** (watchdog in `Player.tsx`): other mirrors are measured as the buffer runs low; a dead server is left in about a second once another is known to be fast, and at 5 s at the latest. If all are equally slow it is the connection: quality goes down instead, and a stream that still sends pieces gets up to 45 s. A second source is looked for while playing when this one has no spare mirror.
- **Read-ahead**: desktop in `electron/main.ts`, Android in `SegAhead.java` (same rules in both). The piece being waited for has the line to itself, the next ones queue behind it. Until 1.0.6 three more were fetched beside the first one: a start that needs 3 s took 16 s. Several at once only for a server measured to be slower per connection than the line (`lanesFor`).
- **Never cancel or compete with a piece that is still coming in**: `pieceLoader.ts` reports progress (`followPieces`), and the watchdog only measures other servers or asks again when nothing arrives or it will take long. Extra downloads (skip targets, a second source) wait until plenty is buffered, `stopMeasuring` ends checks when an episode starts, `?stop=1` ends read-ahead when the player closes.
- A plain video file (mp4) counts its `progress` events as arriving pieces, and the watchdog counts silence from its own start, never from 0: archive.org answers after about 8 s, and its only stream was left as dead at once until 1.0.13.
- Resuming passes `startPosition` to hls.js, so the beginning isn't loaded first. A 401/403/404/410 on pieces is final: leave at once.
- **Error logs** (`logError`, `diagnostics.ts`): repeats are counted on one line; a lost connection, a check waiting for a tick, and optional features a source lacks are not errors. Several sources losing their site at once means this connection, not the sites.
- **Subtitle sync** (`subSync.ts`, sound from `subSound.ts`): finds the shift at which a subtitle file fits the speech in the sound already buffered, and applies it only when it stands out clearly (`SURE`); unsure means leaving the file alone. Tested on full episodes: no wrong shift, also not for subtitles of another episode. Don't lower `SURE` without testing that again. The shift is kept per episode, source and track (`savedShift`); Z/X come on top of it. `checkClock` corrects playlists with wrong piece lengths when resuming.
- **Separate sound** (`audioTracks`, `soundTracks.ts`, `withSoundTracks` in `Hls.java`): extensions may give picture and sound as two playlists. Both bridges pass the sound on and it is joined under a small main playlist; up to 1.0.7 it was dropped and such episodes were silent.
- **Reading subtitles** (`src/lib/subCues.ts`): every format becomes `SubCue`s with speech apart from signs (text in the picture). Never stack everything that is active: fansub files hold thousands of sign pieces, up to 92 rows at one moment. The player draws all subtitles itself, there are no `<track>`s for files. Signs are drawn in place by `Signs.tsx` (assjs, gets a stand-in for the video so it follows the crop and the delay), small at the top when their place isn't known, or not at all (`settings.signs`).
- **Spoken words** (`src/voice/`): a source's English subtitles are translated from the Japanese and differ from the Dub. On a Dub, a speech model (Parakeet CTC) writes down the English voices on the device; on by default since 1.0.19 (`dubSubs`). It ships in the app as `public/voice/model.bin` (69 MB, made from the 132 MB original by `scripts/pack-model.mjs`, not in git; `unpack.ts` undoes it). Its weights have 5 bits: word errors on ten minutes of film were 45.7 % against 45.4 % for the original, 48.7 % with 4 bits and 58 % for a 46 MB model of another make. `listen.ts` gets the sound from `subSound.ts` (ahead of playback), `worker.ts` runs the model, `ear.ts` makes words and lines. Real dub captions win: `saidShare` compares a file with what is heard. Until the sound at a moment is heard, the source's line shows. The engine (`public/voice/ort.wasm.bin`) is made by `scripts/voice-assets.mjs` during the build; licences are in `public/voice/README.md`.
- **Subtitle playlists** (`.m3u8` of WebVTT pieces) are put together by `subPlaylist.ts` (player, desktop downloads) and `joinVtt` in `Hls.java`: keep both the same.
- **Trailers** (`src/lib/trailers.ts`): AniList's if it's still up, else Kitsu by AniList id, else a YouTube search scored by name, season, length and channel (fan-made trailers are common, so only known publishers count). YouTube refuses quick repeated searches: keep them queued, only from a title's page, with the pause after a refusal.
- `src/lib/autoSource.ts` asks every installed source (the ones that usually have your titles first, the rest within a second or a few), checks that the video really plays and takes the best quality; Manual (`manualSource`) keeps the user's pick. On a thin line (`thinLine`, under 6 Mbit/s) `rankStreams` measures 2 mirrors at once, not 4: side by side they all look too slow and the lowest quality wins.
- **Mirrors** (`rankStreams` in `extensions.ts`): each one is measured by downloading part of a video piece; "it answers" isn't enough, a server can send first bytes and then crawl. Results are reused for 90 s (dead ones 45 s) via `measureOnce`; `markMirrorDead` on a playback failure, `forgetMeasured` when links are refreshed. The watchdog in `Player.tsx` leaves a mirror that doesn't start or keeps stopping. Nothing may load without a time limit.
- **One full list** (Auto only): `coverage.ts` compares AniList with what each source has (remembered per title in `whereis.ts`), fills gaps from other sources, then from repositories (by itself once a day per title, fewer tries on a slow line, at most 3 new extensions; it goes on until nothing is missing, and sources that gave no answer are asked again). What nobody has: `official.ts` offers the official pages AniList names, inside Lumina. `mix.ts` keeps who fills in what. A filled-in unit has `via` and an id `lmx|<ext>|<id>`; `callExt`, `sourceStreams` and `sourcePages` unwrap it. Use `ownEpisodes`/`ownChapters` for what one source has itself, `sourceEpisodes`/`sourceChapters` for the full list. In the player `srcId` is the source of this episode, `props.extId` that of the list.
- **Known addresses** (`directPages` in `otherNames.ts`): MAL-Sync knows a manga's page on Weeb Central, so its search (up to 8 s) isn't needed. In `findOnInstalled` a manga source with few chapters waits 2.5 s for a fuller one. Adult-only sources (`adultOnly`) are never used for an ordinary title, and `savedLinks.ts` drops old automatic links to them.
- **Ahead of the click**: `aboutToOpen` (mouse on a cover, finger down: chapters), `warmChapter` (the next chapter's first pages), `warmVideo` (an episode's playlists and first piece: `keep=1` keeps a playlist 3 minutes in the media server, `warm=1` a piece; both in `main.ts` and `MediaServer.java`/`SegAhead.java`). Only when `roomy()`.
- **Intros and outros always play**: the owner wants no automatic skipping. The Skip button stays.
- **Replacing a source**: `switchSource` (player), `chapterElsewhere` (reader, chapter downloads), `episodeElsewhere` (`downloads.ts`). Never in Manual. They use `savedMedia`, not `fetchMedia`: a busy AniList must not hold them up.
- **Language** (`lang.ts`, `settings.contentLang`): `fitsLang` orders sources for anime and manga; `mangaLang: 'english'` means "your language". Spoken words only run on English dubs (`inEnglish`).
- **Audio lock**: `src/lib/audio.ts` labels streams. When Dub is selected nothing may fall back to Sub on its own (or the other way round); the player says there is no Dub and offers the switch.
- Extensions marked 18+ by their repository can be ordinary sites (AnimeKai): don't treat `nsfw` as "adult only".
- Cloudflare checks happen only inside Lumina (hidden window, then a panel the user ticks). Never open another browser and never automate the tick. The panel only shows for a minute after Retry on that source (`allowChecks` in `extensions.ts`, `cfMayShow` in `main.ts`, `mayShow` in `CfSolver.kt`). Since 1.0.4 it never opens by itself while watching: leftover auto-search requests popped it over the episode and ticks rarely passed. Such a site is skipped and another source plays. Retry opens the panel only for the site named in the error. Some sites (measured on nhentai.com, with no click at all) give a pass and refuse it on the next page, for ever: after two refused passes the check closes and the site counts as blocking Lumina for 30 minutes (`cfRefusedAt`, `refusedAt`). Don't try to get round that by faking another browser. Keep Electron current: an outdated engine is the likely reason ticks were refused in 0.9.9 (Electron 33).

## Manga reader (`src/reader/Reader.tsx`)

- **Search speed**: `getStreams` runs with a second call next to it (`firstStreams`, third argument `first` in Bridge.kt and ApkHost.kt) that answers as soon as one server has full HD in the right audio; the player starts on that and adds the rest (`spares`). `tryOn` takes `wanted`: once a source has won, the others stop before their next step. `ahead.ts` gets Continue watching ready on Home. `healthOf` says "down" for 12 h after the last failure; `getFilters` doesn't count as a sign of life (it never asks the site). A check that runs out of time while a video plays doesn't mark that mirror dead.
- **Engine start (PC)**: 60 s after the first start a second, quiet Java run writes `userData/aniyomi/start-*.jsa` (what Java had loaded); later starts use it, about a third faster. Its name holds the jar's and java.exe's size and date, so an update makes a new one. An empty file means it can't be made there.
- After changing `electron/`, run `npm run build:main` before testing: the dev server only serves `src/`, and an old core silently keeps running.
- **Loading order** (`pageLoader.ts`): the page on screen has the line to itself, then the next ones (1–4 at a time by speed). Don't add other preloading that competes with it. A page that failed is asked for again by itself (after 0.8 s, then every 4 s, 5 times at most). With a fast line the rest of the chapter goes into the picture store, only while nothing nearer is waiting.
- **Back from the first page** opens the chapter before with `at: 'end'` (its last page, at the bottom); `settings.readerBackTo` changes that. Every way back goes through `step(-1)` / `pastStart`. The phone's or mouse's back button asks the reader first (`setReaderBack` in `nav.ts`).
- Webtoon pages keep their room (`aspect-ratio`, the series' usual shape) before they load. Auto-next only starts after you moved in this chapter yourself, or going back would bounce forward.

## Filters and lists
- What you filtered, sorted and how far you scrolled belongs to the visit (`useKept`, `keptOf` in `nav.ts`): Back restores it, a new visit starts clean.

## Settings page (`src/pages/Settings.tsx`)

- Seven categories (`TABS`); `navigate({ name: 'settings', tab })` opens one. Everyday settings are visible, the rest goes in `<More>`. Descriptions are one short line. Search renders every category with `More` open.

## Built-in sources (`sample-repo/`)
- Shipped inside the app (`builtin:sample-repo`), so a fix reaches people with the next app release, through the normal extension update. Raise the version and the `sha256` in `index.json` with every change.
- Internet Archive comics: one item can hold many books (one `_jp2.zip` of scans each); each is a chapter (`<item>::<book>`), pages at `/download/<item>/<book>/page/n<i>.jpg`, counted from `_page_numbers.json`, else `_scandata.xml`.

## Lumina's browser (since 1.0.4)
- Opens a source's site or any address inside the app: `openSourceSite` / `openBrowser` (`src/lib/siteBrowser.ts`, `nav.ts`), frame and start page in `SiteBrowser.tsx`. Desktop lays a `WebContentsView` over the frame (`electron/siteBrowser.ts`); Android opens a dialog with a WebView (`SiteBrowser.kt`). Keep the rules of both the same: web addresses only, no pop-ups, downloads, permissions or file access.
- It shares the extensions' cookies: desktop `persist:lumina-cf`, handed to the Java bridge on closing (op `cookies`, only the extension's own site); Android's one `CookieManager`. While a site is open there, no hidden check runs on it (`browsingHost`, `SiteBrowser.host`): it would throw away the pass being earned.
- The desktop page is drawn above all of Lumina's UI, so it hides while a dialog covers the frame. Messages about it go in the bar, not in a toast.

- **Hide spoilers** (`settings.hideSpoilers`, off by default) only changes what `EpisodeList` draws; the player gets the real episodes. **Continue row**: `settings.contHidden` keeps when a title was taken off, and anything watched later brings it back. **Hold for double speed** (`startHold` in `Player.tsx`) sets the video's rate, never the saved one, and is off in a watch party.
- **Sharper picture** (`player/sharp.ts`): Anime4K (anime4k-webgpu, MIT) on a canvas over the video, up to 800 lines, kept per device (`lumina.sharp`). It ends by itself when the graphics card falls behind. **Airing schedule** (`lib/schedule.ts`, `AiringWeek.tsx`): a tab on Updates, one day per question to AniList.
- **Home rows** (`lib/homeRows.ts`): order, on/off, folded and added genre rows are in `settings.homeRows`; what they pick changes with `homeTurn()` (every 6 hours) and your taste. "Trending now" stays AniList's own order. Banners are about 5:1: never put them in a high box with `cover`.
- **Title menu** (`components/TitleMenu.tsx`): one list of actions for title pages, right click and long press. Add new actions there.
- **Mihon / Aniyomi restore** (`lib/mihonBackup.ts`): only adds, never replaces; titles it can't match for certain are listed instead of guessed.
- **News** (`lib/news.ts`): two public feeds, asked for by name in the main process / Android bridge. **Characters and staff**: `lib/people.ts`, `pages/People.tsx`; the row on a title's page only asks AniList when it comes near.
- **Night sound** (`player/nightSound.ts`, in the moon menu): the effect is Koma's (MIT, `public/licenses/`). **Filler and recap** marks come from Jikan (`episodeMarks` in `episodeMeta.ts`). **Stats** on History: `lib/watchStats.ts`.
- **Free anime sites** (`lib/freeSites.ts`, `FreeAnime.tsx`, on the start page and on an anime's page): searches AniList's official streaming links (any site except `LOCKED` in `official.ts`, so new ones appear by themselves) and each site's own search. Only official or public-domain sites that play without copy protection.

## Replacing a source that doesn't work
- `replaceSource.ts` + `ReplaceSource.tsx` ("Find one that works" on a source's error, "Find a replacement" in the Extensions menu): similar sources (same kind, same 18+ mark, language), the same name on another site first, then yours, then the rest of the repositories. One only counts as working once a page loaded or a video played. Trial installs go through `addTrial` / `dropTrial` / `keepTrial`. This is the answer to a site that blocks Lumina, not getting round its check.
- The replaced source goes into `offHere`, not `disabledExts`: that one syncs, and a site that refuses the PC can work on the phone (nhentai.com does). Ask `isExtOff` whether a source is off.

## Phone layout
- Preview without a device: `npm run dev`, then `/?mock=android` at 360×780 and 780×360. Set `--safe-area-inset-top` / `-bottom` on `<html>` to imitate the system bars.
- Use `--sat`, `--sab`, `--sal`, `--sar`, never `env(safe-area-inset-…)` directly: Android reports its bars through Capacitor's variables, and sheets using `env()` lay under the navigation bar.

## Testing the desktop app
- Only an unpackaged run reads `LUMINA_USER_DATA`: a packaged build (`release/win-unpacked`) always opens the real profile. `LUMINA_USER_DATA=<folder>` with `npx electron . --remote-debugging-port=<port>` runs a separate copy with its own data next to an installed Lumina. Never test on the real profile: it is logged in to AniList.

## Conventions
- Pre-release checks: `npm run lint` and `npm run build` must pass (`tsc --noEmit`, `vite build`, bundle the main process).
- Keep the user's in-progress work out of commits unless asked. Commit only the files that belong to the change.
