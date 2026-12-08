import { guardCss, normalizeSelector, splitSelectorList } from '../reshape/lib/css-guard.js';
import { PRESETS } from '../reshape/lib/presets.js';
import { countMatchesInPage } from '../reshape/lib/match-count.js';

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
const ok = (css, selector) => {
  const r = guardCss(css, { selector });
  assert(r.ok, `expected ok, got: ${r.error}`);
  return r;
};
const bad = (css, selector) => {
  const r = guardCss(css, { selector });
  assert(!r.ok, `expected rejection, got: ${r.css}`);
  return r;
};

// ---------- CSS guard ----------
test('guard: simple rule passes and gets !important', () => {
  const r = ok('.card { display: none }', '.card');
  assert(/display: none !important/.test(r.css), r.css);
});
test('guard: descendant and pseudo of picked selector pass', () => {
  ok('.card img { filter: none } .card:hover { color: red }', '.card');
});
test('guard: @media wrapper passes', () => {
  const r = ok('@media (max-width: 600px) { .card { width: 100% } }', '.card');
  assert(/@media/.test(r.css) && /!important/.test(r.css), r.css);
});
test('guard: other selector rejected', () => bad('body { background: black }', '.card'));
test('guard: selector list sneaking in another target rejected', () => bad('.card, body { color: red }', '.card'));
test('guard: prefix that is a different class rejected', () => bad('.cardx { color: red }', '.card'));
test('guard: url() rejected', () => bad('.card { background: url(https://evil.test/x) }', '.card'));
test('guard: escaped url rejected', () => bad('.card { background: u\\72 l(https://evil.test/x) }', '.card'));
test('guard: url() in custom property rejected', () => bad('.card { --x: url(https://evil.test/x) }', '.card'));
test('guard: image-set string rejected', () => bad('.card { background-image: image-set("https://evil.test/x.png" 1x) }', '.card'));
test('guard: @import rejected', () => bad('@import "https://evil.test/a.css"; .card { color: red }', '.card'));
test('guard: @font-face rejected', () => bad('@font-face { font-family: x; src: local(Arial) }', null));
test('guard: @keyframes rejected', () => bad('@keyframes spin { to { transform: rotate(1turn) } }', null));
test('guard: nested rule rejected', () => bad('.card { color: red; & span { color: blue } }', '.card'));
test('guard: javascript: rejected', () => bad('.card { color: red } /* */ a { background: javascript:alert(1) }', null));
test('guard: empty / garbage rejected', () => { bad('', '.card'); bad('not css at all', '.card'); });
test('guard: aria-label selector with "image(" text passes', () => {
  ok('button[aria-label="Open image(s)"] { color: red }', 'button[aria-label="Open image(s)"]');
});
test('guard: escaped Tailwind class selector passes', () => {
  ok('.md\\:flex { display: none }', '.md\\:flex');
});
test('guard: selector normalisation ignores spacing differences', () => {
  ok('#main>div.card{opacity:.5}', '#main > div.card');
});
test('guard: comments stripped, output has no comment', () => {
  const r = ok('/* hi */ .card { color: red }', '.card');
  assert(!r.css.includes('/*'), r.css);
});
test('guard: invalid picked selector rejected', () => bad('.card{color:red}', 'div[[['));
test('normalizeSelector rejects injection', () => {
  assert(normalizeSelector('.a { color: red } .b') === null, 'should reject');
  assert(normalizeSelector('.a') === '.a');
});
test('splitSelectorList respects brackets and strings', () => {
  const parts = splitSelectorList('a[title="x,y"], b:is(c, d), e');
  assert(parts.length === 3, JSON.stringify(parts));
});

// ---------- Presets ----------
test('presets: all pass the guard with a complex selector', () => {
  for (const [key, p] of Object.entries(PRESETS)) {
    const r = guardCss(p.css('#main article.feed-card'), { selector: null });
    assert(r.ok, `${key}: ${r.error}`);
  }
});
test('presets: page-wide ones pass without a selection', () => {
  for (const key of ['dark', 'larger', 'ads', 'sepia', 'grayscale']) assert(guardCss(PRESETS[key].css(null)).ok, key);
});
test('move / resize: offset and size reach the page', () => {
  const r = guardCss(PRESETS.move.css('#main article.feed-card', { dx: 40, dy: -12, width: 300, height: 180 }));
  assert(r.ok, r.error);
  const style = document.createElement('style');
  style.textContent = r.css;
  document.head.append(style);
  try {
    const cs = getComputedStyle(document.querySelector('article.feed-card'));
    assert(cs.translate === '40px -12px', cs.translate);
    assert(cs.width === '300px' && cs.height === '180px', `${cs.width} ${cs.height}`);
  } finally {
    style.remove();
  }
});
test('move only: no size is set', () => {
  const css = PRESETS.move.css('.x', { dx: 5, dy: 0 });
  assert(!/width|height/.test(css), css);
});
test('focus mode keeps the column and its ancestors, hides the rest', () => {
  const style = document.createElement('style');
  style.textContent = guardCss(PRESETS.focus.css('#main article.feed-card')).css;
  document.head.append(style);
  const d = (sel) => getComputedStyle(document.querySelector(sel)).display;
  try {
    assert(d('#main') !== 'none', '#main hidden');
    assert(d('#fixture') !== 'none', 'ancestor hidden');
    assert(d('article.feed-card') !== 'none', 'card hidden');
    assert(d('article.feed-card .title') !== 'none', 'card child hidden');
    assert(d('header') === 'none', 'header visible');
    assert(d('aside') === 'none', 'aside visible');
    assert(d('#out') === 'none', 'unrelated element visible');
  } finally {
    style.remove();
  }
});

