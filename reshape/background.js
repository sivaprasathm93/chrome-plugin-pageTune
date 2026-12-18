// pageTune service worker.
// The only place that puts CSS into a page (insertCSS / removeCSS, origin USER).
// Holds no state in variables: what is injected where lives in storage.session.
//
// Two things keep unchecked CSS out of pages:
// - Only the extension's own pages can ask for a tab to be touched. Every handler that takes
//   a tabId from the message is behind fromExtensionPage(); the two that work out their tab
//   from the sender (boot, picked) accept a content script and use sender.tab, never the
//   message. Without that, a content script could name any tab it liked.
// - Everything about to be injected goes through textGuard() first. The full guard
//   (lib/css-guard.js) needs the CSS parser, which a service worker does not have, so it runs
//   in the side panel; textGuard() is its regex-only part and catches CSS that never went
//   through it, such as a rule stored by an older version.

import { getRules, cssForInjection, isPaused, setPaused, getSafeMode, setSafeMode } from './lib/store.js';
import { textGuard } from './lib/css-guard.js';
import { countMatchesInPage } from './lib/match-count.js';
import { pageOutline } from './lib/page-map.js';
import { effectBefore, effectAfter } from './lib/effect-check.js';

const BOOT_SCRIPT_ID = 'reshape-boot';
const injKey = (tabId) => `inj:${tabId}`;
const pickKey = (tabId) => `pick:${tabId}`;

chrome.action.onClicked.addListener((tab) => {
  // sidePanel.open must run inside the gesture: no await before it.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((err) => console.warn('[pageTune] side panel', err));
  // Only open the panel; pick mode starts from the panel's "Pick an element" button.
  // The click grants activeTab, so tell an already-open panel to look at the tab again.
  notifyPanel({ type: 'reshape:action-clicked', tabId: tab.id });
});

const DEFAULT_TITLE = 'pageTune (Alt+Shift+R)';
const BADGE_ON = '#7c5cff';
const BADGE_OFF = '#6b7280';

/** Why rules must not be applied here right now: 'safe', 'paused' or null. */
async function blockedReason(host) {
  if (await getSafeMode()) return 'safe';
  if (host && (await isPaused(host))) return 'paused';
  return null;
}

/** Badge = number of saved rules applied in this tab (previews are not counted). */
async function refreshBadge(tabId, host, map) {
  const reason = await blockedReason(host);
  const count = Object.keys(map).filter((id) => !id.startsWith('preview')).length;
  const text = reason ? 'OFF' : count ? String(count) : '';
  const title = reason === 'safe'
    ? 'pageTune: safe mode is on, every rule is off (Alt+Shift+X to turn them back on)'
    : reason === 'paused'
      ? 'pageTune: paused on this site'
      : count ? `pageTune: ${count} rule${count === 1 ? '' : 's'} on this page` : DEFAULT_TITLE;
  // The tab may have closed in the meantime.
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({ tabId, color: reason ? BADGE_OFF : BADGE_ON }).catch(() => {});
  await chrome.action.setTitle({ tabId, title }).catch(() => {});
}

async function refreshGlobalBadge() {
  const safe = await getSafeMode();
  await chrome.action.setBadgeText({ text: safe ? 'OFF' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_OFF });
}

async function hostOfTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.url && /^https?:/.test(tab.url) ? new URL(tab.url).hostname : null;
  } catch {
    return undefined; // tab is gone
  }
}

async function trackedTabs() {
  const all = await chrome.storage.session.get(null);
  return Object.keys(all)
    .filter((k) => k.startsWith('inj:'))
    .map((k) => ({ tabId: Number(k.slice(4)), map: all[k] || {} }));
}

/**
 * Safe mode on: pull every pageTune stylesheet (previews too) out of every tab.
 * Safe mode off: re-apply saved rules in every tab whose address pageTune can still read;
 * other tabs get them back on their next visit (sites you allowed) or the next time
 * you open pageTune there.
 */
