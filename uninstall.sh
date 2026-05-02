#!/bin/sh
set -eu

BIN_DIR=${CLAUDEX_BIN_DIR:-"$HOME/.local/bin"}
DEST="$BIN_DIR/claudex"

if [ -f "$DEST" ]; then
  rm -f "$DEST"
  echo "Removed $DEST"
else
  echo "claudex is not installed at $DEST"
fi

if [ "${1:-}" = "--purge" ]; then
  CACHE_DIR=${XDG_CACHE_HOME:-"$HOME/.cache"}
  CONFIG_DIR=${XDG_CONFIG_HOME:-"$HOME/.config"}
  rm -rf "$CACHE_DIR/claudex" "$CONFIG_DIR/claudex"
  echo "Removed claudex cache/config"
fi
