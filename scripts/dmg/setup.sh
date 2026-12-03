#!/bin/zsh
# First-launch setup, run by the DMG app's Setup.swift: setup.sh <Resources> <Application Support folder> <version> <name>
# Prints "STEP <n> <of> <text>" lines for the window; everything else is shown as detail and logged.
set -e
RES=$1 SUPPORT=$2 VERSION=$3 NAME=${4:-the app}
APP=$SUPPORT/app
mkdir -p "$APP"

echo "STEP 1 3 Unpacking $NAME $VERSION"
# keep .venv: a reinstall or a newer DMG then only downloads what changed
find "$APP" -mindepth 1 -maxdepth 1 ! -name .venv -exec rm -rf {} +
tar -xzf "$RES/payload.tar.gz" -C "$APP"
cp "$RES/repo" "$APP/.repo"
install -m 755 "$RES/uv" "$SUPPORT/uv"  # replaces a read-only older copy; updates and FaceFusion use it

echo "STEP 2 3 Downloading Python and the engines. A few GB, once."
cd "$APP"
"$SUPPORT/uv" sync --frozen --no-progress 2>&1

echo "STEP 3 3 Finishing"
echo "$VERSION" > "$APP/.installed-version"
echo "DONE"
