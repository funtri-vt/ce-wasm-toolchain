export interface EmscriptenFS {
  mkdirTree(path: string): void;
  writeFile(path: string, data: Uint8Array | string): void;
  readFile(path: string): Uint8Array;
  readdir(path: string): string[];
  stat(path: string): { mode: number };
  isDir(mode: number): boolean;
  cwd(): string;
  chdir(path: string): void;
  mount(type: unknown, opts: Record<string, unknown>, mountpoint: string): void;
}

export function extractTarToFS(
  fs: EmscriptenFS,
  tarBuffer: ArrayBuffer,
  destRoot: string
): void {
  const bytes = new Uint8Array(tarBuffer);
  const decoder = new TextDecoder();
  let offset = 0;

  fs.mkdirTree(destRoot);

  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    // Two consecutive zero blocks mark end-of-archive
    if (header.every((b) => b === 0)) break;

    const rawName = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/, '');
    const sizeOctal = decoder.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const typeFlag = String.fromCharCode(header[156]);
    const prefix = decoder.decode(header.subarray(345, 500)).replace(/\0.*$/, '');

    const fullPath = `${destRoot}/${prefix ? `${prefix}/${rawName}` : rawName}`.replace(/\/+/g, '/');
    const fileSize = sizeOctal ? parseInt(sizeOctal, 8) : 0;
    offset += 512;

    if (typeFlag === '5' || fullPath.endsWith('/')) {
      fs.mkdirTree(fullPath.replace(/\/$/, ''));
    } else if (typeFlag === '0' || typeFlag === '\0') {
      const parentDir = fullPath.slice(0, fullPath.lastIndexOf('/'));
      if (parentDir) fs.mkdirTree(parentDir);
      fs.writeFile(fullPath, bytes.subarray(offset, offset + fileSize));
    }

    offset += Math.ceil(fileSize / 512) * 512;
  }
}