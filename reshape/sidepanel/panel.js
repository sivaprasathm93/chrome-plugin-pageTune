// pageTune side panel: pick -> preset -> preview -> Keep / Undo, plus site recipes.
// The panel never touches the page. It asks the service worker to inject CSS,
// and only after that CSS has passed lib/css-guard.js.

import { guardCss } from '../lib/css-guard.js';
import { PRESETS } from '../lib/presets.js';
import {
  getRules, addRule, updateRule, deleteRule, deleteAllRules, exportRecipe, importRecipe, newId,
  isPaused, getSafeMode, SAFE_MODE_KEY, pauseKey,
} from '../lib/store.js';

const $ = (id) => document.getElementById(id);

const state = {
  tab: null, // { id, host, origin }
  access: 'unknown', // ok | none | restricted
  selection: null, // picker payload
  preview: null, // { id, tabId, css, why, name, selector, source }
  arranging: null, // { tabId, selector } while Move / resize drag mode is on in the page
  picking: null, // tabId while pick mode is on in that tab
  rules: [],
  counts: {}, // rule id -> elements it matches on the page now (null: unknown)
  safe: false, // safe mode: every rule off on every site
  paused: false, // this site is paused
};

/** Why changes can't be applied right now, or '' when they can. */
function blockedText() {
  if (state.safe) return 'Safe mode is on. Turn rules back on first.';
  if (state.paused) return 'This site is paused. Turn "Rules on for this site" back on first.';
  return '';
}

async function send(type, payload = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...payload });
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
    await dropPreview(prevTabId);
    state.selection = null;
    if (state.tab?.host) {
      const key = `pick:${state.tab.id}`;
      const data = await chrome.storage.session.get(key);
      if (data[key]?.host === state.tab.host) state.selection = data[key];
    }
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
  renderBlocked();
  renderSelection();
  renderPresets();
  renderPreview();
  renderRules();
}

function renderSelection() {
  const sel = state.selection;
  $('selection').hidden = !sel;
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
  safeBtn.textContent = state.safe ? 'Safe mode: on' : 'Safe mode';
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
    const { counts } = await send('reshape:counts', { tabId, rules: state.rules });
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
  const rename = document.createElement('button');
  rename.type = 'button';
  rename.className = 'btn ghost small';
  rename.textContent = 'Rename';
  rename.addEventListener('click', () => startRename(li, rule, name));
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'btn ghost small danger';
  del.textContent = 'Delete';
  del.addEventListener('click', () => removeRule(rule));
  actions.append(rename, del);

  const count = document.createElement('span');
  count.className = 'count';
  count.dataset.rule = rule.id;

  li.append(sw, name, count, actions);
  return li;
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
}

// Keyboard focus is in this panel after "Pick an element" is clicked, so the page
// never sees Escape.
// Catch it here: Escape ends drag mode if it is on, otherwise pick mode.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || e.repeat) return;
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

async function pickWholePage() {
  if (!state.tab) return;
  try {
    const { info } = await send('reshape:describe', { tabId: state.tab.id, selector: 'body' });
    if (!info) throw new Error('Could not read this page.');
    state.selection = info;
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
    setStatus(msg.payload.count > 1 ? `Picked ${msg.payload.count} similar elements.` : 'Picked. Now choose a change.');
    render();
  } else if (msg?.type === 'reshape:arranged') {
    if (sender.tab?.id !== state.tab?.id || msg.payload?.selector !== state.arranging?.selector) return;
    previewArrange(msg.payload);
  } else if (msg?.type === 'reshape:arrange-ended') {
    if (sender.tab?.id !== state.tab?.id || !state.arranging) return;
    state.arranging = null;
    setStatus(state.preview ? 'Drag mode is off. Keep the new position and size, or Undo.' : 'Drag mode is off.');
  } else if (msg?.type === 'reshape:picker-cancelled') {
    if (sender.tab?.id === state.picking) state.picking = null;
    if (sender.tab?.id === state.tab?.id) setStatus('Pick mode cancelled.');
  } else if (msg?.type === 'reshape:action-clicked') {
    // The icon click granted access to the tab, so the panel may now be able to see it.
    refreshTab();
  }
  // No response: the service worker answers the messages that need one.
});

async function showPreview({ css, why, name, selector, source }) {
  const tabId = state.tab.id;
  await dropPreview();
  const id = 'preview-' + newId();
  const host = state.tab.host;
  await send('reshape:apply', { tabId, id, css, host });
  state.preview = { id, tabId, host, css, why, name, selector, source };
  render();
}

async function dropPreview(tabId = state.preview?.tabId) {
  const p = state.preview;
  state.preview = null;
  if (!p || tabId == null) return;
  try {
    await send('reshape:remove', { tabId: p.tabId, id: p.id, host: p.host });
  } catch {
    /* tab gone or navigated: nothing to remove */
  }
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
    $('keep').disabled = false;
  }
}

async function saveKept(p, permissionPromise) {
  stopArrange();
  const granted = await permissionPromise;
  // The preview may have been undone or replaced while the permission prompt was open.
  if (state.preview !== p) return;
  // Swap the preview for a saved rule with its own id, so the page keeps exactly one copy.
  const ruleId = newId();
  await addRule(state.tab.host, {
    id: ruleId,
    name: p.name,
    selector: p.selector,
    css: p.css,
    why: p.why,
    source: p.source,
  });
  try {
    await send('reshape:apply', { tabId: p.tabId, id: ruleId, css: p.css, host: p.host });
  } catch { /* still saved */ }
  await dropPreview();
  await loadRules();
  render();
  setStatus(
    granted
      ? `Saved. It will re-apply on every visit to ${state.tab.host}.`
      : `Saved. To re-apply it on every visit, press Allow under Recipes.`,
    'ok',
  );
}

async function undo() {
  stopArrange();
  await dropPreview();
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

async function importRules(file) {
  try {
    if (file.size > 512 * 1024) throw new Error('That file is too large to be a recipe.');
    let recipe;
    try {
      recipe = JSON.parse(await file.text());
    } catch {
      throw new Error('That file is not valid JSON.');
    }
    const result = await importRecipe(recipe, state.tab?.host, (css) => guardCss(css, { selector: null }));
    let msg = `Imported ${result.added} rule(s) for ${result.host}.`;
    if (result.rejected.length) msg += ` Blocked ${result.rejected.length} unsafe rule(s).`;
    if (result.host === state.tab?.host) {
      await send('reshape:sync-tab', { tabId: state.tab.id, host: result.host }).catch(() => {});
      await loadRules();
      renderRules();
    }
    setStatus(msg, result.rejected.length ? 'error' : 'ok');
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

$('pick').addEventListener('click', startPick);
$('whole-page').addEventListener('click', pickWholePage);
for (const btn of document.querySelectorAll('[data-preset]')) {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
}

// permissions.request must be called synchronously inside the click.
$('keep').addEventListener('click', () => {
  if (keeping || !state.preview) return;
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
$('import').addEventListener('click', () => $('import-file').click());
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
  location.reload();
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (tabId === state.tab?.id && (info.status === 'complete' || info.url)) refreshTab();
});
chrome.windows.onFocusChanged.addListener(() => refreshTab());

refreshTab();
