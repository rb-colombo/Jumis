import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PROGETTI_DIR = path.join(ROOT, 'src', 'content', 'progetti');
const DIST_DIR = path.join(ROOT, 'dist');

const errors = [];
const warnings = [];

// 1. Verifica regole di riservatezza sui file progetto (Austras koks)
const strictLocationRegex =
  /(^|\b)(via|viale|corso|piazza|largo|vicolo|piazzale|foro|bastioni)\s+[A-ZÀ-Úa-zà-ú]{2,}/i;
const proseStreetRegex =
  /\b(via|viale|corso|piazza|largo|vicolo|piazzale|foro|bastioni)\s+((di|del|dello|della|dei|degli|delle|san|sant'|santa)\s+)?[A-ZÀ-Ú][a-zà-ú]{1,}/;
const civicNumberRegex = /\b(n\.|civico|num\.)\s*\d+/i;

function collectStrings(node, pathKey = '') {
  if (typeof node === 'string') {
    if (node.startsWith('../../assets/')) return [];
    return [{ key: pathKey, value: node }];
  }
  if (Array.isArray(node)) {
    return node.flatMap((item, i) => collectStrings(item, `${pathKey}[${i}]`));
  }
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([k, v]) =>
      collectStrings(v, pathKey ? `${pathKey}.${k}` : k)
    );
  }
  return [];
}

if (!fs.existsSync(PROGETTI_DIR)) {
  errors.push('Cartella src/content/progetti non trovata.');
} else {
  const files = fs.readdirSync(PROGETTI_DIR).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const fullPath = path.join(PROGETTI_DIR, file);
    const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));

    const locationFields = [
      data.title,
      data.zoneShort,
      data.summaryLine,
      ...(data.detail?.meta?.map((m) => m.value) ?? []),
    ].filter(Boolean);

    for (const val of locationFields) {
      if (strictLocationRegex.test(val) || civicNumberRegex.test(val)) {
        errors.push(
          `[${file}] Violazione riservatezza nei metadati: possibile indirizzo o numero civico trovato in "${val}". Usare solo la zona.`
        );
      }
    }

    for (const { key, value } of collectStrings(data)) {
      if (proseStreetRegex.test(value) || civicNumberRegex.test(value)) {
        errors.push(
          `[${file} -> ${key}] Violazione riservatezza nel testo: possibile indirizzo o numero civico trovato in "${value}".`
        );
      }
    }

    if (data.status === 'published') {
      const photoCredit = data.detail?.gallery?.photographerCredit ?? '';
      const hasCreditInList = (data.detail?.summary?.credits ?? []).some(
        (c) =>
          c.role.toLowerCase().includes('fotograf') &&
          c.name.toLowerCase().includes('eleonora stevani')
      );

      if (
        !photoCredit.toLowerCase().includes('eleonora stevani') ||
        !hasCreditInList
      ) {
        errors.push(
          `[${file}] Credito fotografico obbligatorio "Eleonora Stevani" mancante nella galleria o nei crediti.`
        );
      }

      const galleryAlts = (data.detail?.gallery?.photos ?? []).map((p) => p.alt);
      const uniqueAlts = new Set(galleryAlts);
      if (galleryAlts.length > 1 && uniqueAlts.size < galleryAlts.length) {
        warnings.push(
          `[${file}] Alcune foto della galleria condividono lo stesso testo alternativo (${uniqueAlts.size}/${galleryAlts.length} unici).`
        );
      }
    }
  }
}

// 2. Verifica del portrait master (avviso non bloccante per sostituzione HiDPI)
const ritrattoPath = path.join(ROOT, 'src', 'assets', 'img', 'ritratto.jpg');
if (fs.existsSync(ritrattoPath)) {
  const sizeBytes = fs.statSync(ritrattoPath).size;
  if (sizeBytes < 25_000) {
    warnings.push(
      '[ritratto.jpg] Il file sorgente è a bassa risoluzione (250×250 px). Sostituirlo con uno scatto ≥ 800×800 px per schermi Retina.'
    );
  }
}

