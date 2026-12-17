import { CeCompilerClient } from './compiler/CeCompilerClient';
import { registerSW } from 'virtual:pwa-register';
import { highlightCode } from './syntaxHighlight';
import type { FsEntry } from './compiler/protocol';


const encoder = new TextEncoder();
const decoder = new TextDecoder();

type WorkspaceFiles = Map<string, Uint8Array>;

interface PersistedWorkspace {
  files: Record<string, Uint8Array>;
  openTabs: string[];
  activeFile: string;
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']);

function getExt(path: string): string {
  const idx = path.lastIndexOf('.');
  return idx === -1 ? '' : path.slice(idx + 1).toLowerCase();
}

function isImageFile(path: string): boolean {
  return IMAGE_EXTS.has(getExt(path));
}

function isBinaryFile(path: string, data: Uint8Array): boolean {
  if (isImageFile(path) || ['8xp', '8xv', 'bin', 'o', 'obj', 'bc'].includes(getExt(path))) {
    return true;
  }
  const sample = data.subarray(0, 512);
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true;
  }
  return false;
}

function parseProgramName(makefile?: Uint8Array): string {
  if (!makefile) return 'PROGRAM';
  const text = decoder.decode(makefile);
  const match = text.match(/^\s*NAME\s*[:?]?=\s*([A-Za-z0-9_]+)/m);
  return match ? match[1] : 'PROGRAM';
}

// --- IndexedDB Persistence ---
const DB_NAME = 'ce-wasm-ide';
const STORE_NAME = 'workspace';

function openWorkspaceDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveWorkspaceToDB(state: PersistedWorkspace): Promise<void> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(state, 'current');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Failed to persist workspace:', err);
  }
}

