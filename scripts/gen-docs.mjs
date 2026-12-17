import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const includeRoot = existsSync('dist/sysroot/include')
  ? 'dist/sysroot/include'
  : existsSync('CEdev-toolchain/CEdev/include')
    ? 'CEdev-toolchain/CEdev/include'
    : null;

mkdirSync('public/docs', { recursive: true });

if (!includeRoot) {
  writeFileSync(
    'public/docs/index.html',
    '<!doctype html><title>CEdev Docs</title><body style="background:#0d1117;color:#e6edf3;font-family:sans-serif;padding:2rem"><h2>Sysroot not built yet</h2><p>Run <code>make sysroot</code> then <code>npm run build</code> to generate offline API docs.</p></body>'
  );
  process.exit(0);
}

function walkHeaders(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'c++') out.push(...walkHeaders(full));
    } else if (name.endsWith('.h')) {
      out.push(full);
    }
  }
  return out.sort();
}

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseHeader(filePath) {
  const rel = relative(includeRoot, filePath).replace(/\\/g, '/');
  const src = readFileSync(filePath, 'utf8');
  const items = [];

  // Match /** ... */ Doxygen block followed by a declaration or #define
  const re = /\/\*\*([\s\S]*?)\*\/\s*([^\n{#;]+(?:\{[\s\S]*?\}\s*[^;\n]*;|;)?)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const rawDoc = m[1]
      .split('\n')
      .map((l) => l.replace(/^\s*\*\s?/, '').trim())
      .filter((l) => l && !l.startsWith('@file') && !l.startsWith('@author'))
      .join('\n');

    let decl = m[2].trim();
    if (decl.startsWith('/*') || decl.startsWith('//') || decl.startsWith('#endif')) continue;
    // Collapse multi-line struct/enum bodies to signature + fields summary
    if (decl.length > 600) decl = decl.slice(0, 600) + '\n  /* ... */\n};';
    if (!rawDoc && !decl) continue;

    items.push({ doc: rawDoc, decl });
  }
  return { rel, items };
}

const headers = walkHeaders(includeRoot)
  .map(parseHeader)
  .filter((h) => h.items.length > 0);

const navHtml = headers
  .map((h) => `<a class="nav-item" href="#${esc(h.rel)}" data-file="${esc(h.rel)}">&lt;${esc(h.rel)}&gt; <span>${h.items.length}</span></a>`)
  .join('\n');

const sectionsHtml = headers
  .map(
    (h) => `
  <section class="header-sec" id="${esc(h.rel)}" data-file="${esc(h.rel)}">
    <h2>#include &lt;${esc(h.rel)}&gt;</h2>
    ${h.items
      .map(
        (it) => `
      <article class="entry" data-search="${esc((h.rel + ' ' + it.decl + ' ' + it.doc).toLowerCase())}">
        <pre class="sig"><code>${esc(it.decl)}</code></pre>
        <div class="doc">${esc(it.doc).replace(/\n/g, '<br>')}</div>
      </article>`
      )
      .join('')}
  </section>`
  )
  .join('\n');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>TI-84+ CE Toolchain Offline API Docs</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; display: flex; height: 100vh; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
    aside { width: 270px; background: #161b22; border-right: 1px solid #30363d; display: flex; flex-direction: column; }
    .search-box { padding: 0.75rem; border-bottom: 1px solid #30363d; }
    input { width: 100%; padding: 0.45rem 0.6rem; border-radius: 6px; border: 1px solid #30363d; background: #0d1117; color: #e6edf3; font-size: 0.85rem; }
    nav { flex: 1; overflow-y: auto; padding: 0.4rem 0; }
    .nav-item { display: flex; justify-content: space-between; padding: 0.35rem 0.85rem; color: #8b949e; text-decoration: none; font-family: ui-monospace, monospace; font-size: 0.8rem; }
    .nav-item:hover { background: #21262d; color: #79c0ff; }
    .nav-item span { color: #484f58; }
    main { flex: 1; overflow-y: auto; padding: 1.5rem 2rem; }
    h2 { border-bottom: 1px solid #30363d; padding-bottom: 0.4rem; color: #79c0ff; font-family: ui-monospace, monospace; font-size: 1.15rem; margin-top: 2rem; }
    .header-sec:first-child h2 { margin-top: 0; }
    .entry { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 0.75rem 1rem; margin: 0.75rem 0; }
    .sig { margin: 0 0 0.5rem 0; font-family: ui-monospace, monospace; font-size: 0.84rem; color: #a5d6ff; white-space: pre-wrap; overflow-x: auto; }
    .doc { font-size: 0.85rem; line-height: 1.45; color: #c9d1d9; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <aside>
    <div class="search-box">
      <input id="q" type="search" placeholder="Filter functions, structs, headers..." autofocus />
    </div>
    <nav id="nav">${navHtml}</nav>
  </aside>
  <main id="content">${sectionsHtml}</main>
  <script>
    const q = document.getElementById('q');
    const sections = [...document.querySelectorAll('.header-sec')];
    const navItems = [...document.querySelectorAll('.nav-item')];
    q.addEventListener('input', () => {
      const term = q.value.trim().toLowerCase();
      sections.forEach((sec, idx) => {
        const entries = [...sec.querySelectorAll('.entry')];
        let visible = 0;
        entries.forEach((el) => {
          const match = !term || el.dataset.search.includes(term);
          el.classList.toggle('hidden', !match);
          if (match) visible++;
        });
        sec.classList.toggle('hidden', visible === 0);
        navItems[idx].classList.toggle('hidden', visible === 0);
      });
    });
  </script>
</body>
</html>`;

writeFileSync('public/docs/index.html', html);
console.log(`Generated offline docs for ${headers.length} headers -> public/docs/index.html`);