// 3. Verifica dell'output statico compilato in dist/
const expectedHtmlRoutes = [
  'index.html',
  '404.html',
  'privacy/index.html',
  'cookie/index.html',
  'progetti/index.html',
  'progetti/la-finestra-ovale/index.html',
  'vale-la-spesa/index.html',
  'vale-la-spesa/serramenti-nuovi/index.html',
  'scorciatoie/index.html',
  'scorciatoie/serramenti-dal-cugino/index.html',
  'analisi-di-mercato/index.html',
  'analisi-di-mercato/milano-e-cara/index.html',
];

function walkFilesByExt(dir, ext) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const res = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFilesByExt(res, ext));
    } else if (entry.name.endsWith(ext)) {
      results.push(res);
    }
  }
  return results;
}

if (!fs.existsSync(DIST_DIR)) {
  errors.push('Cartella dist/ non trovata: eseguire prima "astro build".');
} else {
  for (const relRoute of expectedHtmlRoutes) {
    if (!fs.existsSync(path.join(DIST_DIR, relRoute))) {
      errors.push(`Route statica attesa mancante in dist/: ${relRoute}`);
    }
  }

  // Verifica _headers compilato per Cloudflare Pages (CSP senza 'unsafe-inline' in script-src e detach "! Cross-Origin-Resource-Policy")
  const headersPath = path.join(DIST_DIR, '_headers');
  if (!fs.existsSync(headersPath)) {
    errors.push('File dist/_headers mancante.');
  } else {
    const rawHeaders = fs.readFileSync(headersPath, 'utf8');
    const blocks = [];
    let currentBlock = null;
    for (const rawLine of rawHeaders.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t') && trimmed.startsWith('/')) {
        currentBlock = { path: trimmed, lines: [] };
        blocks.push(currentBlock);
      } else if (currentBlock) {
        currentBlock.lines.push(trimmed);
      }
    }

    const rootBlock = blocks.find((b) => b.path === '/*');
    const cspLine = rootBlock?.lines.find((l) =>
      l.toLowerCase().startsWith('content-security-policy:')
    );
    if (!cspLine) {
      errors.push('[dist/_headers] Manca Content-Security-Policy sul blocco /*.');
    } else if (/script-src[^;]*'unsafe-inline'/i.test(cspLine)) {
      errors.push(
        "[dist/_headers] script-src non deve contenere 'unsafe-inline'."
      );
    }

    for (const block of blocks) {
      if (block.path === '/*') continue;
      const setsCorp = block.lines.some((l) =>
        l.toLowerCase().startsWith('cross-origin-resource-policy:')
      );
      const unsetsCorp = block.lines.some(
        (l) => l.toLowerCase() === '! cross-origin-resource-policy'
      );
      if (setsCorp && !unsetsCorp) {
        errors.push(
          `[dist/_headers -> ${block.path}] Sovrascrive Cross-Origin-Resource-Policy senza "! Cross-Origin-Resource-Policy": Cloudflare Pages concatenerebbe "same-origin, cross-origin".`
        );
      }
    }
  }

  // Scansione CSS compilati per escludere font remoti esterni
  const cssFiles = walkFilesByExt(DIST_DIR, '.css');
  for (const cssFile of cssFiles) {
    const rel = path.relative(DIST_DIR, cssFile);
    const css = fs.readFileSync(cssFile, 'utf8');
    if (
      css.includes('fonts.googleapis.com') ||
      css.includes('fonts.gstatic.com') ||
      css.includes('use.typekit.net')
    ) {
      errors.push(
        `[dist/${rel}] Rilevata dipendenza esterna di font nel CSS compilato: i font devono essere auto-ospitati.`
      );
    }

    const fontFaceBlocks = css.match(/@font-face\s*\{[^}]*\}/gi) ?? [];
    for (const block of fontFaceBlocks) {
      if (/url\(\s*['"]?https?:\/\//i.test(block)) {
        errors.push(
          `[dist/${rel}] @font-face punta a un URL esterno invece che a un asset locale.`
        );
      }
    }
  }

  // Scansione HTML compilati: placeholder [...], font esterni, script inline CSP, 404 SEO e link morti
  const htmlFiles = walkFilesByExt(DIST_DIR, '.html');
  for (const htmlFile of htmlFiles) {
    const rel = path.relative(DIST_DIR, htmlFile);
    const html = fs.readFileSync(htmlFile, 'utf8');

    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');

    const bracketMatches = visibleText.match(/\[[^\]\r\n]{1,80}\]/g) ?? [];
    for (const token of bracketMatches) {
      errors.push(
        `[dist/${rel}] Placeholder tra parentesi quadre non sostituito nel testo visibile: "${token}"`
      );
    }

    const attrMatches =
      html.match(/\b(?:alt|title|placeholder|aria-label)=["'][^"']*\[[^\]"']+\][^"']*["']/gi) ??
      [];
    for (const attrToken of attrMatches) {
      errors.push(
        `[dist/${rel}] Placeholder tra parentesi quadre in attributo accessibile: ${attrToken}`
      );
    }

    if (
      html.includes('fonts.googleapis.com') ||
      html.includes('fonts.gstatic.com') ||
      html.includes('use.typekit.net')
    ) {
      errors.push(
        `[dist/${rel}] Rilevata dipendenza esterna da font terze parti: i font devono essere auto-ospitati.`
      );
    }

    // Verifica compatibilità CSP script-src 'self' (nessuno script eseguibile inline privo di src)
    const scriptTags = html.match(/<script\b[^>]*>/gi) ?? [];
    for (const tag of scriptTags) {
      const isJsonLd = /type=["']application\/ld\+json["']/i.test(tag);
      const hasSrc = /\bsrc=["'][^"']+["']/i.test(tag);
      if (!isJsonLd && !hasSrc) {
        errors.push(
          `[dist/${rel}] Rilevato <script> eseguibile inline incompatibile con Content-Security-Policy senza 'unsafe-inline': ${tag}`
        );
      }
    }

    if (rel === '404.html') {
      if (!/<meta[^>]+name=["']robots["'][^>]+noindex/i.test(html)) {
        errors.push('[dist/404.html] Manca <meta name="robots" content="noindex, nofollow">.');
      }
      if (/<link[^>]+rel=["']canonical["']/i.test(html)) {
        errors.push('[dist/404.html] 404.html non deve dichiarare un tag canonical.');
      }
    }

    if (html.includes('href="#"')) {
      errors.push(`[dist/${rel}] Rilevato link morto href="#" nell'HTML generato.`);
    }

    // Verifica WCAG 3.1.2 Language of Parts sui termini lettoni visibili nel <body>
    const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) {
      const bodyWithoutLv = bodyMatch[1]
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<([a-z0-9]+)\b[^>]*\blang=["']lv["'][^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ');
      const untaggedLv = bodyWithoutLv.match(
        /\b(Austras koks|Krupītis|Velns|Mēness|Auseklis|Rīgas Tehniskā universitāte)\b/giu
      );
      if (untaggedLv) {
        errors.push(
          `[dist/${rel}] Termine lettone visibile privo di attributo lang="lv": "${untaggedLv[0]}"`
        );
      }
    }
  }
}

for (const w of warnings) {
  console.warn(`⚠️  AVVISO: ${w}`);
}

if (errors.length > 0) {
  console.error('\n❌ Verifica riservatezza e qualità Jumis FALLITA:');
  for (const err of errors) {
    console.error(`   - ${err}`);
  }
  process.exit(1);
}

console.log(
  `✅ Verifica riservatezza, font locali, CSP e completezza route superata (${expectedHtmlRoutes.length} pagine verificate).`
);