async function loadWorkspaceFromDB(): Promise<PersistedWorkspace | null> {
  try {
    const db = await openWorkspaceDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get('current');
      req.onsuccess = () => resolve((req.result as PersistedWorkspace) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

// --- Starter Templates ---
async function createStarterSpritePng(): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 16, 16);
  ctx.fillStyle = '#0066ff';
  ctx.fillRect(2, 2, 12, 12);
  ctx.fillStyle = '#ffcc00';
  ctx.fillRect(5, 5, 6, 6);

  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

async function getTemplateFiles(name: string): Promise<WorkspaceFiles> {
  const map: WorkspaceFiles = new Map();

  if (name === 'graphx') {
    map.set(
      'Makefile',
      encoder.encode(`NAME = GFXDEMO\nDESCRIPTION = Graphx + Convimg Demo\nCOMPRESSED = YES\n`)
    );
    map.set(
      'gfx/convimg.yaml',
      encoder.encode(
        [
          'palettes:',
          '  - name: global_palette',
          '    fixed-entries:',
          '      - color: {index: 0, r: 255, g: 255, b: 255}',
          '      - color: {index: 1, r: 0, g: 0, b: 0}',
          '    images: automatic',
          '',
          'converts:',
          '  - name: sprites',
          '    palette: global_palette',
          '    transparent-color-index: 0',
          '    images:',
          '      - player.png',
          '',
          'outputs:',
          '  - type: c',
          '    include-file: gfx.h',
          '    palettes:',
          '      - global_palette',
          '    converts:',
          '      - sprites',
          '',
        ].join('\n')
      )
    );
    map.set('gfx/player.png', await createStarterSpritePng());
    map.set(
      'src/main.c',
      encoder.encode(
        [
          '#include <graphx.h>',
          '#include <keypadc.h>',
          '#include "gfx.h"',
          '',
          'int main(void) {',
          '    int x = 152, y = 112;',
          '    gfx_Begin();',
          '    gfx_SetDrawBuffer();',
          '    gfx_SetPalette(global_palette, sizeof_global_palette, 0);',
          '',
          '    do {',
          '        kb_Scan();',
          '        if (kb_Data[7] & kb_Left)  x -= 2;',
          '        if (kb_Data[7] & kb_Right) x += 2;',
          '        if (kb_Data[7] & kb_Up)    y -= 2;',
          '        if (kb_Data[7] & kb_Down)  y += 2;',
          '',
          '        gfx_FillScreen(1);',
          '        gfx_TransparentSprite(player, x, y);',
          '        gfx_SwapDraw();',
          '    } while (!(kb_Data[6] & kb_Clear));',
          '',
          '    gfx_End();',
          '    return 0;',
          '}',
          '',
        ].join('\n')
      )
    );
    return map;
  }

  if (name === 'asm') {
    map.set(
      'Makefile',
      encoder.encode(`NAME = ASMDEMO\nDESCRIPTION = C + eZ80 Assembly\nCOMPRESSED = YES\n`)
    );
    map.set(
      'src/fast_math.h',
      encoder.encode(`#ifndef FAST_MATH_H\n#define FAST_MATH_H\n\nint add_numbers(int a, int b);\n\n#endif\n`)
    );
    map.set(
      'src/fast_math.s',
      encoder.encode(
        [
          '\t.assume adl=1',
          '\t.section .text',
          '\t.global _add_numbers',
          '_add_numbers:',
          '\tpop de',
          '\tpop hl',
          '\tpop bc',
          '\tpush bc',
          '\tpush hl',
          '\tpush de',
          '\tadd hl, bc',
          '\tret',
          '',
        ].join('\n')
      )
    );
    map.set(
      'src/main.c',
      encoder.encode(
        [
          '#include <stdio.h>',
          '#include <ti/screen.h>',
          '#include <ti/getcsc.h>',
          '#include "fast_math.h"',
          '',
          'int main(void) {',
          '    char buf[32];',
          '    int sum = add_numbers(19, 23);',
          '    os_ClrHome();',
          '    sprintf(buf, "eZ80 asm 19+23 = %d", sum);',
          '    os_PutStrFull(buf);',
          '    while (!os_GetCSC());',
          '    return 0;',
          '}',
          '',
        ].join('\n')
      )
    );
    return map;
  }

  // Default: hello
  map.set(
    'Makefile',
    encoder.encode(`NAME = HELLO\nDESCRIPTION = Built in WASM Web IDE\nCOMPRESSED = YES\n`)
  );
  map.set(
    'src/main.c',
    encoder.encode(
      [
        '#include <ti/screen.h>',
        '#include <ti/getcsc.h>',
        '',
        'int main(void) {',
        '    os_ClrHome();',
        '    os_PutStrFull("Hello from WASM!");',
        '    while (!os_GetCSC());',
        '    return 0;',
        '}',
        '',
      ].join('\n')
    )
  );
  return map;
}

// --- DOM References ---
const fileTreeEl = document.getElementById('fileTree') as HTMLDivElement;
const sysTreeEl = document.getElementById('sysTree') as HTMLDivElement;
const refreshSysFsBtn = document.getElementById('refreshSysFsBtn') as HTMLButtonElement;
const highlightLayerEl = document.getElementById('highlightLayer') as HTMLPreElement;
const highlightCodeEl = document.getElementById('highlightCode') as HTMLElement;
const docsBtn = document.getElementById('docsBtn') as HTMLButtonElement;
const tabBarEl = document.getElementById('tabBar') as HTMLDivElement;
const editorEl = document.getElementById('editor') as HTMLTextAreaElement;
const lineNumbersEl = document.getElementById('lineNumbers') as HTMLDivElement;
const imagePreviewEl = document.getElementById('imagePreview') as HTMLDivElement;
const previewImgEl = document.getElementById('previewImg') as HTMLImageElement;
const previewMetaEl = document.getElementById('previewMeta') as HTMLDivElement;
const activePathLabel = document.getElementById('activePathLabel') as HTMLSpanElement;
const cursorMeta = document.getElementById('cursorMeta') as HTMLSpanElement;

const logsEl = document.getElementById('logs') as HTMLPreElement;
const diagnosticsEl = document.getElementById('diagnostics') as HTMLDivElement;
const statusEl = document.getElementById('status') as HTMLSpanElement;
const buildBtn = document.getElementById('buildBtn') as HTMLButtonElement;
const downloadBtn = document.getElementById('downloadBtn') as HTMLButtonElement;
const appvarDownloadsEl = document.getElementById('appvarDownloads') as HTMLDivElement;

const templateSelect = document.getElementById('templateSelect') as HTMLSelectElement;
const loadTemplateBtn = document.getElementById('loadTemplateBtn') as HTMLButtonElement;
const newFileBtn = document.getElementById('newFileBtn') as HTMLButtonElement;
const newFolderBtn = document.getElementById('newFolderBtn') as HTMLButtonElement;
const uploadBtn = document.getElementById('uploadBtn') as HTMLButtonElement;
const fileUploadInput = document.getElementById('fileUploadInput') as HTMLInputElement;
const exportZipBtn = document.getElementById('exportZipBtn') as HTMLButtonElement;
const importZipBtn = document.getElementById('importZipBtn') as HTMLButtonElement;
const projectImportInput = document.getElementById('projectImportInput') as HTMLInputElement;
const clearLogsBtn = document.getElementById('clearLogsBtn') as HTMLButtonElement;

// --- Workspace State ---
let files: WorkspaceFiles = new Map();
let openTabs: string[] = [];
let activeFile = 'src/main.c';
const collapsedDirs = new Set<string>();
const emptyDirs = new Set<string>();
const isVfsPath = (path: string): boolean => path.startsWith('/');
const sysExpandedDirs = new Set<string>();
const sysDirCache = new Map<string, FsEntry[]>();
const sysFileCache = new Map<string, string>();

let latest8xp: { name: string; bytes: Uint8Array } | null = null;
let previewObjectUrl: string | null = null;
let persistTimer: number | null = null;

function schedulePersist(): void {
  if (persistTimer !== null) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    const serialized: Record<string, Uint8Array> = {};
    for (const [k, v] of files.entries()) serialized[k] = v;
    const savedTabs = openTabs.filter((p) => !isVfsPath(p));
    const savedActive = isVfsPath(activeFile) ? (savedTabs[0] ?? 'src/main.c') : activeFile;
    saveWorkspaceToDB({ files: serialized, openTabs: savedTabs, activeFile: savedActive });
  }, 300);
}

