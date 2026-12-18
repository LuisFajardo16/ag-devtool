import { escapeHtml, highlightCode } from './syntaxHighlighter.js';

/**
 * Normaliza un texto de encabezado o ancla a un slug comparable (estilo GitHub sin acentos).
 */
export function slugifyHeading(rawText = '') {
  const plain = String(rawText || '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|\*)/g, '')
    .trim()
    .toLowerCase();

  return plain
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s_-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Slug Unicode preservando acentos/letras latinas para emparejar anclas que los incluyan.
 */
function slugifyHeadingUnicode(rawText = '') {
  const plain = String(rawText || '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|\*)/g, '')
    .trim()
    .toLowerCase();

  return plain
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Decodifica un componente URI de forma segura sin lanzar excepciones.
 */
function safeDecodeUri(value = '') {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Resuelve un enlace relativo de Markdown respecto a la ruta del documento actual.
 * Ejemplos:
 * - currentFilePath="docs/tablas/index.md", href="catalogos-config.md#amenities"
 *   => { isAnchorOnly: false, path: "docs/tablas/catalogos-config.md", hash: "amenities", raw }
 * - currentFilePath="docs/diagramas/er.md", href="../auth-rbac.md"
 *   => { isAnchorOnly: false, path: "docs/auth-rbac.md", hash: "", raw }
 * - href="#amenities"
 *   => { isAnchorOnly: true, path: "", hash: "amenities", raw }
 */
export function resolveRelativeMarkdownPath(currentFilePath = '', rawHref = '') {
  const trimmed = String(rawHref || '').trim();
  const hashIdx = trimmed.indexOf('#');
  const beforeHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
  const rawHash = hashIdx === -1 ? '' : trimmed.slice(hashIdx + 1);
  const hash = safeDecodeUri(rawHash).trim();

  const queryIdx = beforeHash.indexOf('?');
  const cleanFilePart = safeDecodeUri(queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx)).trim();

  if (!cleanFilePart) {
    return {
      isAnchorOnly: true,
      path: '',
      hash,
      raw: trimmed
    };
  }

  const normalizedHref = cleanFilePart.replace(/\\/g, '/');
  const isRootRelative = normalizedHref.startsWith('/');
  const baseSegments = isRootRelative
    ? []
    : String(currentFilePath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .split('/')
        .filter(Boolean)
        .slice(0, -1);

  const relSegments = normalizedHref.split('/').filter(Boolean);
  const stack = [...baseSegments];

  for (const seg of relSegments) {
    if (seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(seg);
    }
  }

  return {
    isAnchorOnly: false,
    path: stack.join('/'),
    hash,
    raw: trimmed
  };
}

/**
 * Clasifica una URL de enlace Markdown de forma segura (previene esquemas peligrosos).
 */
function classifyHref(rawHref = '') {
  const href = String(rawHref || '').trim();
  if (!href) return null;
  if (/^(?:javascript|vbscript|data):/i.test(href)) return null;
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
    return { type: 'external', href };
  }
  if (href.startsWith('#')) {
    return { type: 'anchor', href };
  }
  // Rechazar otros esquemas desconocidos tipo foo:bar, pero permitir rutas relativas/locales
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) {
    return null;
  }
  return { type: 'internal', href };
}

/**
 * Clasifica una URL de imagen Markdown de forma segura.
 */
function isSafeImageSrc(rawSrc = '') {
  const src = String(rawSrc || '').trim();
  if (!src) return false;
  if (/^(?:https?:\/\/|data:image\/)/i.test(src)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) return false;
  return true;
}

/**
 * Aplica formato inline básico (negrita, cursiva, tachado, variables) sobre texto ya escapado.
 */
function applyInlineEmphasis(text = '') {
  let html = text;
  // Negrita **texto**
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong class="font-bold text-white">$1</strong>');
  // Cursiva *texto*
  html = html.replace(/\*([^*]+)\*/g, '<em class="italic text-slate-200">$1</em>');
  // Tachado ~~texto~~
  html = html.replace(/~~([^~]+)~~/g, '<del class="line-through text-slate-500">$1</del>');
  // Resaltar variables {{variable}} aún sin interpolar
  html = html.replace(
    /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
    '<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-mono text-[11px]">{{$1}}</span>'
  );
  return html;
}

/**
 * Formatea elementos inline de Markdown (código, imágenes, enlaces externos/relativos/anclas,
 * negrita, cursiva, tachado, variables) preservando código inline dentro de etiquetas de enlace.
 */
function parseInlineMarkdown(text = '') {
  let html = escapeHtml(text);
  const tokens = [];

  const stash = (markup) => {
    const id = tokens.length;
    tokens.push(markup);
    return `\u0000AGMD_${id}\u0000`;
  };

  // 1. Código inline `code` (protegido primero para no romper enlaces ni énfasis internos)
  html = html.replace(/`([^`]+)`/g, (_, code) =>
    stash(
      `<code class="px-1.5 py-0.5 rounded bg-slate-800/90 text-indigo-300 font-mono text-[12px] border border-slate-700/70">${code}</code>`
    )
  );

  // 2. Imágenes inline ![alt](url)
  html = html.replace(
    /!\[([^\]]*)\]\((?:&lt;([^&]+)&gt;|([^)\s]+))(?:\s+&quot;[^&]*&quot;)?\)/g,
    (match, alt, angleSrc, plainSrc) => {
      const src = angleSrc || plainSrc || '';
      if (!isSafeImageSrc(src)) return match;
      return stash(
        `<img src="${src}" alt="${alt}" class="my-2 max-w-full rounded-lg border border-slate-800 inline-block" />`
      );
    }
  );

  // 3. Enlaces [texto](url) — soporta externos, #anclas y rutas relativas a otros .md (incluso con espacios)
  html = html.replace(
    /\[([^\]]+)\]\((?:&lt;([^&]+)&gt;|([^)\n]+?))(?:\s+&quot;[^&]*&quot;)?\)/g,
    (match, label, angleHref, plainHref) => {
      const rawHref = (angleHref || plainHref || '').trim();
      if (!angleHref && /\s/.test(rawHref) && !/[/.#]/.test(rawHref)) {
        return match;
      }
      const info = classifyHref(rawHref);
      if (!info) return match;

      const formattedLabel = applyInlineEmphasis(label);

      if (info.type === 'external') {
        return stash(
          `<a href="${info.href}" target="_blank" rel="noopener noreferrer" data-md-link="${info.href}" data-md-link-type="external" class="text-indigo-400 hover:text-indigo-300 underline underline-offset-2">${formattedLabel}</a>`
        );
      }

      if (info.type === 'anchor') {
        return stash(
          `<a href="${info.href}" data-md-link="${info.href}" data-md-link-type="anchor" class="ag-md-link text-indigo-400 hover:text-indigo-300 underline underline-offset-2 decoration-indigo-400/60 hover:decoration-indigo-300 cursor-pointer">${formattedLabel}</a>`
        );
      }

      return stash(
        `<a href="${info.href}" data-md-link="${info.href}" data-md-link-type="internal" title="Abrir ${info.href}" class="ag-md-link ag-md-link-internal text-sky-400 hover:text-sky-300 underline underline-offset-2 decoration-sky-400/60 hover:decoration-sky-300 cursor-pointer">${formattedLabel}</a>`
      );
    }
  );

  // 4. Énfasis y variables fuera de tokens
  html = applyInlineEmphasis(html);

  // 5. Restaurar tokens (múltiples pasadas para resolver código inline dentro de enlaces)
  const tokenRegex = /\u0000AGMD_(\d+)\u0000/g;
  for (let pass = 0; pass < 3 && html.includes('\u0000AGMD_'); pass++) {
    html = html.replace(tokenRegex, (_, idx) => tokens[Number(idx)] ?? '');
  }

  return html;
}

/**
 * Divide una fila de tabla Markdown respetando pipes escapados (\|) y código inline (`a|b`).
 */
function splitTableRow(rowLine = '') {
  const trimmed = rowLine.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  let inCode = false;

  for (let idx = 0; idx < trimmed.length; idx++) {
    const ch = trimmed[idx];
    if (ch === '\\' && trimmed[idx + 1] === '|') {
      current += '|';
      idx++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(parseInlineMarkdown(current.trim()));
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(parseInlineMarkdown(current.trim()));
  return cells;
}

/**
 * Indica si la posición actual inicia una tabla Markdown.
 */
function isTableStart(lines, idx) {
  return (
    idx + 1 < lines.length &&
    lines[idx].trim().includes('|') &&
    /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[idx + 1])
  );
}

/**
 * Convierte texto Markdown en HTML rico estilizado para vista previa y exportación.
 * Incluye slugs en encabezados, enlaces relativos entre .md, resaltado de sintaxis y bloques Mermaid.
 */
export function renderMarkdownToHtml(markdown = '') {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  const headingSlugCounts = new Map();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Bloque de código ```lang (incluye bloques especiales ```mermaid)
    if (trimmed.startsWith('```')) {
      const rawLang = trimmed.slice(3).trim();
      const lang = rawLang || 'plaintext';
      const normalizedLang = lang.toLowerCase();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // saltar cierre ```
      const rawCode = codeLines.join('\n');

      if (normalizedLang === 'mermaid') {
        out.push(`
          <div class="ag-mermaid-block my-4 rounded-xl overflow-hidden border border-slate-800 bg-slate-950/90" data-mermaid-block="true">
            <div class="ag-mermaid-toolbar px-3 py-1.5 bg-slate-900/95 border-b border-slate-800 text-[10px] font-mono uppercase tracking-wider text-slate-400 flex items-center justify-between gap-2">
              <span class="flex items-center gap-1.5 text-indigo-300 font-semibold">
                <span class="w-1.5 h-1.5 rounded-full bg-indigo-400 inline-block"></span>
                <span>MERMAID</span>
              </span>
              <div class="ag-mermaid-actions flex items-center gap-1"></div>
            </div>
            <div class="ag-mermaid-diagram p-4 overflow-x-auto custom-scrollbar flex items-center justify-center min-h-[76px] text-xs text-slate-400">
              <span class="animate-pulse">Renderizando diagrama Mermaid...</span>
            </div>
            <pre class="ag-mermaid-source hidden p-3 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed custom-scrollbar bg-slate-950"><code>${escapeHtml(
              rawCode
            )}</code></pre>
          </div>
        `);
        continue;
      }

      const highlighted = highlightCode(rawCode, lang);
      out.push(`
        <div class="my-3 rounded-xl overflow-hidden border border-slate-800 bg-slate-950/90">
          <div class="px-3 py-1 bg-slate-900 border-b border-slate-800 text-[10px] font-mono uppercase tracking-wider text-slate-400 flex items-center justify-between">
            <span>${escapeHtml(lang)}</span>
          </div>
          <pre class="p-3 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed custom-scrollbar"><code>${highlighted}</code></pre>
        </div>
      `);
      continue;
    }

    // Línea horizontal
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr class="my-4 border-slate-800" />');
      i++;
      continue;
    }

    // Encabezados # a ###### (con id/slug para enlaces #ancla y archivo.md#ancla)
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawHeading = headingMatch[2].trim();
      const content = parseInlineMarkdown(rawHeading);
      const baseSlug = slugifyHeading(rawHeading) || `section-${out.length + 1}`;
      const unicodeSlug = slugifyHeadingUnicode(rawHeading) || baseSlug;
      const prevCount = headingSlugCounts.get(baseSlug) || 0;
      headingSlugCounts.set(baseSlug, prevCount + 1);
      const finalSlug = prevCount === 0 ? baseSlug : `${baseSlug}-${prevCount}`;
      const finalUnicodeSlug = prevCount === 0 ? unicodeSlug : `${unicodeSlug}-${prevCount}`;

      const sizeMap = {
        1: 'text-xl font-bold text-white border-b border-slate-800 pb-2 mt-4 mb-3',
        2: 'text-lg font-bold text-slate-100 mt-4 mb-2',
        3: 'text-base font-semibold text-indigo-300 mt-3 mb-1.5',
        4: 'text-sm font-semibold text-slate-200 mt-2.5 mb-1',
        5: 'text-xs font-bold uppercase tracking-wider text-slate-300 mt-2 mb-1',
        6: 'text-xs font-semibold text-slate-400 mt-2 mb-1'
      };
      out.push(
        `<h${level} id="${escapeHtml(finalSlug)}" data-md-heading="${escapeHtml(
          finalSlug
        )}" data-md-heading-raw="${escapeHtml(finalUnicodeSlug)}" class="${
          sizeMap[level]
        } scroll-mt-4">${content}</h${level}>`
      );
      i++;
      continue;
    }

    // Blockquote >
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`
        <blockquote class="my-3 pl-3.5 py-2 border-l-4 border-indigo-500 bg-indigo-500/10 rounded-r-lg text-xs text-slate-200 italic space-y-1">
          ${quoteLines.map((q) => `<p>${parseInlineMarkdown(q)}</p>`).join('')}
        </blockquote>
      `);
      continue;
    }

    // Tablas Markdown | col1 | col2 |
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      i += 2; // saltar cabecera y fila separadora
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }

      out.push(`
        <div class="my-3 overflow-x-auto rounded-xl border border-slate-800">
          <table class="w-full text-left border-collapse text-xs">
            <thead>
              <tr class="bg-slate-900 border-b border-slate-800 text-slate-200">
                ${headers.map((h) => `<th class="px-3 py-2 font-semibold">${h}</th>`).join('')}
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-800/80 bg-slate-950/50">
              ${bodyRows
                .map(
                  (row) => `
                  <tr class="hover:bg-slate-900/40">
                    ${row.map((cell) => `<td class="px-3 py-2 text-slate-300">${cell}</td>`).join('')}
                  </tr>
                `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `);
      continue;
    }

    // Listas desordenadas y Checklists (- item, * item, - [x] item)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '');
        const checkMatch = rawItem.match(/^\[([ xX])\]\s+(.+)$/);
        if (checkMatch) {
          const checked = checkMatch[1].toLowerCase() === 'x';
          items.push(`
            <li class="flex items-start gap-2 my-1 list-none">
              <span class="mt-0.5 w-4 h-4 rounded flex items-center justify-center text-[10px] font-bold shrink-0 ${
                checked
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-slate-800 text-slate-500 border border-slate-700'
              }">${checked ? '✓' : ''}</span>
              <span class="${
                checked ? 'line-through text-slate-400' : 'text-slate-200'
              }">${parseInlineMarkdown(checkMatch[2])}</span>
            </li>
          `);
        } else {
          items.push(
            `<li class="ml-4 list-disc text-slate-200 my-1">${parseInlineMarkdown(rawItem)}</li>`
          );
        }
        i++;
      }
      out.push(`<ul class="my-2.5 space-y-1 text-sm">${items.join('')}</ul>`);
      continue;
    }

    // Listas ordenadas (1. item)
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(
          `<li class="ml-5 list-decimal text-slate-200 my-1">${parseInlineMarkdown(rawItem)}</li>`
        );
        i++;
      }
      out.push(`<ol class="my-2.5 space-y-1 text-sm">${items.join('')}</ol>`);
      continue;
    }

    // Párrafo normal
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !isTableStart(lines, i) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(parseInlineMarkdown(lines[i].trim()));
      i++;
    }
    if (paraLines.length > 0) {
      out.push(
        `<p class="my-2 text-sm text-slate-300 leading-relaxed">${paraLines.join('<br/>')}</p>`
      );
    } else {
      i++;
    }
  }

  return out.join('\n');
}
