export type BuildStage =
  | 'init'
  | 'assets'
  | 'compile'
  | 'assemble'
  | 'link'
  | 'package';

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface BuildResult {
  success: boolean;
  program8xp?: Uint8Array;
  appvars?: Record<string, Uint8Array>;
  logs: string;
  durationMs: number;
  cachedFiles: number;
  compiledFiles: number;
}

export type WorkerRequest =
  | { id: number; type: 'init'; wasmBaseUrl: string; sysrootUrl: string }
  | { id: number; type: 'build'; files: Record<string, Uint8Array | string> }
  | { id: number; type: 'clearCache' }
  | { id: number; type: 'listDir'; path: string }
  | { id: number; type: 'readFile'; path: string };

export type WorkerResponse =
  | { id: number; type: 'progress'; stage: BuildStage; detail: string }
  | { id: number; type: 'log'; level: 'info' | 'error'; text: string }
  | { id: number; type: 'initComplete' }
  | { id: number; type: 'buildComplete'; result: BuildResult }
  | { id: number; type: 'cacheCleared' }
  | { id: number; type: 'dirEntries'; entries: FsEntry[] }
  | { id: number; type: 'fileContent'; content: string }
  | { id: number; type: 'error'; message: string };