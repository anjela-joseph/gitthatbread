'use strict';
// LLM provider interface: { enabled: bool, complete({system, user, maxTokens}) -> Promise<string> }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_RATE_WAIT_SEC = 12;

/** Seconds a 429 asks us to wait: Retry-After header, else "try again in 3.15s" in the body (Groq). null if unknown. */
async function retryAfterSec(res) {
  const h = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
  if (h !== null && h !== '' && Number.isFinite(Number(h))) return Number(h);
  try { const m = /try again in ([\d.]+)s/i.exec(await res.clone().text()); return m ? Number(m[1]) : null; } catch { return null; }
}

function createLlm(config, fetchImpl = globalThis.fetch) {
  if (config.llmProvider === 'anthropic' && config.anthropicKey) {
    return {
      enabled: true,
      async complete({ system, user, maxTokens = 1024 }) {
        let res;
        try {
          res = await fetchImpl('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-api-key': config.anthropicKey,
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model: config.llmModel,
              max_tokens: maxTokens,
              system,
              messages: [{ role: 'user', content: user }],
            }),
            signal: AbortSignal.timeout(25000),
          });
        } catch (e) {
          const err = new Error(e && e.name === 'TimeoutError' ? 'LLM request timed out' : 'LLM request failed');
          err.code = 'llm_error';
          throw err;
        }
        if (!res.ok) {
          const err = new Error(`LLM provider returned HTTP ${res.status}`);
          err.code = 'llm_error';
          err.status = res.status;
          throw err;
        }
        const data = await res.json();
        const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
        return text;
      },
    };
  }
  if (config.llmProvider === 'openai_compat' && config.llmApiKey && config.llmBaseUrl && config.llmModel) {
    const fail = (msg, status) => {
      const err = new Error(msg);
      err.code = 'llm_error';
      if (status) err.status = status;
      return err;
    };
    const call = async (payload) => {
      // A short per-minute token limit (e.g. Groq free tier) answers 429 "try again in Xs": wait once, then retry.
      for (let attempt = 0; ; attempt++) {
        let res;
        try {
          res = await fetchImpl(`${config.llmBaseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llmApiKey}` },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(25000),
          });
        } catch (e) {
          throw fail(e && e.name === 'TimeoutError' ? 'LLM request timed out' : 'LLM request failed');
        }
        if (res.status !== 429 || attempt >= 1) return res;
        const wait = await retryAfterSec(res);
        if (wait === null || wait > MAX_RATE_WAIT_SEC) return res;
        await sleep(Math.ceil(wait * 1000) + 250);
      }
    };
    return {
      enabled: true,
      async complete({ system, user, maxTokens = 1024 }) {
        const payload = {
          model: config.llmModel,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          max_tokens: maxTokens,
          temperature: 0.2,
          response_format: { type: 'json_object' },
        };
        let res = await call(payload);
        if (res.status === 400) {
          let body = '';
          try { body = await res.text(); } catch { /* ignore */ }
          // Unsupported JSON mode, or JSON mode rejected the model's output (Groq: json_validate_failed):
          // ask again without it; callers parse loosely and fall back to 'unsure'.
          if (/response_format|json_validate_failed/i.test(body)) {
            delete payload.response_format;
            res = await call(payload);
          } else throw fail('LLM provider returned HTTP 400', 400);
        }
        if (!res.ok) throw fail(`LLM provider returned HTTP ${res.status}`, res.status);
        let data;
        try { data = await res.json(); } catch { throw fail('LLM provider returned invalid JSON'); }
        const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (Array.isArray(content)) return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
        return typeof content === 'string' ? content : '';
      },
    };
  }
  return { enabled: false, async complete() { const e = new Error('LLM not configured'); e.code = 'llm_unavailable'; throw e; } };
}

module.exports = { createLlm };