test('focus mode does nothing when the target is not on the page', () => {
  const style = document.createElement('style');
  style.textContent = guardCss(PRESETS.focus.css('#not-on-this-page')).css;
  document.head.append(style);
  try {
    for (const sel of ['header', '#main', 'aside', '#out']) {
      assert(getComputedStyle(document.querySelector(sel)).display !== 'none', `${sel} was hidden`);
    }
  } finally {
    style.remove();
  }
});

test('hide ads hides ad slots, ad banners and clickbait, keeps lookalikes', () => {
  const r = guardCss(PRESETS.ads.css(null));
  assert(r.ok, r.error);
  const style = document.createElement('style');
  style.textContent = r.css;
  document.head.append(style);
  const shown = (el) => getComputedStyle(el).display !== 'none';
  try {
    for (const el of document.querySelectorAll('#ads-fixture [data-ad]')) {
      assert(!shown(el), `ad still visible: ${el.outerHTML.slice(0, 80)}`);
    }
    for (const el of document.querySelectorAll('#ads-fixture [data-keep], #ads-fixture [data-keep] a')) {
      assert(shown(el), `normal content hidden: ${el.outerHTML.slice(0, 80)}`);
    }
    assert(shown(document.body) && shown(document.querySelector('#fixture')), 'page hidden');
  } finally {
    style.remove();
  }
});
test('hide ads never hides body, even when body has class="ads"', () => {
  const style = document.createElement('style');
  style.textContent = guardCss(PRESETS.ads.css(null)).css;
  document.head.append(style);
  document.body.classList.add('ads');
  try {
    assert(getComputedStyle(document.body).display !== 'none', 'body hidden');
  } finally {
    document.body.classList.remove('ads');
    style.remove();
  }
});

test('reading mode: keeps the column in one narrow, larger column and hides the rest', () => {
  const r = guardCss(PRESETS.reading.css('#main'));
  assert(r.ok, r.error);
  const style = document.createElement('style');
  style.textContent = r.css;
  document.head.append(style);
  const cs = (sel) => getComputedStyle(document.querySelector(sel));
  try {
    assert(cs('#main').display === 'block', `#main display ${cs('#main').display}`);
    assert(cs('#main').fontSize === '20px', `font ${cs('#main').fontSize}`);
    assert(cs('#main').maxWidth.endsWith('ch') || parseFloat(cs('#main').maxWidth) > 0, cs('#main').maxWidth);
    assert(cs('article.feed-card').display !== 'none', 'card hidden');
    assert(cs('aside').display === 'none', 'aside visible');
    assert(cs('#fixture').display === 'block', 'ancestor not flattened');
  } finally {
    style.remove();
  }
});
test('reading mode does nothing when the target is not on the page', () => {
  const style = document.createElement('style');
  style.textContent = guardCss(PRESETS.reading.css('#not-on-this-page')).css;
  document.head.append(style);
  try {
    assert(getComputedStyle(document.querySelector('aside')).display !== 'none', 'aside hidden');
  } finally {
    style.remove();
  }
});
test('themes are marked so only one can be on', () => {
  const themes = Object.entries(PRESETS).filter(([, p]) => p.theme).map(([k]) => k).sort();
  assert(themes.join() === 'dark,grayscale,sepia', themes.join());
  for (const k of themes) assert(PRESETS[k].once, `${k} not once`);
});

// ---------- Match counts ----------
test('match counts: counts matched elements per rule', () => {
  const c = countMatchesInPage([
    { id: 'cards', css: '#main article.feed-card { display: none !important; }' },
    { id: 'none', css: '.not-on-this-page { display: none !important; }' },
  ]);
  assert(c.cards === 3, `cards: ${c.cards}`);
  assert(c.none === 0, `none: ${c.none}`);
});
test('match counts: selector lists, @media and pseudo-elements count each element once', () => {
  const c = countMatchesInPage([{
    id: 'r',
    css: '.feed-card, #main .feed-card { color: red; } @media (min-width: 1px) { .feed-card::before { content: "x"; } }',
  }]);
  assert(c.r === 3, `r: ${c.r}`);
});
test('match counts: Hide ads counts the ad fixtures', () => {
  const c = countMatchesInPage([{ id: 'ads', css: guardCss(PRESETS.ads.css(null)).css }]);
  const expected = document.querySelectorAll('#ads-fixture [data-ad]').length;
  assert(c.ads >= expected, `ads: ${c.ads}, expected at least ${expected}`);
});
test('match counts: a saved Focus rule for another page matches nothing', () => {
  const c = countMatchesInPage([{ id: 'f', css: guardCss(PRESETS.focus.css('#not-on-this-page')).css }]);
  assert(c.f === 0, `f: ${c.f}`);
});

