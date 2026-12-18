// Pick mode. Injected on demand by the service worker (after lib/selector.js).
// Draws its highlight inside a Shadow DOM so the page and the overlay cannot
// style each other. Never changes the page itself.

(() => {
  if (globalThis.__reshape) return;

  const S = globalThis.ReshapeSelector;
  const Z = '2147483647';
  let host = null;
  let root = null;
  let box = null;
  let label = null;
  let hint = null;
  let current = null;
  let picking = false;
  let flashTimer = 0;
  let flashBoxes = []; // the boxes the running flash() will take away again
  let marked = null; // { els, boxes, observer, update } for the picked element(s)
  let arranging = null; // drag mode state, see arrange()

  const STYLE = `
    :host { all: initial; }
    .layer { position: fixed; inset: 0; pointer-events: none; z-index: ${Z}; }
    .box {
      position: fixed; pointer-events: none; box-sizing: border-box;
      border: 2px solid #7c5cff; background: rgba(124, 92, 255, 0.12);
      border-radius: 3px; transition: all 60ms linear; display: none;
    }
    .box.marked { transition: none; box-shadow: 0 0 0 1px rgba(255, 255, 255, .7); }
    .box.similar { border-style: dashed; border-color: #22c55e; background: rgba(34, 197, 94, 0.10); }
    .label {
      position: fixed; pointer-events: none; display: none; max-width: 60vw;
      font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #fff; background: #1e1b2e; padding: 3px 7px; border-radius: 4px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      box-shadow: 0 2px 8px rgba(0,0,0,.25);
    }
    .label b { color: #c4b5fd; font-weight: 600; }
    .hint {
      position: fixed; left: 50%; top: 12px; transform: translateX(-50%);
      pointer-events: none; font: 13px/1.4 system-ui, sans-serif; color: #fff;
      background: #1e1b2e; padding: 6px 12px; border-radius: 999px;
      box-shadow: 0 4px 14px rgba(0,0,0,.3);
    }
    .hint kbd { font: inherit; background: #3b3552; padding: 0 5px; border-radius: 3px; }
    .frame {
      position: fixed; box-sizing: border-box; pointer-events: auto; cursor: move;
      border: 2px solid #7c5cff; background: rgba(124, 92, 255, 0.08);
      border-radius: 3px; touch-action: none;
    }
    .frame.dragging { background: rgba(124, 92, 255, 0.18); }
    .grip {
      position: absolute; right: -7px; bottom: -7px; width: 14px; height: 14px;
      background: #7c5cff; border: 2px solid #fff; border-radius: 3px;
      cursor: nwse-resize; box-shadow: 0 1px 4px rgba(0,0,0,.35); z-index: 1;
    }
    .edge { position: absolute; }
    .edge.r { top: 0; bottom: 0; right: -6px; width: 12px; cursor: ew-resize; }
    .edge.b { left: 0; right: 0; bottom: -6px; height: 12px; cursor: ns-resize; }
    .edge:hover { background: rgba(124, 92, 255, 0.35); }
    .frame .size {
      position: absolute; left: -2px; top: -24px; pointer-events: none; white-space: nowrap;
      font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #fff; background: #1e1b2e; padding: 2px 6px; border-radius: 4px;
    }
  `;

  function ensureOverlay() {
    if (host?.isConnected) return;
    host = document.createElement('reshape-overlay');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = `all: initial; position: fixed; inset: 0; pointer-events: none; z-index: ${Z};`;
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${STYLE}</style><div class="layer"><div class="box"></div><div class="label"></div></div>`;
    box = root.querySelector('.box');
    label = root.querySelector('.label');
    document.documentElement.appendChild(host);
  }

  function removeOverlay() {
    host?.remove();
    host = root = box = label = hint = null;
  }

  function place(el, target = box) {
    const r = el.getBoundingClientRect();
    Object.assign(target.style, {
      display: 'block',
      left: r.left + 'px',
      top: r.top + 'px',
      width: Math.max(r.width, 2) + 'px',
      height: Math.max(r.height, 2) + 'px',
    });
    return r;
  }

  function showLabel(el, r, shift) {
    const sel = selectorFor(el, shift);
    const size = `${Math.round(r.width)}×${Math.round(r.height)}`;
    const b = document.createElement('b');
    b.textContent = el.localName;
    label.replaceChildren(b, ` ${size}  ${sel.selector || ''}${sel.count > 1 ? `  (${sel.count} similar)` : ''}`);
    label.style.display = 'block';
    const top = r.top > 26 ? r.top - 24 : Math.min(r.bottom + 4, innerHeight - 24);
    label.style.top = top + 'px';
    label.style.left = Math.max(4, Math.min(r.left, innerWidth - 320)) + 'px';
  }

  const H = globalThis.ReshapeHitTest;
  let base = null; // element straight under the pointer
  let trail = []; // elements left behind with ArrowUp, for ArrowDown
  let point = null; // last pointer position
  let lastShift = false;
  let frameQueued = false;
  let selectorCache = { unique: new WeakMap(), similar: new WeakMap() };

  function selectorFor(el, shift) {
    const cache = shift ? selectorCache.similar : selectorCache.unique;
    if (!cache.has(el)) cache.set(el, shift ? S.similar(el) : { selector: S.unique(el), count: 1 });
    return cache.get(el);
  }

  function render() {
    if (!current || !box) return;
    const r = place(current);
    box.classList.toggle('similar', lastShift);
    showLabel(current, r, lastShift);
  }

  function onMove(e) {
    lastShift = e.shiftKey;
    point = { x: e.clientX, y: e.clientY };
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(() => {
      frameQueued = false;
      if (!picking || !point) return;
      const el = H.at(point.x, point.y, host);
      if (el === base) return; // keep any ArrowUp/ArrowDown choice while the pointer stays on it
      base = current = el;
      trail = [];
      render();
    });
  }

  function onScroll() {
    if (picking) render();
  }

  function cancel() {
    stop();
    chrome.runtime.sendMessage({ type: 'reshape:picker-cancelled' }).catch(() => {});
  }

  const NAV_KEYS = new Set(['Escape', 'ArrowUp', 'ArrowDown', 'Enter']);

  function onKey(e) {
    if (e.key === 'Shift') {
      lastShift = e.type === 'keydown';
      render();
      return;
    }
    if (!NAV_KEYS.has(e.key)) return;
    swallow(e);
    if (e.type !== 'keydown') return;
    if (e.key === 'Escape') return cancel();
    if (!current) return;
    if (e.key === 'ArrowUp') {
      const parent = current.parentElement;
      if (parent && parent !== document.documentElement) {
        trail.push(current);
        current = parent;
      }
    } else if (e.key === 'ArrowDown') {
      current = trail.pop() || (point && H.childAt(current, point.x, point.y)) || current;
    } else if (e.key === 'Enter') {
      return pick(current, e.shiftKey);
    }
    render();
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  function onClick(e) {
    swallow(e);
    // Use the highlighted element (it may have been moved with the arrow keys) when the
    // click lands on it; otherwise hit-test the click point.
    let el = current;
    if (!el || !H.rectContains(el.getBoundingClientRect(), e.clientX, e.clientY)) {
      el = H.at(e.clientX, e.clientY, host);
    }
    if (el) pick(el, e.shiftKey);
  }

  function pick(el, shift) {
    const sel = selectorFor(el, shift);
    if (!sel.selector) return;
    const payload = { ...describeElement(el), selector: sel.selector, count: sel.count, similar: shift && sel.count > 1 };
    stop();
    mark(sel.selector);
    chrome.runtime.sendMessage({ type: 'reshape:picked', payload }).catch(() => {});
  }

  const BLOCKED = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu', 'auxclick'];

  function start() {
    if (picking) return;
    unmark();
    stopArrange();
    picking = true;
    // Keys typed while an embedded frame has focus go to that frame, not to this page,
    // so Escape and the arrow keys would never reach onKey. Pull focus back to the page.
    if (document.activeElement?.tagName === 'IFRAME' || document.activeElement?.tagName === 'FRAME') {
      document.activeElement.blur();
    }
    base = current = null;
    trail = [];
    selectorCache = { unique: new WeakMap(), similar: new WeakMap() }; // the page may have changed
    ensureOverlay();
    const layer = root.querySelector('.layer');
    hint = document.createElement('div');
    hint.className = 'hint';
    hint.innerHTML = 'Click to pick · <kbd>↑</kbd> <kbd>↓</kbd> bigger / smaller · <kbd>Shift</kbd>+click all similar · <kbd>Esc</kbd> cancel';
    layer.appendChild(hint);
    addEventListener('mousemove', onMove, true);
    addEventListener('click', onClick, true);
    addEventListener('keydown', onKey, true);
    addEventListener('keyup', onKey, true);
    addEventListener('scroll', onScroll, { capture: true, passive: true });
    BLOCKED.forEach((t) => addEventListener(t, swallow, true));
  }

  function stop() {
    const wasPicking = picking;
    picking = false;
    removeEventListener('mousemove', onMove, true);
    removeEventListener('click', onClick, true);
    removeEventListener('keydown', onKey, true);
    removeEventListener('keyup', onKey, true);
    removeEventListener('scroll', onScroll, { capture: true });
    BLOCKED.forEach((t) => removeEventListener(t, swallow, true));
    hint?.remove();
    hint = null;
    if (box) box.style.display = 'none';
    if (label) label.style.display = 'none';
    // Let go of the highlighted element and the ancestors walked into with ArrowUp: they
    // may be taken off the page while pick mode is off, and nothing here needs them again.
    base = current = null;
    trail = [];
    point = null;
    if (!flashTimer && !marked && !arranging) removeOverlay();
    return wasPicking;
  }

  /** Take away the boxes of a flash still on screen, and stop its timer. */
  function clearFlash() {
    clearTimeout(flashTimer);
    flashTimer = 0;
    flashBoxes.forEach((b) => b.remove());
    flashBoxes = [];
  }

  function flash(selector) {
    let els = [];
    try { els = [...document.querySelectorAll(selector)].slice(0, 300); } catch { return; }
    if (!els.length) return;
    // A second flash within the 1400ms used to cancel the first one's timer and leave its
    // boxes on the page for good; clear them here instead.
    clearFlash();
    ensureOverlay();
    const layer = root.querySelector('.layer');
    flashBoxes = els.map((el) => {
      const b = document.createElement('div');
      b.className = 'box' + (els.length > 1 ? ' similar' : '');
      layer.appendChild(b);
      place(el, b);
      return b;
    });
    flashTimer = setTimeout(() => {
      clearFlash();
      if (!picking && !marked && !arranging) removeOverlay();
    }, 1400);
  }

  /**
   * Keep an outline on everything the selector matches until unmark() is called
   * (the side panel calls it when a change is applied). Follows scroll, resize and
   * layout changes of the marked elements.
   *
   * The mark holds on to its elements, so it is dropped on pagehide: the side panel sends
   * unmark() when a change is applied, but a panel that is simply closed sends nothing, and
   * the outline would otherwise hold a few hundred elements and a ResizeObserver for as long
   * as the page lives. While the tab is in the background nothing can be seen, so scroll and
   * resize do no work until it comes back.
   */
  function mark(selector) {
    unmark();
    let els = [];
    try { els = [...document.querySelectorAll(selector)].slice(0, 300); } catch { return; }
    if (!els.length) return;
    ensureOverlay();
    const layer = root.querySelector('.layer');
    const boxes = els.map(() => {
      const b = document.createElement('div');
      b.className = 'box marked' + (els.length > 1 ? ' similar' : '');
      layer.appendChild(b);
      return b;
    });
    let queued = false;
    const update = () => {
      if (queued || document.visibilityState === 'hidden') return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (!marked) return;
        els.forEach((el, i) => {
          if (el.isConnected) place(el, boxes[i]);
          else boxes[i].style.display = 'none';
        });
      });
    };
    const observer = new ResizeObserver(update);
    els.forEach((el) => observer.observe(el));
    addEventListener('scroll', update, { capture: true, passive: true });
    addEventListener('resize', update, { passive: true });
    addEventListener('visibilitychange', update, { passive: true });
    addEventListener('pagehide', unmark, { passive: true });
    marked = { els, boxes, observer, update };
    update();
  }

  function unmark() {
    if (!marked) return;
    const { boxes, observer, update } = marked;
    marked = null;
    observer.disconnect();
    removeEventListener('scroll', update, { capture: true });
    removeEventListener('resize', update);
    removeEventListener('visibilitychange', update);
    removeEventListener('pagehide', unmark);
    boxes.forEach((b) => b.remove());
    if (!picking && !flashTimer && !arranging) removeOverlay();
  }

  /**
   * Drag mode: a frame over the first element the selector matches. Drag the frame to
   * move, drag the corner grip to resize. The page itself is never touched: each drop
   * sends the new offset and size to the side panel, which previews them as guarded CSS.
   * Starts from the element's current translate, so a saved move is built on, not reset.
   */
  function arrange(selector) {
    unmark();
    stopArrange();
    let el = null;
    try { el = document.querySelector(selector); } catch { return false; }
    if (!el) return false;
    ensureOverlay();
    const layer = root.querySelector('.layer');
    const frame = document.createElement('div');
    frame.className = 'frame';
    const size = document.createElement('div');
    size.className = 'size';
    const grip = document.createElement('div');
    grip.className = 'grip';
    const edgeR = document.createElement('div');
    edgeR.className = 'edge r';
    const edgeB = document.createElement('div');
    edgeB.className = 'edge b';
    frame.append(size, edgeR, edgeB, grip);
    const tip = document.createElement('div');
    tip.className = 'hint';
    tip.innerHTML = 'Drag to move · drag an edge or the corner to resize · <kbd>Esc</kbd> done';
    layer.append(frame, tip);

    const [tx = 0, ty = 0] = (getComputedStyle(el).translate || '')
      .split(/\s+/).map((v) => (v.endsWith('px') ? parseFloat(v) : 0));
    const st = {
      selector, el, frame, size, tip,
      dx: tx || 0, dy: ty || 0, width: 0, height: 0, // width/height stay 0 until resized
      drag: null, // { mode, x, y, rect, dx, dy, w, h } while the pointer is down
      ghost: null, // frame rect shown until the previewed CSS lands
      ghostUntil: 0,
      raf: 0,
    };
    arranging = st;

    const show = (r) => {
      Object.assign(frame.style, {
        left: r.left + 'px', top: r.top + 'px',
        width: Math.max(r.width, 8) + 'px', height: Math.max(r.height, 8) + 'px',
      });
      size.textContent = `${Math.round(r.width)}×${Math.round(r.height)}`;
      // Keep the corner grip on screen when the element runs past the window.
      grip.style.right = -7 + Math.max(0, r.left + r.width - innerWidth + 14) + 'px';
      grip.style.bottom = -7 + Math.max(0, r.top + r.height - innerHeight + 14) + 'px';
    };
    const loop = () => {
      if (arranging !== st) return;
      if (!st.drag) {
        if (!el.isConnected) return stopArrange();
        const r = el.getBoundingClientRect();
        if (st.ghost && performance.now() < st.ghostUntil && !sameRect(r, st.ghost)) show(st.ghost);
        else { st.ghost = null; show(r); }
      }
      st.raf = requestAnimationFrame(loop);
    };

    const onDown = (e) => {
      if (e.button !== 0) return;
      swallow(e);
      const r = el.getBoundingClientRect();
      st.drag = {
        mode: e.target === grip ? 'resize' : e.target === edgeR ? 'resize-x' : e.target === edgeB ? 'resize-y' : 'move',
        x: e.clientX, y: e.clientY, rect: r,
        dx: st.dx, dy: st.dy, w: r.width, h: r.height, moved: false,
      };
      frame.classList.add('dragging');
      frame.setPointerCapture(e.pointerId);
    };
    const onDrag = (e) => {
      const d = st.drag;
      if (!d) return;
      swallow(e);
      const mx = e.clientX - d.x;
      const my = e.clientY - d.y;
      if (Math.abs(mx) + Math.abs(my) > 2) d.moved = true;
      const r = d.rect;
      if (d.mode === 'move') {
        st.dx = d.dx + mx;
        st.dy = d.dy + my;
        show({ left: r.left + mx, top: r.top + my, width: r.width, height: r.height });
      } else {
        if (d.mode !== 'resize-y') st.width = Math.max(20, d.w + mx);
        if (d.mode !== 'resize-x') st.height = Math.max(20, d.h + my);
        show({ left: r.left, top: r.top, width: st.width || r.width, height: st.height || r.height });
      }
    };
    const onUp = (e) => {
      const d = st.drag;
      if (!d) return;
      swallow(e);
      st.drag = null;
      frame.classList.remove('dragging');
      if (!d.moved) return;
      const r = d.rect;
      st.ghost = d.mode === 'move'
        ? { left: r.left + st.dx - d.dx, top: r.top + st.dy - d.dy, width: r.width, height: r.height }
        : { left: r.left, top: r.top, width: st.width || r.width, height: st.height || r.height };
      st.ghostUntil = performance.now() + 1500;
      const payload = {
        selector, dx: Math.round(st.dx), dy: Math.round(st.dy),
        width: Math.round(st.width), height: Math.round(st.height),
        // width and height do nothing on inline elements; the CSS makes them inline-block.
        inline: getComputedStyle(el).display === 'inline',
      };
      chrome.runtime.sendMessage({ type: 'reshape:arranged', payload }).catch(() => {});
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      swallow(e);
      stopArrange();
      chrome.runtime.sendMessage({ type: 'reshape:arrange-ended' }).catch(() => {});
    };

    frame.addEventListener('pointerdown', onDown);
    frame.addEventListener('pointermove', onDrag);
    frame.addEventListener('pointerup', onUp);
    frame.addEventListener('pointercancel', onUp);
    frame.addEventListener('click', swallow);
    addEventListener('keydown', onKey, true);
    st.cleanup = () => removeEventListener('keydown', onKey, true);
    show(el.getBoundingClientRect());
    st.raf = requestAnimationFrame(loop);
    return true;
  }

  function sameRect(a, b) {
    return Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1
      && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
  }

  function stopArrange() {
    const st = arranging;
    if (!st) return;
    arranging = null;
    cancelAnimationFrame(st.raf);
    st.cleanup?.();
    st.frame.remove();
    st.tip.remove();
    if (!picking && !flashTimer && !marked) removeOverlay();
  }

  /** What the side panel shows about a pick: tag, size and site. No page text. */
  function describeElement(el) {
    const r = el.getBoundingClientRect();
    return {
      tag: el.localName,
      size: { width: Math.round(r.width), height: Math.round(r.height) },
      host: location.hostname,
    };
  }

  function describe(selector) {
    let el = null;
    try { el = document.querySelector(selector); } catch { return null; }
    if (!el) return null;
    let n = 0;
    try { n = document.querySelectorAll(selector).length; } catch { /* ignore */ }
    return { ...describeElement(el), selector, count: n, similar: n > 1 };
  }

  // Text in these never counts as content: code, menus, chrome around the article, links.
  const SKIP_TEXT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'NAV', 'ASIDE', 'HEADER', 'FOOTER', 'A', 'BUTTON', 'SELECT']);
  const SKIP_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary', 'menu', 'menubar', 'tree']);

  /** Length of the readable, non-link text inside an element. */
  function textLength(root) {
    let n = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        for (let p = node.parentElement; p && p !== root; p = p.parentElement) {
          if (SKIP_TEXT.has(p.tagName.toUpperCase()) || SKIP_ROLES.has(p.getAttribute('role'))) {
            return NodeFilter.FILTER_REJECT;
          }
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode()) n += walker.currentNode.nodeValue.trim().length;
    return n;
  }

  /** Big enough to be a column. display:contents elements have no box but their children do. */
  function hasBox(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'contents') return true;
    const r = el.getBoundingClientRect();
    return r.width >= 200 && r.height >= 100 && cs.visibility !== 'hidden';
  }

  /** From `start`, keep stepping into the child that holds at least 60% of the readable text. */
  function followText(start) {
    let el = start;
    for (let depth = 0; depth < 40; depth++) {
      const total = textLength(el);
      if (!total) break;
      let best = null;
      let bestLen = 0;
      for (const child of el.children) {
        if (!hasBox(child)) continue;
        const len = textLength(child);
        if (len > bestLen) { best = child; bestLen = len; }
      }
      if (!best || bestLen < total * 0.6) break;
      el = best;
    }
    return el;
  }

  /**
   * The page's main column, for Focus mode without a pick.
   * - The visible <main> / [role=main] holding the most text wins.
   * - If that <main> is nearly full width it probably wraps the sidebars too, so follow
   *   the text inside it down to the article.
   * - With no <main>, follow the text from <body>.
   * Text means readable, non-link text, so long menus and link lists don't beat the article.
   */
  function mainColumn() {
    const semantic = [...document.querySelectorAll('main, [role="main"]')]
      .filter(hasBox)
      .map((e) => [e, textLength(e)])
      .filter(([, len]) => len > 0)
      .sort((a, b) => b[1] - a[1]);
    let el = semantic[0]?.[0] || null;
    if (!el) el = followText(document.body);
    else if (el.getBoundingClientRect().width > innerWidth * 0.8) el = followText(el);
    if (!el || el === document.body || el === document.documentElement) return null;
    const selector = S.unique(el);
    if (!selector) return null;
    flash(selector);
    return { ...describeElement(el), selector, count: 1, similar: false };
  }

  function matchCount(selector) {
    return S.count(selector);
  }

  globalThis.__reshape = { start, stop, describe, flash, mark, unmark, matchCount, mainColumn, arrange, stopArrange };
})();
