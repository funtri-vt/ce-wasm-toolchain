SHELL := /usr/bin/env bash

.PHONY: all bootstrap sysroot binutils tools llvm sync-public web \
        clean clean-sysroot clean-binutils clean-tools clean-llvm \
        clean-cedev clean-upstream clean-emsdk upgrade-prep upgrade-prep-full

all: sysroot binutils tools llvm sync-public

bootstrap:
	./scripts/00-bootstrap.sh

sysroot:
	./scripts/01-build-sysroot.sh

binutils:
	./scripts/02-build-binutils.sh

tools:
	./scripts/03-build-tools.sh

llvm:
	./scripts/04-build-llvm.sh

sync-public:
	mkdir -p public/wasm
	cp dist/wasm/* public/wasm/
	cp dist/sysroot.tar public/sysroot.tar

web: sync-public
	npm i
	npm run build

clean-sysroot:
	rm -rf dist/sysroot dist/sysroot.tar public/sysroot.tar
	git -C upstream/toolchain clean -fdx

clean-binutils:
	rm -rf build/binutils-wasm dist/wasm/z80-none-elf-* public/wasm/z80-none-elf-*

clean-tools:
	rm -rf build/tools-wasm build/toolchain-wasm build/wrappers \
	       dist/wasm/cedev-obj.* dist/wasm/convbin.* \
	       dist/wasm/convimg.* dist/wasm/convfont.* \
	       public/wasm/cedev-obj.* public/wasm/convbin.* \
	       public/wasm/convimg.* public/wasm/convfont.*

clean-llvm:
	rm -rf build/llvm-native build/llvm-wasm \
	       dist/wasm/ez80-clang.* dist/wasm/ez80-link.* \
	       public/wasm/ez80-clang.* public/wasm/ez80-link.*

clean-cedev:
	rm -rf CEdev-toolchain CEdev-Linux.tar.gz

clean-upstream:
	git -C upstream/toolchain clean -fdx
	git -C upstream/toolchain submodule foreach --recursive 'git clean -fdx'
	git -C upstream/llvm-project clean -fdx
	git -C upstream/binutils-gdb clean -fdx

clean-emsdk:
	rm -rf emsdk

clean: clean-sysroot clean-binutils clean-tools clean-llvm
	rm -rf build dist public

# Wipes build outputs, pulled CEdev tarball/sysroot, and untracked files in upstream repos
# Keeps emsdk/ and node_modules/ so you don't re-download them unnecessarily
upgrade-prep: clean clean-cedev clean-upstream

# Full scorched-earth reset including emsdk/ and node_modules/
upgrade-prep-full: upgrade-prep clean-emsdk
	rm -rf node_modules