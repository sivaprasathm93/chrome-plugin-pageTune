# pageTune

**Redesign any website in one click. Only CSS, never scripts.**

![pageTune: redesign any website](docs/thumbnail.png)

pageTune is a Chrome extension (Manifest V3) that lets you reshape any website the way you want it: hide what you don't need, focus on what you do, and have it stay that way every time you come back.

Pick any part of a page, choose a change or describe one in plain words, preview it, then **Keep** or **Undo**. Saved changes are stored per site and re-applied automatically on your next visit, with no flash.

Demo video: _[YouTube link]_

## Why

Y Combinator's Summer 2026 Requests for Startups asked for **Dynamic Software Interfaces**: software that every user can reshape to fit their own needs. pageTune brings that idea to every website you already use, without waiting for the site to add a setting.

## Features

The panel has three tabs: **Edit** (pick an element, describe a change or use a preset), **Layout** (the grid editor) and **Recipes** (this site's saved rules). The gear in the header opens **Settings**, the shield turns on safe mode. While a change is previewed, **Keep** and **Undo** stay pinned to the bottom of the panel, whichever tab is open.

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

## Describe a change (AI)

Type what you want, for example "make the text bigger and dark grey", and press **Generate** (or Enter). A model writes the CSS, and the reply streams into the panel as it arrives. It is then previewed on the page; press Keep or Undo as usual.

- **Refine instead of starting over:** while an AI preview is on the page, the next request changes it ("a bit darker", "only on hover"). The bar above the box says what will be changed; **Start fresh** makes the next request a new change. Under **Recipes**, the sparkles button on a saved rule does the same for that rule, and **Keep** updates it in place.
- **Checked on the page:** each reply that passes the checks below goes on the page as the preview, and pageTune compares the computed style of what it targets before and after ([`lib/effect-check.js`](reshape/lib/effect-check.js)). If nothing visible changed (the selector matches nothing, `width` on an inline element, a colour the text inside overrides, a value the page already had), the model gets the reason for its one retry. If the retry doesn't fix it either, the last reply stays previewed with a warning. Rules for `:hover`, `:focus` or an `@media` that doesn't match right now can't be judged by looking, so they are not.
- **Providers:** Gemini or Groq (`openai/gpt-oss-20b`). For Gemini, pageTune uses **`gemini-4-hydrogen`**: type it under **Settings → Model**. Left empty, the model is `gemini-3.8-flash`. Choose one, and paste its API key, in **Settings** (the gear in the header) under **AI: Describe a change**. Keys stay in `chrome.storage.local` and go only to their provider.
- **What is sent:** your request, the site name, the page title, and a `tag#id.class` outline ([`lib/page-map.js`](reshape/lib/page-map.js)): of the pick, with its selector and size, or with nothing picked, of the whole visible page (at most 80 lines; repeated items are counted, not listed). When you refine, the CSS being changed. On a retry after the on-page check, the reason, which may quote computed styles such as `display: inline`. The text on the page is not sent.
- **JSON schema:** the model must reply with `{ "name", "why", "css" }` ([`lib/ai-schema.js`](reshape/lib/ai-schema.js)). Every reply is checked for valid JSON, then against the schema, then by the CSS guard (only the picked element, no `url()` or `@import`). If a check fails, the model is asked once more, and that request includes its reply and the exact error. Gemini also constrains its output with `responseJsonSchema`. Groq can't use its schema mode while streaming, so for Groq the validator is the only check.

### Benchmark: Gemini vs Groq

The same 10 tasks, run once on each model on 2026-12-18. **Success** is the benchmark's pass mark for the task. **Valid JSON** counts first replies that parsed as JSON without a retry. **Latency** is from sending the request to the last streamed token. **Cost** uses the providers' list prices and counts thinking tokens as output.

| Model | Success | Valid JSON | Median latency | Slowest | Cost, all tasks | Cost per change |
|---|---:|---:|---:|---:|---:|---:|
| Gemini `gemini-4-hydrogen` | 10/10 | 10/10 | 49.4 s | 266.2 s | $0.0264 | $0.00264 |
| Groq `openai/gpt-oss-20b` | 10/10 | 10/10 | 0.47 s | 0.69 s | $0.0009 | $0.00009 |

Prices per 1M input / output tokens: Gemini 4 Hydrogen $1.50 / $7.50, gpt-oss-20b on Groq $0.17 / $0.36.

Results for each task:

| # | Task | Gemini result | Gemini valid JSON | Gemini latency | Gemini cost | Groq result | Groq valid JSON | Groq latency | Groq cost |
|---:|---|---|---|---:|---:|---|---|---:|---:|
| 1 | `hide` | Pass | Yes | 87.5 s | $0.00224 | Pass | Yes | 0.48 s | $0.00008 |
| 2 | `bigger-text` | Pass | Yes | 62.1 s | $0.00189 | Pass | Yes | 0.54 s | $0.00009 |
| 3 | `red` | Pass | Yes | 32.5 s | $0.00179 | Pass | Yes | 0.30 s | $0.00008 |
| 4 | `dark-box` | Pass | Yes | 40.0 s | $0.00326 | Pass | Yes | 0.69 s | $0.00009 |
| 5 | `card-style` | Pass | Yes | 54.4 s | $0.00285 | Pass | Yes | 0.61 s | $0.00009 |
| 6 | `hide-images-inside` | Pass | Yes | 44.4 s | $0.00185 | Pass | Yes | 0.30 s | $0.00009 |
| 7 | `narrow-center` | Pass | Yes | 26.5 s | $0.00381 | Pass | Yes | 0.33 s | $0.00009 |
| 8 | `sticky` | Pass | Yes | 124.7 s | $0.00240 | Pass | Yes | 0.48 s | $0.00009 |
| 9 | `line-height` | Pass | Yes | 266.2 s | $0.00410 | Pass | Yes | 0.31 s | $0.00010 |
| 10 | `hide-all-matches` | Pass | Yes | 34.3 s | $0.00224 | Pass | Yes | 0.46 s | $0.00008 |
| | **Total** | **10/10** | **10/10** | **773 s** | **$0.0264** | **10/10** | **10/10** | **4.5 s** | **$0.0009** |

- Both models got every task right. The difference is speed: almost all of Gemini's time passed before its first token arrived (for `line-height`, 266.0 of 266.2 s).
- One run per task is a small sample; times vary with load and network.

## Layout

Turn a page into a grid of panels, like a terminal, with no code:

1. Choose 3, 4 or 5 columns (and rows and gap) in the **Layout** tab.
2. Pick an element on the page and press **Add pick as tile**. Repeat for each part you want.
3. Drag tiles around the small grid, drag a tile's corner to resize it, or drag it back to the tray. Keyboard: arrows move, Shift+arrows resize, Delete takes a tile off the grid.
4. The page updates live. Press **Keep** to save the layout for the site, or **Undo**.

Each tile scrolls on its own, and everything that isn't a tile is hidden. It's CSS only: nothing on the page is moved, so the site keeps working. A tile has to be one element, and can't be inside another tile. Each site has one layout; pressing Keep again updates it. **Settings → New layouts** sets the grid that new layouts start with.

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

- **CSS only.** pageTune never runs generated JavaScript on your pages. The AI writes CSS too, and its replies go through the same guard.
- **CSS guard.** Every stylesheet is parsed and checked before it reaches a page; `@import`, `url()` and other ways to load outside content are blocked.
- **No account, no pageTune server, no tracking.** Your rules, settings and API keys stay in your browser, in `chrome.storage.local`. The one exception is **Describe a change**: when you use it, your request and an outline of the page go from your browser straight to the AI provider you chose (see [what is sent](#describe-a-change-ai)). The text on the page is never sent.
- **One site at a time.** At install, the only sites pageTune can reach are the Gemini and Groq APIs; there is no "read all your data on all websites" warning. pageTune asks for access to a website only when you save a change there.

## How it works

```
picker (content script, Shadow DOM)  ──picked selector──▶  side panel
side panel: preset, AI or layout CSS  ──▶  lib/css-guard.js  ──guarded CSS──▶  service worker  ──insertCSS──▶  page
```

| File | Role |
|---|---|
| `reshape/manifest.json` | MV3 manifest: `activeTab`, `scripting`, `storage`, `sidePanel`; the Gemini and Groq APIs as `host_permissions`; website access only through `optional_host_permissions` |
| `reshape/background.js` | Service worker: opens the panel, injects the picker, does every `insertCSS`/`removeCSS`, re-applies rules when a page loads, sets the badge |
| `reshape/content/picker.js` | Hover outline, click and shift-click select, the Move / resize drag frame; the overlay lives in a Shadow DOM |
| `reshape/content/boot.js` | Registered only for sites you allowed; asks the service worker to re-apply that site's rules as the page starts loading |
| `reshape/lib/hit-test.js` | Finds the element you mean, through transparent overlays and inside icons |
| `reshape/lib/selector.js` | Stable selectors: id, then data-testid, aria-label, stable class, short nth-of-type path; skips hashed class names |
| `reshape/lib/css-guard.js` | Parses CSS with `CSSStyleSheet.replaceSync` and blocks anything unsafe |
| `reshape/lib/presets.js` | The one-click changes listed under Features |
| `reshape/lib/match-count.js` | Counts how many elements each rule matches on the page |
| `reshape/lib/store.js` | Rules per site in `chrome.storage.local`; export and import |
| `reshape/lib/layout.js` | Turns a layout (grid size and tiles) into CSS; hides everything else and moves no DOM |
| `reshape/lib/ai-generate.js` | "Describe a change": builds the prompt, validates each reply, and retries once with the exact error |
| `reshape/lib/ai-client.js` | Streams replies from Gemini and Groq with plain `fetch` and server-sent events; no SDK |
| `reshape/lib/ai-schema.js` | The `{ name, why, css }` reply schema and the three-stage check: JSON, schema, CSS guard |
| `reshape/lib/ai-settings.js` | The chosen provider, model and API keys; keys are never included in exports |
| `reshape/lib/page-map.js` | The `tag#id.class` outline sent with an AI request; never reads the text on the page |
| `reshape/lib/effect-check.js` | Compares computed styles before and after a preview, to tell whether an AI rule changed anything visible |
| `reshape/sidepanel/` | The Edit, Layout and Recipes tabs, Settings, and the Keep/Undo preview |
| `reshape/sidepanel/layout-editor.js` | The drag-and-drop grid in the Layout tab |

The extension folder is still named `reshape/`, the project's working name. Chrome derives an unpacked extension's ID from its folder path, so renaming the folder would give it a new ID and leave rules saved in the old one behind.
