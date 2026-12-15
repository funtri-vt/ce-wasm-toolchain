SHELL := /usr/bin/env bash

.PHONY: all bootstrap sysroot binutils tools llvm sync-public web \
        clean clean-sysroot clean-binutils clean-tools clean-llvm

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

clean: clean-sysroot clean-binutils clean-tools clean-llvm
	rm -rf build dist public