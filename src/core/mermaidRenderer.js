import { escapeHtml } from './syntaxHighlighter.js';
import { Modal } from '../components/ui/Modal.js';
import { Toast } from '../components/ui/Toast.js';
import { createButton } from '../components/ui/Button.js';

const MERMAID_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs',
  'https://unpkg.com/mermaid@11/dist/mermaid.esm.min.mjs'
];

let mermaidLoadPromise = null;
let renderSeq = 0;
let renderQueue = Promise.resolve();

/**
 * Carga bajo demanda la librería Mermaid desde CDN y la configura con el tema oscuro de AG-DevTool.
 */
async function getMermaid() {
  if (mermaidLoadPromise) return mermaidLoadPromise;

  mermaidLoadPromise = (async () => {
    let lastError = null;
    for (const url of MERMAID_CDN_URLS) {
      try {
        const mod = await import(url);
        const mermaid = mod?.default || mod;
        if (mermaid && typeof mermaid.render === 'function') {
          mermaid.initialize({
            startOnLoad: false,
            theme: 'dark',
            securityLevel: 'strict',
            suppressErrorRendering: true,
            fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
            er: {
              useMaxWidth: true
            },
            flowchart: {
              useMaxWidth: true,
              htmlLabels: true
            },
            themeVariables: {
              darkMode: true,
              background: '#020617',
              primaryColor: '#1e1b4b',
              primaryTextColor: '#e2e8f0',
              primaryBorderColor: '#6366f1',
              lineColor: '#818cf8',
              secondaryColor: '#0f172a',
              tertiaryColor: '#1e293b',
              mainBkg: '#0f172a',
              nodeBorder: '#475569',
              clusterBkg: '#0f172a',
              clusterBorder: '#334155',
              titleColor: '#f8fafc',
              edgeLabelBackground: '#0f172a',
              attributeBackgroundColorOdd: '#0f172a',
              attributeBackgroundColorEven: '#1e293b'
            }
          });
          return mermaid;
        }
      } catch (err) {
        lastError = err;
      }
    }
    mermaidLoadPromise = null;
    throw lastError || new Error('No se pudo cargar Mermaid desde CDN');
  })();

  return mermaidLoadPromise;
}

/**
 * Extrae las dimensiones reales (1:1 en px) del SVG generado por Mermaid a partir de su viewBox.
 */
function getSvgNaturalSize(svgEl) {
  const vbAttr = svgEl?.getAttribute('viewBox');
  if (vbAttr) {
    const parts = vbAttr
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] };
    }
  }

  const attrW = parseFloat(svgEl?.getAttribute('width') || '');
  const attrH = parseFloat(svgEl?.getAttribute('height') || '');
  if (Number.isFinite(attrW) && Number.isFinite(attrH) && attrW > 0 && attrH > 0) {
    return { width: attrW, height: attrH };
  }

  const rect = svgEl?.getBoundingClientRect();
  return {
    width: Math.max(300, rect?.width || 800),
    height: Math.max(200, rect?.height || 500)
  };
}

/**
 * Abre un diagrama SVG Mermaid en un Modal amplio con zoom vectorial real (basado en viewBox),
 * zoom con rueda centrado en el cursor, arrastre (pan) y botones Ajustar / 100% (tamaño legible).
 */
