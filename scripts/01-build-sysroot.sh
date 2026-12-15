#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [[ ! -x "$NATIVE_CEDEV/bin/ez80-clang" ]]; then
  echo "Error: Native CEdev not found at $NATIVE_CEDEV" >&2
  exit 1
fi

export PATH="$NATIVE_CEDEV/bin:$NATIVE_CEDEV/binutils/bin:$PATH"

rm -rf "$SYSROOT_DIST"
mkdir -p "$SYSROOT_DIST"

echo "==> Building eZ80 target libraries from upstream/toolchain (v15.0)..."
make -C "$UPSTREAM_DIR/toolchain" libs -j"$JOBS"
make -C "$UPSTREAM_DIR/toolchain" install PREFIX="$SYSROOT_DIST"

# Strip native Linux host binaries from dist/sysroot; keep only target headers, libs, and linker scripts
rm -rf "$SYSROOT_DIST/bin" "$SYSROOT_DIST/binutils"

echo "==> Archiving sysroot bundle..."
tar -cf "$DIST_DIR/sysroot.tar" -C "$SYSROOT_DIST" include lib meta
echo "Sysroot ready at $SYSROOT_DIST ($DIST_DIR/sysroot.tar)"