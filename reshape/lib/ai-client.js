// Streaming chat calls to Gemini and Groq, with no SDK: plain fetch + server-sent events.
//
// streamChat() calls onText(delta, fullTextSoFar) for every piece of the reply as it
// arrives, and resolves with the whole text, the token usage and timings.
//
// Gemini: streamGenerateContent?alt=sse with responseJsonSchema, so the API constrains
//         the output to the schema.
// Groq:   chat/completions with stream: true. Groq does not allow streaming together with
//         response_format json_schema, so the schema is only in the prompt and the
//         validator in lib/ai-schema.js is what enforces it.

export const PROVIDERS = {
  gemini: {
    label: 'Gemini',
    defaultModel: 'gemini-4-hydrogen',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  groq: {
    label: 'Groq',
    defaultModel: 'openai/gpt-oss-20b',
    keyUrl: 'https://console.groq.com/keys',
  },
};

// USD per 1M tokens, from the providers' pricing pages on 17 Dec 2026.
// Gemini 4 Hydrogen is flat across its whole context window.
// Gemini 3.8 Flash is on an introductory price until 31 Dec 2026 ($1.50 / $7.50 after).
// Thinking / reasoning tokens are billed as output.
export const PRICES = {
  'gemini-4-hydrogen': { input: 1.50, output: 7.50 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'gemini-3.6-flash': { input: 0.75, output: 3.75 },
  'gemini-2.5-flash': { input: 0.30, output: 2.50 },
  'gemini-2.5-flash-lite': { input: 0.10, output: 0.40 },
  'openai/gpt-oss-20b': { input: 0.17, output: 0.36 },
  'openai/gpt-oss-120b': { input: 0.33, output: 0.71 },
};

/** Cost in USD for a usage record, or null when the model's price is unknown. */
export function costOf(model, usage) {
  const p = PRICES[model];
  if (!p || !usage) return null;
  return (usage.input * p.input + usage.output * p.output) / 1e6;
}

/**
 * Read a text/event-stream body and yield the parsed JSON of every `data:` event.
 *
 * The reader is cancelled in a finally: this generator is left early whenever a chunk
 * is rejected (a Groq error event, a Gemini blockReason), the JSON of an event does not
 * parse, or the caller stops reading. Without the cancel, the connection and the reader's
 * lock on the body would be held until the whole thing is collected.
 *
 * Exported for tests.
 */
export async function* sseEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const flush = function* (block) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data || data === '[DONE]') return;
    yield JSON.parse(data);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut).replace(/^\r?\n\r?\n/, '');
        yield* flush(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield* flush(buffer);
  } finally {
    // Already-closed readers reject; an aborted fetch rejects too. Nothing to do either way.
    await reader.cancel().catch(() => {});
  }
}

// What to do about the errors people actually hit, keyed by the provider's reason code
// (Gemini: error.details[].reason or error.status; Groq: error.code).
const FIXES = {
  API_KEY_INVALID: 'The key is wrong or was deleted. Copy it again from aistudio.google.com/apikey, with no spaces or quotes.',
  API_KEY_HTTP_REFERRER_BLOCKED: 'The key has "website" restrictions; an extension sends no website. Remove the restriction in Google Cloud → Credentials, or make a new key in AI Studio.',
  API_KEY_SERVICE_BLOCKED: 'The key is restricted to other APIs. Allow "Generative Language API" for it in Google Cloud → Credentials, or make a new key in AI Studio.',
  SERVICE_DISABLED: 'The Generative Language API is off in this key\'s Google Cloud project. Make a key in AI Studio instead, or enable the API in that project.',
  FAILED_PRECONDITION: 'The free tier is not available in your country for this key. Turn on billing for the project in AI Studio.',
  NOT_FOUND: 'This model name does not exist for your key. Check the model under Settings (e.g. gemini-4-hydrogen or gemini-3.8-flash).',
  RESOURCE_EXHAUSTED: 'Rate limit or daily quota reached. Wait a minute, or switch to another model under Settings.',
  PAYMENT_REQUIRED: 'The key works, but its project\'s prepaid credits are used up. Add credits in AI Studio → Billing, or make a key in a new project without billing to use the free tier.',
  invalid_api_key: 'The key is wrong. Copy it again from console.groq.com/keys.',
  model_not_found: 'This model name does not exist on Groq. Check the model under Settings.',
};

