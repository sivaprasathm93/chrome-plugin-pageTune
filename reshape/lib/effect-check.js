// Did the CSS change anything? A reply can pass every check on its text (JSON, schema, CSS
// guard) and still do nothing: its selector matches nothing, `width` lands on an inline
// element, or `color` is set on a box whose text has its own colour. So before the preview
// goes on, effectBefore() reads the computed style of what the CSS targets; once it is on,
// effectAfter() reads it again and explains what did not change. judgeEffect() turns that
// into a pass, or an error the model gets back for its one retry (lib/ai-generate.js).
//
// effectBefore() and effectAfter() run in the page through scripting.executeScript, so each
// must stay self-contained (no imports, no outside variables). effectBefore() leaves what it
// measured in the extension's isolated world, where effectAfter() picks it up.
// Neither reads the text on the page: only computed styles, and whether an element has text.
//
// Rules for states the page isn't in right now (:hover, :focus, an @media that doesn't
// match) can't be judged by looking, so they are skipped rather than failed.

/** Snapshot the computed style of everything `css` targets. Returns { ok, rules }. */
export function effectBefore(css) {
  const MEASURABLE_PSEUDO = /::?(before|after|marker|first-line|first-letter)\b/i;
  const OTHER_PSEUDO = /::?(placeholder|selection|backdrop|file-selector-button|cue|highlight|view-transition)\b/i;
  const STATE = /:(hover|active|focus|focus-within|focus-visible|visited|target|target-within|checked|indeterminate|valid|invalid|user-valid|user-invalid|placeholder-shown|autofill|open|closed|popover-open|modal|fullscreen|picture-in-picture|playing|paused|current|past|future)\b/i;
  const INHERITED = new Set(['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'word-spacing', 'text-transform']);
  const PER_RULE = 20; // elements sampled per rule, spread over all it matches
  const MAX_ENTRIES = 300;
  const TEXT_KIDS = 6;

  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue.trim());
  /** A few elements inside `el` that hold text themselves: where an inherited change would show. */
  const textKids = (el) => {
    const out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(), seen = 0; n && out.length < TEXT_KIDS && seen < 2000; n = walker.nextNode(), seen++) {
      if (hasOwnText(n)) out.push(n);
    }
    return out;
  };

  const rules = [];
  let total = 0;

  function visit(list, conditional) {
    for (const rule of list) {
      if (rule instanceof CSSStyleRule) {
        const props = [];
        for (let i = 0; i < rule.style.length; i++) props.push(rule.style[i]);
        const selector = rule.selectorText;
        const r = { selector, props, entries: [], conditional: conditional || STATE.test(selector) || OTHER_PSEUDO.test(selector) };
        rules.push(r);
        if (r.conditional || !props.length) continue;
        const pseudoMatch = selector.match(MEASURABLE_PSEUDO);
        const pseudo = pseudoMatch ? '::' + pseudoMatch[1].toLowerCase() : null;
        let els;
        try {
          els = [...document.querySelectorAll(pseudo ? selector.replace(new RegExp(MEASURABLE_PSEUDO.source, 'gi'), '') : selector)];
        } catch {
          r.conditional = true; // a selector the DOM API can't run: can't judge it
          continue;
        }
        const step = Math.max(1, Math.ceil(els.length / PER_RULE));
        for (let i = 0; i < els.length && total < MAX_ENTRIES; i += step) {
          const el = els[i];
          const cs = getComputedStyle(el, pseudo);
          const before = {};
          for (const p of props) before[p] = cs.getPropertyValue(p);
          const entry = { el, pseudo, before, kids: [] };
          const inherited = props.filter((p) => INHERITED.has(p));
          if (!pseudo && inherited.length && !hasOwnText(el)) {
            entry.kids = textKids(el).map((k) => {
              const kcs = getComputedStyle(k);
              const kb = {};
              for (const p of inherited) kb[p] = kcs.getPropertyValue(p);
              return { el: k, before: kb };
            });
          }
          r.entries.push(entry);
          total++;
        }
      } else if (rule instanceof CSSMediaRule) {
        visit(rule.cssRules, conditional || !matchMedia(rule.media.mediaText).matches);
      } else if (rule instanceof CSSSupportsRule) {
        visit(rule.cssRules, conditional || !CSS.supports(rule.conditionText));
      }
    }
  }

  clearTimeout(globalThis.__pageTuneEffectDrop);
  globalThis.__pageTuneEffect = null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(css);
  } catch {
    return { ok: false, rules: 0 };
  }
  visit(sheet.cssRules, false);
  // The snapshot holds the elements it measured, so it is not left lying around: a run that
  // never reaches effectAfter() (the user stopped it, the panel was closed, the preview
  // failed) would otherwise hold a few hundred elements for as long as the page lives.
  // It drops itself after 30s, and effectAfter() ignores one older than that anyway.
  globalThis.__pageTuneEffect = { at: Date.now(), rules };
  globalThis.__pageTuneEffectDrop = setTimeout(() => { globalThis.__pageTuneEffect = null; }, 30000);
  return { ok: true, rules: rules.length };
}

/**
 * Compare with the snapshot from effectBefore(), now that the CSS is on the page.
 * Returns null when there is no snapshot (the page navigated, say), else
 * { measured, matched, effective, hints }: rules that could be judged, rules that matched
 * an element, declarations that visibly changed something, and why the others did not.
 */