function updateLineNumbers(): void {
  const lineCount = editorEl.value.split('\n').length;
  let html = '';
  for (let i = 1; i <= lineCount; i++) html += `${i}\n`;
  lineNumbersEl.textContent = html;
}

function updateSyntaxHighlight(): void {
  highlightCodeEl.innerHTML = highlightCode(activeFile, editorEl.value);
}

function updateCursorMeta(): void {
  const pos = editorEl.selectionStart;
  const before = editorEl.value.slice(0, pos);
  const lines = before.split('\n');
  const ln = lines.length;
  const col = lines[lines.length - 1].length + 1;
  const bytes = isVfsPath(activeFile) ? encoder.encode(editorEl.value).byteLength : (files.get(activeFile)?.byteLength ?? 0)
  cursorMeta.textContent = `Ln ${ln}, Col ${col}  |  ${bytes} B`;
}

// --- Tree Rendering ---
interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: Map<string, TreeNode>;
}

function buildTree(): TreeNode {
  const root: TreeNode = { name: '', path: '', isDir: true, children: new Map() };

  const insertPath = (fullPath: string, isDirOnly: boolean) => {
    const parts = fullPath.split('/').filter(Boolean);
    let curr = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const subPath = parts.slice(0, i + 1).join('/');
      const isDir = isDirOnly || i < parts.length - 1;
      if (!curr.children.has(part)) {
        curr.children.set(part, { name: part, path: subPath, isDir, children: new Map() });
      }
      curr = curr.children.get(part)!;
    }
  };

  for (const dir of emptyDirs) insertPath(dir, true);
  for (const filePath of files.keys()) insertPath(filePath, false);
  return root;
}

