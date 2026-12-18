// The outline sent to the model with "Describe a change": one line per element, written
// tag#id.class[role]. It never contains the text on the page: no text node is read, only
// tag names, ids, class names and roles. (The page title goes with it, and the picked
// selector can hold an aria-label the site wrote; see the caller in background.js.)
//
// Two shapes:
// - A pick: the picked element and what is inside it, 3 levels deep, at most 40 lines.
// - The whole page (nothing picked, or html / body picked): the visible page from <body>,
//   at most 80 lines. It is filled level by level, so one deep branch (a long menu, say)
//   can't push the main parts of the page out of the map.
// Both save lines the same way:
// - Siblings with the same label become one line, "article.post ×24", and only the first
//   one's children are listed.
// - A chain of only-children becomes one line, "div#app > div.shell > main".
// - A line ending in "…" had more inside it that was left out.
//
// pageOutline() runs in the page through scripting.executeScript, so it must stay
// self-contained (no imports, no outside variables). The service worker injects
// lib/selector.js first: with it, hashed class names (css-1x2y3z) are left out, because a
// rule written against them breaks on the site's next build.

export function pageOutline(selector) {
  const title = document.title.slice(0, 120);
  const whole = !selector || /^\s*(html|body)\s*$/i.test(selector);
  let root = null;
  if (whole) {
    root = document.body;
  } else {
    try { root = document.querySelector(selector); } catch { root = null; }
  }
  if (!root) return { title, outline: '' };

  const MAX_LINES = whole ? 80 : 40;
  const MAX_DEPTH = whole ? 8 : 3;
  const MAX_GROUPS = whole ? 12 : 8; // different labels listed under one parent
  const MAX_CHAIN = 4;
  const SKIP = /^(script|style|noscript|template|link|meta|base|br|wbr|reshape-overlay)$/;
  const LEAF = /^(svg|math|iframe|video|audio|canvas|select|picture)$/; // their insides are noise
  const RS = globalThis.ReshapeSelector;

  const ident = (s) => /^-?[A-Za-z_][\w-]{0,39}$/.test(s);
  const classesOf = (el) => (RS ? RS.stableClasses(el) : [...el.classList]).filter(ident).slice(0, 3);
  const idOf = (el) => (el.id && ident(el.id) && !(RS && RS.looksHashed(el.id)) ? '#' + el.id : '');
  const roleOf = (el) => {
    const role = el.getAttribute('role');
    return role && /^[a-z]{2,20}$/.test(role) && !/^(presentation|none|generic)$/.test(role) ? `[role=${role}]` : '';
  };
  const label = (el) => el.localName + idOf(el) + classesOf(el).map((c) => '.' + c).join('') + roleOf(el);
  const visible = (el) => typeof el.checkVisibility !== 'function' || el.checkVisibility();
  const kidsOf = (el) => (LEAF.test(el.localName)
    ? []
    : [...el.children].filter((k) => !SKIP.test(k.localName) && visible(k)));

  /** One line: an element, plus any only-children folded into it. */
  function line(el, times, depth) {
    const chain = [el];
    let kids = kidsOf(el);
    while (kids.length === 1 && chain.length < MAX_CHAIN) {
      chain.push(kids[0]);
      kids = kidsOf(kids[0]);
    }
    const labels = chain.map(label);
    if (times > 1) labels[0] += ` ×${times}`;
    return { text: labels.join(' > ').slice(0, 160), kids, depth, children: [], cut: false, shown: false };
  }

  // Breadth first: decide which lines make the cut, level by level.
  const top = line(root, 1, 0);
  const queue = [top];
  let shown = 0;
  for (let i = 0; i < queue.length && shown < MAX_LINES; i++) {
    const node = queue[i];
    node.shown = true;
    shown++;
    if (node.depth >= MAX_DEPTH) {
      node.cut = node.kids.length > 0;
      continue;
    }
    const groups = new Map();
    for (const kid of node.kids) {
      const key = label(kid);
      if (groups.has(key)) groups.get(key).push(kid);
      else groups.set(key, [kid]);
    }
    let n = 0;
    for (const els of groups.values()) {
      if (++n > MAX_GROUPS) {
        node.cut = true;
        break;
      }
      const child = line(els[0], els.length, node.depth + 1);
      node.children.push(child);
      queue.push(child);
    }
  }

  // Depth first: print them in page order.
  const out = [];
  (function print(node) {
    const cut = node.cut || node.children.some((c) => !c.shown);
    out.push('  '.repeat(node.depth) + node.text + (cut ? ' …' : ''));
    for (const child of node.children) if (child.shown) print(child);
  })(top);
  return { title, outline: out.join('\n') };
}
