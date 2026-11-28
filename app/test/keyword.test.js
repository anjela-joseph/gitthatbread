'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { buildSampleBundle, validCitation, parseJsonLoose } = require('../src/analyze');
const { gradeKeyword, verdictFor } = require('../src/keywordGrade');
const { loadConfig } = require('../src/config');
const { createLlm } = require('../src/providers/llm');
const { startServer } = require('./helpers');

const sample = buildSampleBundle();
const { bundle } = sample;
const q = (id) => bundle.questions.find((x) => x.id === id);
const g = (id, transcript, isFollowUp = false) => gradeKeyword({ bundle, question: q(id), rubric: sample.rubrics[id], transcript, isFollowUp });

test('verdict thresholds', () => {
  assert.strictEqual(verdictFor(3, 4), 'correct');
  assert.strictEqual(verdictFor(2, 3), 'partial');
  assert.strictEqual(verdictFor(3, 3), 'correct');
  assert.strictEqual(verdictFor(1, 4), 'partial');
  assert.strictEqual(verdictFor(0, 4), 'unsure');
});

test('keyword grade: hits, partial, unsure on zero hits, no score', () => {
  const full = g('q3', 'We use a transaction with immediate lock, count against capacity, to avoid a race condition.');
  assert.strictEqual(full.verdict, 'correct');
  assert.strictEqual(full.method, 'keyword');
  assert.strictEqual(full.label, 'Keyword check, not AI grading');
  assert.strictEqual(full.followUp, null);
  const part = g('q3', 'It uses a transaction.');
  assert.strictEqual(part.verdict, 'partial');
  assert.ok(part.followUp);
  assert.strictEqual(part.claims.length, 4);
  assert.deepStrictEqual(part.revisionConcepts.length, 3);
  const none = g('q3', 'banana pancakes are tasty');
  assert.strictEqual(none.verdict, 'unsure');
  assert.ok(!JSON.stringify(none).toLowerCase().includes('score'));
  assert.strictEqual(g('q3', 'It uses a transaction.', true).followUp, null);
});

test('keyword grade: whole words, punctuation, multilingual', () => {
  assert.strictEqual(g('q2', 'Nothing here, uniquely random').verdict, 'unsure'); // "uniquely" is not "unique"
  assert.notStrictEqual(g('q2', 'It is UNIQUE!!').verdict, 'unsure');
  const hi = g('q2', 'ye डुप्लिकेट रोकता है और यूनिक constraint लगाया');
  assert.strictEqual(hi.claims.filter((c) => c.status === 'supported').length, 2);
  const ta = g('q3', 'இது ட்ரான்சாக்ஷன் பயன்படுத்துகிறது');
  assert.strictEqual(ta.claims[0].status, 'supported');
});

test('sample rubric citations are all valid', () => {
  for (const [id, rubric] of Object.entries(sample.rubrics)) {
    assert.ok(rubric.length >= 2 && rubric.length <= 4, id);
    for (const r of rubric) {
      assert.ok(validCitation(bundle, r.citation), `${id}/${r.id}`);
      assert.ok(r.keywords.length && r.followUp && r.concept);
    }
  }
  assert.strictEqual(sample.rubrics.q1.length, 3);
});

test('server: keyless sample grade is keyword and idempotent; other repo unavailable', async () => {
  const s = await startServer();
  try {
    const c = s.client();
    const sess = await c('POST', '/api/sessions', { json: { mode: 'viva', repoKey: bundle.repoKey } });
    const sessionId = sess.data.id || sess.data.sessionId;
    const body = { sessionId, repoKey: bundle.repoKey, questionId: 'q3', transcript: 'transaction and lock', confirmed: true };
    const a = await c('POST', '/api/turns/kw1/grade', { json: body });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.data.method, 'keyword');
    const b = await c('POST', '/api/turns/kw1/grade', { json: { ...body, transcript: 'something else' } });
    assert.deepStrictEqual(b.data, a.data);
    const other = await c('POST', '/api/turns/kw2/grade', { json: { ...body, repoKey: 'x/y@abc:', transcript: 'transaction' } });
    assert.deepStrictEqual(other.data, { available: false });
  } finally { await s.close(); }
});

