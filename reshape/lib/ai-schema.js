// The shape every model reply must have, and the check every reply goes through.
//
// A reply passes three stages, in order:
//   1. json   – the raw text parses as JSON (no code fences, no prose around it)
//   2. schema – it is an object with exactly name, why and css, all strings of a sane length
//   3. css    – the css passes lib/css-guard.js (scoped to the pick, when there is one)
// The first stage that fails gives the error message that is sent back to the model on retry.

export const LIMITS = { name: 60, why: 240, css: 4000 };

// Sent to the provider. Kept to the JSON Schema subset both Gemini and Groq accept;
// the lengths are enforced below, not by the provider.
// Property order matters for streaming: Gemini writes keys in schema order, so the short
// human-readable fields arrive first.
export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: `Short label for the rule, at most ${LIMITS.name} characters.` },
    why: { type: 'string', description: `One sentence that says what the CSS changes, at most ${LIMITS.why} characters.` },
    css: { type: 'string', description: 'Plain CSS rules that make the change. No comments, no @import, no url().' },
  },
  required: ['name', 'why', 'css'],
  additionalProperties: false,
};

const KEYS = Object.keys(REPLY_SCHEMA.properties);

/** Stage 2: check a parsed value against REPLY_SCHEMA. Returns an error message or null. */
export function schemaError(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 'The reply must be a JSON object, not ' + (Array.isArray(value) ? 'an array' : value === null ? 'null' : typeof value) + '.';
  }
  const extra = Object.keys(value).filter((k) => !KEYS.includes(k));
  if (extra.length) return `Unexpected key${extra.length > 1 ? 's' : ''}: ${extra.join(', ')}. Only name, why and css are allowed.`;
  for (const key of KEYS) {
    if (!(key in value)) return `Missing required key "${key}".`;
    if (typeof value[key] !== 'string') return `"${key}" must be a string, not ${Array.isArray(value[key]) ? 'an array' : typeof value[key]}.`;
    if (!value[key].trim()) return `"${key}" must not be empty.`;
    if (value[key].length > LIMITS[key]) return `"${key}" is ${value[key].length} characters; the limit is ${LIMITS[key]}.`;
  }
  return null;
}

/**
 * Run all three stages on a raw reply.
 * @param {string} raw  The model's full reply text.
 * @param {object} opts
 * @param {(css: string, o: {selector: string|null}) => {ok: boolean, css?: string, error?: string}} opts.guard
 * @param {string|null} opts.selector  The picked selector every rule must target, or null for the whole page.
 * @returns {{ok: true, value: {name, why, css}} | {ok: false, stage: 'json'|'schema'|'css', error: string}}
 */
export function validateReply(raw, { guard, selector = null }) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch (err) {
    const text = String(raw ?? '').trim();
    const hint = text.startsWith('```') ? ' Do not wrap it in a code fence.' : '';
    return { ok: false, stage: 'json', error: `The reply is not valid JSON (${err.message}).${hint}` };
  }
  const bad = schemaError(value);
  if (bad) return { ok: false, stage: 'schema', error: bad };
  const guarded = guard(value.css, { selector });
  if (!guarded.ok) return { ok: false, stage: 'css', error: `The CSS was rejected: ${guarded.error}` };
  return { ok: true, value: { name: value.name.trim(), why: value.why.trim(), css: guarded.css } };
}
