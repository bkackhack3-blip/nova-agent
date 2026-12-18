const BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

function key() {
  const k = process.env.GEMINI_API_KEY;
  if (!k) throw new Error('GEMINI_API_KEY missing');
  return k.trim();
}

/**
 * Call a Gemini model with streaming SSE and aggregate the result.
 * Returns { parts, text, calls, finishReason }
 */
export async function generate({ model, system, contents, tools, temperature = 0.7, maxTokens = 4096, timeoutMs = 25000 }) {
  const body = {
    contents,
    generationConfig: { temperature, maxOutputTokens: maxTokens },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (tools && tools.length) body.tools = [{ functionDeclarations: tools }];

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let raw;
  try {
    const r = await fetch(`${BASE}${model}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!r.ok) {
      const t = await r.text();
      const e = new Error(`gemini ${r.status}: ${t.slice(0, 400)}`);
      e.status = r.status;
      throw e;
    }
    raw = await r.text();
  } finally {
    clearTimeout(timer);
  }

  const parts = [];
  let finishReason = null;
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice(6).trim();
    if (!payload || payload === '[DONE]') continue;
    let j;
    try { j = JSON.parse(payload); } catch { continue; }
    const c = j.candidates?.[0];
    if (!c) continue;
    if (c.finishReason) finishReason = c.finishReason;
    for (const p of c.content?.parts ?? []) parts.push(p);
  }
  const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
  const calls = parts.filter((p) => p.functionCall).map((p) => ({ name: p.functionCall.name, args: p.functionCall.args ?? {} }));
  return { parts, text, calls, finishReason };
}

export async function generateSimple(model, prompt, opts = {}) {
  const out = await generate({ model, contents: [{ role: 'user', parts: [{ text: prompt }] }], ...opts });
  return out.text;
}

/** Pick a working model: try preferred list until one answers. */
export async function pickModel(candidates, probe = 'Reply with: ok') {
  for (const m of candidates) {
    try {
      const out = await generate({ model: m, contents: [{ role: 'user', parts: [{ text: probe }] }], maxTokens: 20, timeoutMs: 25000 });
      if (out.text || out.calls.length) return m;
    } catch (e) {
      if (e.status === 429) throw e;
    }
  }
  return candidates[candidates.length - 1];
}
