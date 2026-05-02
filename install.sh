#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BIN_DIR=${CLAUDEX_BIN_DIR:-"$HOME/.local/bin"}
SRC="$ROOT_DIR/dist/claudex"
DEST="$BIN_DIR/claudex"
REPO=${CLAUDEX_REPO:-"yingray/claudex"}
REF=${CLAUDEX_INSTALL_REF:-"main"}
BASE_URL=${CLAUDEX_INSTALL_BASE_URL:-"https://raw.githubusercontent.com/$REPO/$REF"}

download() {
  url=$1
  output=$2

  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$output"
    return
  fi

  if command -v wget >/dev/null 2>&1; then
    wget -qO "$output" "$url"
    return
  fi

  echo "curl or wget is required to download claudex" >&2
  exit 1
}

mkdir -p "$BIN_DIR"

if [ -f "$SRC" ]; then
  cp "$SRC" "$DEST"
else
  tmp=$(mktemp "${TMPDIR:-/tmp}/claudex.XXXXXX")
  trap 'rm -f "$tmp"' EXIT INT TERM
  download "$BASE_URL/dist/claudex" "$tmp"
  cp "$tmp" "$DEST"
fi

chmod 755 "$DEST"

echo "Installed claudex to $DEST"
echo "Add this to your shell profile if needed:"
echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
