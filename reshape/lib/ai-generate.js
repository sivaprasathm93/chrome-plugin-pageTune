// "Describe the change" -> one CSS rule, from a model.
// Every reply is validated (lib/ai-schema.js). The side panel then tries a valid reply on
// the page (`verify`, see lib/effect-check.js). When either fails, the model is asked once
// more, with its reply and the exact error message; that second reply is final.

import { REPLY_SCHEMA, LIMITS, validateReply } from './ai-schema.js';
import { streamChat, costOf } from './ai-client.js';

export const MAX_ATTEMPTS = 2; // the first try plus one retry

export const SYSTEM_PROMPT = `You write CSS for pageTune, a browser extension that restyles web pages with user CSS.
The user describes a change to a page. Reply with ONE JSON object and nothing else: no code fences, no prose.

The JSON object has exactly these keys, all strings:
  "name": a short label for the change (at most ${LIMITS.name} characters)
  "why":  one sentence saying what the CSS does (at most ${LIMITS.why} characters)
  "css":  the CSS rules that make the change

Rules for "css":
- Plain style rules only. @media and @supports are allowed; nothing else (no @import, @font-face, @keyframes, nesting).
- Never use url(), image-set(), attr(), src(), escapes (backslashes) or comments.
- Do not add !important; pageTune adds it.
- When a PICKED SELECTOR is given, every selector must be that exact selector, or start with it followed by a space, >, :, ., # or [. Copy it character for character.
- When no element is picked, you may target any selector on the page. Use the ids, classes and roles in the page map; CSS cannot select elements by their text.
- When a CURRENT RULE is given, the request changes that rule: reply with the complete CSS that replaces it, keep what the request does not mention, and name the result.
- Keep it small: only the declarations the change needs.

Outlines and page maps list elements as tag#id.class[role], children indented. "a > b" on one line means b is a's only child. "×N" means N siblings look the same (only the first is expanded). A line ending in "…" has more inside that was left out.`;

/** CSS as the model should write it: pageTune adds !important itself. */
const withoutImportant = (css) => css.replace(/\s*!important/gi, '');

/**
 * The user turn: the request plus what is known about the page and the pick.
 * `map` is the page map, sent when nothing is picked. `current` ({ name, css }) is the rule
 * the request refines: the live preview, or a saved rule being edited.
 */
export function buildUserPrompt({ request, host = '', title = '', pick = null, map = '', current = null }) {
  const lines = [`Request: ${request.trim()}`, '', `Site: ${host || 'unknown'}`];
  if (title) lines.push(`Page title: ${title}`);
  if (pick) {
    lines.push(`PICKED SELECTOR: ${pick.selector}`);
    lines.push(`Picked element: <${pick.tag}>${pick.size ? `, ${pick.size.width}x${pick.size.height}px` : ''}${pick.count > 1 ? `, matches ${pick.count} elements` : ''}`);
    if (pick.outline) lines.push('Outline of the picked element:', pick.outline);
  } else {
    lines.push('No element is picked: the change applies to the whole page.');
    if (map) lines.push('Page map (the visible page):', map);
  }
  if (current?.css) {
    lines.push('', `CURRENT RULE "${current.name || 'Untitled'}" (the request changes it):`, withoutImportant(current.css));
  }
  return lines.join('\n');
}

export function retryPrompt(error, stage = null) {
  if (stage === 'effect') {
    return `Your CSS is valid and was tried on the page, but it did not work. ${error}\n`
      + 'Reply again with only the corrected JSON object. If the page already looks the way the user asked, reply with the same JSON.';
  }
  return `Your reply failed validation: ${error}\nReply again with only the corrected JSON object.`;
}

/**
 * @param {object} o
 * @param {'gemini'|'groq'} o.provider
 * @param {string} o.model
 * @param {string} o.apiKey
 * @param {string} o.request         What the user typed.
 * @param {object} [o.page]          { host, title, pick: { selector, tag, size, count, outline } | null,
 *                                   map: page map when nothing is picked, current: { name, css } to refine }
 * @param {Function} o.guard         guardCss from lib/css-guard.js
 * @param {(value: {name, why, css}, attempt: number) => Promise<{ok: boolean, error?: string}>} [o.verify]
 *        Tries a valid reply on the page. A reply it rejects gets the one retry, like an
 *        invalid reply. If no reply passes it, the last valid one is still returned, with
 *        `warning` set to why it failed. Without verify, valid is enough.
 * @param {(text: string, attempt: number) => void} [o.onText]   Full reply so far, as it streams.
 * @param {(info: object) => void} [o.onAttempt]  After each attempt is validated.
 * @param {AbortSignal} [o.signal]
 * @param {typeof fetch} [o.fetchImpl]
 */
export async function generateRule({ provider, model, apiKey, request, page = {}, guard, verify, onText, onAttempt, signal, fetchImpl }) {
  const selector = page.pick?.selector || null;
  const messages = [{ role: 'user', content: buildUserPrompt({ request, ...page }) }];
  const attempts = [];
  const started = performance.now();
  let fallback = null; // the last reply that was valid but failed on the page

  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const reply = await streamChat({
      provider, model, apiKey, signal, fetchImpl,
      system: SYSTEM_PROMPT,
      messages,
      schema: REPLY_SCHEMA,
      onText: (_delta, text) => onText?.(text, n),
    });
    let check = validateReply(reply.text, { guard, selector });
    if (check.ok && verify) {
      let effect;
      try {
        effect = await verify(check.value, n);
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        effect = { ok: true }; // couldn't check (the tab went away, say): don't hold the reply back
      }
      signal?.throwIfAborted();
      if (!effect.ok) {
        fallback = { value: check.value, warning: effect.error };
        check = { ok: false, stage: 'effect', error: effect.error };
      }
    }
    const attempt = {
      n,
      raw: reply.text,
      ok: check.ok,
      stage: check.ok ? null : check.stage,
      error: check.ok ? null : check.error,
      ms: reply.ms,
      ttftMs: reply.ttftMs,
      usage: reply.usage,
      cost: costOf(model, reply.usage),
      finishReason: reply.finishReason,
    };
    attempts.push(attempt);
    onAttempt?.(attempt);
    if (check.ok) return summary({ ok: true, value: check.value, attempts, started, model });
    if (n < MAX_ATTEMPTS) {
      // Retry once: show the model what it sent and exactly why it was rejected.
      messages.push({ role: 'assistant', content: reply.text || '(empty reply)' });
      messages.push({ role: 'user', content: retryPrompt(check.error, check.stage) });
    }
  }
  if (fallback) return summary({ ok: true, value: fallback.value, warning: fallback.warning, attempts, started, model });
  const last = attempts[attempts.length - 1];
  return summary({ ok: false, error: last.error, stage: last.stage, attempts, started, model });
}

function summary({ attempts, started, model, ...rest }) {
  const usage = attempts.reduce(
    (sum, a) => (a.usage ? { input: sum.input + a.usage.input, output: sum.output + a.usage.output } : sum),
    { input: 0, output: 0 },
  );
  const known = attempts.every((a) => a.usage);
  return {
    ...rest,
    attempts,
    retried: attempts.length > 1,
    ms: performance.now() - started,
    usage: known ? usage : null,
    cost: known ? costOf(model, usage) : null,
  };
}
