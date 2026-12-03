# dmgbuild settings for Atelier.dmg. Used by scripts/build_dmg.sh:
#   uvx dmgbuild -s scripts/dmg/settings.py -D app=build/dmg-app/Atelier.app -D bg=scripts/dmg/background.tiff "Atelier" dist/Atelier.dmg
# dmgbuild writes the Finder layout (.DS_Store) itself, so no Finder scripting or automation permission is needed.
import os.path

app = defines["app"]  # noqa: F821 (dmgbuild provides `defines`)
format = "ULFO"  # LZFSE: small and fast to open on macOS 10.11+
files = [app]
symlinks = {"Applications": "/Applications"}
badge_icon = None
icon_locations = {os.path.basename(app): (170, 200), "Applications": (490, 200)}
background = defines["bg"]  # noqa: F821
window_rect = ((200, 160), (660, 448))  # 420 of background + the title bar
show_status_bar = show_tab_view = show_toolbar = show_pathbar = show_sidebar = False
default_view = "icon-view"
show_icon_preview = False
icon_size = 128
text_size = 13
