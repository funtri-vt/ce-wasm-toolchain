import { CeCompilerClient } from './compiler/CeCompilerClient';

const DEFAULT_MAKEFILE = `
NAME = HELLO
DESCRIPTION = Built in WASM Web IDE
COMPRESSED = YES
`.trim();

const DEFAULT_MAIN_C = `
#include <ti/screen.h>
#include <ti/getcsc.h>

int main(void) {
    os_ClrHome();
    os_PutStrFull("Hello from WASM!");
    while (!os_GetCSC());
    return 0;
}
`.trim();

const editor = document.getElementById('editor') as HTMLTextAreaElement;
const logsEl = document.getElementById('logs') as HTMLPreElement;
const statusEl = document.getElementById('status') as HTMLSpanElement;
const buildBtn = document.getElementById('buildBtn') as HTMLButtonElement;
const downloadBtn = document.getElementById('downloadBtn') as HTMLButtonElement;

editor.value = DEFAULT_MAIN_C;

const compiler = new CeCompilerClient();
let latest8xp: Uint8Array | null = null;

async function boot() {
  try {
    await compiler.init('/wasm', '/sysroot.tar', {
      onProgress: (_stage, detail) => {
        statusEl.textContent = detail;
      },
      onLog: (text) => {
        logsEl.textContent += `${text}\n`;
      },
    });
    statusEl.textContent = 'Ready';
    buildBtn.disabled = false;
  } catch (err) {
    statusEl.textContent = 'Init failed';
    logsEl.textContent += `${err instanceof Error ? err.message : String(err)}\n`;
  }
}

buildBtn.addEventListener('click', async () => {
  buildBtn.disabled = true;
  downloadBtn.disabled = true;
  logsEl.textContent = '';

  try {
    const res = await compiler.build(
      {
        Makefile: DEFAULT_MAKEFILE,
        'src/main.c': editor.value,
      },
      {
        onProgress: (_stage, detail) => {
          statusEl.textContent = detail;
        },
      }
    );

    logsEl.textContent = res.logs || '(no output)';

    if (res.success && res.program8xp) {
      latest8xp = res.program8xp;
      downloadBtn.disabled = false;
      statusEl.textContent = `Built HELLO.8xp (${res.program8xp.byteLength} bytes) in ${Math.round(res.durationMs)} ms`;
    } else {
      latest8xp = null;
      statusEl.textContent = `Build failed (${Math.round(res.durationMs)} ms)`;
    }
  } catch (err) {
    statusEl.textContent = 'Worker error';
    logsEl.textContent = String(err);
  } finally {
    buildBtn.disabled = false;
  }
});

downloadBtn.addEventListener('click', () => {
  if (!latest8xp) return;
  const blob = new Blob([latest8xp], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'HELLO.8xp';
  a.click();
  URL.revokeObjectURL(url);
});

boot();