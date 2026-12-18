import { renderMarkdownToHtml, slugifyHeading } from '../../core/markdownRenderer.js';
import { renderMermaidBlocks } from '../../core/mermaidRenderer.js';
import { createCodeEditor } from './CodeEditor.js';
import { createBadge } from './Badge.js';
import { Toast } from './Toast.js';
import { getIcon } from './icons.js';

/**
 * Componente de Sistema Reutilizable: Visor y Editor Markdown Compartido
 * Utilizado por FileManager, MarkdownManager y el Catálogo Admin UI Kit.
 * - Modos: 'preview' | 'editor' | 'split'
 * - Editor con resaltado Markdown, números de línea y atajos IDE (vía CodeEditor.js)
 * - Barra rápida de sintaxis Markdown (incluyendo plantilla Mermaid) y contador de palabras
 * - Vista previa en tiempo real con enlaces internos entre archivos .md, navegación a #anclas
 *   y renderizado interactivo de diagramas Mermaid (zoom, copiar, alternar código)
 */
export function createMarkdownEditor({
  value = '',
  mode = 'split',
  readOnly = false,
  lineNumbers = true,
  placeholder = '# Escribe tu contenido Markdown aquí...',
  centeredPreview = true,
  showFormatBar = true,
  showWordCount = true,
  showModeSwitch = false,
  showPreviewHeader = false,
  previewSubtitle = '',
  minHeight = null,
  className = '',
  onChange = null,
  onSave = null,
  onModeChange = null,
  onNavigateLink = null
} = {}) {
  let currentValue = String(value ?? '');
  let currentMode = ['preview', 'editor', 'split'].includes(mode) ? mode : 'split';
  let mermaidTimer = null;
  let pendingAnchor = null;
  let destroyed = false;

  const root = document.createElement('div');
  root.className = `ag-md-editor flex flex-col flex-1 min-h-0 h-full w-full overflow-hidden ${className}`.trim();
  if (minHeight) {
    root.style.minHeight = typeof minHeight === 'number' ? `${minHeight}px` : minHeight;
  }

  // =========================================================================
  // BARRA OPCIONAL DE FORMATO / MODO / CONTEO DE PALABRAS
  // =========================================================================
  const hasTopSubbar = showFormatBar || showWordCount || showModeSwitch;
  let subBar = null;
  let formatBarWrap = null;
  let modeSwitchWrap = null;
  let wordCountBadge = null;

  if (hasTopSubbar) {
    subBar = document.createElement('div');
    subBar.className =
      'px-3 py-1.5 bg-slate-900/55 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 shrink-0';

    const leftSlot = document.createElement('div');
    leftSlot.className = 'flex flex-wrap items-center gap-1';

    if (showFormatBar && !readOnly) {
      formatBarWrap = document.createElement('div');
      formatBarWrap.className = 'flex flex-wrap items-center gap-1';

      [
        { label: 'H1', title: 'Encabezado H1', fn: () => insertSnippet('# ', '', 'Título') },
        { label: 'H2', title: 'Encabezado H2', fn: () => insertSnippet('## ', '', 'Subtítulo') },
        { label: 'B', title: 'Negrita', fn: () => insertSnippet('**', '**', 'negrita') },
        { label: 'I', title: 'Cursiva', fn: () => insertSnippet('*', '*', 'cursiva') },
        {
          label: 'Link',
          title: 'Enlace a otro .md o URL',
          fn: () => insertSnippet('[', '](./documento.md)', 'texto del enlace')
        },
        {
          label: 'Code',
          title: 'Bloque de código',
          fn: () => insertSnippet('```javascript\n', '\n```', '// código')
        },
        {
          label: 'Mermaid',
          title: 'Insertar diagrama Mermaid',
          fn: () =>
            insertSnippet(
              '\n```mermaid\nflowchart LR\n  A[Inicio] --> B[Proceso]\n  B --> C[Fin]\n```\n',
              '',
              ''
            )
        },
        { label: 'Check', title: 'Lista de tareas', fn: () => insertSnippet('- [ ] ', '', 'Tarea pendiente') },
        {
          label: 'Tabla',
          title: 'Insertar tabla Markdown',
          fn: () =>
            insertSnippet(
              '\n| Columna 1 | Columna 2 |\n| :--- | :--- |\n| Valor 1 | Valor 2 |\n',
              '',
              ''
            )
        }
      ].forEach((tool) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = tool.label;
        b.title = tool.title;
        b.className =
          'px-2 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700 text-[11px] font-mono text-slate-200 border border-slate-700/80 transition-colors cursor-pointer';
        b.addEventListener('click', tool.fn);
        formatBarWrap.appendChild(b);
      });

      leftSlot.appendChild(formatBarWrap);
    }

    const rightSlot = document.createElement('div');
    rightSlot.className = 'flex flex-wrap items-center gap-2 ml-auto';

    if (showWordCount) {
      wordCountBadge = createBadge({ text: '0 palabras', variant: 'default' });
      rightSlot.appendChild(wordCountBadge);
    }

    if (showModeSwitch) {
      modeSwitchWrap = document.createElement('div');
      modeSwitchWrap.className =
        'inline-flex items-center p-0.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px]';
      rightSlot.appendChild(modeSwitchWrap);
    }

    subBar.append(leftSlot, rightSlot);
    root.appendChild(subBar);
  }

  // =========================================================================
  // CUERPO: PANEL EDITOR (CodeEditor) + PANEL VISTA PREVIA (HTML + Mermaid)
  // =========================================================================
  const contentGrid = document.createElement('div');
  contentGrid.className = 'flex-1 min-h-0 overflow-hidden';

  const editorPane = document.createElement('div');
  editorPane.className = 'flex flex-col min-h-0 h-full overflow-hidden p-2.5 bg-slate-950/60';

  const codeEditor = createCodeEditor({
    value: currentValue,
    language: 'markdown',
    readOnly,
    lineNumbers,
    autoResize: false,
    placeholder,
    onChange: (nextVal) => {
      currentValue = nextVal;
      updateWordCount();
      if (currentMode !== 'editor') {
        renderPreview({ debounceMermaid: true });
      }
      if (typeof onChange === 'function') {
        onChange(currentValue);
      }
    },
    onSave: (val) => {
      if (typeof onSave === 'function') {
        onSave(val);
      }
    }
  });

  editorPane.appendChild(codeEditor.element);

  const previewPane = document.createElement('div');
  previewPane.className = 'flex flex-col min-h-0 h-full overflow-hidden bg-slate-950/35';

  if (showPreviewHeader) {
    const previewHeader = document.createElement('div');
    previewHeader.className =
      'px-4 py-1.5 bg-slate-900/50 border-b border-slate-800/70 flex items-center justify-between text-[11px] text-slate-400 shrink-0';
    previewHeader.innerHTML = `
      <span class="flex items-center gap-1.5 font-semibold text-slate-300">
        <span class="text-indigo-400">${getIcon('eye')}</span>
        <span>Vista Previa en Tiempo Real</span>
      </span>
      <span class="font-mono text-[10px]">${previewSubtitle}</span>
    `;
    previewPane.appendChild(previewHeader);
  }

  const previewScrollWrap = document.createElement('div');
  previewScrollWrap.className = `flex-1 overflow-y-auto custom-scrollbar ${
    centeredPreview ? 'p-5 sm:p-6' : 'p-4'
  }`;

  const previewContentEl = document.createElement('article');
  previewContentEl.className = centeredPreview ? 'max-w-3xl mx-auto' : 'w-full';

  previewScrollWrap.appendChild(previewContentEl);
  previewPane.appendChild(previewScrollWrap);

  contentGrid.append(editorPane, previewPane);
  root.appendChild(contentGrid);

  // =========================================================================
  // INTERACCIÓN DE ENLACES INTERNOS (.md) Y ANCLAS (#seccion)
  // =========================================================================
  previewContentEl.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-md-link]');
    if (!link) return;

    const linkType = link.getAttribute('data-md-link-type');
    const rawHref = link.getAttribute('data-md-link') || '';

    if (linkType === 'external') {
      return;
    }

    e.preventDefault();

    if (linkType === 'anchor') {
      const hash = rawHref.replace(/^#/, '');
      const found = scrollToAnchor(hash);
      if (!found) {
        Toast.info(`Sección no encontrada en el documento: #${hash}`);
      }
      return;
    }

    if (linkType === 'internal') {
      if (typeof onNavigateLink === 'function') {
        onNavigateLink({ href: rawHref, raw: rawHref });
      } else {
        Toast.info(`Enlace a documento: ${rawHref}`);
      }
    }
  });

  // =========================================================================
  // FUNCIONES INTERNAS
  // =========================================================================
  function insertSnippet(prefix, suffix = '', sample = 'texto') {
    if (readOnly) return;
    if (currentMode === 'preview') {
      setMode('split');
    }
    const ta = codeEditor.textarea;
    const start = ta.selectionStart || 0;
    const end = ta.selectionEnd || 0;
    const current = ta.value;
    const selected = current.slice(start, end) || sample;
    const replacement = `${prefix}${selected}${suffix}`;

    ta.focus();
    ta.setSelectionRange(start, end);

    let usedExec = false;
    try {
      usedExec = document.execCommand('insertText', false, replacement);
    } catch {
      usedExec = false;
    }

    if (!usedExec) {
      ta.setRangeText(replacement, start, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }

    const selStart = start + prefix.length;
    const selEnd = selStart + selected.length;
    ta.setSelectionRange(selStart, selEnd);
  }

  function updateWordCount() {
    if (!wordCountBadge) return;
    const trimmed = currentValue.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    wordCountBadge.textContent = `${words} palabra${words === 1 ? '' : 's'}`;
  }

  function scrollToAnchor(rawHash = '') {
    const clean = String(rawHash || '').replace(/^#/, '').trim();
    if (!clean) return false;

    let decoded = clean;
    try {
      decoded = decodeURIComponent(clean);
    } catch {
      decoded = clean;
    }

    const targetSlug = slugifyHeading(decoded);
    const targetLower = decoded.toLowerCase();

    const headings = Array.from(previewContentEl.querySelectorAll('[data-md-heading]'));
    const match =
      headings.find((el) => el.getAttribute('data-md-heading') === targetSlug) ||
      headings.find((el) => el.getAttribute('data-md-heading-raw') === targetLower) ||
      headings.find((el) => el.getAttribute('id') === targetLower) ||
      headings.find((el) => (el.textContent || '').trim().toLowerCase() === targetLower);

    if (!match) return false;

    match.scrollIntoView({ behavior: 'smooth', block: 'start' });
    match.classList.remove('ag-md-anchor-flash');
    void match.offsetWidth;
    match.classList.add('ag-md-anchor-flash');
    return true;
  }

  function hydrateMermaidAndAnchor() {
    if (destroyed || !previewContentEl.isConnected) return;
    renderMermaidBlocks(previewContentEl).then(() => {
      if (!destroyed && pendingAnchor) {
        const anchorToGo = pendingAnchor;
        pendingAnchor = null;
        scrollToAnchor(anchorToGo);
      }
    });
  }

  function renderPreview({ debounceMermaid = false } = {}) {
    previewContentEl.innerHTML = renderMarkdownToHtml(currentValue);

    if (mermaidTimer) {
      clearTimeout(mermaidTimer);
      mermaidTimer = null;
    }

    const hasMermaid = previewContentEl.querySelector('[data-mermaid-block="true"]') !== null;
    if (!hasMermaid) {
      if (pendingAnchor) {
        const anchorToGo = pendingAnchor;
        pendingAnchor = null;
        requestAnimationFrame(() => scrollToAnchor(anchorToGo));
      }
      return;
    }

    if (debounceMermaid) {
      mermaidTimer = setTimeout(() => {
        mermaidTimer = null;
        hydrateMermaidAndAnchor();
      }, 280);
    } else {
      requestAnimationFrame(() => hydrateMermaidAndAnchor());
    }
  }

  function renderModeSwitch() {
    if (!modeSwitchWrap) return;
    modeSwitchWrap.innerHTML = '';
    [
      { id: 'preview', label: 'Preview' },
      { id: 'editor', label: 'Edición' },
      { id: 'split', label: 'Dividido' }
    ].forEach((m) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = m.label;
      btn.className = `px-2.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
        currentMode === m.id
          ? 'bg-indigo-600 text-white'
          : 'text-slate-400 hover:text-slate-200'
      }`;
      btn.addEventListener('click', () => {
        setMode(m.id);
      });
      modeSwitchWrap.appendChild(btn);
    });
  }

  function applyLayout() {
    contentGrid.className = `flex-1 min-h-0 grid ${
      currentMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
    } divide-y lg:divide-y-0 lg:divide-x divide-slate-800/80 overflow-hidden`;

    editorPane.classList.toggle('hidden', currentMode === 'preview');
    previewPane.classList.toggle('hidden', currentMode === 'editor');

    if (formatBarWrap) {
      formatBarWrap.classList.toggle('hidden', currentMode === 'preview');
    }
    if (subBar && !showModeSwitch && !showWordCount && currentMode === 'preview') {
      subBar.classList.add('hidden');
    } else if (subBar) {
      subBar.classList.remove('hidden');
    }

    renderModeSwitch();

    if (currentMode !== 'editor') {
      renderPreview({ debounceMermaid: false });
    }
    if (currentMode !== 'preview') {
      codeEditor.refresh();
    }
  }

  function setMode(nextMode) {
    if (!['preview', 'editor', 'split'].includes(nextMode)) return;
    if (currentMode === nextMode) return;
    currentMode = nextMode;
    applyLayout();
    if (typeof onModeChange === 'function') {
      onModeChange(currentMode);
    }
  }

  // Inicialización
  updateWordCount();
  applyLayout();

  return {
    element: root,
    codeEditor,
    previewElement: previewContentEl,
    getValue: () => currentValue,
    setValue: (nextVal = '') => {
      currentValue = String(nextVal ?? '');
      codeEditor.setValue(currentValue);
      updateWordCount();
      if (currentMode !== 'editor') {
        renderPreview({ debounceMermaid: false });
      }
    },
    getMode: () => currentMode,
    setMode,
    insertSnippet,
    scrollToAnchor: (hash) => {
      if (!hash) return false;
      pendingAnchor = hash;
      if (currentMode === 'editor') {
        return false;
      }
      return scrollToAnchor(hash);
    },
    focus: (cursorAtEnd = false) => codeEditor.focus(cursorAtEnd),
    refresh: () => {
      updateWordCount();
      if (currentMode !== 'editor') {
        renderPreview({ debounceMermaid: false });
      }
      if (currentMode !== 'preview') {
        codeEditor.refresh();
      }
    },
    destroy: () => {
      destroyed = true;
      if (mermaidTimer) {
        clearTimeout(mermaidTimer);
        mermaidTimer = null;
      }
    }
  };
}