function renderFileTree(): void {
  fileTreeEl.innerHTML = '';
  const root = buildTree();

  const renderNode = (node: TreeNode, depth: number) => {
    const sorted = Array.from(node.children.values()).sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const child of sorted) {
      const row = document.createElement('div');
      row.className = 'tree-row' + (!child.isDir && child.path === activeFile ? ' active' : '');
      row.style.paddingLeft = `${0.55 + depth * 0.85}rem`;

      const icon = document.createElement('span');
      if (child.isDir) {
        icon.textContent = collapsedDirs.has(child.path) ? '▸' : '▾';
      } else {
        icon.textContent = isImageFile(child.path) ? '🖼' : '📄';
      }

      const label = document.createElement('span');
      label.className = 'tree-label';
      label.textContent = child.name;
      label.title = child.path;

      row.append(icon, label);

      if (!child.isDir) {
        const ext = getExt(child.path).toUpperCase();
        if (ext) {
          const badge = document.createElement('span');
          badge.className = 'tree-badge';
          badge.textContent = ext;
          row.appendChild(badge);
        }
      }

      const actions = document.createElement('div');
      actions.className = 'tree-row-actions';

      if (child.isDir) {
        const addBtn = document.createElement('button');
        addBtn.textContent = '+';
        addBtn.title = 'New file in folder';
        addBtn.onclick = (e) => {
          e.stopPropagation();
          createNewFile(child.path);
        };
        actions.appendChild(addBtn);
      } else {
        const renBtn = document.createElement('button');
        renBtn.textContent = '✎';
        renBtn.title = 'Rename';
        renBtn.onclick = (e) => {
          e.stopPropagation();
          renameFile(child.path);
        };
        actions.appendChild(renBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.textContent = '✕';
      delBtn.title = 'Delete';
      delBtn.onclick = (e) => {
        e.stopPropagation();
        deletePath(child.path, child.isDir);
      };
      actions.appendChild(delBtn);

      row.appendChild(actions);

      row.onclick = () => {
        if (child.isDir) {
          if (collapsedDirs.has(child.path)) collapsedDirs.delete(child.path);
          else collapsedDirs.add(child.path);
          renderFileTree();
        } else {
          openFile(child.path);
        }
      };

      fileTreeEl.appendChild(row);
      if (child.isDir && !collapsedDirs.has(child.path)) {
        renderNode(child, depth + 1);
      }
    }
  };

  renderNode(root, 0);
}

async function toggleSysDir(dirPath: string): Promise<void> {
  if (sysExpandedDirs.has(dirPath)) {
    sysExpandedDirs.delete(dirPath);
    renderSysTree();
    return;
  }
  if (!sysDirCache.has(dirPath)) {
    sysDirCache.set(dirPath, await compiler.listDir(dirPath));
  }
  sysExpandedDirs.add(dirPath);
  renderSysTree();
}

function renderSysTree(): void {
  sysTreeEl.innerHTML = '';
  const roots: FsEntry[] = [
    { name: 'CEdev', path: '/CEdev', isDir: true },
    { name: 'work', path: '/work', isDir: true },
  ];

  const renderEntries = (entries: FsEntry[], depth: number) => {
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'tree-row' + (!entry.isDir && entry.path === activeFile ? ' active' : '');
      row.style.paddingLeft = `${0.55 + depth * 0.85}rem`;

      const icon = document.createElement('span');
      icon.textContent = entry.isDir
        ? (sysExpandedDirs.has(entry.path) ? '▾' : '▸')
        : '📄';

      const label = document.createElement('span');
      label.className = 'tree-label';
      label.textContent = entry.name;
      label.title = entry.path;

      row.append(icon, label);
      row.onclick = () => {
        if (entry.isDir) void toggleSysDir(entry.path);
        else void openFile(entry.path);
      };

      sysTreeEl.appendChild(row);
      if (entry.isDir && sysExpandedDirs.has(entry.path)) {
        renderEntries(sysDirCache.get(entry.path) ?? [], depth + 1);
      }
    }
  };

  renderEntries(roots, 0);
}

