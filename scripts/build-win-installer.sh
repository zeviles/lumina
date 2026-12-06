#!/usr/bin/env bash
# Builds release/Lumina-<version>-setup.exe and the portable .exe on Linux without Wine.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
npm run build
rm -rf release/win-unpacked
npx electron-builder --win dir --x64
# Windows can't write paths over 260 characters. The install folder
# (C:\Users\<name>\AppData\Local\Programs\Lumina\) uses ~60, so keep files under 160.
LONG=$(cd release/win-unpacked && find . -type f | awk 'length($0) > 160' | head -5)
if [ -n "$LONG" ]; then echo "File paths too long for Windows:"; echo "$LONG"; exit 1; fi
# Embed icon + version info (pure JS, no Wine)
npx resedit --in release/win-unpacked/Lumina.exe --out release/win-unpacked/Lumina.exe \
  --icon IDR_MAINFRAME,build/icon.ico --product-name Lumina --file-description Lumina \
  --product-version "$VERSION.0" --file-version "$VERSION.0" --company-name Lumina --original-filename Lumina.exe
NSIS=$(ls -d ~/.cache/electron-builder/nsis-3*/nsis-3* | grep -v 7z | head -1)
chmod +x "$NSIS/linux/makensis"
NSISDIR="$NSIS" "$NSIS/linux/makensis" -V2 -DVERSION="$VERSION" installer.nsi
npx electron-builder --win portable --x64 --prepackaged release/win-unpacked
ls -la release/*.exe
