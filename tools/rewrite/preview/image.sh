#!/usr/bin/env bash
# Package local artifacts for a fenced rehearsal. No remote build or push.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
profile=${1:-release}
case $profile in debug|release) ;; *) echo "Expected debug or release" >&2; exit 2 ;; esac
test -x "server/target/$profile/astering"
test -s web/dist/index.html
test -d web/dist/assets
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
cp tools/rewrite/preview/Dockerfile LICENSE "$tmp"
strip -s -o "$tmp/astering" "server/target/$profile/astering"
mkdir "$tmp/site"
cp -R web/dist/{assets,credits,images,index.html,favicon.ico,manifest.webmanifest,sw.js} "$tmp/site/"
if [[ -f web/dist/web-version.json ]];then cp web/dist/web-version.json "$tmp/site/";fi
if [[ -n $(find "$tmp/site" \( -type l -o -name '*.map' -o -name '.env*' \) -print -quit) ]]; then exit 2;fi
chmod -R u=rwX,go=rX "$tmp/site"
tag=astering3-preview:local-$profile
docker build --network=none --pull=false -t "$tag" "$tmp"
docker run --network none --read-only --rm --cap-drop=ALL "$tag" version
