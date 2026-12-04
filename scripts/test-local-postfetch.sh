#!/usr/bin/env bash
# Run the bot's tests against a sibling Postfetch checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
postfetch_root="${1:-../../Misc/postfetch}"
postfetch_pkg="$(realpath "$postfetch_root/packages/core")"
target="node_modules/@postfetch/core"
backup="$(mktemp -d)"
cleanup() {
	if [ -e "$backup/core" ]; then
		rm -rf "$target"
		mv "$backup/core" "$target"
	fi
	rm -rf "$backup"
}
trap cleanup EXIT
mv "$target" "$backup/core"
ln -s "$postfetch_pkg" "$target"
TOKEN=123:test DB_CONNECTION_STRING=mongodb://127.0.0.1:27017 CACHE_CHAT_ID=0 \
	bun test
