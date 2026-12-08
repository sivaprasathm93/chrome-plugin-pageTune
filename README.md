# pageTune

A Chrome extension (Manifest V3) that changes how web pages look, using CSS only. Pick an element, choose a change, preview it, then Keep or Undo. Saved rules come back on every visit.

pageTune never runs generated JavaScript. Every stylesheet passes the CSS guard, and only the service worker injects it.

## Load it

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `reshape/` folder.
3. Pin pageTune, open a website, then click the icon or press **Alt+Shift+R**.

If Alt+Shift+R or Alt+Shift+X is taken by another extension, set it at `chrome://extensions/shortcuts`. Requires Chrome 138 or later.

| Shortcut | Does |
|---|---|
| Alt+Shift+R | Open pageTune |
| Alt+Shift+X | Safe mode: turn every rule off on every site; press again to turn them back on |

## How it works

```
picker (content script, Shadow DOM)  ──picked selector──▶  side panel
side panel: preset CSS  ──▶  lib/css-guard.js  ──guarded CSS──▶  service worker  ──insertCSS(origin USER)──▶  page
```

| File | Role |
|---|---|
| `reshape/manifest.json` | MV3 manifest: `activeTab`, `scripting`, `storage`, `sidePanel`; site access only through `optional_host_permissions` |
| `reshape/background.js` | Service worker. Opens the panel, injects the picker, does every `insertCSS`/`removeCSS`, re-applies rules when a page loads. Owns safe mode, pause and the toolbar badge |
| `reshape/lib/match-count.js` | Runs in the page to count how many elements each rule matches |
| `reshape/content/picker.js` | Hover outline, click and shift-click select, ↑/↓ to grow or shrink the pick, Enter to pick, Esc to cancel. Also the Move / resize drag frame. The overlay lives in a closed Shadow DOM |
| `reshape/lib/hit-test.js` | Finds the element you mean: looks through transparent overlays, reaches `pointer-events: none` elements, turns SVG shapes into the whole icon |
| `reshape/content/boot.js` | Registered only for sites you allowed. Asks the service worker to re-apply that site's rules at `document_start` |
| `reshape/lib/selector.js` | Stable selectors: id → data-testid → aria-label → stable class → short nth-of-type path. Skips hashed classes |
| `reshape/lib/css-guard.js` | Parses with `CSSStyleSheet.replaceSync`, allows only style rules (inside `@media`/`@supports` too), can lock rules to one selector, blocks `@import`, `url()`, `image-set()`, `attr()`, escapes and more |
| `reshape/lib/presets.js` | The one-click changes listed under [Presets](#presets) |
| `reshape/lib/store.js` | Rules per hostname in `chrome.storage.local`, the pause and safe mode flags, export and import JSON recipes |
| `reshape/sidepanel/` | Pick, Change it (presets), Preview → Keep/Undo, recipe list with toggle, rename, delete. Esc in the panel also cancels pick mode |

### Presets

| Preset | Needs a pick | What it does |
|---|---|---|
| Hide | Yes | Hides the picked element (or every similar one after a shift-click) |
| Hide ads | No | Hides ad network slots and iframes (AdSense, Google Ad Manager, Amazon, Criteo…), banners that link out through ad click trackers, and "around the web" clickbait widgets (Taboola, Outbrain, Revcontent, Zergnet, MGID). Matches whole class names only (`ad`, `ads`, `ad-banner`, `sticky-ad`…), so `load-more` or `head-container` are left alone. Inline sponsored text links stay; only sponsored links that wrap an image are hidden. Everything is scoped under `body`, so the page itself is never hidden. Anything it misses: pick it and press Hide |
| Focus mode | No | Keeps the pick and hides the rest. With nothing picked, the picker script finds the main column (`<main>`, or by following the page's readable text). Only acts on pages where its target exists, so a saved Focus rule never blanks other pages of the site |
| Reading mode | No | Focus mode plus typography: the kept column is centred about 70 characters wide, in a 20px serif font with 1.7 line spacing; images and tables shrink to fit. Colours are left alone, so it combines with any theme. Like Focus mode it does nothing on pages where its target is missing |
| Dark mode (theme) | No | Inverts the page, then inverts photos and video back |
| Sepia (theme) | No | Warm paper tones over the whole page (`sepia` filter) |
| Grayscale (theme) | No | Removes all colour, so feeds and badges grab less attention |
| Larger text | No | Zooms the pick, or the whole page when nothing is picked |
| Move / resize | Yes | Drag the pick on the page to move it, drag an edge or corner to resize |

**One theme at a time.** Dark mode, Sepia and Grayscale are grouped as Themes in the panel. All three set `filter` on `<html>`, so a second one would replace the first instead of adding to it. While one theme is on, the others are greyed out with a tooltip naming the one to turn off.

**One-time presets.** Hide ads, the themes and Larger text are greyed out (with a not-allowed cursor and a tooltip) while they are already on, either as the live preview or as an enabled saved rule for this site. Applying them twice would change nothing. Press Undo or turn the rule off under Recipes and the button comes back. Larger text is checked per target, so it stays available for a different pick.

### Staying in control

- **Rules on for this site** (switch above the recipe list) pauses one site. Its rules stay saved but are taken off the page in every tab of that site, and no preset can be applied until it is back on.
- **Safe mode** (header button or **Alt+Shift+X**) turns every rule off on every site, previews included, in case a page breaks. It stays on across browser restarts until you turn it off. Turning it off re-applies rules in the open tabs pageTune can still read; other tabs get them back on their next visit.
- **Match counts.** Each saved rule shows how many elements it matches on the current page. **No match** (in red) means the rule does nothing here: the site may have changed, or the rule is meant for other pages of the site.
- **Toolbar badge.** The pageTune icon shows how many saved rules are on in the current tab, or **OFF** (grey) while the site is paused or safe mode is on. The tooltip says which.

### Design notes

- **`!important` is added by the guard.** With `origin: "USER"`, a user-origin declaration only beats the site's CSS when it is `!important`, so the guard marks every declaration important after parsing.
- **Imported recipes and presets use the guard without the selector lock**, because a recipe or Focus/Dark mode targets more than one element. All the safety checks still apply.
- **Auto-reapply uses a tiny registered content script** (`boot.js`) on the sites you allowed, so saved CSS lands at `document_start` with no flash. No `tabs` or `webNavigation` permission is needed.
- **Move / resize never edits the page.** The drag frame lives in the overlay; each drop sends the offset and size to the panel, which previews `translate`, `width` and `height` through the guard. Drag mode starts from the element's current `translate`, so moving an element that already has a saved move builds on it.
- **Esc works from the panel too.** After clicking *Pick an element*, keyboard focus stays in the side panel, so the page never sees Esc. The panel tracks pick mode and stops the picker itself. When pick mode starts, the picker also takes focus out of any embedded iframe on the page so Esc and the arrow keys reach it.
- **Access model.** Clicking the icon or pressing Alt+Shift+R grants `activeTab` for that tab. Pressing Keep asks for access to that one site (`https://site/*`), so rules re-apply on later visits. No "read all your data" warning appears at install.

## Tests

The guard, the presets (including Hide ads against ad and lookalike fixtures), match counts and the selector generator run in a real browser:

```bash
node tests/serve.mjs . 8765
# then open http://127.0.0.1:8765/tests/test.html, or headless:
chrome --headless=new --virtual-time-budget=5000 --dump-dom http://127.0.0.1:8765/tests/test.html
```

## Manual test checklist

Test on at least: a React single-page app, a server-rendered news site, GitHub (strict CSP), YouTube and LinkedIn.

- [ ] Icon click and Alt+Shift+R both open the panel without starting pick mode
- [ ] Switching to another tab ends pick mode, drag mode and the preview in the old tab, and reloads the panel for the new tab
- [ ] Hover outlines, click selects, shift-click selects all similar, Esc cancels (with focus on the page and with focus in the side panel)
- [ ] ↑ grows the pick to the parent, ↓ steps back, Enter picks
- [ ] Cards covered by a full-card link, icons and badges pick the visible element
- [ ] Each preset previews, then Undo restores the page exactly
- [ ] Move / resize: drag moves the element, the right edge, bottom edge and corner grip resize it (also on elements taller than the window and inline ones), Esc ends drag mode, Keep → reload keeps the position and size
- [ ] Hide ads hides ads and Taboola/Outbrain widgets on a news site without hiding articles, menus or "Load more"
- [ ] Hide ads, Dark mode and Larger text grey out while on, and come back after Undo or after turning the saved rule off
- [ ] Focus mode with nothing picked keeps the main column; with a pick, keeps the pick
- [ ] Reading mode on a news article and a blog: one centred column, larger serif text, images fit; with a pick, uses the pick
- [ ] Each theme previews and Keeps; while one theme is on, the other two are greyed out
- [ ] A saved Focus rule leaves other pages of the same site untouched
- [ ] Preset → Keep → reload: the rule is back with no flash
- [ ] Toggle, rename and delete in the recipe list update the page at once
- [ ] Export, delete everything, then import: the rules come back
- [ ] Infinite feed: new cards that load while scrolling are styled too
- [ ] chrome:// and Web Store pages show the "can't change this page" message
- [ ] Rules on for this site off: rules leave the page, presets are disabled, badge shows OFF; on again: rules come back
- [ ] Alt+Shift+X and the Safe mode button turn every rule off in every tab (previews too) and back on; the banner shows while it is on; it survives a browser restart
- [ ] Rule counts match what is on the page; a rule for an element that is gone shows No match
- [ ] Badge count follows Keep, toggle and delete, and does not count an unsaved preview

## Packaging

Zip the contents of `reshape/` only (not `tests/`, `tools/`, `README.md` or `CHROMEWEBSTORE.md`). Store listing text and permission justifications are in [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md).
