// CSS guard: nothing reaches a page without passing through here.
//
// guardCss() is the full guard. It needs the CSS parser (new CSSStyleSheet()), which only
// exists in a document, so it runs in the side panel, not in the service worker. The worker
// is the only place that injects, so it runs textGuard() — the regex-only part of the same
// rules — on everything it is about to inject, as a second line of defence against CSS that
// never went through guardCss (a rule stored by an older version, say). See background.js.
//
// 1. Quick text checks: no @import, no script-ish syntax.
// 2. Parse with new CSSStyleSheet().replaceSync(): the browser's own parser.
// 3. Walk the parsed rules: only style rules (optionally inside @media / @supports).
//    When a picked selector is given, every selector must be it or start with it.
// 4. Check every parsed declaration value: no url(), image-set(), src(), attr(),
//    escapes or other ways to load or smuggle anything.
// 5. Re-serialise from the parsed sheet (anything the parser dropped is gone) and mark
//    every declaration !important: CSS is injected with origin USER, and a user-origin
//    declaration only beats the site's CSS when it is !important.

const MAX_LENGTH = 10000;
const MAX_RULES = 60;

const TEXT_FORBIDDEN = [
  [/@import/i, '@import is not allowed.'],
  [/javascript\s*:/i, 'JavaScript is not allowed.'],
  [/expression\s*\(/i, 'expression() is not allowed.'],
  [/<\/?(style|script)/i, 'HTML is not allowed in CSS.'],
];

const VALUE_FORBIDDEN = [
  [/\burl\s*\(/i, 'url() is not allowed: pageTune never loads anything from the network.'],
  [/image-set\s*\(/i, 'image-set() is not allowed.'],
  [/cross-fade\s*\(/i, 'cross-fade() is not allowed.'],
  [/(^|[^-\w])src\s*\(/i, 'src() is not allowed.'],
  [/(^|[^-\w])image\s*\(/i, 'image() is not allowed.'],
  [/(^|[^-\w])attr\s*\(/i, 'attr() is not allowed.'],
  [/(^|[^-\w])element\s*\(/i, 'element() is not allowed.'],
  [/expression\s*\(/i, 'expression() is not allowed.'],
  [/javascript\s*:/i, 'JavaScript is not allowed.'],
  [/\\/, 'Escapes are not allowed in CSS values.'],
];

const FORBIDDEN_PROPS = /^(-moz-binding|behavior)$/i;

// The ways CSS can reach the network or run code. guardCss() blocks these per declaration,
// where it can tell a value from a selector; textGuard() looks for them anywhere in the text,
// so it must leave out the checks that are only safe on values. Escapes are one of those:
// a selector legitimately carries them (CSS.escape on a class name), a value never does.
const INJECTION_FORBIDDEN = [
  [/@import/i, '@import is not allowed.'],
  [/\burl\s*\(/i, 'url() is not allowed: pageTune never loads anything from the network.'],
  [/image-set\s*\(/i, 'image-set() is not allowed.'],
  [/cross-fade\s*\(/i, 'cross-fade() is not allowed.'],
  [/(^|[^-\w])element\s*\(/i, 'element() is not allowed.'],
  [/javascript\s*:/i, 'JavaScript is not allowed.'],
  [/expression\s*\(/i, 'expression() is not allowed.'],
  [/-moz-binding/i, 'The property -moz-binding is not allowed.'],
  [/<\/?(style|script)/i, 'HTML is not allowed in CSS.'],
];

/**
 * The regex-only part of the guard, for contexts with no CSS parser (the service worker).
 * Never a substitute for guardCss(): it does not scope selectors, drop unknown at-rules or
 * add !important. It only makes sure nothing that loads or runs anything reaches a page.
 *
 * It reads the whole rule as text, with no idea which part is a selector and which a value,
 * so a selector that contains one of these as a literal string — [data-x="url(a)"] — is
 * turned away even though it is harmless. That is the price of a check with no parser, and
 * the panel's guard has already turned away anything genuinely unsafe by this point: a rule
 * refused here is a curiosity, not a corrupted one.
 * @returns {{ok: true} | {ok: false, error: string}}
 */
export function textGuard(css) {
  if (typeof css !== 'string') return { ok: false, error: 'There was no CSS to inject.' };
  for (const [re, error] of INJECTION_FORBIDDEN) {
    if (re.test(css)) return { ok: false, error };
  }
  return { ok: true };
}

/** Split a selector list on top-level commas (ignores commas inside (), [] and strings). */
export function splitSelectorList(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') { i++; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

/** Parse a selector the way the browser serialises it. Returns null if invalid. */
export function normalizeSelector(selector) {
  if (typeof selector !== 'string' || !selector.trim() || selector.length > 500) return null;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`${selector} {}`);
    if (sheet.cssRules.length !== 1 || !(sheet.cssRules[0] instanceof CSSStyleRule)) return null;
    const text = sheet.cssRules[0].selectorText;
    // Reject anything that parsed into more than the one selector it claimed to be.
    if (sheet.cssRules[0].style.length) return null;
    return text;
  } catch {
    return null;
  }
}

const SCOPE_NEXT = new Set([' ', ':', '>', '+', '~', '[', '.', '#']);

function selectorAllowed(part, allowed) {
  if (part === allowed) return true;
  return part.startsWith(allowed) && SCOPE_NEXT.has(part[allowed.length]);
}

function checkValue(prop, value) {
  if (FORBIDDEN_PROPS.test(prop)) return `The property ${prop} is not allowed.`;
  for (const [re, error] of VALUE_FORBIDDEN) {
    if (re.test(value)) return error;
  }
  return null;
}

/**
 * @param {string} css     CSS to check.
 * @param {object} opts
 * @param {string|null} opts.selector  Picked selector every rule must target, or null to allow any selector (imports, presets).
 * @param {number} [opts.maxLength]    Longest CSS accepted. Layouts pass a larger limit.
 * @returns {{ok: true, css: string, rules: number} | {ok: false, error: string}}
 */
export function guardCss(css, { selector = null, maxLength = MAX_LENGTH } = {}) {
  if (typeof css !== 'string') return { ok: false, error: 'There was no CSS in the reply.' };
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!text) return { ok: false, error: 'The CSS is empty.' };
  if (text.length > maxLength) return { ok: false, error: 'The CSS is too long.' };
  for (const [re, error] of TEXT_FORBIDDEN) {
    if (re.test(text)) return { ok: false, error };
  }

  let allowed = null;
  if (selector) {
    allowed = normalizeSelector(selector);
    if (!allowed) return { ok: false, error: 'The picked selector is not valid CSS.' };
  }

  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(text);
  } catch (err) {
    return { ok: false, error: `The CSS does not parse: ${err.message}` };
  }

  const out = [];
  let count = 0;

  function visit(rules, wrap) {
    for (const rule of rules) {
      if (++count > MAX_RULES) throw new Error('The CSS has too many rules.');
      if (rule instanceof CSSStyleRule) {
        if (rule.cssRules && rule.cssRules.length) throw new Error('Nested CSS rules are not allowed.');
        if (allowed) {
          for (const part of splitSelectorList(rule.selectorText)) {
            if (!selectorAllowed(part, allowed)) {
              throw new Error(`The CSS targets "${part}" instead of the picked element.`);
            }
          }
        }
        const style = rule.style;
        if (!style.length) continue;
        const props = [];
        for (let i = 0; i < style.length; i++) props.push(style[i]);
        for (const p of props) {
          const value = style.getPropertyValue(p);
          const problem = checkValue(p, value);
          if (problem) throw new Error(problem);
          style.setProperty(p, value, 'important');
        }
        out.push(wrap(rule.cssText));
      } else if (rule instanceof CSSMediaRule) {
        const cond = rule.media.mediaText;
        if (/url\s*\(|\\/i.test(cond)) throw new Error('That @media condition is not allowed.');
        visit(rule.cssRules, (t) => wrap(`@media ${cond} { ${t} }`));
      } else if (rule instanceof CSSSupportsRule) {
        const cond = rule.conditionText;
        if (/url\s*\(|\\/i.test(cond)) throw new Error('That @supports condition is not allowed.');
        visit(rule.cssRules, (t) => wrap(`@supports ${cond} { ${t} }`));
      } else {
        throw new Error(`"${rule.cssText.split('{')[0].trim()}" rules are not allowed.`);
      }
    }
  }

  try {
    visit(sheet.cssRules, (t) => t);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  if (!out.length) return { ok: false, error: 'The reply had no usable CSS declarations.' };
  return { ok: true, css: out.join('\n'), rules: out.length };
}