// ---------- Selector generator ----------
const S = globalThis.ReshapeSelector;
const uniqueOk = (el) => {
  const sel = S.unique(el);
  const found = document.querySelectorAll(sel);
  assert(found.length === 1 && found[0] === el, `not unique: ${sel}`);
  return sel;
};
test('selector: hashed class detection', () => {
  for (const c of ['css-1x2y3z', 'x1n2onr6', '_3xk9a', 'layout_main__a1B2c', 'sc-bdVaJa']) assert(S.looksHashed(c), c);
  for (const c of ['feed-card', 'site-header', 'col-md-6', 'title', 'artdeco-card']) assert(!S.looksHashed(c), c);
});
test('selector: id wins', () => assert(uniqueOk(document.getElementById('main')) === '#main'));
test('selector: data-testid', () => {
  assert(uniqueOk(document.querySelector('[data-testid]')) === '[data-testid="promo-banner"]');
});
test('selector: aria-label', () => {
  assert(uniqueOk(document.querySelector('button[aria-label]')) === 'button[aria-label="Close dialog"]');
});
test('selector: stable class, hashed class skipped', () => {
  const sel = uniqueOk(document.querySelector('header'));
  assert(!sel.includes('css-1x2y3z'), sel);
});
test('selector: nth-of-type path, no hashed classes', () => {
  const sel = uniqueOk(document.querySelectorAll('article')[1]);
  assert(!/x1n2onr6/.test(sel), sel);
  const sel2 = uniqueOk(document.querySelector('em'));
  assert(sel2, sel2);
});
test('selector: escaped tailwind class is unique', () => uniqueOk(document.querySelector('[class="md:flex"]')));
test('selector: similar finds all three cards', () => {
  const { selector, count } = S.similar(document.querySelectorAll('article')[2]);
  assert(count === 3, `${selector} -> ${count}`);
  assert(!/x1n2onr6/.test(selector), selector);
});
test('selector: similar list items', () => {
  const { count } = S.similar(document.querySelector('li'));
  assert(count === 3, `got ${count}`);
});
test('selector: generated selectors pass normalizeSelector', () => {
  for (const el of document.querySelectorAll('#fixture *')) {
    const sel = S.unique(el);
    assert(normalizeSelector(sel), `invalid: ${sel}`);
  }
});

// ---------- Hit testing ----------
const H = globalThis.ReshapeHitTest;
const centre = (sel) => {
  const r = document.querySelector(sel).getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
};
test('hit: transparent overlay link is looked through', () => {
  const el = H.at(...centre('#hit-content'));
  assert(el.id === 'hit-content', `got ${el.id || el.localName}`);
});
test('hit: pointer-events:none child is reachable', () => {
  const [x, y] = centre('#pe-child');
  assert(document.elementFromPoint(x, y).id === 'pe-parent', 'fixture: browser should skip the child');
  const el = H.at(x, y);
  assert(el.id === 'pe-child', `got ${el.id || el.localName}`);
});
test('hit: shape inside an icon picks the whole svg', () => {
  const el = H.at(...centre('#icon-rect'));
  assert(el.id === 'icon-svg', `got ${el.id || el.localName}`);
});
test('hit: our own overlay host is ignored', () => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;background:red';
  document.body.append(host);
  try {
    const el = H.at(...centre('#hit-content'), host);
    assert(el.id === 'hit-content', `got ${el.id || el.localName}`);
  } finally {
    host.remove();
  }
});
test('hit: visible absolutely-positioned element is not skipped', () => {
  const ov = document.getElementById('hit-overlay');
  ov.style.background = 'rgba(0,0,0,.3)';
  try {
    assert(H.at(...centre('#hit-content')).id === 'hit-overlay');
  } finally {
    ov.style.background = '';
  }
});
test('selector: element placed outside <body> gets a matching selector', () => {
  const stray = document.createElement('div');
  const inner = document.createElement('span');
  stray.append(inner);
  document.documentElement.append(stray);
  try {
    for (const el of [stray, inner]) {
      const sel = S.unique(el);
      const found = document.querySelectorAll(sel);
      assert(found.length === 1 && found[0] === el, `bad selector ${sel}`);
    }
  } finally {
    stray.remove();
  }
});
test('selector: every fixture element gets a selector that matches it', () => {
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') && el.localName !== 'svg') continue;
    const sel = S.unique(el);
    const found = document.querySelectorAll(sel);
    assert(found.length === 1 && found[0] === el, `${el.localName}: ${sel}`);
  }
});

const failed = results.filter((r) => r.startsWith('FAIL')).length;
document.getElementById('out').textContent = results.join('\n') + `\n\n${results.length - failed}/${results.length} passed`;
document.title = failed ? `FAILED ${failed}` : 'ALL PASSED';
