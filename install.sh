#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BIN_DIR=${CLAUDEX_BIN_DIR:-"$HOME/.local/bin"}
SRC="$ROOT_DIR/dist/claudex"
DEST="$BIN_DIR/claudex"

if [ ! -f "$SRC" ]; then
  echo "dist/claudex is missing. Run: npm run build" >&2
  exit 1
fi

mkdir -p "$BIN_DIR"
cp "$SRC" "$DEST"
chmod 755 "$DEST"

echo "Installed claudex to $DEST"
echo "Add this to your shell profile if needed:"
echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
