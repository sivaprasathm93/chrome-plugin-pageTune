// Stable selector generation. Classic script: injected into pages next to
// content/picker.js and exposes globalThis.ReshapeSelector.
// Ranking: id -> data-testid -> aria-label -> stable classes -> short nth-of-type path.
// Hashed class names (css-1x2y3z, _3xk9a, Button_root__a1B2c, x1n2onr6) are skipped
// because they change between builds and would break saved rules.

(() => {
  if (globalThis.ReshapeSelector) return;

  const TEST_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'];
  const STATE_CLASS = /^(is-|has-)|^(active|hover|focus|focused|selected|open|opened|closed|visible|hidden|show|disabled|loading|loaded)$/i;
  const HASH_PREFIX = /^(css|jss|sc|jsx|emotion|styled|svelte|tw|chakra|mui|Mui[A-Z]\w*-root)-/;

  function looksHashed(token) {
    if (!token || token.length > 40) return true;
    if (HASH_PREFIX.test(token)) return true;
    if (/^_/.test(token)) return true; // CSS-modules style: _3xk9a
    if (/__[A-Za-z0-9-]{5,}$/.test(token)) return true; // Button_root__a1B2c
    if (/^reshape-/.test(token)) return true;
    // Any segment of 5+ chars that mixes letters and digits reads as a hash.
    return token.split(/[-_]/).some((seg) => seg.length >= 5 && /\d/.test(seg) && /[a-z]/i.test(seg));
  }

  function stableClasses(el) {
    return [...el.classList].filter((c) => !looksHashed(c) && !STATE_CLASS.test(c));
  }

  function stableId(el) {
    const id = el.id;
    if (!id || looksHashed(id)) return null;
    if (/^\d|:|^(ember|react|radix|headlessui|mui|rc-|yui_)/i.test(id)) return null;
    return id;
  }

  function quote(value) {
    return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ') + '"';
  }

  function count(selector, root = document) {
    try {
      return root.querySelectorAll(selector).length;
    } catch {
      return -1;
    }
  }

  function isUnique(selector, el) {
    try {
      const found = document.querySelectorAll(selector);
      return found.length === 1 && found[0] === el;
    } catch {
      return false;
    }
  }

  function tagOf(el) {
    return el.localName.includes('-') || /^[a-z][a-z0-9]*$/.test(el.localName)
      ? CSS.escape(el.localName)
      : '*';
  }

  /** Selector for `el` alone, without walking up the tree. Null if nothing stable fits. */
  function ownSelector(el) {
    const tag = tagOf(el);
    const id = stableId(el);
    if (id) return '#' + CSS.escape(id);
    for (const attr of TEST_ATTRS) {
      const v = el.getAttribute(attr);
      if (v && v.length <= 80 && !looksHashed(v.replace(/\s+/g, '-'))) return `[${attr}=${quote(v)}]`;
    }
    const aria = el.getAttribute('aria-label');
    if (aria && aria.length <= 60) return `${tag}[aria-label=${quote(aria)}]`;
    const role = el.getAttribute('role');
    const classes = stableClasses(el).slice(0, 3);
    if (classes.length) return tag + classes.map((c) => '.' + CSS.escape(c)).join('');
    if (role && !/^(presentation|none|generic)$/.test(role)) return `${tag}[role=${quote(role)}]`;
    return null;
  }

  function nthOfType(el) {
    let n = 1;
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling) {
      if (s.localName === el.localName) n++;
    }
    return n;
  }

  function stepFor(el) {
    const own = ownSelector(el);
    if (own && own.startsWith('#')) return own;
    const base = own || tagOf(el);
    const parent = el.parentElement;
    if (!parent) return base;
    const siblingsMatching = [...parent.children].filter((c) => {
      try { return c.matches(base); } catch { return false; }
    });
    return siblingsMatching.length > 1 ? `${base}:nth-of-type(${nthOfType(el)})` : base;
  }

  /** Unique, reload-stable selector for one element. */
  function unique(el) {
    if (!(el instanceof Element)) return null;
    if (el === document.documentElement) return 'html';
    if (el === document.body) return 'body';

    // 1-4: the element on its own.
    const own = ownSelector(el);
    if (own && isUnique(own, el)) return own;

    // 5: a short path from the nearest anchored ancestor.
    const steps = [];
    let node = el;
    for (let depth = 0; node && node !== document.body && node !== document.documentElement && depth < 8; depth++) {
      steps.unshift(stepFor(node));
      const candidate = steps.join(' > ');
      if (isUnique(candidate, el)) return shorten(steps, el);
      if (steps[0].startsWith('#')) break; // anchored on an id; adding more will not help
      node = node.parentElement;
    }
    const prefix = node === document.body ? 'body > ' : node === document.documentElement ? 'html > ' : '';
    const full = prefix + steps.join(' > ');
    if (isUnique(full, el)) return full;
    const fallback = fallbackPath(el);
    return isUnique(fallback, el) ? fallback : null;
  }

  /** Drop middle steps (turning '>' into a descendant combinator) while it stays unique. */
  function shorten(steps, el) {
    if (steps.length <= 2) return steps.join(' > ');
    const first = steps[0];
    const last = steps[steps.length - 1];
    const short = `${first} ${last}`;
    if (isUnique(short, el)) return short;
    for (let i = steps.length - 2; i > 0; i--) {
      const s = `${steps.slice(0, 1).join(' > ')} ${steps.slice(i).join(' > ')}`;
      if (isUnique(s, el)) return s;
    }
    return steps.join(' > ');
  }

  /** Full nth-of-type path from <body> (or <html>, for elements sites put outside body). */
  function fallbackPath(el) {
    const parts = [];
    let node = el;
    for (; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      parts.unshift(`${tagOf(node)}:nth-of-type(${nthOfType(node)})`);
    }
    return (node === document.body ? 'body > ' : 'html > ') + parts.join(' > ');
  }

  /** Selector for every element similar to `el` (all feed cards, all ads). */
  function similar(el) {
    if (!(el instanceof Element) || el === document.body || el === document.documentElement) {
      return { selector: unique(el), count: 1 };
    }
    const tag = tagOf(el);
    const candidates = [];

    for (const attr of TEST_ATTRS) {
      const v = el.getAttribute(attr);
      if (v) candidates.push(`[${attr}=${quote(v)}]`);
    }
    const classes = stableClasses(el);
    if (classes.length) {
      candidates.push(tag + classes.slice(0, 3).map((c) => '.' + CSS.escape(c)).join(''));
      candidates.push(tag + '.' + CSS.escape(classes[0]));
    }
    // Same structural slot under the parent: parent path + child tag/classes.
    const parent = el.parentElement;
    if (parent && parent !== document.body) {
      const parentSel = unique(parent);
      const childBase = classes.length ? tag + '.' + CSS.escape(classes[0]) : tag;
      if (parentSel) candidates.push(`${parentSel} > ${childBase}`);
    }
    // Generalise the unique path: drop :nth-of-type from the last step.
    const u = unique(el);
    if (u) candidates.push(u.replace(/:nth-of-type\(\d+\)(?!.*:nth-of-type)/, ''));

    for (const sel of candidates) {
      const n = count(sel);
      if (n > 1 && n < 2000) {
        try { if (el.matches(sel)) return { selector: sel, count: n }; } catch { /* skip */ }
      }
    }
    return { selector: u, count: 1 };
  }

  globalThis.ReshapeSelector = { unique, similar, count, looksHashed, stableClasses };
})();
