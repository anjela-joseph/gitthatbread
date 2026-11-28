'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { gradeAnswer, isIDontKnow } = require('../src/grade');
const { buildSampleBundle, validCitation } = require('../src/analyze');
const { fakeLlm } = require('./helpers');

const { bundle } = buildSampleBundle();
const question = bundle.questions[2];
const run = (resp, transcript = 'I used a transaction so the count check and insert are atomic.') =>
  gradeAnswer({ llm: fakeLlm(() => resp), bundle, question, transcript });
const mk = (citations, status = 'supported') => JSON.stringify({
  verdict: 'correct', claims: [{ text: 'c1', status, citations }], feedback: 'ok', citedExplanation: 'x', followUp: 'f?', weakestClaim: 'c1', revisionConcepts: [],
});

test('citation validator: valid, out-of-range, unknown file', () => {
  assert.ok(validCitation(bundle, { file: 'routes/registrations.js', startLine: 14, endLine: 25 }));
  assert.ok(!validCitation(bundle, { file: 'routes/registrations.js', startLine: 14, endLine: 999 }));
  assert.ok(!validCitation(bundle, { file: 'routes/registrations.js', startLine: 0, endLine: 3 }));
  assert.ok(!validCitation(bundle, { file: 'routes/registrations.js', startLine: 9, endLine: 3 }));
  assert.ok(!validCitation(bundle, { file: 'nope.js', startLine: 1, endLine: 2 }));
});

test('valid citations keep verdict', async () => {
  const r = await run(mk([{ file: 'routes/registrations.js', startLine: 14, endLine: 25 }]));
  assert.strictEqual(r.verdict, 'correct');
  assert.strictEqual(r.claims[0].status, 'supported');
});

test('out-of-range or unknown-file citation -> claim unsure -> overall unsure', async () => {
  for (const c of [{ file: 'routes/registrations.js', startLine: 1, endLine: 5000 }, { file: 'ghost.js', startLine: 1, endLine: 2 }]) {
    const r = await run(mk([c]));
    assert.strictEqual(r.claims[0].status, 'unsure');
    assert.strictEqual(r.claims[0].citations.length, 0);
    assert.strictEqual(r.verdict, 'unsure');
    assert.strictEqual(r.followUp, null);
  }
});

test('invalid JSON retried once, then throws llm_invalid (never a stored "unsure" grade)', async () => {
  const llm = fakeLlm(() => 'not json at all');
  await assert.rejects(gradeAnswer({ llm, bundle, question, transcript: 'some answer here' }), (e) => e.code === 'llm_invalid');
  assert.strictEqual(llm.calls, 2);
});

test('I-dont-know phrases and empty answers skip the LLM', async () => {
  const phrases = ["I don't know", 'pata nahi', 'nahi pata', 'मालूम नहीं', 'पता नहीं', 'தெரியாது', 'അറിയില്ല'];
  for (const p of phrases) assert.ok(isIDontKnow(p), p);
  assert.ok(!isIDontKnow('I do not know exactly but the transaction wraps the insert and the count so it is atomic for sure'));
  const llm = fakeLlm(() => mk([]));
  for (const t of phrases) assert.strictEqual((await gradeAnswer({ llm, bundle, question, transcript: t })).verdict, 'unsure');
  for (const t of ['', '   \n']) assert.strictEqual((await gradeAnswer({ llm, bundle, question, transcript: t })).verdict, 'no_answer');
  assert.strictEqual(llm.calls, 0);
});

test('sample.json: every citation valid and line ranges match real files', () => {
  const { raw } = buildSampleBundle();
  assert.strictEqual(raw.questions.length, 6);
  assert.strictEqual(raw.questions[0].text, 'Walk me through your project.');
  assert.ok(raw.questions.some((q) => /twice|duplicate/i.test(q.text)) && raw.questions.some((q) => /same moment|last seat/i.test(q.text)));
  const all = [];
  for (const q of bundle.questions) {
    assert.ok(validCitation(bundle, q), `${q.id} range`);
    assert.ok(q.explanationCitations.length > 0);
    all.push(...q.explanationCitations);
  }
  const ex = raw.exampleFeedback;
  assert.match(ex.label, /Prerecorded example/);
  for (const c of ex.grade.claims) all.push(...c.citations);
  for (const c of all) assert.ok(validCitation(bundle, c), JSON.stringify(c));
  for (const f of ex.report.fileMap) assert.ok(bundle.files.some((x) => x.path === f.file));
  const real = fs.readFileSync(path.join(__dirname, '..', 'sample', 'repo', 'routes', 'registrations.js'), 'utf8').split('\n');
  assert.strictEqual(bundle.files.find((f) => f.path === 'routes/registrations.js').lines[13], real[13]);
  assert.match(bundle.files.find((f) => f.path === 'db/schema.sql').lines[17], /UNIQUE/);
  assert.match(bundle.files.find((f) => f.path === 'routes/registrations.js').lines[13], /transaction/);
});
