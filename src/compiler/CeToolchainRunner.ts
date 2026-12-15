import { EmscriptenFS, extractTarToFS } from './untar';
import { parseProjectMakefile } from './parseProjectMakefile';
import type { BuildResult, BuildStage } from './protocol';

export type ToolName =
  | 'ez80-clang'
  | 'z80-none-elf-as'
  | 'z80-none-elf-ld'
  | 'cedev-obj'
  | 'convbin'
  | 'convimg';

interface EmscriptenModule {
  FS: EmscriptenFS;
  PROXYFS: unknown;
  callMain(args: string[]): number;
}

type ModuleFactory = (opts: Record<string, unknown>) => Promise<EmscriptenModule>;

export interface RunnerBuildOptions {
  objectCache?: Map<string, { hash: string; obj: Uint8Array }>;
  hashSource?: (content: Uint8Array | string, flags: string[]) => Promise<string>;
  onProgress?: (stage: BuildStage, detail: string) => void;
}

export class CeToolchainRunner {
  private factories = new Map<ToolName, ModuleFactory>();
  private compiledWasm = new Map<ToolName, WebAssembly.Module>();
  private rootModule!: EmscriptenModule;
  private initialized = false;
  private libloadLibs: string[] = [];

  constructor(
    private wasmBaseUrl = '/wasm',
    private sysrootUrl = '/sysroot.tar'
  ) {}

  async init(): Promise<void> {
    if (this.initialized) return;

    const tools: ToolName[] = [
      'ez80-clang',
      'z80-none-elf-as',
      'z80-none-elf-ld',
      'cedev-obj',
      'convbin',
      'convimg',
    ];

    await Promise.all(
      tools.map(async (tool) => {
        const jsUrl = new URL(`${this.wasmBaseUrl}/${tool}.js`, self.location.origin).href;
        const wasmUrl = new URL(`${this.wasmBaseUrl}/${tool}.wasm`, self.location.origin).href;

        const mod = await import(/* @vite-ignore */ jsUrl);
        this.factories.set(tool, mod.default as ModuleFactory);

        const resp = await fetch(wasmUrl);
        if (!resp.ok) throw new Error(`Failed to fetch ${wasmUrl} (${resp.status})`);
        const wasmMod = await WebAssembly.compileStreaming(resp);
        this.compiledWasm.set(tool, wasmMod);
      })
    );

    const convbinFactory = this.factories.get('convbin')!;
    const convbinWasm = this.compiledWasm.get('convbin')!;
    this.rootModule = await convbinFactory({
      noInitialRun: true,
      print: (line: string) => console.log('[root]', line),
      printErr: (line: string) => console.error('[root]', line),
      instantiateWasm: (
        imports: WebAssembly.Imports,
        receive: (inst: WebAssembly.Instance) => void
      ) => {
        WebAssembly.instantiate(convbinWasm, imports).then(receive);
        return {};
      },
    });

    const sysrootFullUrl = new URL(this.sysrootUrl, self.location.origin).href;
    const sysrootResp = await fetch(sysrootFullUrl);
    if (!sysrootResp.ok) throw new Error(`Failed to fetch ${sysrootFullUrl} (${sysrootResp.status})`);
    const sysrootTar = await sysrootResp.arrayBuffer();

    this.rootModule.FS.mkdirTree('/CEdev');
    this.rootModule.FS.mkdirTree('/work');
    extractTarToFS(this.rootModule.FS, sysrootTar, '/CEdev');

    // Collect /CEdev/lib/libload/*.lib excluding libload.lib (matches makefile.mk line 213)
    this.libloadLibs = this.collectFiles('/CEdev/lib/libload', ['.lib'])
      .filter((p) => !p.endsWith('/libload.lib'))
      .sort();

    this.initialized = true;
  }

