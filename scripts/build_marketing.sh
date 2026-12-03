#!/bin/zsh
# Re-shoot app screenshots from a running dev server (uv run python -m atelier.app --server) and render the banners.
set -e
cd "$(dirname "$0")/.."
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
API=http://127.0.0.1:7860
shoot() {  # shoot <view> <out name>
  "$CHROME" --headless=new --hide-scrollbars --force-device-scale-factor=2 --window-size=1440,900 \
    --virtual-time-budget=4000 --screenshot=marketing/screen-$2.png "$API/#$1" >/dev/null 2>&1
}
for v in image video faceswap gallery models settings; do shoot $v $v; done
# Monitor in both layouts; afterwards the layout goes back to what it was.
before=$(curl -s $API/api/settings | python3 -c "import sys,json;print(json.load(sys.stdin)['values']['monitor_layout'])")
for layout in graphs dashboard; do
  curl -s -X PUT $API/api/settings -H 'Content-Type: application/json' -d "{\"monitor_layout\":\"$layout\"}" >/dev/null
  shoot monitor monitor-$layout
done
curl -s -X PUT $API/api/settings -H 'Content-Type: application/json' -d "{\"monitor_layout\":\"$before\"}" >/dev/null
scripts/render.sh marketing/banner.html marketing/banner.png 1600 900
scripts/render.sh marketing/banner.html marketing/social.png 1280 640
echo "marketing/ updated"
