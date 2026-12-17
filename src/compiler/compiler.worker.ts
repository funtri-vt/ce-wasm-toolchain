/// <reference lib="webworker" />
import { CeToolchainRunner } from './CeToolchainRunner';
import type { BuildStage, WorkerRequest, WorkerResponse } from './protocol';

let runner: CeToolchainRunner | null = null;
let activeRequestId = 0;

const objectCache = new Map<string, { hash: string; obj: Uint8Array }>();

function post(msg: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    const errno = (err as { errno?: number }).errno;
    const header =
      errno !== undefined ? `${err.name} (errno ${errno}): ${err.message}` : `${err.name}: ${err.message}`;
    return err.stack ? `${header}\n${err.stack}` : header;
  }
  if (typeof err === 'object' && err !== null) {
    const obj = err as Record<string, unknown>;
    const parts: string[] = [];
    if (obj.name) parts.push(String(obj.name));
    if (obj.message) parts.push(String(obj.message));
    if (obj.errno !== undefined) parts.push(`(errno ${obj.errno})`);
    if (obj.status !== undefined) parts.push(`(exit status ${obj.status})`);
    if (parts.length > 0) return parts.join(': ');
    try {
      return JSON.stringify(obj, Object.getOwnPropertyNames(obj), 2);
    } catch {
      return Object.prototype.toString.call(err);
    }
  }
  return String(err);
}

// Forward Worker console.error / console.warn to the on-page Build Output pane
const origError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  origError(...args);
  post({
    id: activeRequestId,
    type: 'log',
    level: 'error',
    text: args.map((a) => (typeof a === 'string' ? a : formatError(a))).join(' '),
  });
};

export async function hashSource(
  content: Uint8Array | string,
  flags: string[]
): Promise<string> {
  const encoder = new TextEncoder();
  const body = typeof content === 'string' ? encoder.encode(content) : content;
  const flagBytes = encoder.encode(flags.join('\0'));

  const combined = new Uint8Array(body.byteLength + flagBytes.byteLength);
  combined.set(body, 0);
  combined.set(flagBytes, body.byteLength);

  const digest = await crypto.subtle.digest('SHA-256', combined);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  activeRequestId = req.id;

  try {
    if (req.type === 'init') {
      post({ id: req.id, type: 'progress', stage: 'init', detail: 'Loading WASM toolchain & sysroot...' });
      runner = new CeToolchainRunner(req.wasmBaseUrl, req.sysrootUrl);
      await runner.init();
      post({ id: req.id, type: 'initComplete' });
      return;
    }

    if (req.type === 'clearCache') {
      objectCache.clear();
      post({ id: req.id, type: 'cacheCleared' });
      return;
    }

    if (req.type === 'listDir') {
      if (!runner) throw new Error('Compiler worker not initialized.');
      const entries = await runner.listDirectory(req.path);
      post({ id: req.id, type: 'dirEntries', entries });
      return;
    }

    if (req.type === 'readFile') {
      if (!runner) throw new Error('Compiler worker not initialized.');
      const content = await runner.readSystemFile(req.path);
      post({ id: req.id, type: 'fileContent', content });
      return;
    }

    if (req.type === 'build') {
      if (!runner) {
        throw new Error('Compiler worker not initialized. Send "init" first.');
      }

      const onProgress = (stage: BuildStage, detail: string) => {
        post({ id: req.id, type: 'progress', stage, detail });
      };

      const result = await runner.build(req.files, {
        objectCache,
        hashSource,
        onProgress,
      });

      const transfers: Transferable[] = [];
      if (result.program8xp) {
        transfers.push(result.program8xp.buffer);
      }
      if (result.appvars) {
        for (const buf of Object.values(result.appvars)) {
          transfers.push(buf.buffer);
        }
      }

      post({ id: req.id, type: 'buildComplete', result }, transfers);
    }
  } catch (err: unknown) {
    post({ id: req.id, type: 'error', message: formatError(err) });
  }
};