export async function httpError(res, provider) {
  let message = res.statusText || '';
  let reason = '';
  try {
    const body = await res.json();
    const e = body?.error || {};
    message = e.message || JSON.stringify(body).slice(0, 300);
    // Gemini's error.code is just the HTTP status again; only a word is a useful reason.
    reason = [...(e.details || []).map((d) => d?.reason), e.status, e.code]
      .find((r) => typeof r === 'string' && /[a-z]/i.test(r)) || '';
  } catch { /* not JSON */ }
  const label = PROVIDERS[provider]?.label || provider;
  const byStatus = { 402: FIXES.PAYMENT_REQUIRED, 404: FIXES.NOT_FOUND, 429: FIXES.RESOURCE_EXHAUSTED };
  const fix = (reason === 'RESOURCE_EXHAUSTED' && res.status === 402 ? '' : FIXES[reason]) || byStatus[res.status] || '';
  const err = new Error(`${label} error ${res.status}${reason ? ` (${reason})` : ''}: ${message}${fix ? ` → ${fix}` : ''}`);
  err.status = res.status;
  err.reason = reason;
  return err;
}

function geminiRequest({ model, apiKey, system, messages, schema }) {
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        thinkingConfig: { thinkingLevel: 'low' },
      },
    },
  };
}

function geminiChunk(event, acc) {
  const parts = event?.candidates?.[0]?.content?.parts || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  const u = event?.usageMetadata;
  if (u) {
    acc.usage = {
      input: u.promptTokenCount || 0,
      output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
    };
  }
  const reason = event?.candidates?.[0]?.finishReason;
  if (reason && reason !== 'STOP') acc.finishReason = reason;
  if (event?.promptFeedback?.blockReason) throw new Error(`Gemini blocked the request: ${event.promptFeedback.blockReason}`);
  return text;
}

function groqRequest({ model, apiKey, system, messages }) {
  const body = {
    model,
    messages: [{ role: 'system', content: system }, ...messages],
    stream: true,
  };
  // gpt-oss models reason before they answer; keep that short and out of the reply.
  if (model.startsWith('openai/gpt-oss')) {
    body.reasoning_effort = 'low';
    body.include_reasoning = false;
  }
  return {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body,
  };
}

function groqChunk(event, acc) {
  if (event?.error) throw new Error(`Groq error: ${event.error.message || JSON.stringify(event.error)}`);
  const u = event?.usage || event?.x_groq?.usage;
  if (u) acc.usage = { input: u.prompt_tokens || 0, output: u.completion_tokens || 0 };
  const reason = event?.choices?.[0]?.finish_reason;
  if (reason && reason !== 'stop') acc.finishReason = reason;
  return event?.choices?.[0]?.delta?.content || '';
}

const ADAPTERS = {
  gemini: { request: geminiRequest, chunk: geminiChunk },
  groq: { request: groqRequest, chunk: groqChunk },
};

/**
 * @param {object} o
 * @param {'gemini'|'groq'} o.provider
 * @param {string} o.model
 * @param {string} o.apiKey
 * @param {string} o.system
 * @param {{role: 'user'|'assistant', content: string}[]} o.messages
 * @param {object} o.schema         JSON Schema for the reply (used by Gemini).
 * @param {(delta: string, text: string) => void} [o.onText]
 * @param {AbortSignal} [o.signal]
 * @param {typeof fetch} [o.fetchImpl]  For tests.
 * @returns {Promise<{text: string, usage: {input: number, output: number}|null, ms: number, ttftMs: number|null, finishReason: string|null}>}
 */
export async function streamChat({ provider, model, apiKey, system, messages, schema, onText, signal, fetchImpl = fetch }) {
  const adapter = ADAPTERS[provider];
  if (!adapter) throw new Error(`Unknown provider "${provider}".`);
  if (!apiKey) throw new Error(`No ${PROVIDERS[provider].label} API key. Add one in Settings.`);
  const req = adapter.request({ model, apiKey, system, messages, schema });
  const started = performance.now();
  const res = await fetchImpl(req.url, {
    method: 'POST',
    headers: req.headers,
    body: JSON.stringify(req.body),
    signal,
  });
  if (!res.ok) throw await httpError(res, provider);
  if (!res.body) throw new Error('The response had no body to stream.');

  const acc = { usage: null, finishReason: null };
  let text = '';
  let ttftMs = null;
  for await (const event of sseEvents(res.body)) {
    const delta = adapter.chunk(event, acc);
    if (!delta) continue;
    if (ttftMs === null) ttftMs = performance.now() - started;
    text += delta;
    onText?.(delta, text);
  }
  return { text, usage: acc.usage, ms: performance.now() - started, ttftMs, finishReason: acc.finishReason };
}
