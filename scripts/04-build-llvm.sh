#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
require_emscripten

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LLVM_SRC="$UPSTREAM_DIR/llvm-project/llvm"
LLVM_NATIVE_BUILD="$BUILD_DIR/llvm-native"
LLVM_WASM_BUILD="$BUILD_DIR/llvm-wasm"
mkdir -p "$LLVM_NATIVE_BUILD" "$LLVM_WASM_BUILD" "$WASM_DIST"

# Pass 1: Native host tablegen tools
echo "==> [1/2] Building native llvm-tblgen and clang-tblgen..."
cmake -G Ninja -S "$LLVM_SRC" -B "$LLVM_NATIVE_BUILD" \
  -DCMAKE_BUILD_TYPE=Release \
  -DLLVM_TARGETS_TO_BUILD="" \
  -DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD="Z80" \
  -DLLVM_ENABLE_PROJECTS="clang" \
  -DLLVM_INCLUDE_TESTS=OFF \
  -DLLVM_INCLUDE_EXAMPLES=OFF \
  -DLLVM_INCLUDE_BENCHMARKS=OFF \
  -DLLVM_INCLUDE_DOCS=OFF

ninja -C "$LLVM_NATIVE_BUILD" -j"$JOBS" llvm-tblgen clang-tblgen

# Pass 2: Cross-compile clang and llvm-link (ez80-link) to WebAssembly
echo "==> [2/2] Cross-compiling ez80-clang.wasm and ez80-link.wasm..."
emcmake cmake -G Ninja -S "$LLVM_SRC" -B "$LLVM_WASM_BUILD" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CROSSCOMPILING=ON \
  -DLLVM_NATIVE_TOOL_DIR="$LLVM_NATIVE_BUILD/bin" \
  -DLLVM_TARGETS_TO_BUILD="" \
  -DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD="Z80" \
  -DLLVM_DEFAULT_TARGET_TRIPLE="ez80-none-elf" \
  -DLLVM_ENABLE_PROJECTS="clang" \
  -DLLVM_ENABLE_THREADS=OFF \
  -DLLVM_ENABLE_PIC=OFF \
  -DLLVM_ENABLE_ZLIB=OFF \
  -DLLVM_ENABLE_ZSTD=OFF \
  -DLLVM_ENABLE_TERMINFO=OFF \
  -DLLVM_ENABLE_LIBXML2=OFF \
  -DLLVM_BUILD_TOOLS=OFF \
  -DLLVM_INCLUDE_TESTS=OFF \
  -DLLVM_INCLUDE_EXAMPLES=OFF \
  -DLLVM_INCLUDE_BENCHMARKS=OFF \
  -DLLVM_INCLUDE_DOCS=OFF \
  -DCLANG_ENABLE_ARCMT=OFF \
  -DCLANG_ENABLE_STATIC_ANALYZER=OFF \
  -DCMAKE_CXX_FLAGS="$EM_COMMON_CFLAGS" \
  -DCMAKE_EXE_LINKER_FLAGS="$EM_COMMON_LDFLAGS"

ninja -C "$LLVM_WASM_BUILD" -j"$JOBS" clang llvm-link

cp "$LLVM_WASM_BUILD/bin/clang.js"       "$WASM_DIST/ez80-clang.js"
cp "$LLVM_WASM_BUILD/bin/clang.wasm"     "$WASM_DIST/ez80-clang.wasm"
cp "$LLVM_WASM_BUILD/bin/llvm-link.js"   "$WASM_DIST/ez80-link.js"
cp "$LLVM_WASM_BUILD/bin/llvm-link.wasm" "$WASM_DIST/ez80-link.wasm"

if [[ -d "$REPO_ROOT/public/wasm" ]]; then
  cp "$WASM_DIST"/ez80-* "$REPO_ROOT/public/wasm/"
fi

echo "ez80-clang.wasm and ez80-link.wasm ready at $WASM_DIST"