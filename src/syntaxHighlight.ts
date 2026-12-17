function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double',
  'else', 'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long',
  'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'struct',
  'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while', 'bool',
  'true', 'false', 'nullptr', 'class', 'namespace', 'template', 'typename', 'using',
  'public', 'private', 'protected', 'virtual', 'override', 'constexpr', 'noexcept',
  'new', 'delete', 'this', 'operator', 'static_cast', 'reinterpret_cast', 'const_cast',
]);

const C_TYPES = new Set([
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint24_t', 'int24_t', 'uint32_t',
  'int32_t', 'uint64_t', 'int64_t', 'size_t', 'ssize_t', 'ptrdiff_t', 'uintptr_t',
  'intptr_t', 'FILE', 'gfx_sprite_t', 'gfx_rletsprite_t', 'gfx_tilemap_t', 'ti_var_t',
  'kb_key_t', 'sk_key_t', 'real_t', 'cplx_t', 'string_t', 'list_t', 'matrix_t',
]);

const ASM_MNEMONICS = new Set([
  'ld', 'lea', 'pea', 'push', 'pop', 'ex', 'exx', 'ldi', 'ldir', 'ldd', 'lddr',
  'cpi', 'cpir', 'cpd', 'cpdr', 'add', 'adc', 'sub', 'sbc', 'and', 'or', 'xor',
  'cp', 'inc', 'dec', 'daa', 'cpl', 'neg', 'ccf', 'scf', 'nop', 'halt', 'di', 'ei',
  'im', 'rlca', 'rla', 'rrca', 'rra', 'rlc', 'rl', 'rrc', 'rr', 'sla', 'sra', 'srl',
  'rld', 'rrd', 'bit', 'set', 'res', 'jp', 'jr', 'djnz', 'call', 'ret', 'reti',
  'retn', 'rst', 'in', 'ini', 'inir', 'ind', 'indr', 'out', 'outi', 'otir', 'outd',
  'otdr', 'mlt', 'tst', 'tstio', 'slp', 'stmix', 'rsmix', 'ind2', 'ind2r', 'ini2',
  'ini2r', 'outd2', 'otd2r', 'outi2', 'oti2r',
]);

const ASM_REGS = new Set([
  'a', 'b', 'c', 'd', 'e', 'h', 'l', 'af', 'bc', 'de', 'hl', 'ix', 'iy', 'sp',
  'ixh', 'ixl', 'iyh', 'iyl', 'i', 'r', 'mb',
]);

function highlightC(code: string): string {
  const tokenRe =
    /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|(^\s*#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(0x[0-9a-fA-F]+[uUlL]*|0b[01]+[uUlL]*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[fFuUlL]*)\b|\b([A-Za-z_]\w*)\b/gm;

  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(code)) !== null) {
    out += escapeHtml(code.slice(last, m.index));
    const [full, comment, pp, str, num, ident] = m;

    if (comment) {
      out += `<span class="tok-com">${escapeHtml(comment)}</span>`;
    } else if (pp) {
      out += `<span class="tok-pp">${escapeHtml(pp)}</span>`;
    } else if (str) {
      out += `<span class="tok-str">${escapeHtml(str)}</span>`;
    } else if (num) {
      out += `<span class="tok-num">${escapeHtml(num)}</span>`;
    } else if (ident) {
      if (C_KEYWORDS.has(ident)) {
        out += `<span class="tok-kw">${ident}</span>`;
      } else if (C_TYPES.has(ident) || ident.endsWith('_t')) {
        out += `<span class="tok-type">${ident}</span>`;
      } else if (/^(?:gfx|kb|os|ti|boot|usb|msd|fat|srl|fontlib)_/.test(ident)) {
        out += `<span class="tok-fn">${ident}</span>`;
      } else {
        out += ident;
      }
    } else {
      out += escapeHtml(full);
    }
    last = m.index + full.length;
  }

  out += escapeHtml(code.slice(last));
  return out;
}

function highlightAsm(code: string): string {
  const tokenRe =
    /(;[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(^[ \t]*\.[A-Za-z_]\w*)|(^[A-Za-z_.$][\w.$]*:)|(\$[0-9a-fA-F]+|0x[0-9a-fA-F]+|\b\d+\b)|\b([A-Za-z_]\w*)\b/gm;

  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(code)) !== null) {
    out += escapeHtml(code.slice(last, m.index));
    const [full, comment, str, dir, label, num, ident] = m;

    if (comment) {
      out += `<span class="tok-com">${escapeHtml(comment)}</span>`;
    } else if (str) {
      out += `<span class="tok-str">${escapeHtml(str)}</span>`;
    } else if (dir) {
      out += `<span class="tok-pp">${escapeHtml(dir)}</span>`;
    } else if (label) {
      out += `<span class="tok-fn">${escapeHtml(label)}</span>`;
    } else if (num) {
      out += `<span class="tok-num">${escapeHtml(num)}</span>`;
    } else if (ident) {
      const lower = ident.toLowerCase();
      if (ASM_MNEMONICS.has(lower)) {
        out += `<span class="tok-kw">${ident}</span>`;
      } else if (ASM_REGS.has(lower)) {
        out += `<span class="tok-type">${ident}</span>`;
      } else {
        out += ident;
      }
    } else {
      out += escapeHtml(full);
    }
    last = m.index + full.length;
  }

  out += escapeHtml(code.slice(last));
  return out;
}

function highlightMakefileOrYaml(code: string, isYaml: boolean): string {
  const tokenRe = isYaml
    ? /(#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(^[ \t-]*[A-Za-z0-9_-]+(?=\s*:))|\b(\d+|true|false|yes|no)\b/gm
    : /(#[^\n]*)|(\$\([^)]+\)|\$\{[^}]+\}|\$[@<^?*])|(^[ \t]*[A-Za-z0-9_.-]+(?=\s*[:?+]?=))/gm;

  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(code)) !== null) {
    out += escapeHtml(code.slice(last, m.index));
    const [full, comment, g2, key, scalar] = m;

    if (comment) {
      out += `<span class="tok-com">${escapeHtml(comment)}</span>`;
    } else if (g2) {
      out += `<span class="${isYaml ? 'tok-str' : 'tok-pp'}">${escapeHtml(g2)}</span>`;
    } else if (key) {
      out += `<span class="tok-type">${escapeHtml(key)}</span>`;
    } else if (scalar) {
      out += `<span class="tok-num">${escapeHtml(scalar)}</span>`;
    } else {
      out += escapeHtml(full);
    }
    last = m.index + full.length;
  }

  out += escapeHtml(code.slice(last));
  return out;
}

export function highlightCode(path: string, code: string): string {
  const lower = path.toLowerCase();
  let highlighted: string;

  if (/\.(?:c|cpp|cc|cxx|h|hpp|hxx|inc)$/.test(lower)) {
    highlighted = highlightC(code);
  } else if (/\.(?:s|asm)$/.test(lower)) {
    highlighted = highlightAsm(code);
  } else if (/\.(?:yaml|yml)$/.test(lower)) {
    highlighted = highlightMakefileOrYaml(code, true);
  } else if (lower.endsWith('makefile') || lower.endsWith('.mk')) {
    highlighted = highlightMakefileOrYaml(code, false);
  } else {
    highlighted = escapeHtml(code);
  }

  // Trailing space prevents <pre> from collapsing a final empty line
  return code.endsWith('\n') ? highlighted + ' ' : highlighted;
}