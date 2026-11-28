'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createWispr, createSarvam, createStt, wavDurationSec } = require('../src/providers/stt');
const { startServer } = require('./helpers');

function wav(seconds = 1, rate = 16000) {
  const n = Math.round(seconds * rate); const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}

test('Wispr provider: request shape and response mapping', async () => {
  assert.strictEqual(createWispr({}).enabled, false);
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ text: ' It uses FastAPI. ', detected_language: 'en' }), { status: 200 }); };
  const w = createWispr({ wisprKey: 'k', wisprBaseUrl: 'https://wispr.test/api/v1/dash' }, fetchImpl);
  const audio = wav(2);
  const r = await w.transcribe({ buffer: audio, langHint: 'en-IN', dictionary: ['FastAPI', 'brain.py'] });
  assert.strictEqual(seen.url, 'https://wispr.test/api/v1/dash/api');
  assert.strictEqual(seen.init.headers.authorization, 'Bearer k');
  assert.deepStrictEqual(Buffer.from(seen.body.audio, 'base64'), audio);
  assert.deepStrictEqual(seen.body.language, ['en']);
  assert.deepStrictEqual(seen.body.context.dictionary_context, ['FastAPI', 'brain.py']);
  assert.deepStrictEqual(r, { transcript: 'It uses FastAPI.', confidence: 'high', language: 'en', durationSec: 2 });
  assert.strictEqual(wavDurationSec(wav(1.5)), 1.5);

  const failing = createWispr({ wisprKey: 'k', wisprBaseUrl: 'https://w' }, async () => new Response('{}', { status: 401 }));
  await assert.rejects(failing.transcribe({ buffer: audio }), (e) => e.code === 'stt_error' && e.status === 401);
});

test('speech routing: Code Viva WAV -> Wispr with project terms, HR Pitch -> Whisper, Wispr failure falls back', async () => {
  const calls = [];
  let wisprFails = false;
  const stt = { enabled: true, async transcribe({ mime }) { calls.push(['whisper', mime]); return { transcript: 'from whisper', confidence: 'high', language: 'en', durationSec: 2 }; } };
  const wispr = { enabled: true, async transcribe({ dictionary }) { calls.push(['wispr', dictionary]); if (wisprFails) throw new Error('down'); return { transcript: 'from wispr', confidence: 'high', language: 'en', durationSec: 2 }; } };
  const s = await startServer({ stt, wispr });
  try {
    const c = s.client();
    assert.strictEqual((await c('GET', '/api/config')).data.wispr, true);
    const repoKey = (await c('GET', '/api/sample')).data.repoKey;
    const send = (id, type, kind, extra = {}) => c('POST', `/api/turns/${id}/transcribe`, { body: type === 'audio/wav' ? wav(1) : Buffer.alloc(4000, 1), headers: { 'content-type': type, 'x-turn-kind': kind, ...extra } });

    const viva = await send('v1', 'audio/wav', 'viva', { 'x-repo-key': repoKey });
    assert.strictEqual(viva.data.engine, 'wispr');
    assert.strictEqual(viva.data.transcript, 'from wispr');
    assert.ok(calls[0][1].includes('registrations.js'), 'project terms reach Wispr');

    assert.strictEqual((await send('p1', 'audio/wav', 'pitch')).data.engine, 'whisper');
    assert.strictEqual((await send('v2', 'audio/webm', 'viva')).data.engine, 'whisper'); // Wispr only takes WAV
    wisprFails = true;
    const fb = await send('v3', 'audio/wav', 'viva');
    assert.deepStrictEqual([fb.data.engine, fb.data.transcript], ['whisper', 'from whisper']);
  } finally { await s.close(); }
});

test('splitWav: long answers become pieces of at most 29 s, cut at a pause, nothing lost', () => {
  const { splitWav } = require('../src/providers/stt');
  const rate = 16000; const secs = 70; const b = wav(secs, rate);
  for (let i = 0; i < rate * secs; i++) {
    const t = i / rate; const silent = (t >= 25 && t < 26) || (t >= 52 && t < 53);
    b.writeInt16LE(silent ? 0 : Math.round(Math.sin(i / 5) * 8000), 44 + i * 2);
  }
  const parts = splitWav(b, 29);
  assert.strictEqual(parts.length, 3);
  for (const p of parts) assert.ok(wavDurationSec(p) <= 29.001, String(wavDurationSec(p)));
  const first = wavDurationSec(parts[0]);
  assert.ok(first >= 25 && first <= 26, `first cut inside the 25-26 s pause, got ${first}`);
  assert.strictEqual(parts.reduce((a, p) => a + (p.length - 44), 0), rate * secs * 2);
  assert.strictEqual(splitWav(wav(10)).length, 1);
  assert.strictEqual(splitWav(Buffer.from('not a wav')).length, 1);
});

