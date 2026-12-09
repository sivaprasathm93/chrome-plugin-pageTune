# pageTune

**Redesign any website in one click. No AI, just CSS.**

![pageTune: redesign any website](docs/thumbnail.png)

pageTune is a Chrome extension (Manifest V3) that lets you reshape any website the way you want it: hide what you don't need, focus on what you do, and have it stay that way every time you come back.

Pick any part of a page, choose a change, preview it, then **Keep** or **Undo**. Saved changes are stored per site and re-applied automatically on your next visit, with no flash.

Demo video: _[YouTube link]_

## Why

Y Combinator's Summer 2026 Requests for Startups asked for **Dynamic Software Interfaces**: software that every user can reshape to fit their own needs. pageTune brings that idea to every website you already use, without waiting for the site to add a setting.

## Features

| Preset | What it does |
|---|---|
| Hide | Hides the picked element, or every similar one after a shift-click |
| Hide ads | Hides ad slots, outbound banners and "around the web" clickbait widgets without touching the real content |
| Focus mode | Keeps the pick (or the page's main column) and hides the rest |
| Reading mode | Focus mode plus one centred column about 70 characters wide, in larger serif text |
| Dark mode, Sepia, Grayscale | Page themes, one at a time; photos and videos stay normal in Dark mode |
| Larger text | Zooms the pick, or the whole page |
| Move / resize | Drag the pick to move it, drag an edge or corner to resize |

Also:

- **Saved rules per site.** Switch each rule on and off, rename, delete, or delete all; export and import them as JSON to share a setup.
- **Match counts.** See how many elements a pick or a saved rule affects.
- **Toolbar badge.** Shows how many rules are active on the current page, or `OFF` when rules are paused.
- **Pause a site.** One switch turns every rule off for the current site.
- **Safe mode.** Alt+Shift+X turns every rule off on every site, in case a page breaks. Press it again to turn them back on.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `reshape/` folder.
4. Pin pageTune, open a website, then click the icon or press **Alt+Shift+R**.

Requires Chrome 138 or later.

| Shortcut | Does |
|---|---|
| Alt+Shift+R | Open pageTune |
| Alt+Shift+X | Safe mode: turn every rule off on every site; press again to turn them back on |

To change the shortcuts, go to `chrome://extensions/shortcuts`.

## Private and safe by design

- **CSS only.** pageTune never runs generated JavaScript on your pages.
- **CSS guard.** Every stylesheet is parsed and checked before it reaches a page; `@import`, `url()` and other ways to load outside content are blocked.
- **No account, no server, no tracking.** Everything stays in your browser, in `chrome.storage.local`.
- **One site at a time.** There is no "read all your data on all websites" warning at install. pageTune asks for access to a site only when you save a change there.

## How it works

```
picker (content script, Shadow DOM)  ──picked selector──▶  side panel
side panel: preset CSS  ──▶  lib/css-guard.js  ──guarded CSS──▶  service worker  ──insertCSS──▶  page
```

| File | Role |
|---|---|
| `reshape/manifest.json` | MV3 manifest: `activeTab`, `scripting`, `storage`, `sidePanel`; site access only through `optional_host_permissions` |
| `reshape/background.js` | Service worker: opens the panel, injects the picker, does every `insertCSS`/`removeCSS`, re-applies rules when a page loads, sets the badge |
| `reshape/content/picker.js` | Hover outline, click and shift-click select, the Move / resize drag frame; the overlay lives in a Shadow DOM |
| `reshape/content/boot.js` | Registered only for sites you allowed; asks the service worker to re-apply that site's rules as the page starts loading |
| `reshape/lib/hit-test.js` | Finds the element you mean, through transparent overlays and inside icons |
| `reshape/lib/selector.js` | Stable selectors: id, then data-testid, aria-label, stable class, short nth-of-type path; skips hashed class names |
| `reshape/lib/css-guard.js` | Parses CSS with `CSSStyleSheet.replaceSync` and blocks anything unsafe |
| `reshape/lib/presets.js` | The one-click changes listed under Features |
| `reshape/lib/match-count.js` | Counts how many elements each rule matches on the page |
| `reshape/lib/store.js` | Rules per site in `chrome.storage.local`; export and import |
| `reshape/sidepanel/` | Pick, presets, preview with Keep/Undo, the saved-rule list |

The extension folder is still named `reshape/`, the project's working name. Chrome derives an unpacked extension's ID from its folder path, so renaming the folder would give it a new ID and leave rules saved in the old one behind.
