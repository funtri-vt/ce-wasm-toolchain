#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
require_emscripten

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLCHAIN_BUILD="$BUILD_DIR/toolchain-wasm"
WRAPPER_DIR="$BUILD_DIR/wrappers"
mkdir -p "$WASM_DIST" "$WRAPPER_DIR"

# 1. Mirror upstream layout so ../../src/common.mk resolves cleanly
rm -rf "$TOOLCHAIN_BUILD"
mkdir -p "$TOOLCHAIN_BUILD/src"
cp "$UPSTREAM_DIR/toolchain/src/common.mk" "$TOOLCHAIN_BUILD/src/common.mk"
cp -R "$UPSTREAM_DIR/toolchain/tools"        "$TOOLCHAIN_BUILD/tools"

# Force single-threaded execution in WASM (thread.c runs synchronously when max_count == 1)
sed -i '/void thread_pool_init(unsigned int max_count)/{n;s/{/{\n    max_count = 1;/}' \
  "$TOOLCHAIN_BUILD/tools/convimg/src/thread.c"
grep -q 'max_count = 1;' "$TOOLCHAIN_BUILD/tools/convimg/src/thread.c" || {
  echo "Error: convimg thread_pool_init patch did not match!" >&2
  exit 1
}

# 2. Compiler & strip wrappers (strip host x86 flags injected by tool Makefiles)
cat > "$WRAPPER_DIR/emcc-wrap.sh" <<EOF
#!/usr/bin/env bash
args=()
is_compile=0
for arg in "\$@"; do
  case "\$arg" in
    -c)
      is_compile=1
      args+=("\$arg")
      ;;
    -mfpmath=*|-msse|-msse*|-mssse3|-mavx|-mavx*|-march=*|-mtune=*|-DUSE_SSE|-DUSE_SSE=*)
      ;;
    *)
      args+=("\$arg")
      ;;
  esac
done

if [[ "\$is_compile" -eq 1 ]]; then
  exec emcc -DUSE_SSE=0 $EM_COMMON_CFLAGS "\${args[@]}"
else
  exec emcc -DUSE_SSE=0 $EM_COMMON_CFLAGS "\${args[@]}" $EM_COMMON_LDFLAGS
fi
EOF

cat > "$WRAPPER_DIR/emxx-wrap.sh" <<EOF
#!/usr/bin/env bash
args=()
is_compile=0
for arg in "\$@"; do
  case "\$arg" in
    -c)
      is_compile=1
      args+=("\$arg")
      ;;
    -mfpmath=*|-msse|-msse*|-mssse3|-mavx|-mavx*|-march=*|-mtune=*|-DUSE_SSE|-DUSE_SSE=*)
      ;;
    *)
      args+=("\$arg")
      ;;
  esac
done

if [[ "\$is_compile" -eq 1 ]]; then
  exec em++ -DUSE_SSE=0 $EM_COMMON_CFLAGS "\${args[@]}"
else
  exec em++ -DUSE_SSE=0 $EM_COMMON_CFLAGS "\${args[@]}" $EM_COMMON_LDFLAGS
fi
EOF

printf '#!/usr/bin/env bash\nexit 0\n' > "$WRAPPER_DIR/strip"
chmod +x "$WRAPPER_DIR/emcc-wrap.sh" "$WRAPPER_DIR/emxx-wrap.sh" "$WRAPPER_DIR/strip"
export PATH="$WRAPPER_DIR:$PATH"

# 3. Build each tool and copy its .js + .wasm output
for tool in cedev-obj convbin convimg convfont; do
  echo "==> Building $tool.wasm..."
  TOOL_DIR="$TOOLCHAIN_BUILD/tools/$tool"

  emmake make -C "$TOOL_DIR" -j"$JOBS" \
    CC="$WRAPPER_DIR/emcc-wrap.sh" \
    CXX="$WRAPPER_DIR/emxx-wrap.sh" \
    STRIP=true

  # emcc -o bin/<tool> writes JS to bin/<tool> and WASM to bin/<tool>.wasm
  BIN_PATH="$(find "$TOOL_DIR" -maxdepth 2 -type f \( -name "$tool" -o -name "$tool.js" \) | head -n 1)"
  BASE_PATH="${BIN_PATH%.js}"

  if [[ ! -f "${BASE_PATH}.wasm" ]]; then
    echo "Error: Could not locate ${tool}.wasm in $TOOL_DIR" >&2
    exit 1
  fi

  if [[ -f "${BASE_PATH}.js" ]]; then
    cp "${BASE_PATH}.js" "$WASM_DIST/${tool}.js"
  else
    cp "${BASE_PATH}"    "$WASM_DIST/${tool}.js"
  fi
  cp "${BASE_PATH}.wasm" "$WASM_DIST/${tool}.wasm"
done

if [[ -d "$REPO_ROOT/public/wasm" ]]; then
  cp "$WASM_DIST"/{cedev-obj,convbin,convimg,convfont}.* "$REPO_ROOT/public/wasm/"
fi

echo "CE tools WASM artifacts written to $WASM_DIST"