async function applySafeMode(on) {
  await setSafeMode(on);
  for (const { tabId, map } of await trackedTabs()) {
    const host = await hostOfTab(tabId);
    if (host === undefined) continue;
    if (on) {
      for (const id of Object.keys(map)) await removeById(tabId, id, map);
      await setInjected(tabId, map);
      await refreshBadge(tabId, host, map);
    } else if (host) {
      await syncTab(tabId, host);
    } else {
      await refreshBadge(tabId, null, map);
    }
  }
  await refreshGlobalBadge();
}

async function applyPaused(host, on) {
  await setPaused(host, on);
  for (const { tabId } of await trackedTabs()) {
    if ((await hostOfTab(tabId)) === host) await syncTab(tabId, host);
  }
}

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'toggle-safe-mode') return;
  getSafeMode()
    .then((on) => applySafeMode(!on))
    .catch((err) => console.warn('[pageTune] safe mode', err));
});

async function getInjected(tabId) {
  const key = injKey(tabId);
  const data = await chrome.storage.session.get(key);
  return data[key] || {};
}

async function setInjected(tabId, map) {
  await chrome.storage.session.set({ [injKey(tabId)]: map });
}

function targetFor(tabId, documentId) {
  return documentId ? { tabId, documentIds: [documentId] } : { tabId };
}

async function removeById(tabId, id, map, documentId) {
  const css = map[id];
  if (!css) return;
  try {
    await chrome.scripting.removeCSS({ target: targetFor(tabId, documentId), css, origin: 'USER' });
  } catch (err) {
    // The document may have changed; nothing left to remove.
    console.debug('[pageTune] removeCSS', err?.message);
  }
  delete map[id];
}

/** Put CSS into a page. The one call to insertCSS for a single rule; see also syncTab(). */
async function applyCss(tabId, id, css, documentId, host = null) {
  const reason = await blockedReason(host);
  if (reason === 'safe') throw new Error('SAFE_MODE');
  if (reason === 'paused') throw new Error('PAUSED');
  const safe = textGuard(css);
  if (!safe.ok) throw new Error(safe.error);
  const map = await getInjected(tabId);
  await removeById(tabId, id, map, documentId);
  const text = cssForInjection(id, css);
  await chrome.scripting.insertCSS({ target: targetFor(tabId, documentId), css: text, origin: 'USER' });
  map[id] = text;
  await setInjected(tabId, map);
  await refreshBadge(tabId, host, map);
}

async function removeCss(tabId, id, host = null) {
  const map = await getInjected(tabId);
  await removeById(tabId, id, map);
  await setInjected(tabId, map);
  await refreshBadge(tabId, host, map);
}

/** Make the tab match storage: enabled rules on, everything else off (all off when paused or in safe mode). */
async function syncTab(tabId, host, documentId) {
  const rules = await getRules(host);
  const blocked = await blockedReason(host);
  const map = documentId ? {} : await getInjected(tabId);
  const wanted = new Set();
  for (const rule of rules) {
    if (!rule.enabled || blocked) continue;
    const safe = textGuard(rule.css);
    if (!safe.ok) {
      // One bad stored rule must not stop the rest of the site's rules from going on.
      console.warn('[pageTune] rule skipped:', rule.id, safe.error);
      continue;
    }
    wanted.add(rule.id);
    const text = cssForInjection(rule.id, rule.css);
    if (map[rule.id] === text) continue;
    await removeById(tabId, rule.id, map, documentId);
    await chrome.scripting.insertCSS({ target: targetFor(tabId, documentId), css: text, origin: 'USER' });
    map[rule.id] = text;
  }
  for (const id of Object.keys(map)) {
    if (!wanted.has(id) && !id.startsWith('preview')) await removeById(tabId, id, map, documentId);
  }
  await setInjected(tabId, map);
  await refreshBadge(tabId, host, map);
  return wanted.size;
}

async function injectPickerLib(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['lib/selector.js', 'lib/hit-test.js', 'content/picker.js'],
  });
}

async function startPicker(tabId) {
  await injectPickerLib(tabId);
  await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__reshape.start() });
}

