// pageTune side panel: pick -> preset -> preview -> Keep / Undo, plus site recipes.
// The panel never touches the page. It asks the service worker to inject CSS,
// and only after that CSS has passed lib/css-guard.js.

import { guardCss } from '../lib/css-guard.js';
import { PRESETS } from '../lib/presets.js';
import {
  getRules, addRule, updateRule, deleteRule, deleteAllRules, exportRecipe, importRecipe, recipeHost, newId,
  isPaused, getSafeMode, SAFE_MODE_KEY, pauseKey, getLayoutSettings, setLayoutSettings,
} from '../lib/store.js';
import {
  TEMPLATES, MIN_ROWS, MAX_ROWS, GAPS, LAYOUT_MAX_CSS, compileLayout, emptyLayout, sanitizeLayout,
  layoutForStorage, layoutName, isPlaced,
} from '../lib/layout.js';
import { createLayoutEditor, fillSelect } from './layout-editor.js';
import { generateRule, MAX_ATTEMPTS } from '../lib/ai-generate.js';
import { judgeEffect } from '../lib/effect-check.js';
import { PROVIDERS } from '../lib/ai-client.js';
import { getAiSettings, setAiSettings } from '../lib/ai-settings.js';

const $ = (id) => document.getElementById(id);

const state = {
  tab: null, // { id, host, origin }
  access: 'unknown', // ok | none | restricted
  selection: null, // picker payload
  preview: null, // { id, tabId, css, why, name, selector, source, layout?, baseId? }
  arranging: null, // { tabId, selector } while Move / resize drag mode is on in the page
  picking: null, // tabId while pick mode is on in that tab
  rules: [],
  counts: {}, // rule id -> elements it matches on the page now (null: unknown)
  safe: false, // safe mode: every rule off on every site
  paused: false, // this site is paused
  layoutRuleId: null, // the saved layout rule the editor edits (one layout per site)
  layoutSuspended: null, // { hadPreview } while the layout is off the page so tiles can be picked
  layoutEditing: false, // the grid has changes not applied yet; no layout is on the page meanwhile
  generating: null, // { controller, tabId, discard } while a model reply is streaming in
  // What the next "Describe a change" request changes, instead of starting over: the live AI
  // preview, or a saved rule opened with "Change with AI" (ruleId). Tied to its target
  // (selector, null for the whole page): picking something else ends it.
  refine: null, // { name, css, selector, ruleId }
};

/** Why changes can't be applied right now, or '' when they can. */
function blockedText() {
  if (state.safe) return 'Safe mode is on. Turn rules back on first.';
  if (state.paused) return 'This site is paused. Turn "Rules on for this site" back on first.';
  return '';
}

async function send(type, payload = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...payload });
  // No reply at all: the background script doesn't know this message. That happens when
  // the panel's files were updated but the extension (and its service worker) was not reloaded.
  if (res === undefined) {
    throw new Error('pageTune was updated but not fully reloaded. Open chrome://extensions, press Reload on pageTune, then reopen this panel.');
  }
  if (!res?.ok) {
    const err = new Error(res?.error || 'Something went wrong.');
    err.code = res?.error;
    throw err;
  }
  return res;
}