function openMermaidZoomModal(svgMarkup) {
  const MIN_SCALE = 0.05; // 5% (panorámica para diagramas muy grandes)
  const MAX_SCALE = 10; // 1000% sobre tamaño real 1:1 del SVG

  let currentScale = 1;
  let isFitMode = false;
  let naturalWidth = 800;
  let naturalHeight = 500;

  const wrapper = document.createElement('div');
  wrapper.className =
    'flex flex-col h-[calc(88vh-170px)] min-h-[340px] bg-slate-950 rounded-xl border border-slate-800 overflow-hidden';

  const bar = document.createElement('div');
  bar.className =
    'px-3 py-2 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0';

  const hint = document.createElement('span');
  hint.className = 'text-[11px] text-slate-400';
  hint.textContent = 'Arrastra para mover · Rueda para zoom · Doble clic para acercar al 100%';

  const zoomControls = document.createElement('div');
  zoomControls.className = 'flex flex-wrap items-center gap-1.5';

  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'text-xs font-mono text-slate-200 min-w-[3.7rem] text-center select-none';
  zoomLabel.textContent = '100%';

  const stage = document.createElement('div');
  stage.className =
    'flex-1 overflow-auto custom-scrollbar bg-slate-950/85 relative cursor-grab select-none';

  const innerPad = document.createElement('div');
  innerPad.className = 'inline-flex items-center justify-center min-w-full min-h-full p-6';

  const canvas = document.createElement('div');
  canvas.className = 'ag-mermaid-modal-canvas shrink-0';
  canvas.innerHTML = svgMarkup;

  const svgEl = canvas.querySelector('svg');
  if (svgEl) {
    const dims = getSvgNaturalSize(svgEl);
    naturalWidth = dims.width;
    naturalHeight = dims.height;

    svgEl.removeAttribute('width');
    svgEl.removeAttribute('height');
    svgEl.style.maxWidth = 'none';
    svgEl.style.maxHeight = 'none';
    svgEl.style.display = 'block';
  }

  function updateZoomLabel() {
    const pct = Math.max(1, Math.round(currentScale * 100));
    zoomLabel.textContent = isFitMode ? `${pct}%` : `${pct}%`;
    zoomLabel.title = `Escala respecto al tamaño legible 1:1 (${Math.round(naturalWidth)} × ${Math.round(
      naturalHeight
    )} px)`;
  }

  /**
   * Aplica una escala vectorial real al SVG conservando exactamente el punto del diagrama bajo el puntero.
   */
  function applyScale(nextScale, { focalX = null, focalY = null, fit = false } = {}) {
    if (!svgEl) return;
    const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));

    const fx = focalX !== null ? focalX : stage.clientWidth / 2;
    const fy = focalY !== null ? focalY : stage.clientHeight / 2;

    const stageRect = stage.getBoundingClientRect();
    const svgRect = svgEl.getBoundingClientRect();
    const relX =
      svgRect.width > 0
        ? Math.max(0, Math.min(1, (stageRect.left + fx - svgRect.left) / svgRect.width))
        : 0.5;
    const relY =
      svgRect.height > 0
        ? Math.max(0, Math.min(1, (stageRect.top + fy - svgRect.top) / svgRect.height))
        : 0.5;

    currentScale = clamped;
    isFitMode = fit;

    const targetW = Math.max(24, Math.round(naturalWidth * currentScale));
    const targetH = Math.max(24, Math.round(naturalHeight * currentScale));
    svgEl.style.width = `${targetW}px`;
    svgEl.style.height = `${targetH}px`;
    updateZoomLabel();

    if (fit) {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    } else {
      const nextSvgRect = svgEl.getBoundingClientRect();
      const nextStageRect = stage.getBoundingClientRect();
      const targetContentX =
        nextSvgRect.left - nextStageRect.left + stage.scrollLeft + relX * nextSvgRect.width;
      const targetContentY =
        nextSvgRect.top - nextStageRect.top + stage.scrollTop + relY * nextSvgRect.height;
      stage.scrollLeft = Math.max(0, targetContentX - fx);
      stage.scrollTop = Math.max(0, targetContentY - fy);
    }
  }

  function computeFitScale() {
    const availW = Math.max(200, stage.clientWidth - 48);
    const availH = Math.max(160, stage.clientHeight - 48);
    return Math.min(availW / naturalWidth, availH / naturalHeight, 1);
  }

  function fitToViewport() {
    applyScale(computeFitScale(), { fit: true });
  }

  function zoomByFactor(factor, focal = {}) {
    applyScale(currentScale * factor, { ...focal, fit: false });
  }

  // Zoom con rueda del mouse centrado en la posición del puntero
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const focalX = e.clientX - rect.left;
      const focalY = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
      zoomByFactor(factor, { focalX, focalY });
    },
    { passive: false }
  );

  // Arrastrar para desplazar (pan)
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let startScrollLeft = 0;
  let startScrollTop = 0;

  stage.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    isDragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    startScrollLeft = stage.scrollLeft;
    startScrollTop = stage.scrollTop;
    stage.classList.remove('cursor-grab');
    stage.classList.add('cursor-grabbing');
  });

  const handleMouseMove = (e) => {
    if (!isDragging) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    stage.scrollLeft = startScrollLeft - dx;
    stage.scrollTop = startScrollTop - dy;
  };

  const handleMouseUp = () => {
    if (!isDragging) return;
    isDragging = false;
    stage.classList.remove('cursor-grabbing');
    stage.classList.add('cursor-grab');
  };

  window.addEventListener('mousemove', handleMouseMove);
  window.addEventListener('mouseup', handleMouseUp);

  // Doble clic: alterna entre Ajustar y 100% (centrado donde hizo doble clic)
  stage.addEventListener('dblclick', (e) => {
    const rect = stage.getBoundingClientRect();
    const focalX = e.clientX - rect.left;
    const focalY = e.clientY - rect.top;
    if (Math.abs(currentScale - 1) < 0.08) {
      fitToViewport();
    } else {
      applyScale(1, { focalX, focalY, fit: false });
    }
  });

  zoomControls.append(
    createButton({
      icon: 'zoomOut',
      variant: 'ghost',
      size: 'xs',
      title: 'Alejar',
      onClick: () => zoomByFactor(1 / 1.35)
    }),
    zoomLabel,
    createButton({
      icon: 'zoomIn',
      variant: 'ghost',
      size: 'xs',
      title: 'Acercar',
      onClick: () => zoomByFactor(1.35)
    }),
    createButton({
      label: '100%',
      variant: 'outline',
      size: 'xs',
      title: 'Tamaño real legible (1:1)',
      onClick: () => applyScale(1, { fit: false })
    }),
    createButton({
      label: 'Ajustar',
      variant: 'secondary',
      size: 'xs',
      title: 'Ajustar diagrama completo a la ventana',
      onClick: () => fitToViewport()
    }),
    createButton({
      label: 'SVG',
      icon: 'download',
      variant: 'ghost',
      size: 'xs',
      title: 'Descargar diagrama en formato SVG',
      onClick: () => {
        const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'diagrama-mermaid.svg';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        Toast.success('Diagrama SVG descargado');
      }
    })
  );

  bar.append(hint, zoomControls);
  innerPad.appendChild(canvas);
  stage.appendChild(innerPad);
  wrapper.append(bar, stage);

  let modalRef = null;
  modalRef = Modal.open({
    title: 'Diagrama Mermaid',
    size: 'full',
    content: wrapper,
    onClose: () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    },
    footer: [
      createButton({
        label: 'Cerrar',
        variant: 'secondary',
        size: 'sm',
        onClick: () => modalRef?.close()
      })
    ]
  });

  // Ajustar inicialmente una vez montado en el DOM para leer stage.clientWidth/clientHeight reales
  requestAnimationFrame(() => {
    const fitScale = computeFitScale();
    if (fitScale < 0.99) {
      applyScale(fitScale, { fit: true });
    } else {
      applyScale(1, { fit: false });
    }
  });
}

