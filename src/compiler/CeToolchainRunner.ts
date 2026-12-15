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

  // Discovered dynamically from unpacked /CEdev/lib and /CEdev/meta
  private crtObjects: string[] = [];
  private libDirs: string[] = [];
  private libNames: string[] = [];
  private linkerScript = '/CEdev/meta/linker_script';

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
        const mod = await import(/* @vite-ignore */ `${this.wasmBaseUrl}/${tool}.js`);
        this.factories.set(tool, mod.default as ModuleFactory);

        const resp = await fetch(`${this.wasmBaseUrl}/${tool}.wasm`);
        if (!resp.ok) throw new Error(`Failed to fetch ${tool}.wasm (${resp.status})`);
        const wasmMod = await WebAssembly.compileStreaming(resp);
        this.compiledWasm.set(tool, wasmMod);
      })
    );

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

    const sysrootResp = await fetch(this.sysrootUrl);
    if (!sysrootResp.ok) throw new Error(`Failed to fetch ${this.sysrootUrl} (${sysrootResp.status})`);
    const sysrootTar = await sysrootResp.arrayBuffer();
    extractTarToFS(this.rootModule.FS, sysrootTar, '/CEdev');

    this.discoverSysrootArtifacts();
    this.initialized = true;
  }

  private discoverSysrootArtifacts(): void {
    const allLibs = this.collectFiles('/CEdev/lib', ['.o', '.a']);
    const dirSet = new Set<string>(['/CEdev/lib']);
    const names = new Set<string>();

    for (const fullPath of allLibs) {
      const dir = fullPath.slice(0, fullPath.lastIndexOf('/'));
      const file = fullPath.slice(fullPath.lastIndexOf('/') + 1);
      dirSet.add(dir);

      if (file === 'crt0.o') {
        this.crtObjects.push(fullPath);
      } else if (file.startsWith('lib') && file.endsWith('.a')) {
        names.add(file.slice(3, -2));
      }
    }

    this.libDirs = Array.from(dirSet);
    this.libNames = Array.from(names);

    const metaFiles = this.collectFiles('/CEdev/meta', ['']);
    const foundLd = metaFiles.find((f) => f.includes('linker_script'));
    if (foundLd) this.linkerScript = foundLd;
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

    // Compute combined digest of all project headers to invalidate cache on header edits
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
    const userAsmFiles = this.collectFiles('/work/src', ['.asm', '.s']);
    const objFiles: string[] = [];
    const asmToAssemble: string[] = [...userAsmFiles];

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

    // 2. Compile C & C++ sources (with optional SHA-256 object cache)
    const compileUnit = async (src: string, isCxx: boolean) => {
      const outObj = this.toObjPath(src, '.o');
      const flags = isCxx
        ? [...baseCc1Args, '-isystem', '/CEdev/include/c++', '-std=c++17', '-fno-exceptions', '-fno-rtti', ...config.cxxflags]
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
      for (const src of cFiles) await compileUnit(src, false);
      for (const src of cxxFiles) await compileUnit(src, true);

      // 3. Assemble standalone user .asm / .s files
      for (const asm of asmToAssemble) {
        opts.onProgress?.('assemble', `Assembling ${asm.replace('/work/', '')}...`);
        const outObj = this.toObjPath(asm, '.o');
        logs.push(`$ z80-none-elf-as ${asm}`);
        const code = await this.runTool(
          'z80-none-elf-as',
          ['-march=ez80+full', '-I', '/CEdev/include', '-I', '/work/src', asm, '-o', outObj],
          '/work',
          logs
        );
        if (code !== 0) throw new BuildAbortError();
        objFiles.push(outObj);
        compiledFiles++;
      }

      // 4. Generate CRT / LibLoad init object via cedev-obj
      opts.onProgress?.('link', 'Generating LibLoad metadata & linking ELF...');
      const cedevObjOut = '/work/obj/_cedev_init.o';
      logs.push('$ cedev-obj');
      const objCode = await this.runTool('cedev-obj', ['-o', cedevObjOut, ...objFiles], '/work', logs);
      if (objCode !== 0) throw new BuildAbortError();

      // 5. Link ELF via z80-none-elf-ld
      const elfOut = `/work/bin/${config.name}.elf`;
      const libDirFlags = this.libDirs.flatMap((d) => ['-L', d]);
      const libFlags = this.libNames.map((n) => `-l${n}`);

      logs.push(`$ z80-none-elf-ld -> ${elfOut}`);
      const ldCode = await this.runTool(
        'z80-none-elf-ld',
        [
          '-T', this.linkerScript,
          '--gc-sections',
          ...libDirFlags,
          ...this.crtObjects,
          cedevObjOut,
          ...objFiles,
          '--start-group',
          ...libFlags,
          '--end-group',
          '-o', elfOut,
        ],
        '/work',
        logs
      );
      if (ldCode !== 0) throw new BuildAbortError();

      // 6. Package into TI-84+ CE .8xp via convbin
      opts.onProgress?.('package', `Packaging ${config.name}.8xp...`);
      const progOut = `/work/bin/${config.name}.8xp`;
      const convbinArgs = [
        '--iformat', 'elf',
        '--oformat', '8xp',
        '--input', elfOut,
        '--output', progOut,
        '--name', config.name,
      ];
      if (config.description) convbinArgs.push('--description', config.description);
      if (config.compressed) convbinArgs.push('--compress', 'zx0');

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