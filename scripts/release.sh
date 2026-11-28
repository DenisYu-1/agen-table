#!/usr/bin/env bash
# The git and GitHub steps of .github/workflows/release.yml, each safe to run again after a failure anywhere.
# Run in a checkout of the dispatched commit with every tag fetched; `gh` needs GH_TOKEN.
#
#   release.sh tag <patch|minor|major|x.y.z>   prints the tag to release, with its commit checked out
#   release.sh draft <tag> <asset>...          pushes that commit and tag, and creates the draft Release
set -euo pipefail

# The tag an earlier attempt made: on the checked out commit, or (a re-run of the same dispatch) on its child.
earlier_tag() {
  local head tag commit
  head=$(git rev-parse HEAD)
  for tag in $(git tag --list 'v*' --sort=-v:refname); do
    commit=$(git rev-parse "$tag^{commit}")
    [ "$(git log -1 --format=%s "$commit")" = "chore: release $tag" ] || continue
    if [ "$commit" = "$head" ] || [ "$(git rev-parse -q --verify "$commit^" || true)" = "$head" ]; then
      echo "$tag"
      return
    fi
  done
}

tag() {
  local version=$1 found published
  found=$(earlier_tag)
  if [ -n "$found" ]; then
    # Assigned apart from the test, so that a failing `gh` stops the script instead of reading as "none".
    published=$(gh release list --exclude-drafts --limit 1000 --json tagName --jq '.[].tagName')
    if ! grep -qxF "$found" <<<"$published"; then
      case $version in
        patch | minor | major | "$found" | "${found#v}") ;;
        *)
          echo "$found is not published yet: finish it with version ${found#v} before releasing $version." >&2
          exit 1
          ;;
      esac
      echo "Finishing $found, which an earlier run pushed." >&2
      git checkout --quiet --detach "$found^{commit}"
      echo "$found"
      return
    fi
    if [ "$(git rev-parse "$found^{commit}")" != "$(git rev-parse HEAD)" ]; then
      echo "$found is already published." >&2
      exit 1
    fi
  fi
  git config user.name 'github-actions[bot]'
  git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
  npm version "$version" -m 'chore: release v%s'
}

draft() {
  local tag=$1 releases
  shift
  if ! git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null; then
    git push --atomic origin HEAD:main "refs/tags/$tag"
  fi
  releases=$(gh release list --limit 1000 --json tagName --jq '.[].tagName')
  if grep -qxF "$tag" <<<"$releases"; then
    gh release upload "$tag" "$@" --clobber
  else
    gh release create "$tag" "$@" --verify-tag --draft --title "Agentable $tag" \
      --notes-file .github/release-install.md --generate-notes
  fi
}

case ${1:-} in
  tag | draft) "$@" ;;
  *)
    echo "usage: release.sh tag <version> | draft <tag> <asset>..." >&2
    exit 1
    ;;
esac