export function effectAfter() {
  const MAX_SNAPSHOT_AGE_MS = 30000; // a preview goes on right after the snapshot is taken
  const snap = globalThis.__pageTuneEffect;
  clearTimeout(globalThis.__pageTuneEffectDrop);
  globalThis.__pageTuneEffect = null;
  // Too old to be about the CSS that just went on: the run it belongs to never came back.
  if (!snap || Date.now() - snap.at > MAX_SNAPSHOT_AGE_MS) return null;

  const INHERITED = new Set(['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'word-spacing', 'text-transform']);
  const REPLACED = /^(img|video|canvas|iframe|embed|object|input|select|textarea|button|svg|audio|meter|progress)$/;
  const SIZE = /^(min-|max-)?(width|height)$/;
  const OFFSET = /^(top|right|bottom|left)$/;
  const CONTAINER = /^(justify-content|align-items|flex-direction|flex-wrap|row-gap|grid-template-columns|grid-template-rows|grid-template-areas|grid-auto-flow)$/;
  const ITEM = /^(flex-grow|flex-shrink|flex-basis|align-self|order)$/;
  const flexOrGrid = (display) => /\b(flex|grid)$/.test(display); // flex, inline-flex, grid, inline-grid
  const short = (s, n = 80) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const tagLabel = (el) => el.localName + [...el.classList].filter((c) => /^-?[A-Za-z_][\w-]{0,39}$/.test(c)).slice(0, 1).map((c) => '.' + c).join('');

  /** Why a changed value still does nothing, or null. */
  function noEffect(prop, cs, el) {
    const parent = el.parentElement ? getComputedStyle(el.parentElement).display : 'block';
    if (SIZE.test(prop) && cs.display === 'inline' && !REPLACED.test(el.localName)) {
      return `is display: inline, so ${prop} has no effect. Add display: inline-block or block.`;
    }
    if (OFFSET.test(prop) && cs.position === 'static') {
      return `is position: static, so ${prop} has no effect. Add position: relative (or sticky / fixed).`;
    }
    if (prop === 'z-index' && cs.position === 'static' && !flexOrGrid(parent)) {
      return 'is position: static, so z-index has no effect. Add position: relative.';
    }
    if (CONTAINER.test(prop) && !flexOrGrid(cs.display)) {
      return `is display: ${cs.display}, so ${prop} has no effect. It needs display: flex or grid.`;
    }
    if (prop === 'column-gap' && !flexOrGrid(cs.display) && cs.columnCount === 'auto' && cs.columnWidth === 'auto') {
      return `is display: ${cs.display}, so column-gap has no effect. It needs display: flex or grid.`;
    }
    if (ITEM.test(prop) && !flexOrGrid(parent)) {
      return `is not inside a flex or grid container, so ${prop} has no effect.`;
    }
    return null;
  }

  const report = { measured: 0, matched: 0, effective: 0, hints: [] };
  const noMatch = new Set();
  const noop = new Set();
  const already = new Set();

  for (const r of snap.rules) {
    if (r.conditional || !r.props.length) continue;
    report.measured++;
    const sel = short(r.selector);
    if (!r.entries.length) {
      noMatch.add(`No element on the page matches "${sel}".`);
      continue;
    }
    report.matched++;
    for (const e of r.entries) {
      if (!e.el.isConnected) continue;
      const cs = getComputedStyle(e.el, e.pseudo);
      // A transition that just started still shows the old value: count it as a change.
      const moving = new Set((e.el.getAnimations?.({ subtree: !!e.pseudo }) || [])
        .map((a) => a.transitionProperty).filter(Boolean));
      for (const p of r.props) {
        const after = cs.getPropertyValue(p);
        if (after === e.before[p] && !moving.has(p)) {
          already.add(`"${sel}" already had ${p}: ${short(after, 40)}.`);
          continue;
        }
        const why = noEffect(p, cs, e.el);
        if (why) {
          noop.add(`"${sel}" ${why}`);
          continue;
        }
        if (INHERITED.has(p) && e.kids.length
          && !e.kids.some((k) => k.el.isConnected && getComputedStyle(k.el).getPropertyValue(p) !== k.before[p])) {
          noop.add(`${p} changed on "${sel}", but the text inside it (like ${tagLabel(e.kids[0].el)}) has its own ${p}, so nothing visible changed. Set it on the elements inside too, with a descendant selector.`);
          continue;
        }
        report.effective++;
      }
    }
  }
  report.hints = [...noMatch, ...noop, ...already].slice(0, 4);
  return report;
}

/**
 * The verdict on an effectAfter() report: { ok, checked, error? }.
 * Fails only when nothing visible changed at all; a reply that changes some of what it
 * set passes. With nothing that could be judged (no snapshot, only :hover rules) it passes.
 */
export function judgeEffect(report) {
  if (!report || !report.measured) return { ok: true, checked: false };
  if (report.effective > 0) return { ok: true, checked: true };
  const head = report.matched ? 'It changed nothing visible on the page.' : 'It matched nothing on the page.';
  return { ok: false, checked: true, error: [head, ...report.hints].join(' ') };
}
