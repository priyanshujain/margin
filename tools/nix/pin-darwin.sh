#!/usr/bin/env bash
set -euo pipefail

app=$1
version=$2
bundle=$3
package=$4

url="https://github.com/$GITHUB_REPOSITORY/releases/download/$app-v$version/${bundle}_universal.app.tar.gz"
curl -fsSL --retry 3 -o bundle.tar.gz "$url"
hash="sha256-$(openssl dgst -sha256 -binary bundle.tar.gz | base64)"
rm bundle.tar.gz
pin="apps/$app/nix/darwin.json"
jq -n --arg v "$version" --arg h "$hash" '{version: $v, hash: $h}' > "$pin"
cat "$pin"

NIXPKGS_ALLOW_UNFREE=1 nix build --impure ".#$package" --print-build-logs

git config user.name "github-actions[bot]"
git config user.email "github-actions[bot]@users.noreply.github.com"
git add "$pin"
if git diff --cached --quiet; then
  echo "The macOS package already points at $app-v$version."
  exit 0
fi
git commit -m "point the macOS nix package at $app-v$version"
for attempt in 1 2 3 4 5; do
  git fetch origin main
  git rebase origin/main
  git push origin HEAD:main && exit 0
  echo "main advanced; rebasing and retrying ($attempt)…"
  sleep 3
done
echo "::error::main kept advancing; could not push the macOS nix pin. Rerun this job."
exit 1
