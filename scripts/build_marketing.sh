#!/bin/zsh
# Re-shoot app screenshots from a running dev server (uv run python -m atelier.app --server) and render the banners.
set -e
cd "$(dirname "$0")/.."
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
for v in image video faceswap gallery models monitor settings; do
  "$CHROME" --headless=new --hide-scrollbars --force-device-scale-factor=2 --window-size=1440,900 \
    --virtual-time-budget=4000 --screenshot=marketing/screen-$v.png "http://127.0.0.1:7860/#$v" >/dev/null 2>&1
done
scripts/render.sh marketing/banner.html marketing/banner.png 1600 900
scripts/render.sh marketing/banner.html marketing/social.png 1280 640
echo "marketing/ updated"
