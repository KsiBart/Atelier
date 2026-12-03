#!/bin/zsh
# Build dist/Atelier.app: a thin launcher that runs this checkout's .venv, so `git pull` updates the app.
# Usage: scripts/build_app.sh [--install]   (--install copies it to /Applications)
set -e
cd "$(dirname "$0")/.."
REPO=$PWD
[[ -x .venv/bin/python ]] || uv sync
[[ -f build/Atelier.icns ]] || scripts/build_icons.sh --from-png
APP=dist/Atelier.app
rm -rf $APP && mkdir -p $APP/Contents/{MacOS,Resources}
cp build/Atelier.icns $APP/Contents/Resources/Atelier.icns
VERSION=$(grep -m1 '^version' pyproject.toml | cut -d'"' -f2)
cat > $APP/Contents/Info.plist <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Atelier</string>
  <key>CFBundleDisplayName</key><string>Atelier</string>
  <key>CFBundleIdentifier</key><string>io.github.ksibart.atelier</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>Atelier</string>
  <key>CFBundleIconFile</key><string>Atelier</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
cat > $APP/Contents/MacOS/Atelier <<LAUNCH
#!/bin/zsh
# Log next to the data, so a failed start can be diagnosed.
cd "$REPO" && exec "$REPO/.venv/bin/python" -m atelier.app >> "\${ATELIER_HOME:-\$HOME/Library/Logs}/atelier-launch.log" 2>&1
LAUNCH
chmod +x $APP/Contents/MacOS/Atelier
if [[ "$1" == "--install" ]]; then rm -rf /Applications/Atelier.app && cp -R $APP /Applications/ && echo "installed /Applications/Atelier.app"; fi
echo "built $APP"
