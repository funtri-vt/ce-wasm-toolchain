import type {
  BuildResult,
  BuildStage,
  FsEntry,
  WorkerRequest,
  WorkerResponse,
} from './protocol';

export interface BuildOptions {
  onProgress?: (stage: BuildStage, detail: string) => void;
  onLog?: (text: string) => void;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export class CeCompilerClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
      onProgress?: (stage: BuildStage, detail: string) => void;
      onLog?: (text: string) => void;
    }
  >();

  constructor() {
    this.worker = new Worker(
      new URL('./compiler.worker.ts', import.meta.url),
      { type: 'module' }
    );
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => this.handleMessage(e.data);
    this.worker.onerror = (err: ErrorEvent) => {
      const detail = err.message
        ? `${err.message} (${err.filename}:${err.lineno})`
        : 'Worker script failed to load or threw an uncaught error';
      for (const entry of this.pending.values()) {
        entry.reject(new Error(detail));
      }
      this.pending.clear();
    };
  }

  private handleMessage(msg: WorkerResponse): void {
    const entry = this.pending.get(msg.id);

    if (msg.type === 'log') {
      const target = entry ?? Array.from(this.pending.values()).pop();
      target?.onLog?.(msg.text);
      return;
    }

    if (!entry) return;

    if (msg.type === 'progress') {
      entry.onProgress?.(msg.stage, msg.detail);
      return;
    }

    this.pending.delete(msg.id);

    if (msg.type === 'error') {
      entry.reject(new Error(msg.message));
    } else if (msg.type === 'buildComplete') {
      entry.resolve(msg.result);
    } else if (msg.type === 'dirEntries') {
      entry.resolve(msg.entries);
    } else if (msg.type === 'fileContent') {
      entry.resolve(msg.content);
    } else {
      entry.resolve(undefined);
    }
  }

  private send<T>(
    req: DistributiveOmit<WorkerRequest, 'id'>,
    opts?: {
      onProgress?: (stage: BuildStage, detail: string) => void;
      onLog?: (text: string) => void;
    }
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress: opts?.onProgress,
        onLog: opts?.onLog,
      });
      this.worker.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  init(wasmBaseUrl = '/wasm', sysrootUrl = '/sysroot.tar', opts?: BuildOptions): Promise<void> {
    return this.send<void>({ type: 'init', wasmBaseUrl, sysrootUrl }, opts);
  }

  build(
    files: Record<string, Uint8Array | string>,
    opts?: BuildOptions
  ): Promise<BuildResult> {
    return this.send<BuildResult>({ type: 'build', files }, opts);
  }

  clearCache(): Promise<void> {
    return this.send<void>({ type: 'clearCache' });
  }

  listDir(path: string): Promise<FsEntry[]> {
    return this.send<FsEntry[]>({ type: 'listDir', path });
  }

  readSystemFile(path: string): Promise<string> {
    return this.send<string>({ type: 'readFile', path });
  }

  dispose(): void {
    this.worker.terminate();
    this.pending.clear();
  }
}