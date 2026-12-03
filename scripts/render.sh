#!/bin/zsh
# Render an HTML or SVG file to PNG with headless Chrome.  usage: render.sh <in.html|svg> <out.png> <width> <height> [scale]
set -e
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=${5:-1} \
  --default-background-color=00000000 --window-size="$3,$4" --screenshot="$2" "file://$(cd "$(dirname "$1")" && pwd)/$(basename "$1")" >/dev/null 2>&1