// ---- openai_compat ----
function fakeServer(handler) {
  return new Promise((resolve) => {
    const reqs = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        const body = JSON.parse(raw);
        reqs.push({ url: req.url, auth: req.headers.authorization, body });
        const [status, payload] = handler(body, reqs.length);
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, reqs, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
const ok = (content) => [200, { choices: [{ message: { content } }] }];

test('openai_compat: success request shape', async () => {
  const f = await fakeServer(() => ok('{"a":1}'));
  try {
    const llm = createLlm(loadConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: f.base, LLM_MODEL: 'm1' }));
    assert.ok(llm.enabled);
    assert.strictEqual(await llm.complete({ system: 's', user: 'u', maxTokens: 50 }), '{"a":1}');
    const r = f.reqs[0];
    assert.strictEqual(r.url, '/v1/chat/completions');
    assert.strictEqual(r.auth, 'Bearer k');
    assert.strictEqual(r.body.model, 'm1');
    assert.strictEqual(r.body.max_tokens, 50);
    assert.strictEqual(r.body.temperature, 0.2);
    assert.deepStrictEqual(r.body.response_format, { type: 'json_object' });
    assert.deepStrictEqual(r.body.messages.map((m) => m.role), ['system', 'user']);
  } finally { f.srv.close(); }
});

test('openai_compat: retries once without response_format on 400', async () => {
  const f = await fakeServer((body) => (body.response_format ? [400, { error: { message: 'response_format is not supported' } }] : ok('hi')));
  try {
    const llm = createLlm(loadConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: f.base, LLM_MODEL: 'm' }));
    assert.strictEqual(await llm.complete({ system: 's', user: 'u' }), 'hi');
    assert.strictEqual(f.reqs.length, 2);
    assert.strictEqual(f.reqs[1].body.response_format, undefined);
  } finally { f.srv.close(); }
});

test('openai_compat: other 400 and 500 fail with llm_error; fenced JSON parses', async () => {
  const f = await fakeServer(() => [500, {}]);
  try {
    const llm = createLlm(loadConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: f.base, LLM_MODEL: 'm' }));
    await assert.rejects(llm.complete({ system: 's', user: 'u' }), (e) => e.code === 'llm_error');
  } finally { f.srv.close(); }
  const fenced = 'Sure! Here you go:\n```json\n{"verdict":"correct","note":"has } brace","n":{"x":1}}\n```\nHope that helps {not json';
  assert.deepStrictEqual(parseJsonLoose(fenced), { verdict: 'correct', note: 'has } brace', n: { x: 1 } });
  assert.strictEqual(parseJsonLoose('no json'), null);
  const f2 = await fakeServer(() => ok('```json\n{"ok":true}\n```'));
  try {
    const llm = createLlm(loadConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: f2.base, LLM_MODEL: 'm' }));
    assert.deepStrictEqual(parseJsonLoose(await llm.complete({ system: 's', user: 'u' })), { ok: true });
  } finally { f2.srv.close(); }
});

test('provider selection and default models', () => {
  assert.strictEqual(loadConfig({}).llmProvider, 'none');
  assert.strictEqual(loadConfig({ ANTHROPIC_API_KEY: 'a', LLM_API_KEY: 'b' }).llmProvider, 'anthropic');
  assert.strictEqual(loadConfig({ ANTHROPIC_API_KEY: 'a' }).llmModel, 'claude-haiku-5-5');
  assert.strictEqual(loadConfig({ LLM_API_KEY: 'b' }).llmProvider, 'openai_compat');
  assert.strictEqual(loadConfig({ LLM_PROVIDER: 'openai_compat', ANTHROPIC_API_KEY: 'a' }).llmProvider, 'openai_compat');
  const m = (u) => loadConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: u }).llmModel;
  assert.strictEqual(m('https://api.groq.com/openai/v1'), 'openai/gpt-oss-120b');
  assert.strictEqual(m('https://generativelanguage.googleapis.com/v1beta/openai'), 'gemini-2.5-flash');
  assert.strictEqual(m('https://openrouter.ai/api/v1/'), 'meta-llama/llama-3.3-70b-instruct:free');
  assert.strictEqual(m('https://example.com/v1'), '');
  assert.strictEqual(loadConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: 'https://api.groq.com/openai/v1', LLM_MODEL: 'x' }).llmModel, 'x');
  assert.strictEqual(createLlm(loadConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: 'https://example.com/v1' })).enabled, false);
  assert.strictEqual(createLlm(loadConfig({ ANTHROPIC_API_KEY: 'a' })).enabled, true);
});
