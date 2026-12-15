import { EmscriptenFS, extractTarToFS } from './untar';
import { parseProjectMakefile } from './parseProjectMakefile';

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

export interface BuildResult {
  success: boolean;
  program8xp?: Uint8Array;
  appvars?: Record<string, Uint8Array>;
  logs: string;
  durationMs: number;
}

export class CeToolchainRunner {
  private factories = new Map<ToolName, ModuleFactory>();
  private compiledWasm = new Map<ToolName, WebAssembly.Module>();
  private rootModule!: EmscriptenModule;
  private initialized = false;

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

    // 1. Load JS glue and pre-compile WebAssembly.Modules in parallel
    await Promise.all(
      tools.map(async (tool) => {
        const mod = await import(/* @vite-ignore */ `${this.wasmBaseUrl}/${tool}.js`);
        this.factories.set(tool, mod.default as ModuleFactory);

        const resp = await fetch(`${this.wasmBaseUrl}/${tool}.wasm`);
        const wasmMod = await WebAssembly.compileStreaming(resp);
        this.compiledWasm.set(tool, wasmMod);
      })
    );

    // 2. Instantiate a lightweight host module to own the canonical MEMFS
    const convbinFactory = this.factories.get('convbin')!;
    const convbinWasm = this.compiledWasm.get('convbin')!;
    this.rootModule = await convbinFactory({
      instantiateWasm: (
        imports: WebAssembly.Imports,
        receive: (inst: WebAssembly.Instance) => void
      ) => {
        WebAssembly.instantiate(convbinWasm, imports).then(receive);
        return {};
      },
    });

    // 3. Unpack prebuilt eZ80 sysroot into /CEdev
    const sysrootResp = await fetch(this.sysrootUrl);
    const sysrootTar = await sysrootResp.arrayBuffer();
    extractTarToFS(this.rootModule.FS, sysrootTar, '/CEdev');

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

    // Mount canonical /CEdev and /work from rootModule via PROXYFS
    mod.FS.mkdirTree('/CEdev');
    mod.FS.mkdirTree('/work');
    mod.FS.mount(mod.PROXYFS, { root: '/CEdev', fs: this.rootModule.FS }, '/CEdev');
    mod.FS.mount(mod.PROXYFS, { root: '/work', fs: this.rootModule.FS }, '/work');
    mod.FS.chdir(cwd);

    try {
      exitCode = mod.callMain(args) ?? 0;
    } catch (err: unknown) {
      // Emscripten throws ExitStatus when exit(code) is called
      if (typeof err === 'object' && err !== null && 'status' in err) {
        exitCode = Number((err as { status: number }).status);
      } else {
        throw err;
      }
    }