  private async runTool(
    tool: ToolName,
    args: string[],
    cwd = '/work',
    logs: string[] = []
  ): Promise<number> {
    const factory = this.factories.get(tool)!;
    const wasmMod = this.compiledWasm.get(tool)!;
    let exitCode = 0;

    const mod = await factory({
      noInitialRun: true,
      print: (line: string) => logs.push(line),
      printErr: (line: string) => logs.push(line),
      instantiateWasm: (
        imports: WebAssembly.Imports,
        receive: (inst: WebAssembly.Instance) => void
      ) => {
        WebAssembly.instantiate(wasmMod, imports).then(receive);
        return {};
      },
    });

    mod.FS.mkdirTree('/CEdev');
    mod.FS.mkdirTree('/work');
    mod.FS.mount(mod.PROXYFS, { root: '/CEdev', fs: this.rootModule.FS }, '/CEdev');
    mod.FS.mount(mod.PROXYFS, { root: '/work', fs: this.rootModule.FS }, '/work');
    mod.FS.chdir(cwd);

    try {
      exitCode = mod.callMain(args) ?? 0;
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'status' in err) {
        exitCode = Number((err as { status: number }).status);
      } else {
        throw err;
      }
    }

    return exitCode;
  }

  async build(
    files: Record<string, Uint8Array | string>,
    opts: RunnerBuildOptions = {}
  ): Promise<BuildResult> {
    await this.init();
    const start = performance.now();
    const logs: string[] = [];
    const fs = this.rootModule.FS;
    let cachedFiles = 0;
    let compiledFiles = 0;

    this.cleanDir('/work');
    fs.mkdirTree('/work/src');
    fs.mkdirTree('/work/obj');
    fs.mkdirTree('/work/bin');

    for (const [relPath, content] of Object.entries(files)) {
      const normalized = relPath.replace(/^\/+/, '');
      const fullPath = `/work/${normalized}`;
      const parent = fullPath.slice(0, fullPath.lastIndexOf('/'));
      if (parent) fs.mkdirTree(parent);
      fs.writeFile(fullPath, content);
    }

    const makefileBytes = files['Makefile'];
    const makefileText =
      typeof makefileBytes === 'string'
        ? makefileBytes
        : makefileBytes
          ? new TextDecoder().decode(makefileBytes)
          : undefined;
    const config = parseProjectMakefile(makefileText);

    // 1. Asset conversion via convimg
    if (files['convimg.yaml']) {
      opts.onProgress?.('assets', 'Converting graphics with convimg...');
      logs.push('$ convimg');
      const code = await this.runTool('convimg', [], '/work', logs);
      if (code !== 0) {
        return {
          success: false,
          logs: logs.join('\n'),
          durationMs: performance.now() - start,
          cachedFiles,
          compiledFiles,
        };
      }
    }

    // Compute combined digest of project headers to invalidate cache on header edits
    let headersDigest = '';
    if (opts.hashSource) {
      const headerEntries = Object.entries(files)
        .filter(([p]) => /\.(h|hpp|hxx|inc)$/i.test(p))
        .sort(([a], [b]) => a.localeCompare(b));
      const parts: string[] = [];
      for (const [p, content] of headerEntries) {
        parts.push(await opts.hashSource(content, [p]));
      }
      headersDigest = parts.join(':');
    }

    const cFiles = this.collectFiles('/work/src', ['.c']);
    const cxxFiles = this.collectFiles('/work/src', ['.cpp', '.cxx', '.cc']);
    const userAsmFiles = this.collectFiles('/work/src', ['.asm', '.s', '.S']);
    const objFiles: string[] = [];

    // Matches EZCOMMONFLAGS + EZLLVMFLAGS from v15.0 makefile.mk
    const baseCc1Args = [
      '-cc1',
      '-triple', 'ez80-none-elf',
      '-S',
      '-Oz',
      '-fforce-mangle-main-argc-argv',
      '-mllvm', '-profile-guided-section-prefix=false',
      '-mllvm', '-z80-gas-style',
      '-ffunction-sections',
      '-fdata-sections',
      '-isystem', '/CEdev/include',
      '-I', '/work/src',
      '-D__TICE__=1',
      '-D_EZ80',
      '-DNDEBUG',
    ];

    const compileUnit = async (src: string, isCxx: boolean) => {
      const outObj = this.toObjPath(src, '.o');
      const flags = isCxx
        ? [
            ...baseCc1Args,
            '-isystem', '/CEdev/include/c++',
            '-std=c++17',
            '-fno-exceptions',
            '-fno-rtti',
            '-fno-threadsafe-statics',
            '-fno-aligned-allocation',
            '-fno-use-cxa-atexit',
            ...config.cxxflags,
          ]
        : [...baseCc1Args, '-std=c11', ...config.cflags];

      if (opts.objectCache && opts.hashSource) {
        const srcBytes = fs.readFile(src);
        const digest = await opts.hashSource(srcBytes, [...flags, headersDigest]);
        const cached = opts.objectCache.get(src);
        if (cached && cached.hash === digest) {
          fs.writeFile(outObj, cached.obj);
          objFiles.push(outObj);
          cachedFiles++;
          return;
        }
      }

      opts.onProgress?.('compile', `Compiling ${src.replace('/work/', '')}...`);
      const outAsm = this.toObjPath(src, '.s');
      logs.push(`$ ez80-clang ${src}`);
      const ccCode = await this.runTool('ez80-clang', [...flags, src, '-o', outAsm], '/work', logs);
      if (ccCode !== 0) throw new BuildAbortError();

      opts.onProgress?.('assemble', `Assembling ${outAsm.replace('/work/obj/', '')}...`);
      const asCode = await this.runTool(
        'z80-none-elf-as',
        ['-march=ez80+full', '-I', '/CEdev/include', '-I', '/work/src', outAsm, '-o', outObj],
        '/work',
        logs
      );
      if (asCode !== 0) throw new BuildAbortError();

      if (opts.objectCache && opts.hashSource) {
        const srcBytes = fs.readFile(src);
        const digest = await opts.hashSource(srcBytes, [...flags, headersDigest]);
        opts.objectCache.set(src, { hash: digest, obj: fs.readFile(outObj) });
      }

      objFiles.push(outObj);
      compiledFiles++;
    };

    try {
      // 2. Compile C & C++ sources
      for (const src of cFiles) await compileUnit(src, false);
      for (const src of cxxFiles) await compileUnit(src, true);

      // 3. Assemble standalone user .asm / .s / .S files
      for (const asm of userAsmFiles) {
        opts.onProgress?.('assemble', `Assembling ${asm.replace('/work/', '')}...`);
        const outObj = this.toObjPath(asm, '.o');
        let asmInput = asm;

        if (asm.endsWith('.S')) {
          asmInput = this.toObjPath(asm, '.pp.s');
          logs.push(`$ ez80-clang -E ${asm}`);
          const ppCode = await this.runTool(
            'ez80-clang',
            [
              '-cc1',
              '-triple', 'ez80-none-elf',
              '-E',
              '-P',
              '-x', 'assembler-with-cpp',
              '-isystem', '/CEdev/include',
              '-I', '/work/src',
              '-D__TICE__=1',
              asm,
              '-o', asmInput,
            ],
            '/work',
            logs
          );
          if (ppCode !== 0) throw new BuildAbortError();
        }

        logs.push(`$ z80-none-elf-as ${asmInput}`);
        const code = await this.runTool(
          'z80-none-elf-as',
          ['-march=ez80+full', '-I', '/CEdev/include', '-I', '/work/src', asmInput, '-o', outObj],
          '/work',
          logs
        );
        if (code !== 0) throw new BuildAbortError();
        objFiles.push(outObj);
        compiledFiles++;
      }

      // 4. Relocatable intermediate link -> /work/obj/<NAME>.o (matches makefile.mk line 494)
      opts.onProgress?.('link', 'Linking intermediate object...');
      const targetTmpOut = `/work/obj/${config.name}.o`;
      logs.push(`$ z80-none-elf-ld -i -> ${targetTmpOut}`);
      const tmpLdCode = await this.runTool(
        'z80-none-elf-ld',
        [
          '-i',
          '-static',
          '--entry=__start',
          '--build-id=none',
          '--gc-sections',
          '--omagic',
          '-z', 'noexecstack',
          '--defsym', '__TICE__=1',
          '--defsym', '_sprintf=0x0000BC',
          ...objFiles,
          '--whole-archive', '/CEdev/lib/libc/libnanoprintf.a', '--no-whole-archive',
          '--start-group',
          '/CEdev/lib/crt/libcrt.a',
          '/CEdev/lib/ce/libce.a',
          '/CEdev/lib/softfloat/libsoftfloat.a',
          '/CEdev/lib/libc/libc.a',
          '/CEdev/lib/libc/allocator_simple.a',
          '/CEdev/lib/libcxx/libcxx.a',
          '--end-group',
          '-o', targetTmpOut,
        ],
        '/work',
        logs
      );
      if (tmpLdCode !== 0) throw new BuildAbortError();

      // 5. Generate /work/obj/crt.h via cedev-obj (matches makefile.mk line 523)
      opts.onProgress?.('link', 'Generating crt.h with cedev-obj...');
      const crtHeaderOut = '/work/obj/crt.h';
      logs.push(`$ cedev-obj -> ${crtHeaderOut}`);
      const objCode = await this.runTool(
        'cedev-obj',
        [
          '--elf', targetTmpOut,
          '--output', crtHeaderOut,
          ...(this.libloadLibs.length > 0 ? ['--libs', ...this.libloadLibs] : []),
        ],
        '/work',
        logs
      );
      if (objCode !== 0) throw new BuildAbortError();

      // 6. Preprocess & assemble /CEdev/lib/crt/crt0.S -> /work/obj/crt0.o (lines 525-531)
      opts.onProgress?.('link', 'Building project-specific crt0.o...');
      const crtTmpS = '/work/obj/crt0.s';
      const crtObjOut = '/work/obj/crt0.o';
      const crtPpCode = await this.runTool(
        'ez80-clang',
        [
          '-cc1',
          '-triple', 'ez80-none-elf',
          '-E',
          '-P',
          '-x', 'assembler-with-cpp',
          '-I', '/work/obj',
          '-isystem', '/CEdev/include',
          '-D__TICE__=1',
          '/CEdev/lib/crt/crt0.S',
          '-o', crtTmpS,
        ],
        '/work',
        logs
      );
      if (crtPpCode !== 0) throw new BuildAbortError();

      const crtAsCode = await this.runTool(
        'z80-none-elf-as',
        ['-I', '/work/obj', '-march=ez80+full', crtTmpS, '-o', crtObjOut],
        '/work',
        logs
      );
      if (crtAsCode !== 0) throw new BuildAbortError();

      // 7. Final ELF link -> /work/bin/<NAME>.elf (matches makefile.mk lines 386-411)
      opts.onProgress?.('link', 'Linking final ELF...');
      const finalElfOut = `/work/bin/${config.name}.elf`;
      const memDefs = {
        LOAD_ADDR: '0xD1A87F',
        BSSHEAP_LOW: '0xD052C6',
        BSSHEAP_HIGH: '0xD13FD8',
        STACK_HIGH: '0xD1A87E',
      };
      if (makefileText) {
        for (const key of Object.keys(memDefs) as Array<keyof typeof memDefs>) {
          const m = makefileText.match(
            new RegExp(`^\\s*${key}\\s*[:?]?=\\s*(0x[0-9a-fA-F]+|[0-9a-fA-F]+)`, 'm')
          );
          if (m) {
            memDefs[key] = m[1].startsWith('0x') ? m[1] : `0x${m[1]}`;
          }
        }
      }

      logs.push(`$ z80-none-elf-ld -> ${finalElfOut}`);
      const finalLdCode = await this.runTool(
        'z80-none-elf-ld',
        [
          '-static',
          '--entry=__start',
          '--no-warn-rwx-segments',
          '--gc-sections',
          '--omagic',
          '-z', 'noexecstack',
          `--defsym=LOAD_ADDR=${memDefs.LOAD_ADDR}`,
          `--defsym=BSSHEAP_LOW=${memDefs.BSSHEAP_LOW}`,
          `--defsym=BSSHEAP_HIGH=${memDefs.BSSHEAP_HIGH}`,
          `--defsym=STACK_HIGH=${memDefs.STACK_HIGH}`,
          '--defsym', '__TICE__=1',
          '-T', '/CEdev/meta/linker_script.ld',
          targetTmpOut,
          crtObjOut,
          '--start-group',
          '/CEdev/lib/libc/allocator_simple.a',
          '/CEdev/lib/crt/libcrt.a',
          '/CEdev/lib/ce/libce.a',
          '/CEdev/lib/softfloat/libsoftfloat.a',
          '/CEdev/lib/libc/libc.a',
          '/CEdev/lib/libcxx/libcxx.a',
          '--end-group',
          '-o', finalElfOut,
        ],
        '/work',
        logs
      );
      if (finalLdCode !== 0) throw new BuildAbortError();

      // 8. Package into TI-84+ CE .8xp via convbin
      opts.onProgress?.('package', `Packaging ${config.name}.8xp...`);
      const progOut = `/work/bin/${config.name}.8xp`;
      const convbinArgs = [
        '-j', 'elf',
        '-i', finalElfOut,
        '-o', progOut,
        '-k', config.compressed ? '8xp-compressed' : '8xp',
        '-n', config.name,
      ];
      if (config.compressed) {
        convbinArgs.push('-e', 'zx0');
      }
      if (config.description) {
        convbinArgs.push('-b', config.description);
      }

      logs.push(`$ convbin -> ${progOut}`);
      const binCode = await this.runTool('convbin', convbinArgs, '/work', logs);
      if (binCode !== 0) throw new BuildAbortError();

      // Collect any .8xv AppVars generated by convimg
      const appvars: Record<string, Uint8Array> = {};
      for (const path of this.collectFiles('/work', ['.8xv'])) {
        const name = path.slice(path.lastIndexOf('/') + 1);
        appvars[name] = fs.readFile(path);
      }

      return {
        success: true,
        program8xp: fs.readFile(progOut),
        appvars: Object.keys(appvars).length > 0 ? appvars : undefined,
        logs: logs.join('\n'),
        durationMs: performance.now() - start,
        cachedFiles,
        compiledFiles,
      };
    } catch (err) {
      if (err instanceof BuildAbortError) {
        return {
          success: false,
          logs: logs.join('\n'),
          durationMs: performance.now() - start,
          cachedFiles,
          compiledFiles,
        };
      }
      throw err;
    }
  }

  private toObjPath(srcPath: string, newExt: string): string {
    const base = srcPath.replace(/^\/work\/(src|obj)\//, '').replace(/\.[^.]+$/, '');
    return `/work/obj/${base.replace(/\//g, '__')}${newExt}`;
  }

  private collectFiles(dir: string, exts: string[]): string[] {
    const fs = this.rootModule.FS;
    const results: string[] = [];
    let entries: string[] = [];
    try {
      entries = fs.readdir(dir);
    } catch {
      return results;
    }

    for (const entry of entries) {
      if (entry === '.' || entry === '..') continue;
      const full = `${dir}/${entry}`;
      const stat = fs.stat(full);
      if (fs.isDir(stat.mode)) {
        results.push(...this.collectFiles(full, exts));
      } else if (exts.some((ext) => ext === '' || entry.toLowerCase().endsWith(ext))) {
        results.push(full);
      }
    }
    return results;
  }

  private cleanDir(dir: string): void {
    const fs = this.rootModule.FS as EmscriptenFS & {
      unlink(p: string): void;
      rmdir(p: string): void;
    };
    let entries: string[] = [];
    try {
      entries = fs.readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === '.' || entry === '..') continue;
      const full = `${dir}/${entry}`;
      const stat = fs.stat(full);
      if (fs.isDir(stat.mode)) {
        this.cleanDir(full);
        fs.rmdir(full);
      } else {
        fs.unlink(full);
      }
    }
  }
}

class BuildAbortError extends Error {}