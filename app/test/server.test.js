'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startServer, fakeLlm, GOOD_GRADE } = require('./helpers');

const SAMPLE_KEY = 'sample/campus-events@sample0:';

test('keyless: config, healthz, grade and pitch report unavailable', async () => {
  const s = await startServer();
  try {
    const c = s.client();
    const cfg = await c('GET', '/api/config');
    assert.deepStrictEqual(cfg.data, { stt: false, llm: false, wispr: false, sarvam: false, login: false, limits: { maxAnswerSec: 90, maxUploadBytes: 12582912 }, processors: [] });
    assert.deepStrictEqual((await c('POST', '/api/turns/x/grade', { json: {} })).data, { available: false });
    assert.strictEqual((await c('POST', '/api/pitch/x/grade', { json: { transcript: 'um hello like', durationSec: 5 } })).data.available, false);
    const h = await c('GET', '/healthz');
    assert.deepStrictEqual(h.data, { ok: true, db: true, providers: { stt: false, llm: false, wispr: false, sarvam: false } });
    assert.deepStrictEqual((await c('POST', '/api/auth/request', { json: { email: 'a@b.co' } })).data, { available: false });
    const sample = await c('GET', '/api/sample');
    assert.strictEqual(sample.data.questions.length, 6);
    assert.strictEqual(sample.data.sample, true);
    assert.match(sample.data.exampleFeedback.label, /Prerecorded example/);
    assert.strictEqual((await c('GET', '/api/nope')).status, 404);
  } finally { await s.close(); }
});

test('upload limit: ~2 MB accepted, 13 MB -> 413 JSON', async () => {
  const s = await startServer();
  try {
    const c = s.client();
    const ok = await c('POST', '/api/turns/up1/transcribe', { body: Buffer.alloc(2 * 1024 * 1024, 1), headers: { 'content-type': 'audio/webm;codecs=opus' } });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.data, { available: false });
    const big = await c('POST', '/api/turns/up2/transcribe', { body: Buffer.alloc(13 * 1024 * 1024, 1), headers: { 'content-type': 'audio/webm' } });
    assert.strictEqual(big.status, 413);
    assert.strictEqual(big.data.error.code, 'too_large');
    const bigJson = await c('POST', '/api/sessions', { body: JSON.stringify({ x: 'a'.repeat(300 * 1024) }), headers: { 'content-type': 'application/json' } });
    assert.strictEqual(bigJson.status, 413);
  } finally { await s.close(); }
});

test('processors: configured services listed by hostname, even when a daily cap is hit; no secrets', async () => {
  const s = await startServer({ env: {
    SARVAM_API_KEY: 'sk-sarvam-secret', STT_API_KEY: 'sk-stt-secret', SMTP_URL: 'smtp://user:secret@mail.example.com',
    ANTHROPIC_API_KEY: 'sk-ant-secret', LLM_PROVIDER: 'none', DAILY_STT_SECONDS_CAP: '0',
  } });
  try {
    const cfg = (await s.client()('GET', '/api/config')).data;
    assert.strictEqual(cfg.sarvam, false, 'cap of 0 makes Sarvam unavailable today');
    assert.deepStrictEqual(cfg.processors.map((p) => [p.name, p.host]), [
      ['Sarvam AI', 'api.sarvam.ai'], ['Speech-to-text', 'api.openai.com'], ['Email', 'mail.example.com'],
    ]);
    assert.ok(cfg.processors.every((p) => typeof p.receives === 'string' && p.receives));
    assert.ok(!cfg.processors.some((p) => p.name === 'AI grading'), 'LLM_PROVIDER=none lists no AI grading');
    assert.doesNotMatch(JSON.stringify(cfg), /secret|sk-/);
  } finally { await s.close(); }
});

test('grade: unusable LLM output twice is a 503 llm_invalid that is not stored, so the next try grades', async () => {
  let good = false;
  const llm = fakeLlm(() => (good ? GOOD_GRADE : 'not json at all'));
  const s = await startServer({ llm });
  try {
    const c = s.client();
    const { data: { sessionId } } = await c('POST', '/api/sessions', { json: { mode: 'viva', repoKey: SAMPLE_KEY } });
    const body = { sessionId, repoKey: SAMPLE_KEY, questionId: 'q3', transcript: 'I used a transaction so count and insert are atomic.', confirmed: true };
    const bad = await c('POST', '/api/turns/t-bad/grade', { json: body });
    assert.strictEqual(bad.status, 503);
    assert.strictEqual(bad.data.error.code, 'llm_invalid');
    assert.strictEqual(llm.calls, 2, 'one in-server retry');
    good = true;
    const ok = await c('POST', '/api/turns/t-bad/grade', { json: body });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.data.verdict, 'correct', 'same turnId is graded for real, not served a cached unsure');
    const rep = await c('POST', `/api/sessions/${sessionId}/finish`);
    assert.ok(!rep.data.turns.some((t) => t.result.verdict === 'unsure'), 'no fallback verdict in the report');
  } finally { await s.close(); }
});

