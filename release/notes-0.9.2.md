## Lumina 0.9.2

**Updates that install every time**
- Fixed the bug behind most failed updates on Windows since 0.8.2: while closing Lumina, the installer also closed itself, so the update stopped halfway and you stayed on the old version.
- Lumina now starts the installer as a separate program, and the installer waits for Lumina to close by itself before forcing it.
- A download that comes out wrong is thrown away and fetched again by itself, the last time over a second kind of connection, instead of ending with a "checksum mismatch" error.

**Clearer update window**
- What's new shows as headings and lists instead of raw text.
- Buttons fit and no longer run off the edge.
- If an update still can't finish, "Download from GitHub" gets the installer in your browser.