function setStatus(text, kind = '') {
  const el = $('status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function explain(err) {
  if (err?.code === 'NO_ACCESS' || err?.message === 'NO_ACCESS') {
    showNoAccess('none');
    return 'pageTune needs access to this page. Click the pageTune icon or press Alt+Shift+R on the page.';
  }
  if (err?.code === 'SAFE_MODE' || err?.code === 'PAUSED') return blockedText() || 'Rules are off right now.';
  return err?.message || String(err);
}

function shortSelector(sel, max = 48) {
  return sel.length > max ? sel.slice(0, max - 1) + '…' : sel;
}

async function refreshTab() {
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  const prevTabId = state.tab?.id;
  const prevHost = state.tab?.host;

  if (!tab) {
    state.tab = null;
    showNoAccess('none');
    return;
  }
  // tab.url is only visible when pageTune has access (activeTab grant or site permission).
  if (!tab.url) {
    state.tab = { id: tab.id, host: null, origin: null };
    showNoAccess('none');
  } else {
    const url = new URL(tab.url);
    if (!/^https?:$/.test(url.protocol)) {
      state.tab = { id: tab.id, host: null, origin: null };
      showNoAccess('restricted');
    } else {
      state.tab = { id: tab.id, host: url.hostname, origin: url.origin };
      state.access = 'ok';
      $('no-access').hidden = true;
      $('workspace').hidden = false;
    }
  }
  $('site').textContent = state.tab?.host || '—';

  if (prevTabId !== state.tab?.id || prevHost !== state.tab?.host) {
    stopArrange();
    cancelGenerate({ discard: true });
    resetPendingImport(); // a confirmation armed for the old site must not carry over
    await dropPreview(prevTabId);
    state.selection = null;
    state.refine = null;
    if (state.tab?.host) {
      const key = `pick:${state.tab.id}`;
      const data = await chrome.storage.session.get(key);
      if (data[key]?.host === state.tab.host) state.selection = data[key];
    }
    await loadRules();
    await loadLayout();
  }
  await loadRules();
  state.safe = await getSafeMode();
  state.paused = await isPaused(state.tab?.host);
  render();
}

function showNoAccess(kind) {
  state.access = kind;
  $('no-access').hidden = false;
  $('workspace').hidden = true;
  if (kind === 'restricted') {
    $('no-access-title').textContent = 'Chrome does not let extensions change this page';
    $('no-access-text').textContent = 'Open a regular website (http or https) to reshape it.';
  } else {
    $('no-access-title').textContent = "pageTune can't see this page yet";
    $('no-access-text').innerHTML = 'Click the pageTune icon in the toolbar, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>, while this page is open.';
  }
}

async function loadRules() {
  state.rules = state.tab?.host ? await getRules(state.tab.host) : [];
}

function render() {
  renderLayoutButtons();
  renderBlocked();
  renderSelection();
  renderPresets();
  renderPreview();
  renderRefine();
  renderRules();
}

function renderSelection() {
  const sel = state.selection;
  $('selection').hidden = !sel;
  $('sel-empty').hidden = !!sel;
  $('pick-label').textContent = sel ? 'Pick another element' : 'Pick an element';
  if (!sel) return;
  $('sel-tag').textContent = `<${sel.tag}>`;
  $('sel-size').textContent = sel.size ? `${sel.size.width}×${sel.size.height}` : '';
  $('sel-code').textContent = sel.selector;
  const countEl = $('sel-count');
  countEl.hidden = !(sel.count > 1);
  countEl.textContent = `${sel.count} matches`;
}

/**
 * True when a `once` preset is already on this page: its CSS (for the current pick, if it
 * uses one) is the live preview or an enabled saved rule.
 */
function presetIsOn(preset) {
  if (!preset.once) return false;
  const target = preset.usesTarget ? state.selection?.selector ?? null : null;
  const r = guardCss(preset.css(target), { selector: null });
  if (!r.ok) return false;
  return state.preview?.css === r.css || state.rules.some((rule) => rule.enabled && rule.css === r.css);
}

/** The colour theme that is on now (preview or enabled rule), if any. Only one at a time. */
function activeTheme() {
  return Object.values(PRESETS).find((p) => p.theme && presetIsOn(p)) || null;
}

/** Why this preset can't be pressed now, or '' when it can. */
function presetBlockedText(preset) {
  const blocked = blockedText();
  if (blocked) return blocked;
  if (preset.needsSelection && !state.selection) return 'Pick an element first';
  if (presetIsOn(preset)) return `${preset.label} is already on. Press Undo, or turn it off under Recipes.`;
  const theme = preset.theme && activeTheme();
  if (theme) return `One colour theme at a time: ${theme.label} is on. Press Undo, or turn it off under Recipes.`;
  return '';
}

function renderPresets() {
  for (const btn of document.querySelectorAll('[data-preset]')) {
    const preset = PRESETS[btn.dataset.preset];
    const why = presetBlockedText(preset);
    btn.disabled = !!why;
    btn.setAttribute('aria-pressed', String(!blockedText() && presetIsOn(preset)));
    btn.title = why;
  }
}

/** Safe mode banner, header button and the "Rules on for this site" switch. */
function renderBlocked() {
  $('safe-banner').hidden = !state.safe;
  const safeBtn = $('safe-btn');
  safeBtn.setAttribute('aria-pressed', String(state.safe));
  $('safe-btn-label').textContent = state.safe ? 'Safe mode is on' : 'Safe mode';
  safeBtn.title = state.safe
    ? 'Safe mode is on: every pageTune rule is off on every site. Click to turn rules back on (Alt+Shift+X)'
    : 'Safe mode: turn every pageTune rule off on every site, in case a page breaks (Alt+Shift+X)';
  const siteOn = $('site-on');
  siteOn.checked = !state.paused;
  siteOn.disabled = !state.tab?.host;
  $('site-on-label').textContent = state.paused
    ? `Paused: rules for ${state.tab?.host} are off`
    : 'Rules on for this site';
  siteOn.closest('.site-switch').classList.toggle('paused', state.paused);
}

function renderPreview() {
  const p = state.preview;
  $('preview').hidden = !p;
  if (!p) return;
  $('preview-why').textContent = p.why || 'Preview is live on the page.';
  $('preview-css').textContent = p.css;
}

// What the list was last built from. refreshTab() runs on every tab update and window
// focus change; rebuilding the list then would swap the row under the pointer between
// mousedown and mouseup, so the click on Delete (or Rename) would be lost.
let renderedRulesKey = null;

function renderRules({ force = false } = {}) {
  const list = $('rules');
  $('rules-empty').hidden = state.rules.length > 0;
  $('export').disabled = state.rules.length === 0;
  $('delete-all').disabled = state.rules.length === 0;
  $('rules-badge').textContent = state.rules.length ? String(state.rules.length) : '';
  $('recipes-host').textContent = state.tab?.host || 'this site';
  renderPresets(); // turning a saved rule on or off changes which presets are already on
  const key = JSON.stringify(state.rules);
  const renaming = list.querySelector('input[type="text"]');
  if (!force && (key === renderedRulesKey || renaming)) {
    scheduleCounts();
    return;
  }
  renderedRulesKey = key;
  resetDeleteAll();
  list.replaceChildren();
  for (const rule of state.rules) list.appendChild(ruleItem(rule));
  showCounts();
  scheduleCounts();
  updateGrantBanner();
}

let countsTimer = null;

/** Ask the page how many elements each rule matches. Debounced: the list re-renders often. */
function scheduleCounts() {
  clearTimeout(countsTimer);
  countsTimer = setTimeout(refreshCounts, 250);
}

async function refreshCounts() {
  const tabId = state.tab?.id;
  if (!tabId || !state.tab.host || !state.rules.length) return;
  try {
    // A layout hides most of the page; what matters is how many of its tiles are here.
    const rules = state.rules.map((r) => (r.layout
      ? { id: r.id, css: r.layout.tiles.filter(isPlaced).map((t) => `:is(${t.selector}) {}`).join('\n') }
      : r));
    const { counts } = await send('reshape:counts', { tabId, rules });
    if (tabId !== state.tab?.id) return; // switched tabs meanwhile
    state.counts = counts;
  } catch {
    state.counts = {}; // no access to the page: show no counts rather than wrong ones
  }
  showCounts();
}

/** Fill the count pills without re-rendering the list (keeps a rename box open). */
function showCounts() {
  for (const el of document.querySelectorAll('.rule .count')) {
    const n = state.counts[el.dataset.rule];
    el.classList.toggle('none', n === 0);
    if (n == null) {
      el.textContent = '';
      el.title = '';
    } else if (n === 0) {
      el.textContent = 'No match';
      el.title = 'This rule matches nothing on this page. The site may have changed, or the rule is for other pages of the site. If the element is still here, pick it again and save a new rule.';
    } else {
      el.textContent = String(n);
      el.title = `Matches ${n} element${n === 1 ? '' : 's'} on this page`;
    }
  }
}

async function updateGrantBanner() {
  const banner = $('grant');
  if (!state.tab?.origin || state.rules.length === 0) {
    banner.hidden = true;
    return;
  }
  const has = await chrome.permissions.contains({ origins: [state.tab.origin + '/*'] });
  banner.hidden = has;
}

function ruleItem(rule) {
  const li = document.createElement('li');
  li.className = 'rule' + (rule.enabled ? '' : ' off');
  li.title = rule.why || rule.css;

  const sw = document.createElement('label');
  sw.className = 'switch';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = rule.enabled;
  box.setAttribute('aria-label', `Turn "${rule.name}" ${rule.enabled ? 'off' : 'on'}`);
  box.addEventListener('change', () => toggleRule(rule, box.checked));
  sw.append(box, document.createElement('span'));

  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = rule.name;

  const actions = document.createElement('span');
  actions.className = 'actions';
  // A layout is edited in the Layout tab: its CSS is built from the tiles.
  if (!rule.layout) {
    const edit = iconButton('i-sparkles', `Change "${rule.name}" with AI`);
    edit.addEventListener('click', () => editWithAi(rule.id).catch((err) => setStatus(explain(err), 'error')));
    actions.append(edit);
  }
  const rename = iconButton('i-pencil', `Rename "${rule.name}"`);
  rename.addEventListener('click', () => startRename(li, rule, name));
  // Delete takes a second click within a few seconds, like Delete all.
  const del = iconButton('i-trash', `Delete "${rule.name}"`);
  del.classList.add('danger');
  let disarm = null;
  const reset = () => {
    clearTimeout(disarm);
    delete del.dataset.armed;
    del.removeAttribute('aria-label');
    del.replaceChildren(...iconButton('i-trash', `Delete "${rule.name}"`).childNodes);
  };
  del.addEventListener('click', () => {
    if (!del.dataset.armed) {
      del.dataset.armed = '1';
      del.textContent = 'Delete?';
      del.setAttribute('aria-label', `Click again to delete "${rule.name}"`);
      disarm = setTimeout(reset, 4000);
      return;
    }
    clearTimeout(disarm);
    removeRule(rule);
  });
  del.addEventListener('blur', () => { if (del.dataset.armed) reset(); });
  actions.append(rename, del);

  const count = document.createElement('span');
  count.className = 'count';
  count.dataset.rule = rule.id;

  li.append(sw, name, count, actions);
  return li;
}

/** A small icon button from the sprite in index.html, with a label for screen readers and a tooltip. */
function iconButton(icon, label) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-btn small';
  btn.title = label;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#' + icon);
  svg.append(use);
  const text = document.createElement('span');
  text.className = 'visually-hidden';
  text.textContent = label;
  btn.append(svg, text);
  return btn;
}

