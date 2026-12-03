#!/bin/zsh
# atelier/ui/assets/icon.svg -> marketing/icon-1024.png and build/Atelier.icns
# --from-png: skip the render (needs Chrome) and use the committed marketing/icon-1024.png
set -e
cd "$(dirname "$0")/.."
mkdir -p build/Atelier.iconset marketing
TMP=$(mktemp -d)
printf '<html><body style="margin:0;background:transparent"><img src="%s" width="1024" height="1024"></body></html>' "$PWD/atelier/ui/assets/icon.svg" > "$TMP/icon.html"
[[ "$1" == "--from-png" ]] || scripts/render.sh "$TMP/icon.html" marketing/icon-1024.png 1024 1024
for s in 16 32 128 256 512; do
  sips -z $s $s marketing/icon-1024.png --out build/Atelier.iconset/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) marketing/icon-1024.png --out build/Atelier.iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns build/Atelier.iconset -o build/Atelier.icns
echo "built build/Atelier.icns"
