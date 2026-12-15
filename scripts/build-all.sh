#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

"$SCRIPT_DIR/01-build-sysroot.sh"
"$SCRIPT_DIR/02-build-binutils.sh"
"$SCRIPT_DIR/03-build-tools.sh"
"$SCRIPT_DIR/04-build-llvm.sh"

mkdir -p "$ROOT_DIR/public/wasm"
cp "$ROOT_DIR/dist/wasm/"* "$ROOT_DIR/public/wasm/"
cp "$ROOT_DIR/dist/sysroot.tar" "$ROOT_DIR/public/sysroot.tar"

echo "==> All builds complete. Contents of public/wasm:"
ls -lh "$ROOT_DIR/public/wasm"