// --- Tabs & Editor Switching ---
function renderTabs(): void {
  tabBarEl.innerHTML = '';
  for (const path of openTabs) {
    if (!files.has(path) && !isVfsPath(path)) continue;
    const tab = document.createElement('div');
    tab.className = 'tab' + (path === activeFile ? ' active' : '');
    tab.title = path;

    const title = document.createElement('span');
    title.textContent = path.split('/').pop() ?? path;

    const close = document.createElement('span');
    close.className = 'tab-close';
    close.textContent = '×';
    close.onclick = (e) => {
      e.stopPropagation();
      closeTab(path);
    };

    tab.append(title, close);
    tab.onclick = () => openFile(path);
    tabBarEl.appendChild(tab);
  }
}

async function openFile(path: string, lineToJump?: number): Promise<void> {
  const isVfs = isVfsPath(path);
  let textContent: string | null = null;
  let data: Uint8Array | undefined;

  if (isVfs) {
    if (/\.(?:a|lib|o|obj|bc|8xp|8xv|bin|png|wasm)$/i.test(path)) {
      activeFile = path;
      if (!openTabs.includes(path)) openTabs.push(path);
      activePathLabel.textContent = `${path} (read-only)`;
      const editorStackEl = editorEl.parentElement as HTMLDivElement;
      editorStackEl.style.display = 'none';
      lineNumbersEl.style.display = 'none';
      imagePreviewEl.style.display = 'flex';
      previewImgEl.removeAttribute('src');
      previewMetaEl.textContent = `Compiled/binary VFS artifact (${path})`;
      cursorMeta.textContent = 'VFS Binary';
      renderTabs();
      renderFileTree();
      renderSysTree();
      return;
    }
    textContent = sysFileCache.get(path) ?? null;
    if (textContent === null) {
      textContent = await compiler.readSystemFile(path);
      sysFileCache.set(path, textContent);
    }
  } else {
    data = files.get(path);
    if (!data) return;
  }

  activeFile = path;
  if (!openTabs.includes(path)) openTabs.push(path);
  activePathLabel.textContent = isVfs ? `${path} (read-only)` : path;

  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }

  const editorStackEl = editorEl.parentElement as HTMLDivElement;

  if (!isVfs && data && isImageFile(path)) {
    editorStackEl.style.display = 'none';
    lineNumbersEl.style.display = 'none';
    imagePreviewEl.style.display = 'flex';

    const blob = new Blob([new Uint8Array(data)], { type: `image/${getExt(path)}` });
    previewObjectUrl = URL.createObjectURL(blob);
    previewImgEl.src = previewObjectUrl;
    previewImgEl.onload = () => {
      previewMetaEl.textContent = `${path} — ${previewImgEl.naturalWidth}×${previewImgEl.naturalHeight} px (${data.byteLength} bytes)`;
    };
    cursorMeta.textContent = `Binary Asset  |  ${data.byteLength} B`;
  } else if (!isVfs && data && isBinaryFile(path, data)) {
    editorStackEl.style.display = 'none';
    lineNumbersEl.style.display = 'none';
    imagePreviewEl.style.display = 'flex';
    previewImgEl.removeAttribute('src');
    previewMetaEl.textContent = `Binary file (${data.byteLength} bytes)`;
    cursorMeta.textContent = `Binary  |  ${data.byteLength} B`;
  } else {
    imagePreviewEl.style.display = 'none';
    editorStackEl.style.display = 'block';
    lineNumbersEl.style.display = 'block';
    editorEl.readOnly = isVfs;
    editorEl.value = isVfs ? (textContent ?? '') : decoder.decode(data!);
    updateSyntaxHighlight();
    updateLineNumbers();
    updateCursorMeta();

    if (lineToJump && lineToJump > 0) {
      const lines = editorEl.value.split('\n');
      let offset = 0;
      for (let i = 0; i < Math.min(lineToJump - 1, lines.length); i++) {
        offset += lines[i].length + 1;
      }
      editorEl.focus();
      editorEl.setSelectionRange(offset, offset + (lines[lineToJump - 1]?.length ?? 0));
      editorEl.scrollTop = Math.max(0, (lineToJump - 5) * 20);
      highlightLayerEl.scrollTop = editorEl.scrollTop;
      lineNumbersEl.scrollTop = editorEl.scrollTop;
      updateCursorMeta();
    }
  }

  renderTabs();
  renderFileTree();
  renderSysTree();
  schedulePersist();
}