    return exitCode;
  }

  async build(files: Record<string, Uint8Array | string>): Promise<BuildResult> {
    await this.init();
    const start = performance.now();
    const logs: string[] = [];
    const fs = this.rootModule.FS;

    // Reset /work directory
    this.cleanDir('/work');
    fs.mkdirTree('/work/src');
    fs.mkdirTree('/work/obj');
    fs.mkdirTree('/work/bin');

    // Write project files into /work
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

    // Step 1: Run convimg if convimg.yaml is present
    if (files['convimg.yaml']) {
      logs.push('$ convimg');
      const code = await this.runTool('convimg', [], '/work', logs);
      if (code !== 0) {
        return { success: false, logs: logs.join('\n'), durationMs: performance.now() - start };
      }
    }

    // Collect C, C++, and ASM files under /work/src (plus generated sources)
    const cFiles = this.collectFiles('/work/src', ['.c']);
    const cxxFiles = this.collectFiles('/work/src', ['.cpp', '.cxx', '.cc']);
    const userAsmFiles = this.collectFiles('/work/src', ['.asm', '.s']);
    const asmFiles: string[] = [...userAsmFiles];

    // Step 2: Compile C/C++ -> eZ80 assembly (.s) via ez80-clang -cc1
    const baseCc1Args = [
      '-cc1',
      '-triple', 'ez80-none-elf',
      '-S',
      '-O2',
      '-ffunction-sections',
      '-fdata-sections',
      '-isystem', '/CEdev/include',
      '-I', '/work/src',
      '-D_EZ80',
      '-DNDEBUG',
    ];

    for (const src of cFiles) {
      const outAsm = this.toObjPath(src, '.s');
      logs.push(`$ ez80-clang ${src}`);
      const code = await this.runTool(
        'ez80-clang',
        [...baseCc1Args, '-std=c11', ...config.cflags, src, '-o', outAsm],
        '/work',
        logs
      );
      if (code !== 0) {
        return { success: false, logs: logs.join('\n'), durationMs: performance.now() - start };
      }
      asmFiles.push(outAsm);
    }

    for (const src of cxxFiles) {
      const outAsm = this.toObjPath(src, '.s');
      logs.push(`$ ez80-clang++ ${src}`);
      const code = await this.runTool(
        'ez80-clang',
        [
          ...baseCc1Args,
          '-isystem', '/CEdev/include/c++',
          '-std=c++17',
          '-fno-exceptions',
          '-fno-rtti',
          ...config.cxxflags,
          src,
          '-o', outAsm,
        ],
        '/work',
        logs
      );
      if (code !== 0) {
        return { success: false, logs: logs.join('\n'), durationMs: performance.now() - start };
      }
      asmFiles.push(outAsm);
    }

    // Step 3: Assemble all .s / .asm files -> ELF .o objects via z80-none-elf-as
    const objFiles: string[] = [];
    for (const asm of asmFiles) {
      const outObj = this.toObjPath(asm, '.o');
      logs.push(`$ z80-none-elf-as ${asm}`);
      const code = await this.runTool(
        'z80-none-elf-as',
        ['-march=ez80+full', '-I', '/CEdev/include', '-I', '/work/src', asm, '-o', outObj],
        '/work',
        logs
      );
      if (code !== 0) {
        return { success: false, logs: logs.join('\n'), durationMs: performance.now() - start };
      }
      objFiles.push(outObj);
    }

    // Step 4: Generate CRT / LibLoad init metadata object via cedev-obj
    const cedevObjOut = '/work/obj/_cedev_init.o';
    logs.push('$ cedev-obj');
    const objCode = await this.runTool(
      'cedev-obj',
      ['-o', cedevObjOut, ...objFiles],
      '/work',
      logs
    );
    if (objCode !== 0) {
      return { success: false, logs: logs.join('\n'), durationMs: performance.now() - start };
    }

    // Step 5: Link ELF binary via z80-none-elf-ld
    const elfOut = `/work/bin/${config.name}.elf`;
    logs.push(`$ z80-none-elf-ld -> ${elfOut}`);
    const ldCode = await this.runTool(
      'z80-none-elf-ld',
      [
        '-T', '/CEdev/meta/linker_script',
        '--gc-sections',
        '-L', '/CEdev/lib',
        '/CEdev/lib/crt/crt0.o',
        cedevObjOut,
        ...objFiles,
        '--start-group',
        '-lc', '-lcxx', '-lsoftfloat', '-lce',
        '--end-group',
        '-o', elfOut,
      ],
      '/work',
      logs
    );
    if (ldCode !== 0) {
      return { success: false, logs: logs.join('\n'), durationMs: performance.now() - start };
    }

    // Step 6: Package ELF into TI-84+ CE .8xp program via convbin
    const progOut = `/work/bin/${config.name}.8xp`;
    const convbinArgs = [
      '--iformat', 'elf',
      '--oformat', '8xp',
      '--input', elfOut,
      '--output', progOut,
      '--name', config.name,
    ];
    if (config.description) {
      convbinArgs.push('--description', config.description);
    }
    if (config.compressed) {
      convbinArgs.push('--compress', 'zx0');
    }

    logs.push(`$ convbin -> ${progOut}`);
    const binCode = await this.runTool('convbin', convbinArgs, '/work', logs);
    if (binCode !== 0) {
      return { success: false, logs: logs.join('\n'), durationMs: performance.now() - start };
    }

    return {
      success: true,
      program8xp: fs.readFile(progOut),
      logs: logs.join('\n'),
      durationMs: performance.now() - start,
    };
  }

  private toObjPath(srcPath: string, newExt: string): string {
    const base = srcPath.replace(/^\/work\/(src|obj)\//, '').replace(/\.[^.]+$/, '');
    const flatName = base.replace(/\//g, '__');
    return `/work/obj/${flatName}${newExt}`;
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
      } else if (exts.some((ext) => entry.toLowerCase().endsWith(ext))) {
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