function startRename(li, rule, nameEl) {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = rule.name;
  input.maxLength = 80;
  input.setAttribute('aria-label', 'Rule name');
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (save && value && value !== rule.name) {
      await updateRule(state.tab.host, rule.id, { name: value });
      await loadRules();
    }
    renderRules({ force: true });
  };
  input.addEventListener('keydown', (e) => {
    // While an IME is composing, Enter confirms a candidate and Escape dismisses the
    // candidate list. Neither should commit or cancel the rename.
    if (e.isComposing) return;
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

async function startPick() {
  if (!state.tab) return;
  stopArrange();
  await suspendLayout();
  setStatus('Pick mode is on: click an element on the page.');
  try {
    await send('reshape:start-picker', { tabId: state.tab.id });
    state.picking = state.tab.id;
  } catch (err) {
    setStatus(explain(err), 'error');
  }
}

/**
 * Turn pick mode off in the page. Used when Escape is pressed in the panel.
 * Always asks the page instead of trusting state.picking, which a panel reload clears.
 */
async function cancelPick() {
  const tabId = state.tab?.id;
  state.picking = null;
  if (!tabId || !state.tab.host) return;
  try {
    const { wasPicking } = await send('reshape:stop-picker', { tabId });
    if (wasPicking) setStatus('Pick mode cancelled.');
  } catch { /* no access, tab gone or navigated: nothing to stop */ }
  resumeLayout();
}

// Keyboard focus is in this panel after "Pick an element" is clicked, so the page
// never sees Escape.
// Catch it here: Escape ends drag mode if it is on, otherwise pick mode.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || e.repeat) return;
  // In Settings, with nothing being picked or dragged, Escape goes back.
  if (settingsOpen && !state.arranging && state.picking == null) {
    e.preventDefault();
    closeSettings();
    return;
  }
  // The rename box uses Escape to cancel the rename.
  if (e.target.closest?.('input[type="text"], textarea')) return;
  e.preventDefault();
  if (state.arranging) {
    stopArrange();
    setStatus(state.preview ? 'Drag mode is off. Keep the new position and size, or Undo.' : 'Drag mode is off.');
    return;
  }
  cancelPick();
});

async function clearPick() {
  if (!state.tab) return;
  state.selection = null;
  state.refine = null;
  await chrome.storage.session.remove(`pick:${state.tab.id}`);
  if (state.tab.host) send('reshape:unmark', { tabId: state.tab.id }).catch(() => {});
  setStatus('');
  render();
  $('pick').focus();
}

async function pickWholePage() {
  if (!state.tab) return;
  try {
    const { info } = await send('reshape:describe', { tabId: state.tab.id, selector: 'body' });
    if (!info) throw new Error('Could not read this page.');
    state.selection = info;
    state.refine = null;
    await chrome.storage.session.set({ [`pick:${state.tab.id}`]: info });
    setStatus('');
    render();
  } catch (err) {
    setStatus(explain(err), 'error');
  }
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'reshape:picked') {
    if (sender.tab?.id === state.picking) state.picking = null;
    if (sender.tab?.id !== state.tab?.id) return;
    state.selection = msg.payload;
    state.refine = null; // a new target: the next request starts a new change
    setStatus(msg.payload.count > 1 ? `Picked ${msg.payload.count} similar elements.` : 'Picked. Now choose a change, or add it as a layout tile.');
    render();
    resumeLayout();
  } else if (msg?.type === 'reshape:arranged') {
    if (sender.tab?.id !== state.tab?.id || msg.payload?.selector !== state.arranging?.selector) return;
    previewArrange(msg.payload);
  } else if (msg?.type === 'reshape:arrange-ended') {
    if (sender.tab?.id !== state.tab?.id || !state.arranging) return;
    state.arranging = null;
    setStatus(state.preview ? 'Drag mode is off. Keep the new position and size, or Undo.' : 'Drag mode is off.');
  } else if (msg?.type === 'reshape:picker-cancelled') {
    if (sender.tab?.id === state.picking) state.picking = null;
    if (sender.tab?.id === state.tab?.id) {
      setStatus('Pick mode cancelled.');
      resumeLayout();
    }
  } else if (msg?.type === 'reshape:action-clicked') {
    // The icon click granted access to the tab, so the panel may now be able to see it.
    refreshTab();
  }
  // No response: the service worker answers the messages that need one.
});

/**
 * Put a preview on the page. With baseId, it stands in for that saved rule (a layout, or a
 * rule changed with AI): the rule goes off the page until Keep replaces it or Undo brings it back.
 */
async function showPreview({ css, why, name, selector, source, layout = null, baseId = null }) {
  const tabId = state.tab.id;
  // Keep the saved rule off between previews that replace it.
  await dropPreview(undefined, { keepBaseOff: baseId });
  const id = 'preview-' + newId();
  const host = state.tab.host;
  await send('reshape:apply', { tabId, id, css, host });
  state.preview = { id, tabId, host, css, why, name, selector, source, layout, baseId };
  // The saved rule would fight the preview: take it off while the preview is shown.
  if (baseId && state.rules.find((r) => r.id === baseId)?.enabled) {
    await send('reshape:remove', { tabId, id: baseId, host }).catch(() => {});
  }
  // Only an AI preview can be refined by the next request; anything else replaced it.
  if (source !== 'ai') state.refine = null;
  render();
}

/**
 * Take the preview off the page. A layout preview took the saved layout off the page while
 * it was shown; that comes back here, unless keepBaseOff names it (the next preview
 * replaces it again).
 */
async function dropPreview(tabId = state.preview?.tabId, { keepBaseOff = null } = {}) {
  const p = state.preview;
  state.preview = null;
  if (!p || tabId == null) return;
  try {
    await send('reshape:remove', { tabId: p.tabId, id: p.id, host: p.host });
  } catch {
    /* tab gone or navigated: nothing to remove */
  }
  if (p.baseId && p.baseId !== keepBaseOff) await restoreRule(p.baseId, p.tabId, p.host);
}

/** Put a saved rule back on the page if it is switched on. */
async function restoreRule(ruleId, tabId = state.tab?.id, host = state.tab?.host) {
  const rule = state.rules.find((r) => r.id === ruleId);
  if (!rule?.enabled || blockedText() || tabId == null) return;
  try {
    await send('reshape:apply', { tabId, id: rule.id, css: rule.css, host });
  } catch { /* tab gone or navigated */ }
}

// True while a Keep is being saved. Keep awaits the permission prompt, so a second
// click (or a double-click) used to save the same preview twice.
let keeping = false;

async function keep(permissionPromise) {
  const p = state.preview;
  if (keeping || !p || !state.tab?.host) return;
  keeping = true;
  $('keep').disabled = true;
  try {
    await saveKept(p, permissionPromise);
  } finally {
    keeping = false;
    $('keep').disabled = !!state.generating;
  }
}

async function saveKept(p, permissionPromise) {
  stopArrange();
  const granted = await permissionPromise;
  // The preview may have been undone or replaced while the permission prompt was open.
  if (state.preview !== p) return;
  if (p.layout) {
    await saveLayout(p, granted);
    return;
  }
  // Swap the preview for a saved rule with its own id, so the page keeps exactly one copy.
  // A saved rule changed with AI is updated in place: same id, same spot in the list.
  let ruleId = p.baseId && state.rules.some((r) => r.id === p.baseId) ? p.baseId : null;
  const edited = !!ruleId;
  if (edited) {
    await updateRule(state.tab.host, ruleId, { name: p.name, css: p.css, why: p.why, source: p.source, enabled: true });
  } else {
    ruleId = newId();
    await addRule(state.tab.host, {
      id: ruleId,
      name: p.name,
      selector: p.selector,
      css: p.css,
      why: p.why,
      source: p.source,
    });
  }
  try {
    await send('reshape:apply', { tabId: p.tabId, id: ruleId, css: p.css, host: p.host });
  } catch { /* still saved */ }
  p.baseId = null; // the saved rule is on the page now: nothing to put back
  state.refine = null;
  await dropPreview();
  await loadRules();
  render();
  const what = edited ? `Updated "${p.name}".` : 'Saved.';
  setStatus(
    granted
      ? `${what} It will re-apply on every visit to ${state.tab.host}.`
      : `${what} To re-apply it on every visit, press Allow under Recipes.`,
    'ok',
  );
}

async function undo() {
  stopArrange();
  // A reply still coming in would put a new preview on the page after this one is gone.
  cancelGenerate({ discard: true });
  state.refine = null;
  const wasLayout = !!state.preview?.layout;
  await dropPreview();
  if (wasLayout) {
    state.layoutSuspended = null;
    await loadLayout(); // the editor goes back to the saved layout too
  }
  render();
  setStatus('Undone. The page is back to how it was.');
}

