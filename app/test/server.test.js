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
    assert.deepStrictEqual(cfg.data, { stt: false, llm: false, wispr: false, login: false, limits: { maxAnswerSec: 90, maxUploadBytes: 12582912 } });
    assert.deepStrictEqual((await c('POST', '/api/turns/x/grade', { json: {} })).data, { available: false });
    assert.strictEqual((await c('POST', '/api/pitch/x/grade', { json: { transcript: 'um hello like', durationSec: 5 } })).data.available, false);
    const h = await c('GET', '/healthz');
    assert.deepStrictEqual(h.data, { ok: true, db: true, providers: { stt: false, llm: false, wispr: false } });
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