test('grade: idempotent per turnId with one LLM call; one follow-up; shortcuts; report', async () => {
  const llm = fakeLlm(() => GOOD_GRADE);
  const s = await startServer({ llm });
  try {
    const c = s.client();
    const { data: { sessionId } } = await c('POST', '/api/sessions', { json: { mode: 'viva', repoKey: SAMPLE_KEY } });
    assert.ok(sessionId);
    const body = { sessionId, repoKey: SAMPLE_KEY, questionId: 'q3', transcript: 'I used a transaction so count and insert are atomic.', confirmed: true };
    assert.strictEqual((await c('POST', '/api/turns/t-1/grade', { json: { ...body, confirmed: false } })).status, 400);
    const a = await c('POST', '/api/turns/t-1/grade', { json: body });
    const b = await c('POST', '/api/turns/t-1/grade', { json: body });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.data.verdict, 'correct');
    assert.deepStrictEqual(a.data, b.data);
    assert.strictEqual(llm.calls, 1);
    assert.ok(a.data.followUp, 'first follow-up allowed');
    const second = await c('POST', '/api/turns/t-2/grade', { json: { ...body, questionId: 'q2' } });
    assert.strictEqual(second.data.followUp, null, 'only one follow-up per session');
    const before = llm.calls;
    assert.strictEqual((await c('POST', '/api/turns/t-3/grade', { json: { ...body, transcript: 'pata nahi' } })).data.verdict, 'unsure');
    assert.strictEqual((await c('POST', '/api/turns/t-4/grade', { json: { ...body, transcript: '   ' } })).data.verdict, 'no_answer');
    assert.strictEqual(llm.calls, before);
    const rep = await c('POST', `/api/sessions/${sessionId}/finish`);
    assert.strictEqual(rep.status, 200);
    assert.strictEqual(rep.data.fileMap.length, 5);
    assert.ok(rep.data.revisionConcepts.length >= 3 && rep.data.revisionConcepts.length <= 5);
    assert.ok(rep.data.fileMap.some((f) => f.status === 'not_covered'));
  } finally { await s.close(); }
});

test('pitch grade: idempotent, rewrite capped', async () => {
  const long = Array.from({ length: 200 }, (_, i) => `w${i}`).join(' ');
  const llm = fakeLlm(() => JSON.stringify({ score: 70, clarity: { score: 60, reasons: ['ok'] }, delivery: { score: 80, reasons: ['ok'] }, gaps: { problem: false, action: false, result: true }, unsupportedClaims: [], rewrite: long }));
  const s = await startServer({ llm });
  try {
    const c = s.client();
    const body = { transcript: 'um so basically we built an app for farmers', durationSec: 12, windowSec: 15, confirmed: true };
    const a = await c('POST', '/api/pitch/p-1/grade', { json: body });
    const b = await c('POST', '/api/pitch/p-1/grade', { json: body });
    assert.strictEqual(a.status, 200);
    assert.deepStrictEqual(a.data, b.data);
    assert.strictEqual(llm.calls, 1);
    assert.ok(a.data.rewrite.split(' ').length <= Math.floor(15 * 2.3));
    assert.ok(a.data.fillers.some((f) => f.word === 'um'));
  } finally { await s.close(); }
});

test('owner isolation: other owner gets 404; delete-all works', async () => {
  const llm = fakeLlm(() => GOOD_GRADE);
  const s = await startServer({ llm });
  try {
    const alice = s.client();
    const bob = s.client();
    const { data: { sessionId } } = await alice('POST', '/api/sessions', { json: { mode: 'viva', repoKey: SAMPLE_KEY } });
    await bob('GET', '/api/config');
    const body = { sessionId, repoKey: SAMPLE_KEY, questionId: 'q3', transcript: 'transaction makes it atomic', confirmed: true };
    assert.strictEqual((await alice('POST', '/api/turns/iso-1/grade', { json: body })).status, 200);
    assert.strictEqual((await bob('GET', `/api/sessions/${sessionId}`)).status, 404);
    assert.strictEqual((await bob('DELETE', `/api/sessions/${sessionId}`)).status, 404);
    assert.strictEqual((await bob('POST', `/api/sessions/${sessionId}/finish`)).status, 404);
    assert.strictEqual((await bob('POST', '/api/turns/iso-1/grade', { json: body })).status, 404);
    assert.strictEqual((await bob('POST', '/api/turns/iso-2/grade', { json: body })).status, 404);
    assert.deepStrictEqual((await bob('GET', '/api/sessions')).data, []);
    assert.strictEqual((await alice('GET', `/api/sessions/${sessionId}`)).status, 200);
    assert.strictEqual((await alice('GET', '/api/sessions')).data.length, 1);
    assert.strictEqual((await alice('DELETE', '/api/me/data')).status, 200);
    assert.strictEqual((await alice('GET', '/api/sessions')).data.length, 0);
    assert.strictEqual((await alice('GET', `/api/sessions/${sessionId}`)).status, 404);
  } finally { await s.close(); }
});

