'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createWispr, wavDurationSec } = require('../src/providers/stt');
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
