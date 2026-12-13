# Lumina — notes for Claude

Lumina is an anime player and manga reader for Windows (Electron) and Android (Capacitor). Current version is in `package.json` (0.8.7 at the time of writing). These notes travel with the repo so any Claude session on any machine starts with the same context.

## Repo
- `origin` is `https://github.com/zeviles/lumina` (public, default branch `main`).
- Main code: `src/` (React UI, `src/lib/` for logic), `electron/` (desktop main process, preload, extension host), `android/` (Capacitor project), `aniyomi-bridge/` (Java bridge for Aniyomi extensions), `scripts/` (build helpers), `sample-repo/` (sample extension repo).
- The working tree may have uncommitted changes. Check `git status` before assuming what is in `main`.

## Build and run
```bash
npm install
npm start              # build and run the desktop app
npm run dist:win       # Windows installer and portable exe
npm run dist:android   # Android APK (needs Node 24+, JDK 21, Android SDK)
```
- Installer output goes to `release/`. Folders named `Lumina-<version>-windows` and `lumina-rust` sit outside the repo and are not part of the source.
- The Android keystore (`android/lumina-release.jks`) and `android/keystore.properties` are git-ignored. Back them up. Android only updates an app signed with the same key.

## Sync
- **Device sync** (Settings → Sync with another device): a one-time pairing code links two devices. Messages go through public MQTT relays, end-to-end encrypted. Nothing is stored on the relays.
- **Relay list**: `relays.json` on GitHub `main` (raw.githubusercontent.com, jsDelivr as backup) lists the sync relays. Every copy re-reads it hourly, so a dead relay is replaced by editing that file, with no app release. `scripts/check-release.mjs --online` checks it.
- **AniList** (Settings → Log in with AniList): watch and read progress live on AniList. Offline changes queue and send when back online. Use the same Client ID on each device.

## Conventions
- Pre-release checks: `npm run build` must pass (`tsc --noEmit`, `vite build`, bundle the main process).
- Keep the user's in-progress work out of commits unless asked. Commit only the files that belong to the change.
