## Lumina 1.0.14

For **Windows and Android**.

**Backups**
- Backups with a password failed with "Maximum call stack size exceeded" once your library and history had grown (from about 120 KB). They now work at any size.

**Downloads**
- Pausing a Sub download and starting it again as Dub (or the other way round) could join the two into one file that changed language partway. It now starts clean. An episode that already has this: delete it and download it again.
- Dub downloads from some sources could not be retried ("This source doesn't say whether episode … is dubbed"). They can now.

**Subtitles**
- Ukrainian and Bulgarian were shown as Russian, Persian and Urdu as Arabic, and Malay as Indonesian. They keep their own language now.
- Hindi subtitles are no longer marked SDH.
- Text after an empty line inside one subtitle went missing in ASS subtitles. It is shown now. For episodes already downloaded, download them again.

**Android, coming from 1.0.5 or older:** this installs as a new app next to the old one. Open it and follow its steps: back up in the old app, restore in the new one, then uninstall the old one. From 1.0.6 it updates normally.