async function stopPicker(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => globalThis.__reshape?.stop() === true,
  });
  return res?.result === true;
}

async function describe(tabId, selector) {
  await injectPickerLib(tabId);
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (sel) => globalThis.__reshape.describe(sel),
    args: [selector],
  });
  return res?.result ?? null;
}

async function syncBootScript() {
  const { origins = [] } = await chrome.permissions.getAll();
  const matches = origins.filter((o) => /^https?:\/\//.test(o));
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [BOOT_SCRIPT_ID] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [BOOT_SCRIPT_ID] });
  if (!matches.length) return;
  await chrome.scripting.registerContentScripts([{
    id: BOOT_SCRIPT_ID,
    js: ['content/boot.js'],
    matches,
    runAt: 'document_start',
    allFrames: false,
    persistAcrossSessions: true,
  }]);
}

chrome.runtime.onInstalled.addListener(() => {
  syncBootScript().catch(console.error);
  refreshGlobalBadge().catch(console.error);
});
chrome.runtime.onStartup.addListener(() => {
  syncBootScript().catch(console.error);
  refreshGlobalBadge().catch(console.error);
});
chrome.permissions.onAdded.addListener(() => syncBootScript().catch(console.error));
chrome.permissions.onRemoved.addListener(() => syncBootScript().catch(console.error));

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove([injKey(tabId), pickKey(tabId)]).catch(() => {});
});

function notifyPanel(msg) {
  chrome.runtime.sendMessage(msg).catch(() => { /* panel not open */ });
}

function friendlyError(err) {
  const msg = String(err?.message || err);
  if (msg === 'SAFE_MODE' || msg === 'PAUSED') return msg;
  if (/Cannot access|cannot be scripted|chrome:\/\/|extensions gallery|Missing host permission|must request permission/i.test(msg)) {
    return 'NO_ACCESS';
  }
  return msg;
}

/**
 * True when the message came from one of the extension's own pages (the side panel).
 * A content script's sender.url is the page it runs in, never chrome-extension://, and no
 * site can frame a pageTune page: the manifest declares no web_accessible_resources.
 * The URL is the whole check on purpose. Whether sender.tab is set for a side panel has
 * moved around between Chrome versions, so nothing here depends on it.
 */
