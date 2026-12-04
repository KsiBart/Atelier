#!/bin/zsh
# Release the app (name from atelier/ui/brand/brand.json): bump the version, tag, publish a GitHub release. Every installed copy offers it in
# Settings → Updates within 6 hours. Run from a clean, pushed main.
#
#   scripts/release.sh <patch|minor|major>                        dry run: checks + tests, shows the new version
#                                                                and the commits since the last release; changes nothing
#   scripts/release.sh <patch|minor|major> --publish NOTES.md     bump, commit, tag, push, publish (public), then
#                                                                build dist/<Name>.dmg from the tag and attach it
#
# patch = fixes only, minor = new features, major = breaking change (old settings, data or API no longer work).
set -e
cd "$(dirname "$0")/.."
fail() { echo "release: $1" >&2; exit 1; }

BUMP=$1 MODE=$2 NOTES=$3
[[ $BUMP == (patch|minor|major) ]] || fail "usage: scripts/release.sh <patch|minor|major> [--publish NOTES.md]"
REPO=$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##')
CUR=$(sed -n 's/^version = "\(.*\)"/\1/p' pyproject.toml)
IFS=. read MA MI PA <<< "$CUR"
case $BUMP in
  major) NEW="$((MA + 1)).0.0" ;;
  minor) NEW="$MA.$((MI + 1)).0" ;;
  patch) NEW="$MA.$MI.$((PA + 1))" ;;
esac

[[ $(git branch --show-current) == main ]] || fail "switch to main first"
[[ -z $(git status --porcelain --untracked-files=no) ]] || fail "commit or stash your changes first"
git fetch -q origin --tags
[[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || fail "main and origin/main differ: push or pull first"
git rev-parse -q --verify "refs/tags/v$NEW" > /dev/null && fail "v$NEW is already tagged"
LAST=$(git describe --tags --abbrev=0 2> /dev/null || true)
[[ -n $LAST && -z $(git log --format=%H "$LAST..HEAD") ]] && fail "nothing new since $LAST"

uv run pytest -q > /dev/null || fail "tests fail: fix them before releasing"
echo "$REPO: $CUR -> $NEW ($BUMP). Tests pass."
echo "Commits since ${LAST:-the start}:"
git --no-pager log --no-merges --format='- %s' ${LAST:+$LAST..}HEAD

if [[ $MODE != --publish ]]; then
  echo; echo "Dry run: nothing changed."; exit 0
fi
[[ -s $NOTES ]] || fail "--publish needs a non-empty notes file (shown to users in the app)"

sed -i '' "s/^version = \"$CUR\"/version = \"$NEW\"/" pyproject.toml
uv lock -q && uv sync -q  # this copy reports the new version too, so it never offers itself the update
git commit -qam "Release v$NEW"
git tag "v$NEW"
git push -q origin main "v$NEW"
NAME=$(.venv/bin/python -c "from atelier import config; print(config.DISPLAY_NAME)")
gh release create "v$NEW" -R "$REPO" --title "$NAME $NEW" --notes-file "$NOTES"
scripts/build_dmg.sh "v$NEW"
gh release upload "v$NEW" -R "$REPO" "dist/${NAME// /-}.dmg"
# The iPhone app's version follows this one (owner, 2026-12-04): its next build needs MARKETING_VERSION = $NEW
echo "iPhone app: set MARKETING_VERSION to $NEW in DeNoir-Studio-iOS project.yml before its next TestFlight build"
