import { EmscriptenFS, extractTarToFS } from './untar';
import { parseProjectMakefile } from './parseProjectMakefile';
import type { BuildResult, BuildStage, FsEntry } from './protocol';

export type ToolName =
  | 'ez80-clang'
  | 'ez80-link'
  | 'z80-none-elf-as'
  | 'z80-none-elf-ld'
  | 'z80-none-elf-strip'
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
      'ez80-link',
      'z80-none-elf-as',
      'z80-none-elf-ld',
      'z80-none-elf-strip',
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
        logs.push(`[${tool} crashed] ${err instanceof Error ? err.message : String(err)}`);
        throw new BuildAbortError();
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

    // 1. Asset conversion via convimg (supports both gfx/convimg.yaml and root convimg.yaml)
    const convimgLocations: Array<{ yaml: string; cwd: string }> = [
      { yaml: 'src/gfx/convimg.yaml', cwd: '/work/src/gfx' },
      { yaml: 'gfx/convimg.yaml', cwd: '/work/gfx' },
      { yaml: 'convimg.yaml', cwd: '/work' },
    ];
    for (const loc of convimgLocations) {
      if (files[loc.yaml]) {
        opts.onProgress?.('assets', `Converting graphics (${loc.yaml})...`);
        logs.push(`$ (cd ${loc.cwd} && convimg)`);
        const code = await this.runTool('convimg', ['-t', '1'], loc.cwd, logs);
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
    }

    // Compute combined digest of all user & convimg-generated headers in /work
    let headersDigest = '';
    if (opts.hashSource) {
      const headerPaths = this.collectFiles('/work', ['.h', '.hpp', '.hxx', '.inc']).sort();
      const parts: string[] = [];
      for (const hPath of headerPaths) {
        parts.push(await opts.hashSource(fs.readFile(hPath), [hPath]));
      }
      headersDigest = parts.join(':');
    }

    // Discover sources AFTER convimg runs so generated gfx/*.c files are compiled
    const cFiles = [
      ...this.collectFiles('/work/src', ['.c']),
      ...this.collectFiles('/work/gfx', ['.c']),
    ];
    const cxxFiles = [
      ...this.collectFiles('/work/src', ['.cpp', '.cxx', '.cc']),
      ...this.collectFiles('/work/gfx', ['.cpp', '.cxx', '.cc']),
    ];
    const userAsmFiles = [
      ...this.collectFiles('/work/src', ['.asm', '.s', '.S']),
      ...this.collectFiles('/work/gfx', ['.asm', '.s', '.S']),
    ];
    const bcFiles: string[] = [];
    const objFiles: string[] = [];

    const llvmCodegenFlags = [
      '-fno-autolink',
      '-fno-threadsafe-statics',
      '-fno-aligned-allocation',
      '-mllvm', '-profile-guided-section-prefix=false',
      '-mllvm', '-z80-gas-style',
      '-ffunction-sections',
      '-fdata-sections',
      '-Oz',
    ];

    const baseCc1Args = [
      '-cc1',
      '-triple', 'ez80-none-elf',
      '-emit-llvm-bc',
      '-fforce-mangle-main-argc-argv',
      ...llvmCodegenFlags,
      '-I', '/work/src',
      '-I', '/work/gfx',
      '-I', '/work',
      '-D__TICE__=1',
      '-D_EZ80',
      '-DNDEBUG=1',
    ];

    const cc1Filter = (f: string) =>
      f !== '-fno-exceptions' && f !== '-nostdinc' && f !== '-fno-addrsig' && f !== '-fno-math-errno';

    const compileToBitcode = async (src: string, isCxx: boolean) => {
      const outBc = this.toObjPath(src, '.bc');
      const flags = isCxx
        ? [
            ...baseCc1Args,
            '-isystem', '/CEdev/include/c++',
            '-isystem', '/CEdev/include',
            '-std=gnu++23',
            '-fno-use-cxa-atexit',
            ...config.cxxflags.filter(cc1Filter),
          ]
        : [
            ...baseCc1Args,
            '-isystem', '/CEdev/include',
            '-std=c11',
            ...config.cflags.filter(cc1Filter),
          ];

      if (opts.objectCache && opts.hashSource) {
        const srcBytes = fs.readFile(src);
        const digest = await opts.hashSource(srcBytes, [...flags, headersDigest]);
        const cached = opts.objectCache.get(src);
        if (cached && cached.hash === digest) {
          fs.writeFile(outBc, cached.obj);
          bcFiles.push(outBc);
          cachedFiles++;
          return;
        }
      }

      opts.onProgress?.('compile', `Compiling ${src.replace('/work/', '')}...`);
      logs.push(`$ ez80-clang -emit-llvm-bc ${src}`);
      const ccCode = await this.runTool('ez80-clang', [...flags, src, '-o', outBc], '/work', logs);
      if (ccCode !== 0) throw new BuildAbortError();

      if (opts.objectCache && opts.hashSource) {
        const srcBytes = fs.readFile(src);
        const digest = await opts.hashSource(srcBytes, [...flags, headersDigest]);
        opts.objectCache.set(src, { hash: digest, obj: fs.readFile(outBc) });
      }

      bcFiles.push(outBc);
      compiledFiles++;
    };

    try {
      // 2. Compile C & C++ sources to LLVM bitcode (.bc)
      for (const src of cFiles) await compileToBitcode(src, false);
      for (const src of cxxFiles) await compileToBitcode(src, true);

      // 3. Whole-program LTO link + codegen -> /work/obj/lto.o
      if (bcFiles.length > 0) {
        opts.onProgress?.('compile', 'Running LTO optimization...');
        const ltoBc = '/work/obj/lto.bc';
        const ltoS = '/work/obj/lto.s';
        const ltoO = '/work/obj/lto.o';

        logs.push(`$ ez80-link -> ${ltoBc}`);
        const linkCode = await this.runTool('ez80-link', [...bcFiles, '-o', ltoBc], '/work', logs);
        if (linkCode !== 0) throw new BuildAbortError();

        logs.push(`$ ez80-clang -S ${ltoBc}`);
        const codegenCode = await this.runTool(
          'ez80-clang',
          ['-cc1', '-triple', 'ez80-none-elf', '-S', ...llvmCodegenFlags, ltoBc, '-o', ltoS],
          '/work',
          logs
        );
        if (codegenCode !== 0) throw new BuildAbortError();

        const ltoAsCode = await this.runTool(
          'z80-none-elf-as',
          ['-march=ez80+full', ltoS, '-o', ltoO],
          '/work',
          logs
        );
        if (ltoAsCode !== 0) throw new BuildAbortError();
        objFiles.push(ltoO);
      }

      // 4. Assemble standalone user .asm / .s / .S files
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
              '-I', '/work/gfx',
              '-I', '/work',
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
          [
            '-march=ez80+full',
            '-I', '/CEdev/include',
            '-I', '/work/src',
            '-I', '/work/gfx',
            '-I', '/work',
            asmInput,
            '-o', outObj,
          ],
          '/work',
          logs
        );
        if (code !== 0) throw new BuildAbortError();
        objFiles.push(outObj);
        compiledFiles++;
      }

      // 5. Generate program header / description / icon object via convimg
      let iconObj: string | null = null;
      const stripOuterQuotes = (val: string): string => {
        const t = val.trim();
        if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
          return t.slice(1, -1).replace(/\\(["'])/g, '$1');
        }
        return t;
      };

      const iconMatch = makefileText?.match(/^\s*ICON\s*[:?]?=\s*([^#\r\n]+)/m);
      const rawIcon = iconMatch ? stripOuterQuotes(iconMatch[1]) : '';
      let iconPath: string | null = null;
      if (rawIcon) {
        const candidate = `/work/${rawIcon.replace(/^(?:\.\/|\/)+/, '')}`;
        try {
          fs.stat(candidate);
          iconPath = candidate;
        } catch {
          logs.push(`[warn] ICON file not found: ${candidate}`);
        }
      }

      const cleanDescription = config.description ? stripOuterQuotes(config.description) : '';

      if (iconPath || cleanDescription) {
        const iconS = '/work/obj/icon.s';
        iconObj = '/work/obj/icon.obj';
        const iconArgs = ['--icon-output', iconS, '--icon-format', 'gas'];
        if (iconPath) iconArgs.push('--icon', iconPath);
        if (cleanDescription) iconArgs.push('--icon-description', cleanDescription);

        logs.push(`$ convimg ${iconArgs.join(' ')}`);
        const iconCode = await this.runTool('convimg', iconArgs, '/work', logs);
        if (iconCode !== 0) throw new BuildAbortError();

        const iconAsCode = await this.runTool(
          'z80-none-elf-as',
          ['-march=ez80+full', iconS, '-o', iconObj],
          '/work',
          logs
        );
        if (iconAsCode !== 0) throw new BuildAbortError();
      }

      // 6. Relocatable intermediate link + strip unneeded symbols -> /work/obj/<NAME>.o
      opts.onProgress?.('link', 'Linking and stripping intermediate object...');
      const rawTmpOut = `/work/obj/${config.name}.raw.o`;
      const targetTmpOut = `/work/obj/${config.name}.o`;

      const getMakeBool = (name: string, fallback: boolean): boolean => {
        const m = makefileText?.match(new RegExp(`^\\s*${name}\\s*[:?]?=\\s*(YES|NO)`, 'im'));
        return m ? m[1].toUpperCase() === 'YES' : fallback;
      };
      const allocMatch = makefileText?.match(/^\s*ALLOCATOR\s*[:?]?=\s*(STANDARD|SIMPLE|CUSTOM)/im);
      const allocator = (allocMatch?.[1] ?? 'STANDARD').toUpperCase();

      const hasPrintf = getMakeBool('HAS_PRINTF', true);
      const hasLibc = getMakeBool('HAS_LIBC', true);
      const hasLibcxx = getMakeBool('HAS_LIBCXX', true);
      const preferOsCrt = getMakeBool('PREFER_OS_CRT', false);
      const preferOsLibc = getMakeBool('PREFER_OS_LIBC', true);

      const libCrt = preferOsCrt ? '/CEdev/lib/crt/libcrt_os.a' : '/CEdev/lib/crt/libcrt.a';
      const libC = hasLibc
        ? (preferOsLibc ? '/CEdev/lib/libc/libc_os.a' : '/CEdev/lib/libc/libc.a')
        : null;
      const libCxx = hasLibcxx ? '/CEdev/lib/libcxx/libcxx.a' : null;
      const libAllocator =
        allocator === 'STANDARD'
          ? '/CEdev/lib/libc/allocator_standard.a'
          : allocator === 'SIMPLE'
            ? '/CEdev/lib/libc/allocator_simple.a'
            : null;

      logs.push(`$ z80-none-elf-ld -i -> ${rawTmpOut}`);
      const tmpLdCode = await this.runTool(
        'z80-none-elf-ld',
        [
          '-i',
          '-static',
          '--entry=__start',
          '--no-warn-execstack',
          '--build-id=none',
          '--gc-sections',
          '--omagic',
          '--defsym', '__TICE__=1',
          ...(allocator === 'CUSTOM'
            ? ['--undefined', '_malloc', '--undefined', '_free', '--undefined', '_realloc']
            : []),
          ...(!hasPrintf ? ['--defsym', '_sprintf=0x0000BC'] : []),
          '--defsym', 'NDEBUG=1',
          ...objFiles,
          ...(iconObj ? [iconObj] : []),
          ...(hasPrintf
            ? ['--whole-archive', '/CEdev/lib/libc/libnanoprintf.a', '--no-whole-archive']
            : []),
          '--start-group',
          libCrt,
          '/CEdev/lib/ce/libce.a',
          '/CEdev/lib/softfloat/libsoftfloat.a',
          ...(libC ? [libC] : []),
          ...(libCxx ? [libCxx] : []),
          '--end-group',
          '-o', rawTmpOut,
        ],
        '/work',
        logs
      );
      if (tmpLdCode !== 0) throw new BuildAbortError();

      logs.push(`$ z80-none-elf-strip --strip-unneeded ${rawTmpOut} -o ${targetTmpOut}`);
      const stripCode = await this.runTool(
        'z80-none-elf-strip',
        ['--strip-unneeded', rawTmpOut, '-o', targetTmpOut],
        '/work',
        logs
      );
      if (stripCode !== 0) throw new BuildAbortError();

      // 7. Generate /work/obj/crt.h via cedev-obj
      opts.onProgress?.('link', 'Generating crt.h with cedev-obj...');
      const crtHeaderOut = '/work/obj/crt.h';
      logs.push(`$ cedev-obj -> ${crtHeaderOut}`);
      const optLibsMatch = makefileText?.match(/^\s*LIBLOAD_OPTIONAL\s*[:?]?=\s*(.+)$/m);
      const optionalLibs = optLibsMatch
        ? optLibsMatch[1].trim().split(/\s+/).filter(Boolean)
        : [];

      const objCode = await this.runTool(
        'cedev-obj',
        [
          '--elf', targetTmpOut,
          '--output', crtHeaderOut,
          ...(this.libloadLibs.length > 0 ? ['--libs', ...this.libloadLibs] : []),
          ...(optionalLibs.length > 0 ? ['--optional-libs', ...optionalLibs] : []),
        ],
        '/work',
        logs
      );
      if (objCode !== 0) throw new BuildAbortError();

      // 8. Preprocess & assemble /CEdev/lib/crt/crt0.S -> /work/obj/crt0.o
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

      // 9. Final ELF link -> /work/bin/<NAME>.obj
      opts.onProgress?.('link', 'Linking final ELF...');
      const finalElfOut = `/work/bin/${config.name}.obj`;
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
          '--no-warn-execstack',
          '--no-warn-rwx-segments',
          '--gc-sections',
          '--omagic',
          `--defsym=LOAD_ADDR=${memDefs.LOAD_ADDR}`,
          `--defsym=BSSHEAP_LOW=${memDefs.BSSHEAP_LOW}`,
          `--defsym=BSSHEAP_HIGH=${memDefs.BSSHEAP_HIGH}`,
          `--defsym=STACK_HIGH=${memDefs.STACK_HIGH}`,
          '--defsym', '__TICE__=1',
          '-T', '/CEdev/meta/linker_script.ld',
          targetTmpOut,
          crtObjOut,
          '--start-group',
          ...(libAllocator ? [libAllocator] : []),
          libCrt,
          '/CEdev/lib/ce/libce.a',
          '/CEdev/lib/softfloat/libsoftfloat.a',
          ...(libC ? [libC] : []),
          ...(libCxx ? [libCxx] : []),
          '--end-group',
          '-o', finalElfOut,
        ],
        '/work',
        logs
      );
      if (finalLdCode !== 0) throw new BuildAbortError();

      // 10. Package into TI-84+ CE .8xp via convbin
      opts.onProgress?.('package', `Packaging ${config.name}.8xp...`);
      const progOut = `/work/bin/${config.name}.8xp`;
      const archived = getMakeBool('ARCHIVED', true);
      const hasUppercaseName = getMakeBool('HAS_UPPERCASE_NAME', true);
      const compModeMatch = makefileText?.match(/^\s*COMPRESSED_MODE\s*[:?]?=\s*(\S+)/m);
      const compressedMode = compModeMatch ? compModeMatch[1] : 'zx7';

      const convbinArgs = [
        ...(archived ? ['-r'] : []),
        ...(hasUppercaseName ? ['-u'] : []),
        '-n', config.name,
        '-j', 'elf',
        '-i', finalElfOut,
        '-o', progOut,
      ];
      if (config.compressed) {
        convbinArgs.push('-e', compressedMode, '-k', '8xp-compressed');
      } else {
        convbinArgs.push('-k', '8xp');
      }

      logs.push(`$ convbin -> ${progOut}`);
      const binCode = await this.runTool('convbin', convbinArgs, '/work', logs);
      if (binCode !== 0) throw new BuildAbortError();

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

  async listDirectory(dirPath: string): Promise<FsEntry[]> {
    await this.init();
    const fs = this.rootModule.FS;
    const cleanDir = dirPath.replace(/\/+$/, '') || '/';
    let entries: string[] = [];
    try {
      entries = fs.readdir(cleanDir);
    } catch {
      return [];
    }

    const result: FsEntry[] = [];
    for (const name of entries) {
      if (name === '.' || name === '..') continue;
      const full = `${cleanDir === '/' ? '' : cleanDir}/${name}`;
      try {
        const stat = fs.stat(full);
        result.push({ name, path: full, isDir: fs.isDir(stat.mode) });
      } catch {
        // Skip unreadable entries
      }
    }
    return result.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }

  async readSystemFile(filePath: string): Promise<string> {
    await this.init();
    const bytes = this.rootModule.FS.readFile(filePath);
    return new TextDecoder().decode(bytes);
  }

  private toObjPath(srcPath: string, newExt: string): string {
    const base = srcPath.replace(/^\/work\//, '').replace(/\.[^.]+$/, '');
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