/** Re-check the pick against the live page. Returns false (and clears it) if it is gone. */
async function selectionStillThere() {
  const sel = state.selection;
  if (!sel) return false;
  const { info } = await send('reshape:describe', { tabId: state.tab.id, selector: sel.selector });
  if (info) {
    state.selection = { ...sel, count: info.count };
    return true;
  }
  state.selection = null;
  await chrome.storage.session.remove(`pick:${state.tab.id}`);
  render();
  return false;
}

async function applyPreset(key) {
  const preset = PRESETS[key];
  const notNow = presetBlockedText(preset);
  if (notNow && !(preset.needsSelection && !state.selection)) { // "pick first" is handled below
    setStatus(notNow, 'error');
    return;
  }
  stopArrange();
  try {
    // A change button was pressed: the pick outline has done its job.
    send('reshape:unmark', { tabId: state.tab.id }).catch(() => {});
    let target = null;
    let why = preset.label;
    if (preset.usesTarget && state.selection) {
      if (await selectionStillThere()) {
        target = state.selection.selector;
        why += ` on ${shortSelector(target)}`;
      } else if (preset.needsSelection || preset.findsMainColumn) {
        setStatus('The element you picked is no longer on this page. Pick it again.', 'error');
        return;
      }
    }
    if (preset.needsSelection && !target) {
      setStatus('Pick an element first.', 'error');
      return;
    }
    if (preset.interactive) {
      await startArrange(target);
      return;
    }
    if (preset.findsMainColumn && !target) {
      const { info } = await send('reshape:main-column', { tabId: state.tab.id });
      if (!info) {
        setStatus(`Couldn't find a main column here. Pick the part you want to keep, then press ${preset.label}.`, 'error');
        return;
      }
      target = info.selector;
      why = `${preset.label}: kept the main column (${shortSelector(target)}). Not right? Pick the part to keep, then press ${preset.label} again.`;
    }
    const guarded = guardCss(preset.css(target), { selector: null });
    if (!guarded.ok) {
      setStatus(`That preset does not work here: ${guarded.error}`, 'error');
      return;
    }
    await showPreview({
      css: guarded.css,
      why,
      name: preset.name(target),
      selector: target || 'html',
      source: 'preset',
    });
    setStatus('Preview is live. Keep it or Undo.');
  } catch (err) {
    setStatus(explain(err), 'error');
  }
}

/** Turn on drag mode on the page. Nothing changes until the first drop. */
async function startArrange(selector) {
  await dropPreview();
  render();
  const { started } = await send('reshape:arrange', { tabId: state.tab.id, selector });
  if (!started) {
    setStatus('The element you picked is no longer on this page. Pick it again.', 'error');
    return;
  }
  state.arranging = { tabId: state.tab.id, selector };
  setStatus('Drag the element on the page to move it. Drag its corner to resize. Then Keep or Undo.');
}

function stopArrange() {
  const a = state.arranging;
  if (!a) return;
  state.arranging = null;
  send('reshape:stop-arrange', { tabId: a.tabId }).catch(() => {});
}

// Drops can come faster than a preview is swapped in; apply them one after another.
let arrangeQueue = Promise.resolve();

function previewArrange(box) {
  const { selector } = state.arranging;
  const preset = PRESETS.move;
  arrangeQueue = arrangeQueue.then(async () => {
    if (state.arranging?.selector !== selector) return;
    const guarded = guardCss(preset.css(selector, box), { selector: null });
    if (!guarded.ok) {
      setStatus(`That change does not work here: ${guarded.error}`, 'error');
      return;
    }
    const parts = [];
    if (box.dx || box.dy) parts.push(`moved ${box.dx}px across, ${box.dy}px down`);
    if (box.width || box.height) parts.push(`resized to ${box.width}×${box.height}`);
    await showPreview({
      css: guarded.css,
      why: `${shortSelector(selector)}: ${parts.join(', ') || 'back in place'}.`,
      name: preset.name(selector, box),
      selector,
      source: 'preset',
    });
    setStatus('Preview is live. Keep drags going, or press Keep to save the position and size.');
  }).catch((err) => setStatus(explain(err), 'error'));
}

async function toggleRule(rule, on) {
  await updateRule(state.tab.host, rule.id, { enabled: on });
  // While paused or in safe mode only the saved state changes; the page stays as it is.
  if (blockedText()) {
    setStatus(`Saved. "${rule.name}" will ${on ? 'apply' : 'stay off'} when rules are back on.`);
    await loadRules();
    renderRules();
    return;
  }
  try {
    const host = state.tab.host;
    if (on) await send('reshape:apply', { tabId: state.tab.id, id: rule.id, css: rule.css, host });
    else await send('reshape:remove', { tabId: state.tab.id, id: rule.id, host });
  } catch (err) {
    setStatus(explain(err), 'error');
  }
  await loadRules();
  renderRules();
}

async function removeRule(rule) {
  await deleteRule(state.tab.host, rule.id);
  if (rule.id === state.layoutRuleId) state.layoutRuleId = null;
  // Being changed with AI: the change can still be kept, as a new rule.
  if (state.refine?.ruleId === rule.id) state.refine = { ...state.refine, ruleId: null };
  if (state.preview?.baseId === rule.id) state.preview.baseId = null;
  renderRefine();
  try {
    await send('reshape:remove', { tabId: state.tab.id, id: rule.id, host: state.tab.host });
  } catch { /* page may be gone */ }
  await loadRules();
  renderRules();
  setStatus(`Deleted "${rule.name}".`);
}

// Delete all needs a second click within a few seconds, so one stray click can't wipe a site.
let deleteAllTimer = null;

function resetDeleteAll() {
  clearTimeout(deleteAllTimer);
  deleteAllTimer = null;
  const btn = $('delete-all');
  btn.textContent = 'Delete all';
  delete btn.dataset.armed;
}

async function deleteAll() {
  const btn = $('delete-all');
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = `Delete ${state.rules.length}? Click again`;
    deleteAllTimer = setTimeout(resetDeleteAll, 4000);
    return;
  }
  resetDeleteAll();
  const host = state.tab.host;
  const removed = await deleteAllRules(host);
  state.layoutRuleId = null;
  if (state.refine?.ruleId) state.refine = { ...state.refine, ruleId: null };
  for (const rule of removed) {
    try {
      await send('reshape:remove', { tabId: state.tab.id, id: rule.id, host: state.tab.host });
    } catch { /* page may be gone */ }
  }
  await loadRules();
  renderRules();
  setStatus(`Deleted ${removed.length} rule(s) for ${host}.`, 'ok');
}

