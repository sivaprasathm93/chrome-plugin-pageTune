// Layout editor in the side panel: a small grid of cells and a tray of tiles.
// Tiles are dragged from the tray onto the grid, moved, resized from their corner, or
// dragged back to the tray. Keyboard: arrows move, Shift+arrows resize, Delete takes a tile
// off the grid, Enter on a tray tile puts it in the first free cell.
// The editor only edits the layout object; onChange(layout) tells the panel to preview it.

import { TEMPLATES, MIN_ROWS, MAX_ROWS, GAPS, fits, isPlaced, refit } from '../lib/layout.js';

const MIME = 'application/x-pagetune-tile';

export function createLayoutEditor({ grid, tray, columns, rows, gap, onChange, onMessage }) {
  let layout = null;
  let drag = null; // { id, offCol, offRow } while a tile is dragged
  let focusId = null; // tile to focus after the next render

  const tile = (id) => layout.tiles.find((t) => t.id === id);

  function commit(next, { focus } = {}) {
    layout = next;
    focusId = focus ?? null;
    render();
    onChange(layout);
  }

  function withTile(id, patch) {
    return { ...layout, tiles: layout.tiles.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
  }

  /** First free cell for a 1×1 tile, or null. */
  function freeCell(l = layout) {
    for (let r = 1; r <= l.rows; r++) {
      for (let c = 1; c <= l.columns; c++) {
        if (fits(l, { id: '', col: c, row: r, colSpan: 1, rowSpan: 1 })) return { col: c, row: r };
      }
    }
    return null;
  }

  /** Grid cell under a point, or null when the point is outside the grid. */
  function cellAt(x, y) {
    const box = grid.getBoundingClientRect();
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    for (const cell of grid.querySelectorAll('.lcell')) {
      const r = cell.getBoundingClientRect();
      // Count the gap to the right / below as part of the cell, so there is no dead zone.
      if (x >= r.left && x <= r.right + 4 && y >= r.top && y <= r.bottom + 4) {
        return { col: Number(cell.dataset.col), row: Number(cell.dataset.row) };
      }
    }
    return null;
  }

  /** Put a tile with its top-left cell at col/row. Shrinks it to fit the edge. */
  function placeAt(id, col, row) {
    const t = tile(id);
    if (!t) return false;
    col = Math.max(1, Math.min(layout.columns, col));
    row = Math.max(1, Math.min(layout.rows, row));
    const span = isPlaced(t) ? { colSpan: t.colSpan, rowSpan: t.rowSpan } : { colSpan: 1, rowSpan: 1 };
    const tries = [
      { col, row, colSpan: Math.min(span.colSpan, layout.columns - col + 1), rowSpan: Math.min(span.rowSpan, layout.rows - row + 1) },
      { col, row, colSpan: 1, rowSpan: 1 },
    ];
    for (const pos of tries) {
      if (fits(layout, { ...t, ...pos })) {
        commit(withTile(id, pos), { focus: id });
        return true;
      }
    }
    onMessage('That spot is taken. Drop the tile on an empty cell, or make the other tile smaller.', 'error');
    return false;
  }

  function unplace(id) {
    commit(withTile(id, { col: 0, row: 0, colSpan: 1, rowSpan: 1 }), { focus: id });
  }

  function removeTile(id) {
    commit({ ...layout, tiles: layout.tiles.filter((t) => t.id !== id) });
  }

  // ---- rendering ----

  function tileEl(t) {
    const el = document.createElement('div');
    el.className = 'ltile';
    el.draggable = true;
    el.tabIndex = 0;
    el.dataset.id = t.id;
    el.title = t.selector;
    el.setAttribute('role', isPlaced(t) ? 'gridcell' : 'button');
    el.setAttribute('aria-label', isPlaced(t)
      ? `${t.label}: column ${t.col}, row ${t.row}, ${t.colSpan} wide, ${t.rowSpan} tall`
      : `${t.label}: not on the grid. Press Enter to place it.`);

    const name = document.createElement('span');
    name.className = 'lname';
    name.textContent = t.label;

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'lx';
    x.textContent = '×';
    x.title = 'Remove this tile';
    x.setAttribute('aria-label', `Remove tile ${t.label}`);
    x.draggable = false;
    x.addEventListener('click', (e) => { e.stopPropagation(); removeTile(t.id); });

    el.append(name, x);

    if (isPlaced(t)) {
      el.style.gridColumn = `${t.col} / span ${t.colSpan}`;
      el.style.gridRow = `${t.row} / span ${t.rowSpan}`;
      const handle = document.createElement('span');
      handle.className = 'lresize';
      handle.title = 'Drag to resize';
      handle.addEventListener('pointerdown', (e) => startResize(e, t.id, el));
      // Without this the pointerdown on the handle starts a native drag of the tile.
      handle.addEventListener('dragstart', (e) => e.preventDefault());
      el.append(handle);
    } else {
      el.addEventListener('click', () => placeFirstFree(t.id));
    }

    el.addEventListener('dragstart', (e) => {
      if (e.target !== el) return;
      const start = cellAt(e.clientX, e.clientY);
      drag = {
        id: t.id,
        offCol: isPlaced(t) && start ? start.col - t.col : 0,
        offRow: isPlaced(t) && start ? start.row - t.row : 0,
      };
      e.dataTransfer.setData(MIME, t.id);
      e.dataTransfer.effectAllowed = 'move';
      requestAnimationFrame(() => el.classList.add('dragging'));
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      drag = null;
      clearOver();
    });
    el.addEventListener('keydown', (e) => onTileKey(e, t.id));
    return el;
  }

  function render() {
    if (!layout) return;
    renderControls();

    grid.style.gridTemplateColumns = `repeat(${layout.columns}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = `repeat(${layout.rows}, minmax(46px, auto))`;
    const nodes = [];
    for (let r = 1; r <= layout.rows; r++) {
      for (let c = 1; c <= layout.columns; c++) {
        const cell = document.createElement('div');
        cell.className = 'lcell';
        cell.dataset.col = String(c);
        cell.dataset.row = String(r);
        cell.style.gridColumn = String(c);
        cell.style.gridRow = String(r);
        nodes.push(cell);
      }
    }
    for (const t of layout.tiles.filter(isPlaced)) nodes.push(tileEl(t));
    grid.replaceChildren(...nodes);
    tray.replaceChildren(...layout.tiles.filter((t) => !isPlaced(t)).map(tileEl));

    if (focusId) {
      const el = grid.querySelector(`[data-id="${focusId}"]`) || tray.querySelector(`[data-id="${focusId}"]`);
      el?.focus();
      focusId = null;
    }
  }

  function renderControls() {
    columns.replaceChildren(...TEMPLATES.map((tpl) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(tpl.columns === layout.columns));
      b.textContent = String(tpl.columns);
      b.title = tpl.label;
      b.addEventListener('click', () => setGrid({ columns: tpl.columns }));
      return b;
    }));
    fillSelect(rows, range(MIN_ROWS, MAX_ROWS), layout.rows, (n) => `${n}`);
    fillSelect(gap, GAPS, layout.gap, (n) => `${n}px`);
  }

  function setGrid(patch) {
    const next = refit({ ...layout, ...patch });
    const bumped = layout.tiles.filter((t) => isPlaced(t)).length - next.tiles.filter(isPlaced).length;
    commit(next);
    if (bumped > 0) onMessage(`${bumped} tile${bumped === 1 ? '' : 's'} did not fit and went back to the tray.`);
  }

  function placeFirstFree(id) {
    const cell = freeCell();
    if (!cell) {
      onMessage('The grid is full. Add a row, pick more columns, or make a tile smaller.', 'error');
      return;
    }
    placeAt(id, cell.col, cell.row);
  }

  // ---- drag and drop ----

  function clearOver() {
    for (const el of grid.querySelectorAll('.lcell.over')) el.classList.remove('over');
    tray.classList.remove('over');
  }

  function targetFor(e) {
    const cell = cellAt(e.clientX, e.clientY);
    if (!cell || !drag) return null;
    return { col: cell.col - drag.offCol, row: cell.row - drag.offRow };
  }

  grid.addEventListener('dragover', (e) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearOver();
    const pos = targetFor(e);
    const t = tile(drag.id);
    if (!pos || !t) return;
    const w = isPlaced(t) ? t.colSpan : 1;
    const h = isPlaced(t) ? t.rowSpan : 1;
    for (const cell of grid.querySelectorAll('.lcell')) {
      const c = Number(cell.dataset.col);
      const r = Number(cell.dataset.row);
      if (c >= pos.col && c < pos.col + w && r >= pos.row && r < pos.row + h) cell.classList.add('over');
    }
  });
  grid.addEventListener('dragleave', (e) => {
    if (!grid.contains(e.relatedTarget)) clearOver();
  });
  grid.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    const pos = targetFor(e);
    const id = drag.id;
    clearOver();
    drag = null;
    if (pos) placeAt(id, pos.col, pos.row);
  });

  tray.addEventListener('dragover', (e) => {
    if (!drag || !isPlaced(tile(drag.id) || {})) return;
    e.preventDefault();
    tray.classList.add('over');
  });
  tray.addEventListener('dragleave', (e) => {
    if (!tray.contains(e.relatedTarget)) tray.classList.remove('over');
  });
  tray.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    const id = drag.id;
    clearOver();
    drag = null;
    unplace(id);
  });

  // ---- resize from the corner handle ----

  function startResize(e, id, el) {
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const t = tile(id);
    let size = { colSpan: t.colSpan, rowSpan: t.rowSpan };
    const move = (ev) => {
      const cell = cellAt(ev.clientX, ev.clientY);
      if (!cell) return;
      const next = { colSpan: Math.max(1, cell.col - t.col + 1), rowSpan: Math.max(1, cell.row - t.row + 1) };
      if (next.colSpan === size.colSpan && next.rowSpan === size.rowSpan) return;
      if (!fits(layout, { ...t, ...next })) return;
      size = next;
      el.style.gridColumn = `${t.col} / span ${size.colSpan}`;
      el.style.gridRow = `${t.row} / span ${size.rowSpan}`;
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      if (size.colSpan !== t.colSpan || size.rowSpan !== t.rowSpan) commit(withTile(id, size), { focus: id });
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  // ---- keyboard ----

  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  function onTileKey(e, id) {
    if (e.target !== e.currentTarget) return; // the × button handles its own keys
    const t = tile(id);
    if (!t) return;
    if (!isPlaced(t)) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        placeFirstFree(id);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeTile(id);
      }
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      unplace(id);
      return;
    }
    const d = ARROWS[e.key];
    if (!d) return;
    e.preventDefault();
    const next = e.shiftKey
      ? { colSpan: t.colSpan + d[0], rowSpan: t.rowSpan + d[1] }
      : { col: t.col + d[0], row: t.row + d[1] };
    if (fits(layout, { ...t, ...next })) commit(withTile(id, next), { focus: id });
  }

  rows.addEventListener('change', () => setGrid({ rows: Number(rows.value) }));
  gap.addEventListener('change', () => commit({ ...layout, gap: Number(gap.value) }));

  return {
    /** Show a layout without reporting it as a change. */
    set(next) {
      layout = next;
      render();
    },
    get: () => layout,
    /** Add a tile and put it in the first free cell (or the tray when the grid is full). */
    add(t) {
      const cell = freeCell();
      const placed = cell ? { ...t, ...cell, colSpan: 1, rowSpan: 1 } : { ...t, col: 0, row: 0, colSpan: 1, rowSpan: 1 };
      commit({ ...layout, tiles: [...layout.tiles, placed] }, { focus: t.id });
      return !!cell;
    },
    clear() {
      commit({ ...layout, tiles: [] });
    },
  };
}

function range(lo, hi) {
  const out = [];
  for (let i = lo; i <= hi; i++) out.push(i);
  return out;
}

export function fillSelect(select, values, current, label) {
  if (select.options.length !== values.length) {
    select.replaceChildren(...values.map((v) => new Option(label(v), String(v))));
  }
  select.value = String(current);
}