function closeTab(path: string): void {
  openTabs = openTabs.filter((t) => t !== path);
  if (activeFile === path) {
    const next = openTabs[openTabs.length - 1] ?? Array.from(files.keys())[0];
    if (next) openFile(next);
  } else {
    renderTabs();
  }
  schedulePersist();
}

// --- File Operations ---
function createNewFile(folderPrefix = 'src'): void {
  const suggested = folderPrefix ? `${folderPrefix}/new_file.c` : 'new_file.c';
  const input = window.prompt('New file path (e.g. src/player.c, src/player.h, src/routine.s):', suggested);
  if (!input) return;
  const clean = input.trim().replace(/^\/+/, '');
  if (!clean) return;
  if (!files.has(clean)) {
    files.set(clean, new Uint8Array());
  }
  openFile(clean);
}

function createNewFolder(): void {
  const input = window.prompt('New folder path (e.g. gfx or src/utils):', 'gfx');
  if (!input) return;
  const clean = input.trim().replace(/^\/+|\/+$/g, '');
  if (!clean) return;
  emptyDirs.add(clean);
  renderFileTree();
}

function renameFile(oldPath: string): void {
  const input = window.prompt('Rename file to:', oldPath);
  if (!input) return;
  const newPath = input.trim().replace(/^\/+/, '');
  if (!newPath || newPath === oldPath || !files.has(oldPath)) return;
  const content = files.get(oldPath)!;
  files.delete(oldPath);
  files.set(newPath, content);
  openTabs = openTabs.map((t) => (t === oldPath ? newPath : t));
  if (activeFile === oldPath) activeFile = newPath;
  openFile(activeFile);
}

function deletePath(targetPath: string, isDir: boolean): void {
  if (!window.confirm(`Delete ${targetPath}?`)) return;
  if (isDir) {
    emptyDirs.delete(targetPath);
    for (const k of Array.from(files.keys())) {
      if (k === targetPath || k.startsWith(`${targetPath}/`)) {
        files.delete(k);
        openTabs = openTabs.filter((t) => t !== k);
      }
    }
  } else {
    files.delete(targetPath);
    openTabs = openTabs.filter((t) => t !== targetPath);
  }
  const fallback = openTabs[openTabs.length - 1] ?? Array.from(files.keys())[0];
  if (fallback) openFile(fallback);
  else {
    renderTabs();
    renderFileTree();
  }
  schedulePersist();
}

// --- Compiler Diagnostics Parser ---
function renderDiagnostics(logs: string): void {
  diagnosticsEl.innerHTML = '';
  const regex = /^(?:\/work\/)?([^\s:]+):(\d+):(\d+):\s*(error|warning|fatal error):\s*(.+)$/gm;
  const matches: Array<{ file: string; line: number; col: number; kind: string; msg: string }> = [];

  let m: RegExpExecArray | null;
  while ((m = regex.exec(logs)) !== null) {
    matches.push({
      file: m[1],
      line: Number(m[2]),
      col: Number(m[3]),
      kind: m[4],
      msg: m[5],
    });
  }

  if (matches.length === 0) {
    diagnosticsEl.style.display = 'none';
    return;
  }

  diagnosticsEl.style.display = 'block';
  for (const d of matches) {
    const item = document.createElement('div');
    item.className = `diag-item ${d.kind.includes('error') ? 'diag-error' : 'diag-warning'}`;
    item.textContent = `${d.file}:${d.line}:${d.col} — ${d.kind}: ${d.msg}`;
    item.onclick = () => {
      if (files.has(d.file)) openFile(d.file, d.line);
    };
    diagnosticsEl.appendChild(item);
  }
}

