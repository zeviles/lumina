## Lumina 0.9.6

**Faster starts, less buffering**
- Episodes you opened recently start faster: their stream links are kept for a few hours and checked before use, so Lumina doesn't wait on the source again. Links that expired are fetched fresh before any other source is tried.
- The next episode starts loading sooner.
- Skipping the intro or recap, the +85 s button, and clicking a spot you hovered on the seek bar now land on video that's already loaded (Windows).
- Seeking no longer counts as a "slow connection", so a skip doesn't drop the quality.

**Chapters, cleaner**
- A calmer chapter list: chapter number, "Up next", and only the details that matter. Range chips instead of the page picker, and one Download menu (unread, a whole volume, or everything).
- Sort by Newest, Oldest, Latest released or Unread first. Your choice is remembered.

**Volumes**
- Switch between Chapters and Volumes. Each volume shows its cover, its chapters and how far you've read, and opens on the volume you're reading.
- Covers follow the language switch: English covers for English, the original covers for Original (when only one kind exists, that one is shown). They load once and are kept on the device.
- Chapters with no known volume yet sit together under "No volume info".

**Cloudflare checks, quieter**
- Like Mihon, a site's Cloudflare check is first passed silently in the background. Most checks need nothing from you and show nothing.
- Only a check that wants a click ("Verify you are human") shows, and always inside Lumina: on Windows, in Lumina's check panel, attached to Lumina's window with no separate window or taskbar entry; on Android, over the app with a Cancel button. It closes by itself once passed.
- Android: Cloudflare checks now work for APK extensions (they waited, then failed) and for JS extensions (they weren't handled at all). Requests hitting the same check share one, and a site that blocks your connection says so instead of opening a check.

**Subtitles**
- Track names are clean and accurate: the language (with region, such as Brazil or Latin America) and the kind of track (Signs & Songs, SDH…), without site tags or "Subtitle 1". Each track's text is checked, so a track labelled English that is really Spanish is listed as Spanish.
- Fixed: picking a subtitle could show a different track's text when the video had its own subtitle tracks. Those built-in tracks are now listed too.
- Fixed: codes like &amp; or &#39; showing in lines, and lines of numbers (sign drawings) from ASS subtitles.
- Lumina remembers the exact track you picked (else its language), and prefers full English over Signs & Songs.
