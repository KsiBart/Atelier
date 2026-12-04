#!/bin/zsh
# Double-click in Finder to install (or repair) DeNoir Studio: sets up Python, puts the app in Applications and opens it.
# Later updates install from inside the app: Settings → Updates.
cd "$(dirname "$0")" || exit 1

finish() { echo; read -k1 "?$1 Press any key to close."; exit ${2:-0}; }

UV=$(command -v uv || ls /opt/homebrew/bin/uv ~/.local/bin/uv /usr/local/bin/uv 2>/dev/null | head -1)
[[ -n $UV ]] || finish "DeNoir Studio needs uv, a small Python installer. Get it from https://docs.astral.sh/uv/ and double-click this file again." 1
export PATH="${UV:h}:$PATH"

echo "Setting up Python and the engines. The first time takes a few minutes…"
uv sync || finish "Setup failed (see the messages above)." 1

echo "Building the app…"
APP=$(./scripts/build_app.sh --install | sed -n 's/^installed //p')
[[ -n $APP ]] || finish "Could not put the app in Applications." 1

open "$APP"
finish "Done: ${APP:t:r} is in Applications and opening now. Updates arrive in Settings → Updates."
