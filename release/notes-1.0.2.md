## Lumina 1.0.2

For **Windows and Android**.

**Downloads that failed with HTTP errors**
- When a video server refuses or is too busy ("HTTP 429"), Lumina now tries the episode's other servers instead of giving up.
- Busy servers are asked more slowly, and a server that stops sending no longer holds up the download forever.
- When links run out halfway, Lumina gets new ones and carries on where it stopped.
- Failed downloads try again by themselves: first with new links, then from another source. Anime where you picked the source yourself stays on that source.
- Episodes whose sound comes separately are saved with their sound.
- If a download still can't finish, it says why and what you can do.

**Progress offline and online**
- What you watch or read offline is saved right away, and goes to AniList and your other devices when you're back online.
- Downloads shows what you already finished elsewhere, also while offline, and Continue picks the right episode or chapter.
- If one device finishes something offline or without an AniList login, your other linked device passes it on.
- Opening a downloaded chapter from its title page reads the saved copy.
- Fixed: reading an old chapter again offline could move your AniList progress back.
- Fixed: offline progress could get lost when AniList was busy or had changed in the meantime.
