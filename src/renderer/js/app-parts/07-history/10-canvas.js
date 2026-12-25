  // ---- Canvas Implementation ----
  const canvasPanel = document.getElementById('canvas-panel');
  const canvasSvg = document.getElementById('canvas-svg');
  const btnCloseCanvas = document.getElementById('btn-close-canvas');
  const canvasObjects = new Map(); // Store object references

  window.initCanvas = function(attrs = {}) {
    if (!canvasPanel || !canvasSvg) {
      return { ok: false, error: t('js.10canvas.b34e4a52') };
    }

    // Close GeoGebra if open (only one split-screen at a time)

    window.setAppPanelOpen('canvas-panel', true);


    // Auto-clear canvas when initializing
    window.clearCanvas();
    const dimensions = String(attrs.viewBox || '').trim().split(/[\s,]+/).map(Number);
    const width = Math.min(16384,Math.max(1, Number(attrs.width) || 800));
    const height = Math.min(16384,Math.max(1, Number(attrs.height) || 600));
    canvasSvg.setAttribute('viewBox', dimensions.length === 4 && dimensions.every(Number.isFinite) && dimensions[2] > 0 && dimensions[3] > 0
      ? dimensions.join(' ') : `0 0 ${width} ${height}`);

    return { ok: true, message: t('js.10canvas.13446796') };
  };

  window.clearCanvas = function() {
    if (!canvasSvg) {
      return { ok: false, error: t('js.10canvas.8a869189') };
    }

    // Remove all child elements
    while (canvasSvg.firstChild) {
      canvasSvg.removeChild(canvasSvg.firstChild);
    }
    canvasObjects.clear();

    return { ok: true, message: t('js.10canvas.334b6271') };
  };

  function setDrawingAttributes(element, attributes) {
    for (const [key,value] of Object.entries(attributes || {})) {
      if (key === 'text' || key === 'textContent') { element.textContent = String(value); continue; }
      if (!/^(?:[xy][12]?|d|c[xy]|r[xy]?|width|height|points|fill|stroke|stroke-width|stroke-dasharray|stroke-linecap|stroke-linejoin|stroke-opacity|fill-opacity|opacity|font-size|font-weight|font-family|text-anchor|dominant-baseline|transform|viewBox)$/.test(key) || /url\s*\(/i.test(String(value))) continue;
      element.setAttribute(key, String(value));
    }
  }
  window.addCanvasObject = function(type, id, attributes) {
    if (!canvasSvg) {
      return { ok: false, error: t('js.10canvas.8a869189') };
    }

    if (canvasObjects.has(id)) {
      return { ok: false, error: t('js.10canvas.5262585d', { p0: id }) };
    }

    try {
      if (!['rect','circle','ellipse','line','polygon','polyline','path','text','g'].includes(type)) throw Error(t('js.10canvas.ac7b2a86'));
      const element = document.createElementNS('http://www.w3.org/2000/svg', type);
      element.setAttribute('id', 'drawing-' + id);

      // Set attributes
      setDrawingAttributes(element, attributes);

      canvasSvg.appendChild(element);
      canvasObjects.set(id, element);

      return { ok: true, message: t('js.10canvas.0a5188f1', { p0: id }) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  window.updateCanvasObject = function(id, attributes) {
    if (!canvasObjects.has(id)) {
      return { ok: false, error: t('js.10canvas.be73cef5', { p0: id }) };
    }

    try {
      const element = canvasObjects.get(id);
      setDrawingAttributes(element, attributes);

      return { ok: true, message: t('js.10canvas.b2c7808c', { p0: id }) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  window.deleteCanvasObject = function(id) {
    if (!canvasObjects.has(id)) {
      return { ok: false, error: t('js.10canvas.be73cef5', { p0: id }) };
    }

    try {
      const element = canvasObjects.get(id);
      element.remove();
      canvasObjects.delete(id);

      return { ok: true, message: t('js.10canvas.39ed92ed', { p0: id }) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  window.exportCanvasSVG = async function(filename, workspacePath) {
    if (!canvasSvg || !workspacePath) {
      return { ok: false, error: t('js.10canvas.3a2e8a20') };
    }

    try {
      // Get SVG content
      const svgContent = new XMLSerializer().serializeToString(canvasSvg);
      const fullSvg = `<?xml version="1.0" encoding="UTF-8"?>\n${svgContent}`;

      // Save to workspace
      const result = await window.api.writeFile(
        `${workspacePath}/${filename}`,
        fullSvg
      );

      if (result.ok) {
        return { ok: true, path: `${workspacePath}/${filename}`, message: t('js.10canvas.a3a0e306') };
      } else {
        return result;
      }
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  if (btnCloseCanvas) {
    btnCloseCanvas.addEventListener('click', () => {
      window.setAppPanelOpen('canvas-panel', false);

    });
  }
