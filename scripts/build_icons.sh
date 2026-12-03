#!/bin/zsh
# The brand logo (atelier/ui/brand/logo.svg) -> marketing/icon-1024.png, atelier/ui/brand/logo.png (Dock) and
# build/AppIcon.icns (app bundles). Run by scripts/apply_brand.sh after a logo change.
# --from-png: skip the render (needs Chrome) and use the committed marketing/icon-1024.png
set -e
cd "$(dirname "$0")/.."
mkdir -p build/AppIcon.iconset marketing
TMP=$(mktemp -d)
printf '<html><body style="margin:0;background:transparent"><img src="%s" width="1024" height="1024"></body></html>' "$PWD/atelier/ui/brand/logo.svg" > "$TMP/icon.html"
if [[ "$1" != "--from-png" ]]; then
  scripts/render.sh "$TMP/icon.html" marketing/icon-1024.png 1024 1024
  sips -z 512 512 marketing/icon-1024.png --out atelier/ui/brand/logo.png >/dev/null
fi
for s in 16 32 128 256 512; do
  sips -z $s $s marketing/icon-1024.png --out build/AppIcon.iconset/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) marketing/icon-1024.png --out build/AppIcon.iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns build/AppIcon.iconset -o build/AppIcon.icns
echo "built build/AppIcon.icns"
