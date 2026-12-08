# Chrome Web Store Listing — pageTune

> Last Updated: 2026-12-07

## Store Listing

**Extension Name**
pageTune

**Short Description**
Point at any part of a page to hide it, focus on it, darken the page or enlarge text. pageTune remembers it on every visit.

**Detailed Description**
pageTune lets you change how any website looks by pointing at the part you want to change.

Pick an element on the page, or shift-click to pick every similar one, such as all feed cards or all ads.
Choose a change: Hide, Focus mode (hide everything but the part you picked), Dark mode or Larger text.
See the change live, then press Keep to save it or Undo to throw it away.
Saved changes come back on every visit to that site, including content that loads as you scroll.
Each site has its own list of saved changes, which you can switch on and off, rename or delete.
Share a set of changes as a file, such as a "Clean LinkedIn" recipe, and import other people's.

How to use it:
1. Click the pageTune icon or press Alt+Shift+R on any website.
2. Press Pick an element, then click the part of the page you want to change.
3. Choose a change.
4. Press Keep.

Privacy: pageTune only changes how pages look. It never runs scripts on the page and never loads anything from the internet into the page. It asks for access to a site only when you save your first change there. Everything stays in your browser: pageTune sends nothing anywhere.

**Category**
Accessibility

**Single Purpose**
Changes how web pages look, using styles the user picks, and re-applies them on later visits.

**Primary Language**
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon | 128×128 PNG | ✅ Ready | reshape/icons/icon-128.png |
| Screenshot 1 | 1280×800 | ⬜ Not created | |
| Screenshot 2 | 1280×800 | ⬜ Not created | |
| Screenshot 3 | 1280×800 | ⬜ Not created | |
| Small Promo Tile | 440×280 | ⬜ Not created | |

### Screenshot Notes
1. LinkedIn with pick mode on: a feed card outlined, the side panel open.
2. The side panel showing a Focus mode preview with Keep and Undo.
3. A site with Dark mode and Focus mode applied, and the recipe list showing toggles.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| activeTab | permissions | When the user clicks the pageTune icon or presses Alt+Shift+R, pageTune gets temporary access to that one tab, so it can show the element picker and preview the user's style change there. |
| scripting | permissions | Adds and removes the user's saved style changes on the page, and shows the element picker. pageTune only injects its own packaged picker script and stylesheet text that has passed its safety checks; it never runs generated code. |
| storage | permissions | Saves each site's style changes locally in the browser. |
| sidePanel | permissions | The main interface (pick, choose a change, preview, Keep/Undo, the list of saved changes) is a side panel that stays open next to the page. |
| https://\*/\*, http://\*/\* | optional_host_permissions | Not granted at install. When the user saves their first change on a site, pageTune asks for access to that one site only, so it can re-apply the saved changes automatically on later visits. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No. Saved style changes stay in the browser's local extension storage, and nothing is sent off the device.

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**
TODO: host a privacy policy page that matches the table above, and put its URL here.

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name**: TODO
**Contact Email**: TODO
**Support URL**: TODO

## Version History

| Version | Date | Notes |
|---------|------|-------|
| 0.1.0 | 2026-12-07 | First build: picker, presets, preview with Keep/Undo, per-site recipes, export/import, auto-reapply. |
