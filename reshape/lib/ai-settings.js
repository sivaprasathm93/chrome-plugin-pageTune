// Which model "Describe a change" uses, and the API keys.
// Keys stay in chrome.storage.local on this computer and are sent only to the provider
// they belong to. They are not included in recipe exports.

import { PROVIDERS } from './ai-client.js';

export const AI_SETTINGS_KEY = 'settings:ai';

export function sanitizeAi(raw = {}) {
  const provider = raw.provider in PROVIDERS ? raw.provider : 'gemini';
  const models = {};
  const keys = {};
  for (const id of Object.keys(PROVIDERS)) {
    const m = String(raw.models?.[id] ?? '').trim();
    models[id] = /^[\w./:-]{1,100}$/.test(m) ? m : PROVIDERS[id].defaultModel;
    // Pasted keys sometimes carry spaces, quotes or a line break; none are ever part of a key.
    keys[id] = String(raw.keys?.[id] ?? '').replace(/[\s"'`]/g, '').slice(0, 300);
  }
  return { provider, models, keys };
}

export async function getAiSettings() {
  const data = await chrome.storage.local.get(AI_SETTINGS_KEY);
  return sanitizeAi(data[AI_SETTINGS_KEY] || {});
}

export async function setAiSettings(settings) {
  const clean = sanitizeAi(settings);
  await chrome.storage.local.set({ [AI_SETTINGS_KEY]: clean });
  return clean;
}
