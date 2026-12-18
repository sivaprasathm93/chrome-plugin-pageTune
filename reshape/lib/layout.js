// Layouts: turn a page into a grid of tiles ("terminal"), with CSS only.
//
// A layout is { columns, rows, gap, tiles: [{ id, site, selector, label, col, row, colSpan, rowSpan }] }.
// col / row are 1-based grid lines. `site` is the host the tile comes from; every tile is
// from the current site for now, but it is stored so a layout can later mix sites.
//
// How the CSS works (no DOM is moved, so the site's own scripts are not disturbed):
// 1. Everything that is not a tile, inside a tile, or an ancestor of a tile is hidden.
// 2. Ancestors of tiles get display: contents: their boxes go away, so the tiles act as
//    direct children of <body>.
// 3. <body> becomes a full-window grid, and each tile is placed in its cells and scrolls
//    on its own.
// Rules that would match without any tile (the grid, the hiding) are behind body:has(tile),
// so pages of the site without the tiles are left alone. The others can only match when a
// tile is there, so they skip that check: the CSS stays short.

/** Layouts repeat the tile list several times, so they get more room in the CSS guard. */
export const LAYOUT_MAX_CSS = 40000;

export const TEMPLATES = [
  { id: 'cols-3', columns: 3, label: '3 columns' },
  { id: 'cols-4', columns: 4, label: '4 columns' },
  { id: 'cols-5', columns: 5, label: '5 columns' },
];

export const MIN_ROWS = 1;
export const MAX_ROWS = 4;
export const GAPS = [0, 4, 8, 12, 16];

export const DEFAULT_LAYOUT_SETTINGS = { columns: 3, rows: 2, gap: 8 };

const clampInt = (n, lo, hi, fallback) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
};

/** Settings or stored data -> a valid { columns, rows, gap }. */
export function sanitizeGrid(raw = {}) {
  const columns = TEMPLATES.some((t) => t.columns === Number(raw.columns))
    ? Number(raw.columns)
    : DEFAULT_LAYOUT_SETTINGS.columns;
  return {
    columns,
    rows: clampInt(raw.rows, MIN_ROWS, MAX_ROWS, DEFAULT_LAYOUT_SETTINGS.rows),
    gap: GAPS.includes(Number(raw.gap)) ? Number(raw.gap) : DEFAULT_LAYOUT_SETTINGS.gap,
  };
}

export function emptyLayout(settings) {
  return { ...sanitizeGrid(settings), tiles: [] };
}

export const isPlaced = (t) => t.col > 0 && t.row > 0;

/** True when two placed tiles share a cell. */
export function overlaps(a, b) {
  return a.col < b.col + b.colSpan && b.col < a.col + a.colSpan
    && a.row < b.row + b.rowSpan && b.row < a.row + a.rowSpan;
}

/** True when `tile` fits the grid and covers no other placed tile. */
export function fits(layout, tile) {
  if (tile.col < 1 || tile.row < 1 || tile.colSpan < 1 || tile.rowSpan < 1) return false;
  if (tile.col + tile.colSpan - 1 > layout.columns || tile.row + tile.rowSpan - 1 > layout.rows) return false;
  return !layout.tiles.some((t) => t.id !== tile.id && isPlaced(t) && overlaps(t, tile));
}

/**
 * After the column or row count changed: shrink tiles to fit, and send any tile that
 * still collides back to the tray (unplaced). Returns a new layout.
 */
export function refit(layout) {
  const out = { ...layout, tiles: [] };
  for (const t of layout.tiles) {
    const tile = { ...t };
    if (isPlaced(tile)) {
      if (tile.col > out.columns || tile.row > out.rows) {
        tile.col = 0;
        tile.row = 0;
      } else {
        tile.colSpan = Math.min(tile.colSpan, out.columns - tile.col + 1);
        tile.rowSpan = Math.min(tile.rowSpan, out.rows - tile.row + 1);
        if (!fits(out, tile)) { tile.col = 0; tile.row = 0; }
      }
    }
    out.tiles.push(tile);
  }
  return out;
}

