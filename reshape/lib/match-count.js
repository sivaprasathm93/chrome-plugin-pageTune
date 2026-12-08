// Counts what each rule matches. Used by the service worker (in the page) and by the tests.

/**
 * How many elements each rule matches on the page right now. Runs in the page:
 * parses each rule's CSS and runs its selectors through querySelectorAll.
 * It is passed to scripting.executeScript, so it must stay self-contained (no imports,
 * no outside variables).
 * Pseudo-elements are stripped (they can't be queried); the element they belong to counts.
 */
export function countMatchesInPage(list) {
  const PSEUDO_ELEMENT = /::?(before|after|first-line|first-letter|marker|placeholder|selection|backdrop|file-selector-button)\b/gi;
  const out = {};
  for (const { id, css } of list) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      const found = new Set();
      const walk = (rules) => {
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule) {
            try {
              document.querySelectorAll(rule.selectorText.replace(PSEUDO_ELEMENT, '')).forEach((el) => found.add(el));
            } catch { /* selector the DOM API can't run: skip it */ }
          } else if (rule.cssRules) {
            walk(rule.cssRules);
          }
        }
      };
      walk(sheet.cssRules);
      out[id] = found.size;
    } catch {
      out[id] = null;
    }
  }
  return out;
}
