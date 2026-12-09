// Per-site recipes in chrome.storage.local, keyed by hostname.
// A rule: { id, name, selector, css, why, enabled, source, createdAt }

const SITE_PREFIX = 'site:';
const RECIPE_FORMAT = 'pagetune-recipe';
const LEGACY_RECIPE_FORMAT = 'reshape-recipe';
const RECIPE_VERSION = 1;

const siteKey = (host) => SITE_PREFIX + host;

export function newId() {
  return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** The exact string injected into a page for a rule. removeCSS needs it byte for byte. */
export function cssForInjection(id, css) {
  return `/* reshape:${id} */\n${css}`;
}

export async function getRules(host) {
  if (!host) return [];
  const key = siteKey(host);
  const data = await chrome.storage.local.get(key);
  return Array.isArray(data[key]) ? data[key] : [];
}

async function setRules(host, rules) {
  const key = siteKey(host);
  if (rules.length === 0) await chrome.storage.local.remove(key);
  else await chrome.storage.local.set({ [key]: rules });
}

// Every read-modify-write runs one after another, so two quick actions (a toggle and a
// delete, say) can't both read the old list and have the second write undo the first.
let writeQueue = Promise.resolve();
function serial(fn) {
  const run = writeQueue.then(fn);
  writeQueue = run.catch(() => {});
  return run;
}

export function addRule(host, rule) {
  return serial(async () => {
    const rules = await getRules(host);
    const id = rule.id || newId();
    if (rules.some((r) => r.id === id)) return rules; // already saved
    rules.push({
      enabled: true,
      createdAt: new Date().toISOString(),
      ...rule,
      id,
    });
    await setRules(host, rules);
    return rules;
  });
}

export function updateRule(host, id, patch) {
  return serial(async () => {
    const rules = await getRules(host);
    const rule = rules.find((r) => r.id === id);
    if (!rule) return null;
    Object.assign(rule, patch);
    await setRules(host, rules);
    return rule;
  });
}

export function deleteRule(host, id) {
  return serial(async () => {
    const rules = (await getRules(host)).filter((r) => r.id !== id);
    await setRules(host, rules);
    return rules;
  });
}

export function deleteAllRules(host) {
  return serial(async () => {
    const rules = await getRules(host);
    if (host) await chrome.storage.local.remove(siteKey(host));
    return rules;
  });
}

export async function listSites() {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all)
    .filter((k) => k.startsWith(SITE_PREFIX))
    .map((k) => k.slice(SITE_PREFIX.length));
}

// Both only stop rules from being applied. The rules themselves are kept as they are.

const PAUSE_PREFIX = 'paused:';
export const SAFE_MODE_KEY = 'safeMode';
export const pauseKey = (host) => PAUSE_PREFIX + host;

export async function isPaused(host) {
  if (!host) return false;
  const key = pauseKey(host);
  const data = await chrome.storage.local.get(key);
  return data[key] === true;
}

export async function setPaused(host, on) {
  if (!host) return;
  if (on) await chrome.storage.local.set({ [pauseKey(host)]: true });
  else await chrome.storage.local.remove(pauseKey(host));
}

/** Safe mode: every rule is off on every site. Kept across browser restarts on purpose. */
export async function getSafeMode() {
  const data = await chrome.storage.local.get(SAFE_MODE_KEY);
  return data[SAFE_MODE_KEY] === true;
}

export async function setSafeMode(on) {
  if (on) await chrome.storage.local.set({ [SAFE_MODE_KEY]: true });
  else await chrome.storage.local.remove(SAFE_MODE_KEY);
}

export async function exportRecipe(host, name) {
  const rules = await getRules(host);
  return {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    name: name || `pageTune recipe for ${host}`,
    host,
    exportedAt: new Date().toISOString(),
    rules: rules.map(({ name, selector, css, why, enabled }) => ({ name, selector, css, why, enabled })),
  };
}

/**
 * Validate a recipe object and add its rules. `guard(css)` must return
 * { ok, css, error }; every rule passes it before it is stored.
 * Returns { host, added, rejected: [{ name, error }] }.
 */
export function importRecipe(recipe, fallbackHost, guard) {
  return serial(() => importRecipeNow(recipe, fallbackHost, guard));
}

async function importRecipeNow(recipe, fallbackHost, guard) {
  if (!recipe || typeof recipe !== 'object'
    || (recipe.format !== RECIPE_FORMAT && recipe.format !== LEGACY_RECIPE_FORMAT)) {
    throw new Error('This file is not a pageTune recipe.');
  }
  if (!Array.isArray(recipe.rules)) throw new Error('The recipe has no rules.');
  const host = typeof recipe.host === 'string' && /^[a-z0-9.-]+$/i.test(recipe.host)
    ? recipe.host.toLowerCase()
    : fallbackHost;
  if (!host) throw new Error('The recipe does not say which site it is for.');

  const existing = await getRules(host);
  const rejected = [];
  let added = 0;
  for (const raw of recipe.rules.slice(0, 200)) {
    const name = String(raw?.name || 'Imported rule').slice(0, 80);
    const result = guard(String(raw?.css || ''));
    if (!result.ok) {
      rejected.push({ name, error: result.error });
      continue;
    }
    existing.push({
      id: newId(),
      name,
      selector: String(raw.selector || '').slice(0, 500),
      css: result.css,
      why: String(raw.why || '').slice(0, 300),
      enabled: raw.enabled !== false,
      source: 'import',
      createdAt: new Date().toISOString(),
    });
    added++;
  }
  await setRules(host, existing);
  return { host, added, rejected };
}