// --- Editor Events ---
editorEl.addEventListener('input', () => {
  if (isVfsPath(activeFile)) return;
  files.set(activeFile, encoder.encode(editorEl.value));
  updateSyntaxHighlight();
  updateLineNumbers();
  updateCursorMeta();
  schedulePersist();
});

editorEl.addEventListener('scroll', () => {
  lineNumbersEl.scrollTop = editorEl.scrollTop;
  highlightLayerEl.scrollTop = editorEl.scrollTop;
  highlightLayerEl.scrollLeft = editorEl.scrollLeft;
});

editorEl.addEventListener('click', updateCursorMeta);
editorEl.addEventListener('keyup', updateCursorMeta);

editorEl.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    const start = editorEl.selectionStart;
    const end = editorEl.selectionEnd;
    editorEl.value = editorEl.value.slice(0, start) + '    ' + editorEl.value.slice(end);
    editorEl.selectionStart = editorEl.selectionEnd = start + 4;
    editorEl.dispatchEvent(new Event('input'));
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    if (!buildBtn.disabled) buildBtn.click();
  }
});

// --- Toolbar & File Upload Actions ---
newFileBtn.addEventListener('click', () => createNewFile('src'));
newFolderBtn.addEventListener('click', createNewFolder);
clearLogsBtn.addEventListener('click', () => {
  logsEl.textContent = '';
  diagnosticsEl.style.display = 'none';
});

uploadBtn.addEventListener('click', () => fileUploadInput.click());
fileUploadInput.addEventListener('change', async () => {
  const selected = fileUploadInput.files;
  if (!selected || selected.length === 0) return;
  const folder = window.prompt('Upload into folder (leave blank for root, or enter src / gfx):', 'gfx') ?? '';
  const prefix = folder.trim().replace(/^\/+|\/+$/g, '');

  let lastUploaded = '';
  for (const file of Array.from(selected)) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const dest = prefix ? `${prefix}/${file.name}` : file.name;
    files.set(dest, buf);
    lastUploaded = dest;
  }
  fileUploadInput.value = '';
  if (lastUploaded) openFile(lastUploaded);
});

loadTemplateBtn.addEventListener('click', async () => {
  if (!window.confirm('Replace current workspace files with this starter template?')) return;
  files = await getTemplateFiles(templateSelect.value);
  emptyDirs.clear();
  openTabs = Array.from(files.keys()).filter((p) => !isImageFile(p));
  openFile(files.has('src/main.c') ? 'src/main.c' : openTabs[0]);
});

