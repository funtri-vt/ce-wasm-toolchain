/// <reference lib="webworker" />
import { CeToolchainRunner } from './CeToolchainRunner';
import type { BuildStage, WorkerRequest, WorkerResponse } from './protocol';

let runner: CeToolchainRunner | null = null;

// In-memory object cache: maps normalized source path -> { hash, objectBytes }
const objectCache = new Map<string, { hash: string; obj: Uint8Array }>();

function post(msg: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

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

    if (req.type === 'build') {
      if (!runner) {
        throw new Error('Compiler worker not initialized. Send "init" first.');
      }

      // Pass objectCache and progress callback into runner.build()
      const onProgress = (stage: BuildStage, detail: string) => {
        post({ id: req.id, type: 'progress', stage, detail });
      };

      const result = await runner.build(req.files, {
        objectCache,
        hashSource,
        onProgress,
      });

      // Collect ArrayBuffers to transfer zero-copy back to the main thread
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
    const message = err instanceof Error ? err.message : String(err);
    post({ id: req.id, type: 'error', message });
  }
};