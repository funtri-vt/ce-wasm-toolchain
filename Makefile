SHELL := /usr/bin/env bash

.PHONY: all sysroot binutils tools llvm \
        clean clean-sysroot clean-binutils clean-tools clean-llvm

all: sysroot binutils tools llvm

sysroot:
	./scripts/01-build-sysroot.sh

binutils:
	./scripts/02-build-binutils.sh

tools:
	./scripts/03-build-tools.sh

llvm:
	./scripts/04-build-llvm.sh

clean-sysroot:
	rm -rf dist/sysroot dist/sysroot.tar
	git -C upstream/toolchain clean -fdx

clean-binutils:
	rm -rf build/binutils-wasm dist/wasm/z80-none-elf-*

clean-tools:
	rm -rf build/tools-wasm build/toolchain-wasm build/wrappers \
	       dist/wasm/cedev-obj.* dist/wasm/convbin.* \
	       dist/wasm/convimg.* dist/wasm/convfont.*

clean-llvm:
	rm -rf build/llvm-native build/llvm-wasm dist/wasm/ez80-clang.*

clean: clean-sysroot clean-binutils clean-tools clean-llvm
	rm -rf build dist