function fromExtensionPage(sender) {
  return typeof sender?.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

// Handlers listed here take the tab to act on from the message, so only the extension's own
// pages may call them. The others (boot, picked) work the tab out from the sender instead.
const PANEL_ONLY = new Set([
  'reshape:apply', 'reshape:remove', 'reshape:set-safe-mode', 'reshape:set-paused',
  'reshape:counts', 'reshape:sync-tab', 'reshape:start-picker', 'reshape:stop-picker',
  'reshape:unmark', 'reshape:arrange', 'reshape:stop-arrange', 'reshape:describe',
  'reshape:check-tile', 'reshape:outline', 'reshape:effect-before', 'reshape:effect-after',
  'reshape:main-column',
]);

const handlers = {
  async 'reshape:apply'({ tabId, id, css, host }) {
    await applyCss(tabId, id, css, undefined, host);
    return { ok: true };
  },
  async 'reshape:remove'({ tabId, id, host }) {
    await removeCss(tabId, id, host);
    return { ok: true };
  },
  async 'reshape:set-safe-mode'({ on }) {
    await applySafeMode(!!on);
    return { ok: true };
  },
  async 'reshape:set-paused'({ tabId, host, on }) {
    if (!host) return { ok: false, error: 'No site.' };
    await applyPaused(host, !!on);
    // The current tab may not be tracked yet (nothing injected); sync it so its badge is right.
    if (tabId) await syncTab(tabId, host).catch(() => {});
    return { ok: true };
  },
  async 'reshape:counts'({ tabId, rules }) {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: countMatchesInPage,
      args: [rules.map(({ id, css }) => ({ id, css }))],
    });
    return { ok: true, counts: res?.result || {} };
  },
  async 'reshape:sync-tab'({ tabId, host }) {
    return { ok: true, count: await syncTab(tabId, host) };
  },
  async 'reshape:start-picker'({ tabId }) {
    await startPicker(tabId);
    return { ok: true };
  },
  async 'reshape:stop-picker'({ tabId }) {
    return { ok: true, wasPicking: await stopPicker(tabId) };
  },
  async 'reshape:unmark'({ tabId }) {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => globalThis.__reshape?.unmark?.(),
    });
    return { ok: true };
  },
  async 'reshape:arrange'({ tabId, selector }) {
    await injectPickerLib(tabId);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (sel) => globalThis.__reshape.arrange(sel),
      args: [selector],
    });
    return { ok: true, started: !!res?.result };
  },
  async 'reshape:stop-arrange'({ tabId }) {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => globalThis.__reshape?.stopArrange?.(),
    });
    return { ok: true };
  },
  async 'reshape:describe'({ tabId, selector }) {
    return { ok: true, info: await describe(tabId, selector) };
  },
  // A layout tile must be exactly one element, and must not be inside another tile or hold one.
  async 'reshape:check-tile'({ tabId, selector, others = [] }) {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (sel, otherSels) => {
        let els;
        try { els = document.querySelectorAll(sel); } catch { return { count: 0, nested: null }; }
        const el = els[0];
        if (!el) return { count: 0, nested: null };
        for (const other of otherSels) {
          let o = null;
          try { o = document.querySelector(other); } catch { /* skip */ }
          if (o && (o === el || o.contains(el) || el.contains(o))) return { count: els.length, nested: other };
        }
        return { count: els.length, nested: null };
      },
      args: [selector, others],
    });
    return { ok: true, ...(res?.result || { count: 0, nested: null }) };
  },
  // Context for "Describe a change": the page title and a tag.class outline of the pick, or
  // of the whole visible page when nothing is picked (lib/page-map.js). The outline carries no
  // text content: only tag names, ids, class names and roles. The page title does go, and so
  // does the picked selector, which can hold an aria-label or a data-testid the site wrote
  // (lib/selector.js builds selectors from those), so a little author-written text can travel
  // with it. Nothing the user typed or the page shows as its content is sent.
  // lib/selector.js goes in first so the outline can leave hashed class names out.
  async 'reshape:outline'({ tabId, selector }) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/selector.js'] }).catch(() => {});
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: pageOutline,
      args: [selector || null],
    });
    return { ok: true, ...(res?.result || { title: '', outline: '' }) };
  },
  // Did a model's CSS change anything? Snapshot before its preview goes on, compare after
  // (lib/effect-check.js). The panel puts the preview on in between.
  async 'reshape:effect-before'({ tabId, css }) {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: effectBefore, args: [css] });
    return { ok: true, ...(res?.result || { rules: 0 }) };
  },
  async 'reshape:effect-after'({ tabId }) {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: effectAfter });
    return { ok: true, report: res?.result ?? null };
  },
  async 'reshape:main-column'({ tabId }) {
    await injectPickerLib(tabId);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => globalThis.__reshape.mainColumn(),
    });
    return { ok: true, info: res?.result ?? null };
  },
  async 'reshape:boot'(msg, sender) {
    const host = sender.url ? new URL(sender.url).hostname : null;
    if (!host || !sender.tab) return { ok: false };
    const count = await syncTab(sender.tab.id, host, sender.documentId);
    return { ok: true, count };
  },
  async 'reshape:picked'(msg, sender) {
    if (sender.tab) await chrome.storage.session.set({ [pickKey(sender.tab.id)]: msg.payload });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  if (PANEL_ONLY.has(msg.type) && !fromExtensionPage(sender)) {
    sendResponse({ ok: false, error: 'That can only be asked for from pageTune itself.' });
    return true;
  }
  (async () => {
    try {
      sendResponse(await handler(msg, sender));
    } catch (err) {
      sendResponse({ ok: false, error: friendlyError(err) });
    }
  })();
  return true;
});
