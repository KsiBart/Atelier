#!/bin/zsh
# Build dist/<Name>.app: a thin launcher that runs this checkout's .venv, so `git pull` updates the app.
# <Name>, the executable and the bundle id come from the brand (atelier/ui/brand/brand.json).
# Usage: scripts/build_app.sh [--install]   (--install copies it to /Applications and removes an older launcher of
# this checkout that had another name)
set -e
cd "$(dirname "$0")/.."
REPO=$PWD
[[ -x .venv/bin/python ]] || uv sync
[[ -f build/AppIcon.icns ]] || scripts/build_icons.sh --from-png
NAME=$(.venv/bin/python -c "from atelier import config; print(config.DISPLAY_NAME)")
BUNDLE_ID=$(.venv/bin/python -c "from atelier import config; print(config.BRAND['bundle_id'])")
APP="dist/$NAME.app"
rm -rf dist/*.app && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
VERSION=$(grep -m1 '^version' pyproject.toml | cut -d'"' -f2)
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>$NAME</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
cat > "$APP/Contents/MacOS/$NAME" <<LAUNCH
#!/bin/zsh
# Log next to the data, so a failed start can be diagnosed.
cd "$REPO" && exec "$REPO/.venv/bin/python" -m atelier.app >> "\${ATELIER_HOME:-\$HOME/Library/Logs}/$NAME launch.log" 2>&1
LAUNCH
chmod +x "$APP/Contents/MacOS/$NAME"
if [[ "$1" == "--install" ]]; then
  # an older launcher of this checkout under another name (found by content, like updates._installed_launcher)
  for exe in /Applications/*.app/Contents/MacOS/*(N); do
    old=${exe%/Contents/MacOS/*}
    [[ $old != "/Applications/$NAME.app" && $(wc -c < "$exe") -lt 4096 ]] && grep -q "cd \"$REPO\"" "$exe" 2>/dev/null && rm -rf "$old"
  done
  rm -rf "/Applications/$NAME.app" && cp -R "$APP" /Applications/ && echo "installed /Applications/$NAME.app"
fi
echo "built $APP"
