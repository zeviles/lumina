# Lumina — notes for Claude

Lumina is an anime player and manga reader for Windows (Electron) and Android (Capacitor). Current version is in `package.json` (0.9.8 at the time of writing). These notes travel with the repo so any Claude session on any machine starts with the same context.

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
- The Android keystore (`android/lumina-release.jks`) and `android/keystore.properties` are git-ignored. Back them up. Android only updates an app signed with the same key.

## Sync
- **Device sync** (Settings → Your devices, `src/lib/devices.ts` + `relay.ts`): a pairing code (both devices open) or a one-day invite (the other may be off) links devices. Messages go through public MQTT relays, sealed with the group key.
- **Store and forward**: each device leaves its latest sealed snapshot (`…/s/<device>/<piece>`) and the member list (`…/r`) as retained MQTT messages. Not every public broker keeps them, so they go to all; `Relay.kept` re-sends them to brokers that connect late. Removed device ids stay in `gone`; never reuse one.
- **Background**: Android `SyncWorker.java` (WorkManager, 15 min, plus once on leaving the app) only carries sealed bytes. Desktop: `closeToTray`, and closing waits up to 4 s for the last send (`app:closing`).
- **Relay list**: `relays.json` on GitHub `main` (raw.githubusercontent.com, jsDelivr as backup) lists the sync relays. Every copy re-reads it hourly, so a dead relay is replaced by editing that file, with no app release. `scripts/check-release.mjs --online` checks it.
- **AniList** (Settings → Log in with AniList): watch and read progress live on AniList. Offline changes queue and send when back online. Use the same Client ID on each device.

## Playback
- `src/lib/autoSource.ts` asks every installed source at once, checks that the video really plays and takes the best quality; Manual (`manualSource`) keeps the user's pick.
- **Mirrors** (`rankStreams` in `extensions.ts`): each one is measured by downloading part of a video piece; "it answers" isn't enough, a server can send first bytes and then crawl. The watchdog in `Player.tsx` leaves a mirror that doesn't start or keeps stopping. Nothing may load without a time limit.
- **Audio lock**: `src/lib/audio.ts` labels streams. When Dub is selected nothing may fall back to Sub on its own (or the other way round); the player says there is no Dub and offers the switch.
- Extensions marked 18+ by their repository can be ordinary sites (AnimeKai): don't treat `nsfw` as "adult only".
- Cloudflare checks happen only inside Lumina (hidden window, then a panel the user ticks). Never open another browser and never automate the tick.

## Testing the desktop app
- `LUMINA_USER_DATA=<folder>` with `npx electron . --remote-debugging-port=<port>` runs a separate copy with its own data next to an installed Lumina. Never test on the real profile: it is logged in to AniList.

## Conventions
- Pre-release checks: `npm run lint` and `npm run build` must pass (`tsc --noEmit`, `vite build`, bundle the main process).
- Keep the user's in-progress work out of commits unless asked. Commit only the files that belong to the change.