test('forged owner cookie is replaced', async () => {
  const s = await startServer();
  try {
    const res = await fetch(s.base + '/api/sessions', { headers: { cookie: 'gtb_owner=g_00000000000000000000000000000000.forged' } });
    assert.ok(res.headers.get('set-cookie'));
  } finally { await s.close(); }
});

test('progress: skills and most-missed concepts across finished vivas, owner only', async () => {
  const partial = JSON.stringify({ ...JSON.parse(GOOD_GRADE), verdict: 'partial', revisionConcepts: ['Transactions', 'Race conditions'] });
  const llm = fakeLlm((args) => (/Walk me through your project/.test(args.user) ? GOOD_GRADE : partial));
  const s = await startServer({ llm });
  try {
    const c = s.client();
    const repoKey = (await c('GET', '/api/sample')).data.repoKey;
    const finishOne = async (n) => {
      const sid = (await c('POST', '/api/sessions', { json: { mode: 'viva', repoKey } })).data.sessionId;
      for (const qid of ['q1', 'q3']) {
        await c('POST', `/api/turns/pr${n}${qid}/grade`, { json: { sessionId: sid, repoKey, questionId: qid, transcript: 'It uses a transaction around the count and insert.', confirmed: true } });
      }
      await c('POST', `/api/sessions/${sid}/finish`, { json: {} });
    };
    await finishOne(1); await finishOne(2);
    const p = (await c('GET', '/api/progress')).data;
    assert.strictEqual(p.sessions, 2);
    assert.deepStrictEqual(p.skills.map((x) => [x.kind, x.answered, x.strong]), [['walkthrough', 2, 2], ['failure', 2, 0]]);
    assert.strictEqual(p.skills[1].label, 'Handling failures and edge cases');
    assert.deepStrictEqual(p.concepts.slice(0, 2), [{ name: 'Race conditions', count: 2 }, { name: 'Transactions', count: 2 }]);
    const stranger = s.client(); // new cookie = different owner
    assert.deepStrictEqual((await stranger('GET', '/api/progress')).data, { sessions: 0, skills: [], concepts: [] });
  } finally { await s.close(); }
});

test('TRUST_PROXY: hop count picks the visitor IP for rate limits and marks cookies Secure', async () => {
  const { loadConfig } = require('../src/config');
  assert.strictEqual(loadConfig({}).trustProxy, 'loopback, linklocal, uniquelocal');
  assert.strictEqual(loadConfig({ TRUST_PROXY: '2' }).trustProxy, 2);
  assert.strictEqual(loadConfig({ TRUST_PROXY: '10.0.0.0/8' }).trustProxy, '10.0.0.0/8');
  // Two visitors behind the same edge proxy: "visitor, edge" as a two-hop host (e.g. Railway) sends it.
  const via = (visitor) => ({ 'x-forwarded-for': `${visitor}, 203.0.113.50`, 'x-forwarded-proto': 'https' });
  const hit = (s, visitor) => fetch(s.base + '/api/config', { headers: via(visitor) });
  const twoHop = await startServer({ env: { RATE_LIMIT_PER_MIN: '1', TRUST_PROXY: '2' } });
  try {
    const a = await hit(twoHop, '198.51.100.1');
    assert.strictEqual(a.status, 200);
    assert.match(a.headers.getSetCookie().join(';'), /; Secure/);
    assert.strictEqual((await hit(twoHop, '198.51.100.2')).status, 200);
    assert.strictEqual((await hit(twoHop, '198.51.100.1')).status, 429);
  } finally { await twoHop.close(); }
  // Default setting stops at the first public address (the edge), so both visitors share one limit.
  const dflt = await startServer({ env: { RATE_LIMIT_PER_MIN: '1' } });
  try {
    assert.strictEqual((await hit(dflt, '198.51.100.1')).status, 200);
    assert.strictEqual((await hit(dflt, '198.51.100.2')).status, 429);
  } finally { await dflt.close(); }
});