async function exportRules() {
  const recipe = await exportRecipe(state.tab.host);
  const blob = new Blob([JSON.stringify(recipe, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `pageTune-${state.tab.host}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  setStatus(`Exported ${recipe.rules.length} rule(s).`, 'ok');
}

// A recipe names the site it is for, and that does not have to be the site in front of you.
// When it is another one, the Import button has to be pressed a second time first: a file
// that looks like it is for one site should not quietly add rules to another.
let pendingImport = null; // { recipe, host } waiting for that second press
let pendingImportTimer = null;

function resetPendingImport() {
  clearTimeout(pendingImportTimer);
  pendingImportTimer = null;
  pendingImport = null;
  const btn = $('import');
  btn.textContent = 'Import';
  delete btn.dataset.armed;
}

async function importRules(file) {
  try {
    if (file.size > 512 * 1024) throw new Error('That file is too large to be a recipe.');
    let recipe;
    try {
      recipe = JSON.parse(await file.text());
    } catch {
      throw new Error('That file is not valid JSON.');
    }
    const host = recipeHost(recipe, state.tab?.host);
    if (host && state.tab?.host && host !== state.tab.host) {
      pendingImport = { recipe, host };
      const btn = $('import');
      btn.dataset.armed = '1';
      btn.textContent = 'Import anyway?';
      pendingImportTimer = setTimeout(resetPendingImport, 10000);
      setStatus(`This recipe is for ${host}, not ${state.tab.host}. Click "Import anyway?" to add its rules to ${host}.`, 'error');
      return;
    }
    await addRecipe(recipe);
  } catch (err) {
    resetPendingImport();
    setStatus(err.message, 'error');
  }
}

async function addRecipe(recipe) {
  try {
    const result = await importRecipe(recipe, state.tab?.host,
      (css, { layout } = {}) => guardCss(css, { selector: null, maxLength: layout ? LAYOUT_MAX_CSS : undefined }));
    let msg = `Imported ${result.added} rule(s) for ${result.host}.`;
    if (result.rejected.length) msg += ` Blocked ${result.rejected.length} unsafe rule(s).`;
    if (result.host === state.tab?.host) {
      await send('reshape:sync-tab', { tabId: state.tab.id, host: result.host }).catch(() => {});
      await loadRules();
      if (!state.layoutRuleId && !state.preview?.layout) await loadLayout();
      renderRules();
    }
    resetPendingImport();
    setStatus(msg, result.rejected.length ? 'error' : 'ok');
  } catch (err) {
    resetPendingImport();
    setStatus(err.message, 'error');
  }
}

$('pick').addEventListener('click', startPick);
$('whole-page').addEventListener('click', pickWholePage);
$('sel-clear').addEventListener('click', () => clearPick().catch((err) => setStatus(explain(err), 'error')));
$('rules-empty-btn').addEventListener('click', () => showView('edit', { focus: true }));
for (const btn of document.querySelectorAll('[data-preset]')) {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
}

// permissions.request must be called synchronously inside the click.
$('keep').addEventListener('click', () => {
  // While a reply is coming in, the preview may still be replaced by the retry.
  if (keeping || !state.preview || state.generating) return;
  const origin = state.tab?.origin;
  const permission = origin
    ? chrome.permissions.request({ origins: [origin + '/*'] }).catch(() => false)
    : Promise.resolve(false);
  keep(permission).catch((err) => setStatus(explain(err), 'error'));
});
$('grant-btn').addEventListener('click', () => {
  const origin = state.tab?.origin;
  if (!origin) return;
  chrome.permissions.request({ origins: [origin + '/*'] })
    .then((ok) => {
      setStatus(ok ? `Rules will re-apply on every visit to ${state.tab.host}.` : 'Permission not granted.', ok ? 'ok' : 'error');
      updateGrantBanner();
    })
    .catch((err) => setStatus(err.message, 'error'));
});

$('undo').addEventListener('click', () => undo().catch((err) => setStatus(explain(err), 'error')));
$('export').addEventListener('click', () => exportRules().catch((err) => setStatus(err.message, 'error')));
$('import').addEventListener('click', () => {
  // Armed by a recipe for another site: this press is the confirmation, not a new file.
  if (pendingImport) {
    const { recipe } = pendingImport;
    resetPendingImport();
    addRecipe(recipe);
    return;
  }
  $('import-file').click();
});
$('delete-all').addEventListener('click', () => deleteAll().catch((err) => setStatus(explain(err), 'error')));
$('import-file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) importRules(file);
});

$('safe-btn').addEventListener('click', () => setSafe(!state.safe));
$('safe-off').addEventListener('click', () => setSafe(false));
$('site-on').addEventListener('change', (e) => setPausedHere(!e.target.checked));

async function setSafe(on) {
  try {
    stopArrange();
    if (on) await dropPreview();
    await send('reshape:set-safe-mode', { on });
    // The storage listener below updates the panel and the status line.
  } catch (err) {
    setStatus(explain(err), 'error');
  }
}

async function setPausedHere(on) {
  const host = state.tab?.host;
  if (!host) return;
  try {
    stopArrange();
    if (on) await dropPreview();
    await send('reshape:set-paused', { tabId: state.tab.id, host, on });
  } catch (err) {
    setStatus(explain(err), 'error');
  }
}

// Safe mode can also be switched with Alt+Shift+X, and a site can be paused from
// another window, so the panel follows storage instead of its own clicks.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  let changed = false;
  if (SAFE_MODE_KEY in changes) {
    state.safe = changes[SAFE_MODE_KEY].newValue === true;
    if (state.safe) state.preview = null; // the service worker removed it from the page
    setStatus(state.safe
      ? 'Safe mode is on: every pageTune rule is off on every site.'
      : 'Safe mode is off: your rules are back on.', 'ok');
    changed = true;
  }
  const host = state.tab?.host;
  if (host && pauseKey(host) in changes) {
    state.paused = changes[pauseKey(host)].newValue === true;
    // Pausing keeps previews on the page (they are not saved rules), so remove ours here.
    if (state.paused) dropPreview().then(render);
    setStatus(state.paused
      ? `Paused: pageTune's rules are off on ${host} until you turn them back on.`
      : `Rules for ${host} are back on.`, 'ok');
    changed = true;
  }
  if (changed) render();
});

// Switching to another tab starts the panel fresh: end pick mode, drag mode and the
// unsaved preview in the tab being left, then reload the panel for the new tab.
let panelWindowId = null;
chrome.windows.getCurrent().then((w) => { panelWindowId = w.id; }).catch(() => {});
let reloading = false;
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  if (panelWindowId != null && windowId !== panelWindowId) return; // another window's tabs
  if (reloading || tabId === state.tab?.id) return;
  reloading = true;
  const prev = state.tab;
  stopArrange();
  if (prev?.host) await send('reshape:stop-picker', { tabId: prev.id }).catch(() => {});
  await dropPreview(prev?.id);
  // The saved layout was taken off that page for a pick or for editing: put it back before leaving.
  if ((state.layoutSuspended || state.layoutEditing) && prev?.host) await restoreRule(state.layoutRuleId, prev.id, prev.host);
  location.reload();
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (tabId === state.tab?.id && (info.status === 'complete' || info.url)) refreshTab();
});
chrome.windows.onFocusChanged.addListener(() => refreshTab());

// ---- Layout ----

