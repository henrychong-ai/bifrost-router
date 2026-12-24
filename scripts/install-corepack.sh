#!/bin/sh
# Installs the one Corepack release that CI and the dashboard images use. Node 26
# ships none; the version and hash of pnpm itself are in package.json. npm checks
# a package against what the registry says today; this checks it against what was
# reviewed here. --force: an image may already have a yarn command.
set -eu
version=0.37.0
sha512=514c0655b4f1ef3deda2b51d2625ee957ca16d4e53d4a0a95da984e6897408ea0ed7bf9bae97f6ea3cb97a166f1b42e8e2d8f6291235fdcee8424858196ad38b
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
npm pack --silent --pack-destination "$work" "corepack@$version" >/dev/null
file="$work/corepack-$version.tgz"
if command -v sha512sum >/dev/null; then
  echo "$sha512  $file" | sha512sum -c - >/dev/null
else
  echo "$sha512  $file" | shasum -a 512 -c - >/dev/null
fi
npm install --global --force "$file"
corepack enable
