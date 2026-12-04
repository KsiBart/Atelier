#!/bin/zsh
# Build dist/<Name>.dmg (brand name, spaces as dashes): a drag-to-Applications DMG for people who don't use git.
# Inside is a small setup app (scripts/dmg/Setup.swift) with uv and the source of <ref> (default HEAD). On first
# launch it installs into ~/Library/Application Support/<Name>/app and downloads Python and the engines; after that
# it opens the app straight away, and updates arrive in Settings → Updates (atelier/updates.py, tarball mode).
# Signed with Developer ID and notarized when the certificate and the denoir-notary profile exist; otherwise ad-hoc,
# and the first open needs System Settings → Privacy & Security → Open Anyway.
#
#   scripts/build_dmg.sh [ref]        e.g. scripts/build_dmg.sh v0.5.0 (release.sh does this)
set -e
cd "$(dirname "$0")/.."
REF=${1:-HEAD}
NAME=$(.venv/bin/python -c "from atelier import config; print(config.DISPLAY_NAME)")  # shown name (brand.json)
BUNDLE_ID=$(.venv/bin/python -c "from atelier import config; print(config.BRAND['bundle_id'])")
PREVIOUS=$(.venv/bin/python -c "from atelier import config; print(':'.join(config.BRAND.get('previous_names', [])))")
DMG="dist/${NAME// /-}.dmg"
VERSION=$(git show "$REF:pyproject.toml" | sed -n 's/^version = "\(.*\)"/\1/p')
REPO=$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##')
UV=$(command -v uv) || { echo "build_dmg: uv not found" >&2; exit 1; }
[[ -f build/AppIcon.icns ]] || scripts/build_icons.sh --from-png

APP="build/dmg-app/$NAME.app"
rm -rf build/dmg-app && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O scripts/dmg/Setup.swift -o "$APP/Contents/MacOS/$NAME"
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
cp scripts/dmg/setup.sh "$APP/Contents/Resources/"
cp -L "$UV" "$APP/Contents/Resources/uv"
echo "$REPO" > "$APP/Contents/Resources/repo"
git archive --format=tar.gz -o "$APP/Contents/Resources/payload.tar.gz" "$REF"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>PreviousNames</key><string>$PREVIOUS</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>$NAME</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSArchitecturePriority</key><array><string>arm64</string></array>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
# Developer ID (hardened runtime, timestamp) when its certificate is in the keychain, else ad-hoc (Apple Silicon only runs signed code)
SIGN=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | head -1)
if [[ -n $SIGN ]]; then
  codesign --force --options runtime --timestamp -s "$SIGN" "$APP/Contents/Resources/uv"
  codesign --force --options runtime --timestamp -s "$SIGN" "$APP"
else
  codesign --force --deep -s - "$APP"
fi

mkdir -p dist && rm -f "$DMG"
uvx dmgbuild -s scripts/dmg/settings.py -D app="$APP" -D bg=scripts/dmg/background.tiff "$NAME" "$DMG" > /dev/null
if [[ -n $SIGN ]]; then
  codesign --force --timestamp -s "$SIGN" "$DMG"
  # Notarize when the keychain profile exists (one-time: xcrun notarytool store-credentials denoir-notary ...)
  if xcrun notarytool history --keychain-profile denoir-notary >/dev/null 2>&1; then
    xcrun notarytool submit "$DMG" --keychain-profile denoir-notary --wait
    xcrun stapler staple "$DMG"
  else
    echo "build_dmg: signed but not notarized (no 'denoir-notary' keychain profile)" >&2
  fi
fi
echo "built $DMG ($NAME $VERSION, $(du -h "$DMG" | cut -f1))"