exportZipBtn.addEventListener('click', () => {
  const bundle: Record<string, number[]> = {};
  for (const [k, v] of files.entries()) bundle[k] = Array.from(v);
  const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${parseProgramName(files.get('Makefile')).toLowerCase()}-project.json`;
  a.click();
  URL.revokeObjectURL(url);
});

importZipBtn.addEventListener('click', () => projectImportInput.click());
projectImportInput.addEventListener('change', async () => {
  const file = projectImportInput.files?.[0];
  if (!file) return;
  const parsed = JSON.parse(await file.text()) as Record<string, number[]>;
  files = new Map(Object.entries(parsed).map(([k, arr]) => [k, new Uint8Array(arr)]));
  emptyDirs.clear();
  openTabs = Array.from(files.keys()).filter((p) => !isImageFile(p));
  const first = files.has('src/main.c') ? 'src/main.c' : openTabs[0];
  if (first) openFile(first);
  projectImportInput.value = '';
});

docsBtn.addEventListener('click', () => {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  window.open(`${base}/docs/index.html`, '_blank', 'noopener');
});

refreshSysFsBtn.addEventListener('click', async () => {
  sysDirCache.clear();
  sysFileCache.clear();
  for (const dir of Array.from(sysExpandedDirs)) {
    sysDirCache.set(dir, await compiler.listDir(dir));
  }
  renderSysTree();
});

// --- Build & Download ---
const compiler = new CeCompilerClient();

function triggerDownload(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

buildBtn.addEventListener('click', async () => {
  buildBtn.disabled = true;
  downloadBtn.disabled = true;
  appvarDownloadsEl.innerHTML = '';
  diagnosticsEl.style.display = 'none';
  logsEl.textContent = '';

  const progName = parseProgramName(files.get('Makefile'));
  const payload: Record<string, Uint8Array> = {};
  for (const [k, v] of files.entries()) payload[k] = v;

  try {
    const res = await compiler.build(payload, {
      onProgress: (_stage, detail) => {
        statusEl.textContent = detail;
      },
    });
    
    for (const k of Array.from(sysDirCache.keys())) {
      if (k === '/work' || k.startsWith('/work/')) sysDirCache.delete(k);
    }
    for (const k of Array.from(sysFileCache.keys())) {
      if (k.startsWith('/work/')) sysFileCache.delete(k);
    }
    for (const dir of Array.from(sysExpandedDirs)) {
      if (dir === '/work' || dir.startsWith('/work/')) {
        sysDirCache.set(dir, await compiler.listDir(dir));
      }
    }
    renderSysTree();

    logsEl.textContent = res.logs || '(no output)';
    renderDiagnostics(res.logs || '');

    if (res.success && res.program8xp) {
      latest8xp = { name: `${progName}.8xp`, bytes: res.program8xp };
      downloadBtn.textContent = `Download ${progName}.8xp`;
      downloadBtn.disabled = false;

      if (res.appvars) {
        for (const [avName, avBytes] of Object.entries(res.appvars)) {
          const btn = document.createElement('button');
          btn.className = 'secondary';
          btn.textContent = `Download ${avName}`;
          btn.onclick = () => triggerDownload(avBytes, avName);
          appvarDownloadsEl.appendChild(btn);
        }
      }

      statusEl.textContent = `Built ${progName}.8xp (${res.program8xp.byteLength} B) in ${Math.round(res.durationMs)} ms`;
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
  if (latest8xp) triggerDownload(latest8xp.bytes, latest8xp.name);
});

let isOfflineReady = false;

// --- Boot ---
async function boot() {
  const saved = await loadWorkspaceFromDB();
  if (saved && Object.keys(saved.files).length > 0) {
    files = new Map(Object.entries(saved.files));
    openTabs = saved.openTabs.filter((p) => files.has(p));
    activeFile = files.has(saved.activeFile) ? saved.activeFile : (openTabs[0] ?? Array.from(files.keys())[0]);
  } else {
    files = await getTemplateFiles('hello');
    openTabs = ['Makefile', 'src/main.c'];
    activeFile = 'src/main.c';
  }
  openFile(activeFile);

  try {
    const base = import.meta.env.BASE_URL.replace(/\/$/, '');
    await compiler.init(`${base}/wasm`, `${base}/sysroot.tar`, {
      onProgress: (_stage, detail) => {
        statusEl.textContent = detail;
      },
      onLog: (text) => {
        logsEl.textContent += `${text}\n`;
      },
    });
    statusEl.textContent = isOfflineReady ? 'Ready (Offline cached)' : 'Ready';
    buildBtn.disabled = false;
    sysExpandedDirs.add('/CEdev'); sysDirCache.set('/CEdev', await compiler.listDir('/CEdev')); renderSysTree();
  } catch (err) {
    statusEl.textContent = 'Init failed';
    logsEl.textContent += `${err instanceof Error ? err.message : String(err)}\n`;
  }
}

// --- PWA Service Worker & Install Prompt ---
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const installBtn = document.getElementById('installBtn') as HTMLButtonElement | null;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e as BeforeInstallPromptEvent;
  if (installBtn) installBtn.hidden = false;
});

installBtn?.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  await deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installBtn.hidden = true;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if (installBtn) installBtn.hidden = true;
});

registerSW({
  immediate: true,
  onOfflineReady() {
    isOfflineReady = true;
    if (statusEl.textContent === 'Ready') {
      statusEl.textContent = 'Ready (Offline cached)';
    }
  },
});

boot();