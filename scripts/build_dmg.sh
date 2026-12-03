#!/bin/zsh
# Build dist/<Name>.dmg: a drag-to-Applications DMG for people who don't use git.
# Inside is a small setup app (scripts/dmg/Setup.swift) with uv and the source of <ref> (default HEAD). On first
# launch it installs into ~/Library/Application Support/<Name>/app and downloads Python and the engines; after that
# it opens the app straight away, and updates arrive in Settings → Updates (atelier/updates.py, tarball mode).
# Not notarized: the first open needs System Settings → Privacy & Security → Open Anyway.
#
#   scripts/build_dmg.sh [ref]        e.g. scripts/build_dmg.sh v0.5.0 (release.sh does this)
set -e
cd "$(dirname "$0")/.."
REF=${1:-HEAD}
NAME=$(.venv/bin/python -c "from atelier import config; print(config.APP_NAME)")
VERSION=$(git show "$REF:pyproject.toml" | sed -n 's/^version = "\(.*\)"/\1/p')
REPO=$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##')
UV=$(command -v uv) || { echo "build_dmg: uv not found" >&2; exit 1; }
[[ -f build/Atelier.icns ]] || scripts/build_icons.sh --from-png

APP=build/dmg-app/$NAME.app
rm -rf build/dmg-app && mkdir -p $APP/Contents/{MacOS,Resources}
swiftc -O scripts/dmg/Setup.swift -o "$APP/Contents/MacOS/$NAME"
cp build/Atelier.icns "$APP/Contents/Resources/$NAME.icns"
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
  <key>CFBundleIdentifier</key><string>io.github.ksibart.${NAME:l}</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>$NAME</string>
  <key>CFBundleIconFile</key><string>$NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSArchitecturePriority</key><array><string>arm64</string></array>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --deep -s - "$APP"  # ad-hoc: Apple Silicon only runs signed code; this is not notarization

mkdir -p dist && rm -f "dist/$NAME.dmg"
uvx dmgbuild -s scripts/dmg/settings.py -D app="$APP" -D bg=scripts/dmg/background.tiff "$NAME" "dist/$NAME.dmg" > /dev/null
echo "built dist/$NAME.dmg ($NAME $VERSION, $(du -h "dist/$NAME.dmg" | cut -f1))"
