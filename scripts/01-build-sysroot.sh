#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [[ ! -d "$NATIVE_CEDEV/lib" || ! -d "$NATIVE_CEDEV/include" ]]; then
  echo "Error: Prebuilt v15.0 sysroot not found in $NATIVE_CEDEV" >&2
  exit 1
fi

rm -rf "$SYSROOT_DIST"
mkdir -p "$SYSROOT_DIST"

echo "==> Copying prebuilt v15.0 eZ80 sysroot (include, lib, meta)..."
cp -R "$NATIVE_CEDEV/include" "$SYSROOT_DIST/include"
cp -R "$NATIVE_CEDEV/lib"     "$SYSROOT_DIST/lib"
cp -R "$NATIVE_CEDEV/meta"    "$SYSROOT_DIST/meta"

echo "==> Archiving sysroot bundle..."
tar -cf "$DIST_DIR/sysroot.tar" -C "$SYSROOT_DIST" include lib meta
echo "Sysroot ready at $SYSROOT_DIST ($DIST_DIR/sysroot.tar)"