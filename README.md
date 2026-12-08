# pageTune

A Chrome extension (Manifest V3) that changes how web pages look, using CSS only. Pick an element, choose a change, preview it, then Keep or Undo. Saved rules come back on every visit.

## Load it

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `reshape/` folder.
3. Pin pageTune, open a website, then click the icon or press **Alt+Shift+R**.

Requires Chrome 138 or later. To change the shortcuts, go to `chrome://extensions/shortcuts`.

| Shortcut | Does |
|---|---|
| Alt+Shift+R | Open pageTune |
| Alt+Shift+X | Safe mode: turn every rule off on every site; press again to turn them back on |

## Presets

| Preset | What it does |
|---|---|
| Hide | Hides the picked element, or every similar one after a shift-click |
| Hide ads | Hides ad slots and "around the web" clickbait widgets |
| Focus mode | Keeps the pick (or the page's main column) and hides the rest |
| Reading mode | Focus mode plus a centred, readable serif column |
| Dark mode, Sepia, Grayscale | Page themes; one at a time |
| Larger text | Zooms the pick, or the whole page |
| Move / resize | Drag the pick to move it, drag an edge or corner to resize |

Each site has its own list of saved rules, which you can switch on and off, rename, delete, export and import.
