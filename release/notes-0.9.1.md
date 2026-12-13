## Lumina 0.9.1

**Sync relays that keep themselves up to date**
- Lumina now reads its list of sync relays from GitHub (at start, every hour, and when you come back to the app). If a relay shuts down, it's replaced for everyone without an app update.
- When a relay dies, nothing stops: every device uses all the relays at once, so the others are already carrying your sync. Dead relays are spotted faster (within about 25 seconds instead of a minute), and one that quietly stops passing messages on is caught and reconnected.
- No progress is lost: it's saved on your device first, and anything the other device hasn't confirmed is sent again once a relay is back.

**Faster sync**
- Changes go out within 2 seconds (it was up to 5).
- Devices show as online sooner.

**Faster linking**
- Linking a device reuses the connections that are already open and asks more often at first, so it usually connects in a second or two.
- The first sync starts right after linking, without reconnecting.
