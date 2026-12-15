#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

"$SCRIPT_DIR/01-build-sysroot.sh"
"$SCRIPT_DIR/02-build-binutils.sh"
"$SCRIPT_DIR/03-build-tools.sh"
"$SCRIPT_DIR/04-build-llvm.sh"

echo "==> All builds complete. Contents of dist/wasm:"
ls -lh "$SCRIPT_DIR/../dist/wasm"