/** Stored or imported data -> a valid layout, or null. Drops bad tiles. */
export function sanitizeLayout(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tiles)) return null;
  const grid = sanitizeGrid(raw);
  const layout = { ...grid, tiles: [] };
  for (const t of raw.tiles.slice(0, grid.columns * MAX_ROWS)) {
    const selector = typeof t?.selector === 'string' ? t.selector.trim().slice(0, 500) : '';
    if (!selector || /[{};]/.test(selector)) continue;
    const tile = {
      id: typeof t.id === 'string' && /^[\w-]{1,40}$/.test(t.id) ? t.id : 't' + Math.random().toString(36).slice(2, 9),
      site: typeof t.site === 'string' ? t.site.slice(0, 253) : '',
      selector,
      label: String(t.label || selector).slice(0, 80),
      col: clampInt(t.col, 0, grid.columns, 0),
      row: clampInt(t.row, 0, MAX_ROWS, 0),
      colSpan: clampInt(t.colSpan, 1, grid.columns, 1),
      rowSpan: clampInt(t.rowSpan, 1, MAX_ROWS, 1),
    };
    if (!tile.col || !tile.row) { tile.col = 0; tile.row = 0; }
    layout.tiles.push(tile);
  }
  return refit(layout);
}

/** Only what is stored: no UI state. */
export function layoutForStorage(layout) {
  return {
    columns: layout.columns,
    rows: layout.rows,
    gap: layout.gap,
    tiles: layout.tiles.map(({ id, site, selector, label, col, row, colSpan, rowSpan }) =>
      ({ id, site, selector, label, col, row, colSpan, rowSpan })),
  };
}

export function layoutName(layout) {
  const n = layout.tiles.filter(isPlaced).length;
  return `Layout: ${layout.columns} columns, ${n} tile${n === 1 ? '' : 's'}`;
}

/** The layout as CSS, or '' when no tile is placed. The panel still runs it through the CSS guard. */
export function compileLayout(layout) {
  const placed = layout.tiles.filter(isPlaced);
  if (!placed.length) return '';
  const any = `:is(${placed.map((t) => t.selector).join(', ')})`;
  const on = `body:has(${any})`;
  const gap = `${layout.gap}px`;
  const css = [
    // The window no longer scrolls; each tile does.
    `html:has(${any}) { overflow: hidden; height: 100%; }`,
    `${on} { display: grid; grid-template-columns: repeat(${layout.columns}, minmax(0, 1fr)); grid-template-rows: repeat(${layout.rows}, minmax(0, 1fr)); gap: ${gap}; box-sizing: border-box; width: 100vw; height: 100vh; min-height: 0; max-width: none; margin: 0; padding: ${gap}; overflow: hidden; }`,
    // 1. Hide what is not a tile, inside one, or on the way to one.
    `${on} :not(:has(${any}), ${any}, ${any} *) { display: none; }`,
    // 2. Ancestors of tiles lose their boxes. Their ::before / ::after would turn into
    //    stray grid items, so they go too.
    `body :has(${any}):not(${any}) { display: contents; }`,
    `${on}::before, ${on}::after, body :has(${any}):not(${any})::before, body :has(${any}):not(${any})::after { display: none; }`,
    // 3. Every tile is a panel that scrolls on its own. Fixed and sticky tiles are pulled
    //    back into the grid; site sizes and offsets are lifted so the cell decides.
    `body ${any} { position: relative; inset: auto; float: none; transform: none; translate: none; box-sizing: border-box; width: auto; height: auto; min-width: 0; min-height: 0; max-width: none; max-height: none; margin: 0; overflow: auto; z-index: auto; border-radius: 6px; outline: 1px solid rgba(127, 127, 127, 0.35); }`,
  ];
  for (const t of placed) {
    css.push(`body :is(${t.selector}) { grid-column: ${t.col} / span ${t.colSpan}; grid-row: ${t.row} / span ${t.rowSpan}; }`);
  }
  return css.join('\n');
}