test('Sarvam provider: model, language, keyterms with fallback, 30 s pieces joined in order', async () => {
  const { createSarvam } = require('../src/providers/stt');
  assert.strictEqual(createSarvam({}).enabled, false);
  const calls = [];
  const fetchImpl = async (url, init) => {
    const f = init.body; const terms = f.getAll('keyterms'); const file = f.get('file');
    calls.push({ url, key: init.headers['api-subscription-key'], lang: f.get('language_code'), model: f.get('model'), mode: f.get('mode'), terms });
    if (terms.length) return new Response('{"detail":"keyterms not supported"}', { status: 422 });
    return new Response(JSON.stringify({ transcript: `${Math.round((file.size - 44) / 32000)}s`, language_code: 'en-IN' }), { status: 200 });
  };
  const s = createSarvam({ sarvamKey: 'sk', sarvamBaseUrl: 'https://sarvam.test', sarvamModel: 'saaras:v4' }, fetchImpl);
  const r = await s.transcribe({ buffer: wav(40), langHint: 'en-IN', dictionary: ['FastAPI', 'brain.py'] });
  assert.strictEqual(calls.length, 4); // 2 pieces x (with keyterms -> 422 -> without)
  assert.ok(calls.every((c) => c.url === 'https://sarvam.test/speech-to-text' && c.key === 'sk' && c.lang === 'en-IN' && c.model === 'saaras:v4' && c.mode === 'transcribe'));
  assert.deepStrictEqual(calls.filter((c) => c.terms.length).map((c) => c.terms), [['FastAPI', 'brain.py'], ['FastAPI', 'brain.py']]);
  const [a, b] = r.transcript.split(' ').map((x) => parseInt(x, 10));
  assert.ok(a + b === 40 && a <= 29 && b <= 29, r.transcript);
  assert.deepStrictEqual([r.language, r.durationSec, r.confidence], ['en-IN', 40, 'high']);
  const auto = createSarvam({ sarvamKey: 'sk', sarvamBaseUrl: 'https://s', sarvamModel: 'm' }, async (u, init) => { calls.push(init.body.get('language_code')); return new Response('{"transcript":"x"}', { status: 200 }); });
  await auto.transcribe({ buffer: wav(1), langHint: 'xx' });
  assert.strictEqual(calls[calls.length - 1], 'unknown');
});

test('speech routing: Sarvam for Code Viva WAV when Wispr is off; Whisper hint carries project terms for Viva only', async () => {
  const prompts = [];
  const stt = { enabled: true, async transcribe({ prompt }) { prompts.push(prompt); return { transcript: 'from whisper', confidence: 'high', language: 'en', durationSec: 2 }; } };
  const sarvam = { enabled: true, async transcribe() { return { transcript: 'from sarvam', confidence: 'high', language: 'en-IN', durationSec: 2 }; } };
  const s = await startServer({ stt, sarvam });
  try {
    const c = s.client();
    const cfg = (await c('GET', '/api/config')).data;
    assert.deepStrictEqual([cfg.sarvam, cfg.wispr], [true, false]);
    const repoKey = (await c('GET', '/api/sample')).data.repoKey;
    const send = (id, type, kind, extra = {}) => c('POST', `/api/turns/${id}/transcribe`, { body: type === 'audio/wav' ? wav(1) : Buffer.alloc(4000, 1), headers: { 'content-type': type, 'x-turn-kind': kind, ...extra } });
    assert.strictEqual((await send('s1', 'audio/wav', 'viva', { 'x-repo-key': repoKey })).data.engine, 'sarvam');
    assert.strictEqual((await send('s2', 'audio/webm', 'viva', { 'x-repo-key': repoKey })).data.engine, 'whisper');
    assert.match(prompts[0], /registrations\.js/);
    await send('s3', 'audio/webm', 'pitch', { 'x-repo-key': repoKey });
    assert.strictEqual(prompts[1], '', 'HR Pitch gets no hint');
  } finally { await s.close(); }
});

test('speech providers give up at their timeout instead of hanging (Wispr, Sarvam per piece, STT_*)', async () => {
  // A provider that never answers, but honours the abort signal like real fetch does.
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const cfg = { wisprKey: 'k', wisprBaseUrl: 'https://w.example', sarvamKey: 'k', sarvamBaseUrl: 'https://s.example', sarvamModel: 'saaras:v4',
    sttProvider: 'openai', sttKey: 'k', sttBaseUrl: 'https://o.example', sttModel: 'whisper-1' };
  const engines = [
    ['Wispr', createWispr(cfg, hang, { timeoutMs: 50 })],
    ['Sarvam', createSarvam(cfg, hang, { timeoutMs: 50 })],
    ['Speech service', createStt(cfg, hang, { timeoutMs: 50 })],
  ];
  for (const [name, provider] of engines) {
    const t0 = Date.now();
    await assert.rejects(provider.transcribe({ buffer: wav(2), mime: 'audio/wav', langHint: 'en-IN' }), (e) => {
      assert.match(e.message, new RegExp(`${name} timed out`));
      return true;
    });
    assert.ok(Date.now() - t0 < 1000, `${name} gave up quickly`);
  }
});