/**
 * Crea un botón compacto para la barra del bloque Mermaid.
 */
function createToolbarMiniBtn(label, title, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  btn.title = title;
  btn.className =
    'px-2 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700 text-[10px] font-mono normal-case tracking-normal text-slate-300 hover:text-white border border-slate-700/80 transition-colors cursor-pointer';
  btn.addEventListener('click', onClick);
  return btn;
}

/**
 * Ejecuta mermaid.render de manera serializada para evitar colisiones de estado interno.
 */
function renderSvgSerialized(mermaid, id, code) {
  const task = renderQueue.then(async () => {
    try {
      const result = await mermaid.render(id, code);
      return result?.svg || '';
    } finally {
      // Limpiar cualquier nodo temporal que Mermaid deje en body si hubo error
      const leftover = document.getElementById(`d${id}`);
      if (leftover && leftover.parentElement === document.body) {
        leftover.remove();
      }
    }
  });
  renderQueue = task.catch(() => {});
  return task;
}

/**
 * Hidrata todos los bloques [data-mermaid-block="true"] dentro de un contenedor DOM.
 */
export async function renderMermaidBlocks(container) {
  if (!container || !container.isConnected) return;

  const blocks = Array.from(container.querySelectorAll('[data-mermaid-block="true"]'));
  if (blocks.length === 0) return;

  let mermaid = null;
  let loadError = null;
  try {
    mermaid = await getMermaid();
  } catch (err) {
    loadError = err;
  }

  for (const block of blocks) {
    if (!block.isConnected) return;

    const diagramEl = block.querySelector('.ag-mermaid-diagram');
    const sourcePre = block.querySelector('.ag-mermaid-source');
    const sourceCodeEl = sourcePre?.querySelector('code');
    const actionsEl = block.querySelector('.ag-mermaid-actions');
    if (!diagramEl || !sourcePre || !sourceCodeEl) continue;

    const rawCode = (sourceCodeEl.textContent || '').trim();
    let showingSource = false;
    let renderedSvg = '';

    if (actionsEl) {
      actionsEl.innerHTML = '';

      const toggleBtn = createToolbarMiniBtn('Código', 'Alternar entre diagrama y código Mermaid', () => {
        showingSource = !showingSource;
        diagramEl.classList.toggle('hidden', showingSource);
        sourcePre.classList.toggle('hidden', !showingSource);
        toggleBtn.textContent = showingSource ? 'Diagrama' : 'Código';
      });

      const copyBtn = createToolbarMiniBtn('Copiar', 'Copiar definición Mermaid', () => {
        navigator.clipboard?.writeText(rawCode);
        Toast.success('Código Mermaid copiado');
      });

      actionsEl.append(toggleBtn, copyBtn);
    }

    if (!rawCode) {
      diagramEl.innerHTML = `<span class="text-xs text-slate-500">Bloque Mermaid vacío</span>`;
      continue;
    }

    if (loadError || !mermaid) {
      diagramEl.innerHTML = `
        <div class="w-full text-left space-y-2">
          <div class="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs">
            No se pudo cargar el motor de diagramas Mermaid (verifica conexión a internet). Mostrando el código fuente:
          </div>
        </div>
      `;
      sourcePre.classList.remove('hidden');
      continue;
    }

    try {
      const renderId = `ag-mmd-${++renderSeq}-${Date.now().toString(36)}`;
      renderedSvg = await renderSvgSerialized(mermaid, renderId, rawCode);

      if (!block.isConnected) return;

      diagramEl.innerHTML = renderedSvg;
      const svgEl = diagramEl.querySelector('svg');
      if (svgEl) {
        svgEl.classList.add('max-w-full', 'h-auto', 'mx-auto');
      }

      if (actionsEl && renderedSvg) {
        const expandBtn = createToolbarMiniBtn('Ampliar', 'Abrir diagrama en vista ampliada', () => {
          openMermaidZoomModal(renderedSvg);
        });
        actionsEl.insertBefore(expandBtn, actionsEl.firstChild);
      }
    } catch (err) {
      if (!block.isConnected) return;
      const msg = err?.message || 'Error de sintaxis en el diagrama Mermaid';
      diagramEl.innerHTML = `
        <div class="w-full text-left space-y-2">
          <div class="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-mono whitespace-pre-wrap">${escapeHtml(
            msg
          )}</div>
        </div>
      `;
      sourcePre.classList.remove('hidden');
    }
  }
}
