## Lumina 1.0.3

For **Windows and Android**.

> **Android: uninstall Lumina 1.0.2 first.** This version is signed with a new key, so it can't install over the old one ("App not installed"). Before uninstalling, make sure your devices are linked or you're logged in to AniList so your progress comes back. Downloads on the phone are removed with the app. Later updates install normally again.

**"No address associated with hostname"**
- When your network can't reach GitHub (raw.githubusercontent.com), repositories, extensions, icons and updates now load from backup copies instead of failing.
- Lumina asks a public name service (Cloudflare, Google) when your network's own one doesn't answer, on Windows and on Android.
- Updates wait until you're really online, and retry by themselves.
- Clearer messages when a site can't be reached, with what you can try.

**Downloads**
- Pause now means pause: a paused download waits until you tap Continue. It doesn't start again by itself, also not when the connection comes back or the next episodes download.
- New: "Continue paused downloads by themselves" in Download options, if you'd rather they did.
- New: scheduled clean-ups. Delete every download, or only the ones you watched and read, at a time you choose: once, or every day, week or month. Downloads marked Keep can stay.
- Fixed: pausing a download that was still waiting let it start anyway.

**Player on Android**
- The brightness swipe now changes the real screen brightness, also for downloaded episodes, and goes back when you leave the player.
- Fixed: the brightness bubble stayed on screen.

**Faster playback**
- Video servers that were just checked aren't checked again, so switching servers, switching sources and starting the next episode is quicker.
- A server that just failed isn't picked again a moment later.
- Episodes start sooner when the first servers are slow.

**Icons**
- Repository and extension icons load on Android again, with backup copies and more time on slow connections.

**Fewer false alarms in Report a problem**
- No more lists of "relay unreachable" or "update check failed" after the computer wakes up or the connection drops for a moment.