function setLayoutStatus(text, kind = '') {
  const el = $('layout-status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

const layoutEditor = createLayoutEditor({
  grid: $('layout-grid'),
  tray: $('layout-tray'),
  columns: $('layout-columns'),
  rows: $('layout-rows'),
  gap: $('layout-gap'),
  onChange: () => {
    startEditingLayout().catch((err) => setLayoutStatus(explain(err), 'error'));
  },
  onMessage: setLayoutStatus,
});

/** The editor shows this site's saved layout, or an empty grid from the settings. */
async function loadLayout() {
  const rule = state.rules.find((r) => r.layout);
  state.layoutRuleId = rule?.id || null;
  const layout = (rule && sanitizeLayout(rule.layout)) || emptyLayout(await getLayoutSettings());
  layoutEditor.set(layout);
  state.layoutEditing = false;
  setLayoutStatus('');
  renderLayoutButtons();
}

let layoutQueue = Promise.resolve();

function queueLayout(fn) {
  layoutQueue = layoutQueue.then(fn).catch((err) => setLayoutStatus(explain(err), 'error'));
  return layoutQueue;
}

function renderLayoutButtons() {
  const layout = layoutEditor.get();
  const placed = layout ? layout.tiles.filter(isPlaced).length : 0;
  const apply = $('layout-apply');
  apply.disabled = !placed || !!state.preview?.layout || !!blockedText();
  apply.title = !placed ? 'Put at least one tile on the grid first'
    : state.preview?.layout ? 'This layout is on the page now. Keep it or Undo.'
      : blockedText();
  $('layout-discard').disabled = !state.layoutEditing;
}

/**
 * The grid was edited. Nothing changes on the page until Apply: take any layout (the
 * applied preview, the saved one) off the page so every part of it can be picked.
 */
function startEditingLayout() {
  return queueLayout(async () => {
    if (!state.layoutEditing) {
      state.layoutEditing = true;
      if (state.preview?.layout) await dropPreview(undefined, { keepBaseOff: state.preview.baseId });
      const base = state.rules.find((r) => r.id === state.layoutRuleId && r.enabled);
      if (base && !state.layoutSuspended) {
        await send('reshape:remove', { tabId: state.tab.id, id: base.id, host: state.tab.host }).catch(() => {});
      }
      setStatus('');
      render();
    }
    if (!$('layout-status').classList.contains('error')) {
      setLayoutStatus('Not applied yet. Add and arrange every tile, then press Apply.');
    }
    renderLayoutButtons();
  });
}

/** Drop unapplied edits: the editor and the page go back to the saved layout. */
function discardLayout() {
  return queueLayout(async () => {
    const wasEditing = state.layoutEditing;
    await loadLayout();
    if (wasEditing && !state.layoutSuspended) await restoreRule(state.layoutRuleId);
    setLayoutStatus(state.layoutRuleId ? 'Changes discarded. The saved layout is back.' : 'Changes discarded.');
  });
}

/** Show the editor's layout on the page, in place of the saved one. */
async function previewLayout() {
  if (!state.tab?.host || state.layoutSuspended) return;
  const layout = layoutEditor.get();
  state.layoutEditing = false;
  const blocked = blockedText();
  if (blocked) {
    setLayoutStatus(`${blocked} The layout is not shown on the page.`, 'error');
    return;
  }
  const baseId = state.layoutRuleId;
  const css = compileLayout(layout);
  if (!css) {
    // Nothing placed: no preview. A saved layout stays on the page until it is replaced or deleted.
    if (state.preview?.layout) {
      await dropPreview();
      render();
      setStatus('');
    }
    return;
  }
  const guarded = guardCss(css, { selector: null, maxLength: LAYOUT_MAX_CSS });
  if (!guarded.ok) {
    setLayoutStatus(`This layout does not work here: ${guarded.error}`, 'error');
    return;
  }
  await showPreview({
    css: guarded.css,
    why: `${layoutName(layout)}. The page is now a grid; each tile scrolls on its own.`,
    name: layoutName(layout),
    selector: 'body',
    source: 'layout',
    layout: layoutForStorage(layout),
    baseId, // showPreview takes the saved layout off the page while this is shown
  });
  setLayoutStatus('');
  setStatus('Layout applied. Keep it or Undo.');
}

async function saveLayout(p, granted) {
  const host = state.tab.host;
  const fields = { name: p.name, selector: p.selector, css: p.css, why: p.why, layout: p.layout };
  let ruleId = p.baseId && state.rules.some((r) => r.id === p.baseId) ? p.baseId : null;
  if (ruleId) {
    // Keep a name the user gave the layout under Recipes.
    const old = state.rules.find((r) => r.id === ruleId);
    if (old?.name && !old.name.startsWith('Layout:')) fields.name = old.name;
    await updateRule(host, ruleId, { ...fields, enabled: true });
  } else {
    ruleId = newId();
    await addRule(host, { id: ruleId, ...fields, source: 'layout' });
  }
  try {
    await send('reshape:apply', { tabId: p.tabId, id: ruleId, css: p.css, host: p.host });
  } catch { /* still saved */ }
  p.baseId = null; // the saved rule is on the page now: nothing to put back
  await dropPreview();
  state.layoutRuleId = ruleId;
  state.layoutEditing = false;
  await loadRules();
  render();
  setStatus(
    granted
      ? `Layout saved. It will re-apply on every visit to ${host}.`
      : 'Layout saved. To re-apply it on every visit, press Allow under Recipes.',
    'ok',
  );
}

/**
 * Picking needs the whole page back: a layout hides everything but its tiles. Take the
 * layout preview and the saved layout off the page until the pick is done.
 */
async function suspendLayout() {
  // While editing nothing is on the page, so there is nothing to take off.
  if (state.layoutSuspended || state.layoutEditing) return;
  const hadPreview = !!state.preview?.layout;
  const base = state.rules.find((r) => r.id === state.layoutRuleId && r.enabled);
  if (!hadPreview && !base) return;
  state.layoutSuspended = { hadPreview };
  if (hadPreview) await dropPreview(undefined, { keepBaseOff: state.preview.baseId });
  if (base) await send('reshape:remove', { tabId: state.tab.id, id: base.id, host: state.tab.host }).catch(() => {});
  render();
}

function resumeLayout() {
  const s = state.layoutSuspended;
  if (!s) return;
  state.layoutSuspended = null;
  if (s.hadPreview) queueLayout(previewLayout);
  else restoreRule(state.layoutRuleId);
}

async function addTile() {
  const sel = state.selection;
  const layout = layoutEditor.get();
  if (!state.tab?.host || !layout) return;
  if (!sel) {
    setLayoutStatus('Pick an element first, then press Add pick as tile.', 'error');
    return;
  }
  if (/^(html|body)$/i.test(sel.selector.trim())) {
    setLayoutStatus('The whole page can\'t be a tile. Pick a part of it.', 'error');
    return;
  }
  if (sel.count > 1) {
    setLayoutStatus('A tile is one element. Pick it again without Shift.', 'error');
    return;
  }
  if (layout.tiles.some((t) => t.selector === sel.selector)) {
    setLayoutStatus('That element is already a tile.', 'error');
    return;
  }
  if (layout.tiles.length >= layout.columns * MAX_ROWS) {
    setLayoutStatus('That is as many tiles as a layout can hold.', 'error');
    return;
  }
  try {
    const res = await send('reshape:check-tile', {
      tabId: state.tab.id,
      selector: sel.selector,
      others: layout.tiles.map((t) => t.selector),
    });
    if (!res.count) {
      setLayoutStatus('The element you picked is no longer on this page. Pick it again.', 'error');
      return;
    }
    if (res.count > 1) {
      setLayoutStatus('That pick matches more than one element. Pick it again without Shift.', 'error');
      return;
    }
    if (res.nested) {
      setLayoutStatus('That element is inside a tile you already added, or holds one. Pick a different part of the page.', 'error');
      return;
    }
  } catch (err) {
    setLayoutStatus(explain(err), 'error');
    return;
  }
  send('reshape:unmark', { tabId: state.tab.id }).catch(() => {});
  const placed = layoutEditor.add({
    id: 't' + newId(),
    site: state.tab.host,
    selector: sel.selector,
    label: shortSelector(sel.selector, 60),
  });
  setLayoutStatus(placed
    ? 'Added to the first free cell. Drag it where you want it.'
    : 'The grid is full, so the tile is in the tray. Make room, then drag it in.');
}

$('layout-add').addEventListener('click', () => addTile());
$('layout-apply').addEventListener('click', () => queueLayout(previewLayout));
$('layout-discard').addEventListener('click', () => discardLayout());
$('layout-clear').addEventListener('click', () => {
  layoutEditor.clear();
  setLayoutStatus(state.layoutRuleId
    ? 'Tiles cleared. The saved layout stays until you delete it under Recipes.'
    : 'Tiles cleared.');
});

// ---- Settings: the grid new layouts start with ----

async function renderSettings() {
  const s = await getLayoutSettings();
  fillSelect($('set-columns'), TEMPLATES.map((t) => t.columns), s.columns, (n) => `${n} columns`);
  fillSelect($('set-rows'), Array.from({ length: MAX_ROWS - MIN_ROWS + 1 }, (_, i) => MIN_ROWS + i), s.rows, (n) => `${n}`);
  fillSelect($('set-gap'), GAPS, s.gap, (n) => `${n}px`);
}

async function saveSettings() {
  const s = await setLayoutSettings({
    columns: Number($('set-columns').value),
    rows: Number($('set-rows').value),
    gap: Number($('set-gap').value),
  });
  // An empty editor with no saved layout follows the new defaults right away.
  const layout = layoutEditor.get();
  if (!state.layoutRuleId && layout && !layout.tiles.length) layoutEditor.set(emptyLayout(s));
  setSettingsStatus(`Saved. New layouts start with ${s.columns} columns and ${s.rows} row${s.rows === 1 ? '' : 's'}.`, 'ok');
}

for (const id of ['set-columns', 'set-rows', 'set-gap']) {
  $(id).addEventListener('change', () => saveSettings().catch((err) => setSettingsStatus(err.message, 'error')));
}

// ---- Views: Edit / Layout / Recipes tabs, and the Settings screen ----

const VIEWS = ['edit', 'layout', 'recipes'];
const VIEW_KEY = 'pageTune:view';
const SETTINGS_KEY = 'pageTune:settings-open';
const tabs = [...document.querySelectorAll('[role="tab"]')];
let settingsOpen = false;

/** Show one tab. The panel reloads on every browser tab switch, so remember it for this session. */
function showView(name, { focus = false } = {}) {
  if (!VIEWS.includes(name)) name = 'edit';
  if (settingsOpen) closeSettings({ restoreFocus: false });
  for (const tab of tabs) {
    const on = tab.dataset.view === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !on;
    if (on && focus) tab.focus();
  }
  // The pick matters to Edit and Layout, not to the list of saved rules.
  $('target').hidden = name === 'recipes';
  sessionStorage.setItem(VIEW_KEY, name);
}

for (const tab of tabs) {
  tab.addEventListener('click', () => showView(tab.dataset.view));
  // Arrow keys move between tabs (WAI-ARIA tabs pattern, automatic activation).
  tab.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    showView(tabs[(next + tabs.length) % tabs.length].dataset.view, { focus: true });
  });
}

