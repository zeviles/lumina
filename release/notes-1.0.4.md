## Lumina 1.0.4

For **Windows and Android**.

**No more Cloudflare pop-ups when you press play**
- The "verify you are human" panel no longer opens over your episode. A site that wants a check is skipped and another source plays.
- It only opens when you press Retry on that source yourself, and only for that site.
- Some sites accept the check and then turn Lumina away anyway, over and over. Lumina now notices, closes the check and tells you to pick another source.
- Checks that pass by themselves get more time to do so, without showing you anything.

**Browser inside Lumina (Windows and Android)**
- Open a source's site without leaving Lumina: "Open site" on a source, in the Extensions menu and on errors, or "Browser" on the Sources page.
- Log in or do a site's check there, and the source uses it when you come back.
- Pop-ups, downloads, and requests for your location or notifications are stopped.

**A source that doesn't work? Lumina finds one that does**
- "Find one that works" on a source's error (or "Find a replacement" in the Extensions menu) tries similar sources from your repositories until one really plays a video or loads a page.
- You decide whether to install it. Everything else it tried is removed again.

**Extension updates**
- Update checks take seconds instead of up to a minute or more: Lumina was downloading dozens of files it didn't need each time.
- New "Check for updates" button on the Extensions page that tells you the result.
- Works with the newest Mihon extensions. Without this, manga sources would stop working once they updated.
- An update that needs a newer Lumina is no longer installed over a version that works.
- A failed check is tried again after 10 minutes, and when you're back online.

**Works on more networks**
- When a network blocks GitHub or never answers, repositories load from a mirror after a few seconds.
- Windows: sources still work when your provider's DNS can't find their site, like on Android.

**Watch parties stay together**
- When anyone's video is loading, everyone waits, every time. Before, after two waits the party stopped waiting and played on without them.
- A wait lasts up to a minute instead of 20 seconds. Someone whose video keeps stopping gets a lower quality.
- Pressing Esc (or Back) no longer locks you out. "Back to it" in the notice, or "Back to the screening" in the party panel, takes you straight back in at the spot everyone else is at.
- Esc closes the party panel first, before the player.

**Sources that said a title wasn't there**
- One slow answer no longer hides a source from every search for 10 minutes.
- "Nothing found" is checked again after a moment instead of being repeated for 10 minutes.
- More of the title's names are searched, and curly quotes and × are written the way sites expect.
- Searches get a little more time, for extensions that are starting up on Android.

**Subtitles**
- Downloads keep their subtitles when the source gives them as ASS files (very common for anime). Before, those downloads had none.
- Subtitle hosts that refuse the video server's details are asked again without them.
- Subtitles whose times are written slightly differently (0:01:02,5) no longer drop lines or show them at the wrong moment.
- The subtitle delay you set (Z / X) is kept for that show and source, so you only fix it once.
- New: add your own subtitle file to a downloaded episode. It stays with the download, and × in the subtitle menu removes it.
