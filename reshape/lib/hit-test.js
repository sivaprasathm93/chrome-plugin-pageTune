// Finds the element the user means at a point on screen. Classic script:
// injected next to lib/selector.js and exposes globalThis.ReshapeHitTest.
//
// document.elementFromPoint alone often gets it wrong:
// - transparent overlays (a full-card link, an empty positioned div) sit on top of the
//   content the user sees, so the overlay gets picked instead;
// - elements with pointer-events: none are skipped entirely, so you get their parent;
// - clicking an icon returns one <path> inside the SVG, not the icon.

(() => {
  if (globalThis.ReshapeHitTest) return;

  const REPLACED = new Set([
    'img', 'video', 'canvas', 'svg', 'iframe', 'picture', 'embed', 'object',
    'input', 'textarea', 'select', 'button', 'audio',
  ]);

  function isClear(color) {
    return color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color);
  }

  function rectContains(r, x, y) {
    return r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  /** An element that is on top but shows nothing itself: the user is looking through it. */
  function isInvisibleOverlay(el) {
    if (!(el instanceof HTMLElement) || REPLACED.has(el.localName)) return false;
    const cs = getComputedStyle(el);
    if (cs.opacity === '0') return true;
    if (el.children.length || el.textContent.trim()) return false;
    if (cs.position !== 'absolute' && cs.position !== 'fixed') return false;
    if (cs.backgroundImage !== 'none' || !isClear(cs.backgroundColor) || cs.boxShadow !== 'none') return false;
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if (parseFloat(cs[`border${side}Width`]) > 0 && !isClear(cs[`border${side}Color`])) return false;
    }
    if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) return false;
    return true;
  }

  /** A shape inside an SVG becomes the whole (outermost) <svg>. */
  function svgRoot(el) {
    let node = el;
    while (node instanceof SVGElement && node.ownerSVGElement) node = node.ownerSVGElement;
    return node;
  }

  /** Step into children that elementFromPoint cannot see (pointer-events: none). */
  function descendPassThrough(el, x, y) {
    for (let depth = 0; depth < 25; depth++) {
      if (el instanceof SVGElement) return el;
      let next = null;
      const kids = el.children;
      for (let i = kids.length - 1; i >= 0; i--) {
        const c = kids[i];
        const cs = getComputedStyle(c);
        if (cs.pointerEvents !== 'none' || cs.visibility === 'hidden' || cs.display === 'none') continue;
        if (rectContains(c.getBoundingClientRect(), x, y)) {
          next = c;
          break;
        }
      }
      if (!next) return el;
      el = next;
    }
    return el;
  }

  /**
   * The element the user is pointing at.
   * @param {number} x client X
   * @param {number} y client Y
   * @param {Element} [ignore] our own overlay host, never returned
   */
  function at(x, y, ignore) {
    const stack = document.elementsFromPoint(x, y);
    for (const hit of stack) {
      if (hit === document.documentElement) continue;
      if (ignore && (hit === ignore || ignore.contains(hit))) continue;
      if (isInvisibleOverlay(hit)) continue;
      return svgRoot(descendPassThrough(svgRoot(hit), x, y));
    }
    return document.body;
  }

  /** The child of `el` under the point, for stepping back down with ArrowDown. */
  function childAt(el, x, y) {
    for (let i = el.children.length - 1; i >= 0; i--) {
      const c = el.children[i];
      if (rectContains(c.getBoundingClientRect(), x, y)) return c;
    }
    return el.firstElementChild;
  }

  globalThis.ReshapeHitTest = { at, childAt, isInvisibleOverlay, rectContains };
})();