function setSettingsStatus(text, kind = '') {
  const el = $('settings-status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function openSettings({ focusKey = false } = {}) {
  settingsOpen = true;
  sessionStorage.setItem(SETTINGS_KEY, '1');
  $('app').hidden = true;
  $('view-settings').hidden = false;
  $('settings-btn').setAttribute('aria-expanded', 'true');
  (focusKey ? $('ai-key') : $('settings-back')).focus();
}

function closeSettings({ restoreFocus = true } = {}) {
  settingsOpen = false;
  sessionStorage.removeItem(SETTINGS_KEY);
  $('view-settings').hidden = true;
  $('app').hidden = false;
  $('settings-btn').setAttribute('aria-expanded', 'false');
  setSettingsStatus('');
  // Hide the key again, so it is never left on screen.
  $('ai-key').type = 'password';
  $('ai-key-toggle').textContent = 'Show';
  $('ai-key-toggle').setAttribute('aria-pressed', 'false');
  if (restoreFocus) $('settings-btn').focus();
}

$('settings-btn').addEventListener('click', () => (settingsOpen ? closeSettings() : openSettings()));
$('settings-back').addEventListener('click', () => closeSettings());

// ---- Describe a change: a model writes the CSS, streamed into the panel ----

function setAiStatus(text, kind = '') {
  const el = $('ai-status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function fmtMs(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function fmtCost(usd) {
  if (usd == null) return 'cost unknown';
  return usd < 0.01 ? `$${usd.toFixed(5)}` : `$${usd.toFixed(3)}`;
}

function renderAiBusy() {
  const busy = !!state.generating;
  $('ai-go').disabled = busy;
  $('ai-stop').hidden = !busy;
  $('ai-request').readOnly = busy;
  $('ai-stream').classList.toggle('streaming', busy);
  $('ai-refine-clear').disabled = busy;
  for (const btn of document.querySelectorAll('[data-example]')) btn.disabled = busy;
  $('keep').disabled = busy || keeping;
  $('keep').title = busy ? 'Wait for the reply to finish' : '';
}

/** The "changing …" bar above the request box, when the next request refines something. */
function renderRefine() {
  const r = state.refine;
  const box = $('ai-request');
  $('ai-refine').hidden = !r;
  box.placeholder = r ? 'Say what to change, e.g. a bit smaller, or blue instead' : 'e.g. make the text bigger and dark grey';
  box.setAttribute('aria-describedby', r ? 'ai-refine-text ai-request-hint' : 'ai-request-hint');
  if (!r) return;
  $('ai-refine-kind').textContent = r.ruleId ? 'Changing the saved rule' : 'Changing the preview';
  $('ai-refine-name').textContent = r.name;
}

/**
 * Stop the reply coming in. With discard (Undo, leaving the tab) nothing it sends may
 * reach the page any more; Stop keeps a preview that is already on.
 */
function cancelGenerate({ discard = false } = {}) {
  const g = state.generating;
  if (!g) return;
  if (discard) g.discard = true;
  g.controller.abort();
}

/** The target a saved rule was made for: its pick, if all its CSS stays inside it, else the whole page. */
function ruleScope(rule) {
  const sel = rule.selector?.trim();
  if (!sel || /^(html|body)$/i.test(sel)) return null;
  return guardCss(rule.css, { selector: sel }).ok ? sel : null;
}

/** "Change with AI" on a saved rule: the next request edits it, and Keep updates it in place. */
async function editWithAi(ruleId) {
  const rule = state.rules.find((r) => r.id === ruleId);
  if (!rule || rule.layout || !state.tab?.host || state.generating) return;
  const blocked = blockedText();
  if (blocked) {
    setStatus(blocked, 'error');
    return;
  }
  const scope = ruleScope(rule);
  let info = null;
  if (scope) {
    ({ info } = await send('reshape:describe', { tabId: state.tab.id, selector: scope }));
    if (!info) {
      setStatus(`"${rule.name}" changes an element that isn't on this page. Open a page of the site where it is, then try again.`, 'error');
      return;
    }
  }
  stopArrange();
  await dropPreview();
  state.selection = info;
  if (info) await chrome.storage.session.set({ [`pick:${state.tab.id}`]: info });
  else await chrome.storage.session.remove(`pick:${state.tab.id}`);
  state.refine = { name: rule.name, css: rule.css, selector: scope, ruleId: rule.id };
  showView('edit');
  setStatus('');
  render();
  setAiStatus(`Say what to change about "${rule.name}". The saved rule stays as it is until you press Keep.`);
  $('ai-request').focus();
}

async function generate() {
  if (state.generating) return;
  const request = $('ai-request').value.trim();
  if (!request) {
    setAiStatus(state.refine ? `Say what to change about "${state.refine.name}" first.` : 'Type what you want to change first.', 'error');
    $('ai-request').focus();
    return;
  }
  const blocked = blockedText();
  if (blocked) {
    setAiStatus(blocked, 'error');
    return;
  }
  const ai = await getAiSettings();
  const provider = ai.provider;
  const model = ai.models[provider];
  if (!ai.keys[provider]) {
    setAiStatus(`Add a ${PROVIDERS[provider].label} API key in Settings first.`, 'error');
    openSettings({ focusKey: true });
    setSettingsStatus(`Paste a ${PROVIDERS[provider].label} API key to use Describe a change.`, 'error');
    return;
  }
  const tabId = state.tab.id;
  stopArrange();
  send('reshape:unmark', { tabId }).catch(() => {});

  // What this request changes, if anything. Picking clears state.refine; this is the safety
  // net for a target that changed some other way.
  let refine = state.refine;
  if (refine && refine.selector !== (state.selection?.selector ?? null)) {
    refine = state.refine = null;
    renderRefine();
  }
  const baseId = refine?.ruleId ?? null;

  const controller = new AbortController();
  const gen = { controller, tabId, discard: false };
  state.generating = gen;
  const stream = $('ai-stream');
  stream.hidden = false;
  stream.textContent = '';
  renderAiBusy();
  setAiStatus(`Asking ${model}…`);
  let previewed = false; // a reply from this request is on the page

  try {
    let pick = null;
    if (state.selection) {
      if (!(await selectionStillThere())) {
        setAiStatus('The element you picked is no longer on this page. Pick it again.', 'error');
        return;
      }
      const s = state.selection;
      pick = { selector: s.selector, tag: s.tag, size: s.size, count: s.count };
    }
    // The pick's outline, or with nothing picked a map of the whole visible page.
    const ctx = await send('reshape:outline', { tabId, selector: pick?.selector }).catch(() => ({}));
    if (pick) pick.outline = ctx.outline || '';

    const preview = async (value) => {
      await showPreview({ ...value, selector: pick?.selector || 'html', source: 'ai', baseId });
      // What is on the page is what the next request changes.
      state.refine = { name: value.name, css: value.css, selector: pick?.selector ?? null, ruleId: baseId };
      renderRefine();
    };

    // On screen: every earlier attempt and why it failed, then the reply streaming now.
    let shown = '';
    const result = await generateRule({
      provider,
      model,
      apiKey: ai.keys[provider],
      request,
      page: {
        host: state.tab.host,
        title: ctx.title || '',
        pick,
        map: pick ? '' : ctx.outline || '',
        current: refine ? { name: refine.name, css: refine.css } : null,
      },
      guard: guardCss,
      // Each valid reply goes on the page as the preview, and must visibly change something.
      verify: async (value) => {
        if (gen.discard || state.tab?.id !== tabId) return { ok: true };
        setAiStatus('Trying it on the page…');
        await send('reshape:effect-before', { tabId, css: value.css }).catch(() => {});
        if (gen.discard) return { ok: true };
        await preview(value);
        previewed = true;
        if (gen.discard) { // Undo was pressed while the preview went on
          state.refine = null;
          await dropPreview();
          render();
          return { ok: true };
        }
        const { report } = await send('reshape:effect-after', { tabId }).catch(() => ({ report: null }));
        return judgeEffect(report);
      },
      signal: controller.signal,
      onText: (text) => {
        stream.textContent = shown + text;
        stream.scrollTop = stream.scrollHeight;
      },
      onAttempt: (a) => {
        if (a.ok) return;
        const check = a.stage === 'effect' ? 'on-page check' : `${a.stage} check`;
        const last = a.n >= MAX_ATTEMPTS;
        shown += `${a.raw}\n\n— Reply ${a.n} failed the ${check}: ${a.error}\n${last ? '' : '— Retrying with that error…\n'}\n`;
        stream.textContent = shown;
        if (!last) setAiStatus(`Reply ${a.n} failed the ${check}. Retrying once…`, 'error');
      },
    });

    if (state.tab?.id !== tabId || gen.discard) return; // moved to another tab, or undone
    const tokens = result.usage ? `${result.usage.input + result.usage.output} tokens` : 'tokens unknown';
    const facts = `${fmtMs(result.ms)} · ${tokens} · ${fmtCost(result.cost)}`;
    if (!result.ok) {
      setAiStatus(`No usable reply after ${result.attempts.length} tries (${facts}). Last error: ${result.error} Try wording it differently.`, 'error');
      return;
    }
    // The on-page check already put the reply on the page, unless it couldn't run.
    if (state.preview?.source !== 'ai' || state.preview.css !== result.value.css) await preview(result.value);
    if (result.warning) {
      setAiStatus(`Preview is live, but it may not do what you asked. ${result.warning} Keep it, Undo, or say what to change. ${facts}`, 'warn');
    } else {
      setAiStatus(`${result.retried ? 'Fixed on the retry. ' : ''}Preview is live: Keep or Undo, or say what to change next. ${facts}`, 'ok');
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      setAiStatus(gen.discard ? '' : previewed ? 'Stopped. The last reply that came in is still on the page: Keep or Undo.' : 'Stopped.');
    } else {
      setAiStatus(explain(err), 'error');
    }
  } finally {
    if (state.generating === gen) state.generating = null;
    renderAiBusy();
  }
}

$('ai-form').addEventListener('submit', (e) => {
  e.preventDefault();
  generate().catch((err) => setAiStatus(explain(err), 'error'));
});
$('ai-request').addEventListener('keydown', (e) => {
  // Enter sends, Shift+Enter makes a new line.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('ai-form').requestSubmit();
  }
});
$('ai-stop').addEventListener('click', () => cancelGenerate());
$('ai-refine-clear').addEventListener('click', () => {
  state.refine = null;
  renderRefine();
  setAiStatus(state.preview ? 'The next request starts a new change. The preview stays until you Keep or Undo it.' : 'The next request starts a new change.');
  $('ai-request').focus();
});
// Example prompts fill the box rather than send, so the user can adjust them first.
for (const btn of document.querySelectorAll('[data-example]')) {
  btn.addEventListener('click', () => {
    const box = $('ai-request');
    box.value = btn.dataset.example;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    setAiStatus('');
  });
}

async function renderAiSettings() {
  const ai = await getAiSettings();
  const p = ai.provider;
  const label = PROVIDERS[p].label;
  const hasKey = !!ai.keys[p];
  $('ai-provider').value = p;
  $('ai-model-input').value = ai.models[p];
  $('ai-model-input').placeholder = PROVIDERS[p].defaultModel;
  $('ai-model-help').textContent = `Leave empty to use the default, ${PROVIDERS[p].defaultModel}.`;
  $('ai-key').value = ai.keys[p];
  $('ai-key-label').textContent = `${label} API key`;
  const keyState = $('ai-key-state');
  keyState.textContent = hasKey ? 'Saved' : 'Not set';
  keyState.className = 'key-state ' + (hasKey ? 'set' : 'unset');
  $('ai-key-clear').hidden = !hasKey;
  const link = $('ai-key-link');
  link.href = PROVIDERS[p].keyUrl;
  link.textContent = new URL(PROVIDERS[p].keyUrl).host;
  // In the Edit tab: which model answers, and a way to Settings when there is no key yet.
  $('ai-model').textContent = `${label} · ${ai.models[p]}`;
  $('ai-nokey').hidden = hasKey;
  $('ai-nokey-text').textContent = `Add a ${label} API key to describe changes in your own words.`;
}

async function saveAiSettings(changed) {
  const ai = await getAiSettings();
  const before = ai.keys[ai.provider];
  if (changed === 'provider') {
    ai.provider = $('ai-provider').value;
  } else if (changed === 'clear') {
    ai.keys[ai.provider] = '';
  } else {
    ai.models[ai.provider] = $('ai-model-input').value;
    ai.keys[ai.provider] = $('ai-key').value;
  }
  const saved = await setAiSettings(ai);
  await renderAiSettings();
  const label = PROVIDERS[saved.provider].label;
  const key = saved.keys[saved.provider];
  if (changed === 'provider') {
    setSettingsStatus(key ? `Using ${label}.` : `Using ${label}. Paste a ${label} key to use it.`, key ? 'ok' : '');
  } else if (changed === 'clear') {
    setSettingsStatus(`${label} key removed from this computer.`, 'ok');
  } else if (key !== before) {
    setSettingsStatus(key ? `${label} key saved on this computer.` : `${label} key removed.`, 'ok');
  } else {
    setSettingsStatus(`Saved. ${label} uses ${saved.models[saved.provider]}.`, 'ok');
  }
}

function settingsError(err) {
  setSettingsStatus(err.message, 'error');
}

$('ai-provider').addEventListener('change', () => saveAiSettings('provider').catch(settingsError));
for (const id of ['ai-model-input', 'ai-key']) {
  $(id).addEventListener('change', () => saveAiSettings(id).catch(settingsError));
}
$('ai-key-clear').addEventListener('click', () => {
  saveAiSettings('clear').then(() => $('ai-key').focus()).catch(settingsError);
});
$('ai-key-toggle').addEventListener('click', () => {
  const input = $('ai-key');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  $('ai-key-toggle').textContent = show ? 'Hide' : 'Show';
  $('ai-key-toggle').setAttribute('aria-pressed', String(show));
});
$('ai-nokey-btn').addEventListener('click', () => openSettings({ focusKey: true }));
$('ai-model').addEventListener('click', () => openSettings());

renderAiSettings();
renderSettings();
showView(sessionStorage.getItem(VIEW_KEY) || 'edit');
if (sessionStorage.getItem(SETTINGS_KEY)) openSettings();
refreshTab();
