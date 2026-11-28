'use strict';
// STT provider interface: { enabled, transcribe({buffer, mime, langHint}) -> {transcript, confidence, language, durationSec} }
// Audio is processed in memory only and never written to disk.

const EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };

// Per-engine timeouts keep a full Code Viva chain under ~70 s (Wispr 20 s, each Sarvam piece 20 s, STT_* 30 s).
// Tests pass { timeoutMs } so a hanging provider fails in milliseconds.
function createStt(config, fetchImpl = globalThis.fetch, { timeoutMs = 30000 } = {}) {
  if (config.sttProvider === 'openai' && config.sttKey) {
    return {
      enabled: true,
      // `prompt`: words to expect (project terms for Code Viva) so Whisper spells "FastAPI", "psycopg2", file names right.
      async transcribe({ buffer, mime, langHint, prompt = '' }) {
        const base = (mime || 'audio/webm').split(';')[0].trim().toLowerCase();
        const form = new FormData();
        form.append('file', new Blob([buffer], { type: base }), `audio.${EXT[base] || 'webm'}`);
        form.append('model', config.sttModel);
        form.append('response_format', 'verbose_json');
        const lang = typeof langHint === 'string' ? langHint.split('-')[0].toLowerCase() : '';
        if (/^[a-z]{2}$/.test(lang)) form.append('language', lang);
        if (typeof prompt === 'string' && prompt.trim()) form.append('prompt', prompt.trim().slice(0, 600));
        let res;
        try {
          res = await fetchImpl(`${config.sttBaseUrl}/audio/transcriptions`, {
            method: 'POST',
            headers: { authorization: `Bearer ${config.sttKey}` },
            body: form,
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (e) {
          const err = new Error(e && e.name === 'TimeoutError' ? 'Speech service timed out' : 'Speech service unreachable');
          err.code = 'stt_error';
          throw err;
        }
        if (!res.ok) {
          const err = new Error(`Speech service returned HTTP ${res.status}`);
          err.code = 'stt_error';
          throw err;
        }
        const data = await res.json();
        const transcript = String(data.text || '').trim();
        const segs = Array.isArray(data.segments) ? data.segments : [];
        let confidence = 'high';
        if (!transcript) confidence = 'low';
        else if (segs.length) {
          const avg = segs.reduce((a, s) => a + (typeof s.avg_logprob === 'number' ? s.avg_logprob : 0), 0) / segs.length;
          const noSpeech = segs.reduce((a, s) => Math.max(a, typeof s.no_speech_prob === 'number' ? s.no_speech_prob : 0), 0);
          if (avg < -0.7 || noSpeech > 0.6) confidence = 'low';
        }
        const durationSec = Number.isFinite(data.duration) ? data.duration : Math.min(90, Math.max(1, buffer.length / 12000));
        return { transcript, confidence, language: data.language || lang || 'unknown', durationSec };
      },
    };
  }
  return { enabled: false, async transcribe() { const e = new Error('STT not configured'); e.code = 'stt_unavailable'; throw e; } };
}

/** Seconds of audio in a PCM WAV buffer (byte rate from the header); rough estimate for anything else. */
function wavDurationSec(buf) {
  if (buf.length >= 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    const byteRate = buf.readUInt32LE(28);
    if (byteRate > 0) return Math.max(0.1, (buf.length - 44) / byteRate);
  }
  return Math.min(90, Math.max(1, buf.length / 32000));
}

/**
 * Wispr Flow (https://api-docs.wisprflow.ai): used for Code Viva answers only. Takes base64 16 kHz PCM WAV.
 * `dictionary` carries project terms (stack, file names) so technical words are spelled right.
 * Flow cleans speech (drops fillers, applies self-corrections), which is why HR Pitch stays on Whisper.
 */
function createWispr(config, fetchImpl = globalThis.fetch, { timeoutMs = 20000 } = {}) {
  if (!config.wisprKey) {
    return { enabled: false, async transcribe() { const e = new Error('Wispr not configured'); e.code = 'stt_unavailable'; throw e; } };
  }
  return {
    enabled: true,
    async transcribe({ buffer, langHint, dictionary = [] }) {
      const lang = typeof langHint === 'string' ? langHint.split('-')[0].toLowerCase() : '';
      const body = {
        audio: buffer.toString('base64'),
        language: /^[a-z]{2}$/.test(lang) ? [lang] : [],
        context: { app: { type: 'other' }, dictionary_context: dictionary.slice(0, 60) },
      };
      let res;
      try {
        res = await fetchImpl(`${config.wisprBaseUrl}/api`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${config.wisprKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const err = new Error(e && e.name === 'TimeoutError' ? 'Wispr timed out' : 'Wispr unreachable');
        err.code = 'stt_error';
        throw err;
      }
      if (!res.ok) {
        const err = new Error(`Wispr returned HTTP ${res.status}`);
        err.code = 'stt_error'; err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const transcript = String((data && data.text) || '').trim();
      return { transcript, confidence: transcript ? 'high' : 'low', language: (data && data.detected_language) || lang || 'unknown', durationSec: wavDurationSec(buffer) };
    },
  };
}

// ---------- WAV helpers (PCM16 from the browser's converter) ----------
function parseWav(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12; let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4); const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), byteRate: buf.readUInt32LE(off + 16), block: buf.readUInt16LE(off + 20), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') return fmt ? { ...fmt, start: off + 8, end: Math.min(buf.length, off + 8 + size) } : null;
    off += 8 + size + (size % 2);
  }
  return null;
}

function wavFrom(pcm, w) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(w.channels, 22); h.writeUInt32LE(w.rate, 24); h.writeUInt32LE(w.byteRate, 28);
  h.writeUInt16LE(w.block, 32); h.writeUInt16LE(w.bits, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Quietest 100 ms frame between `from` and `to` (byte offsets): cutting there avoids splitting a word. */
function quietestCut(buf, w, from, to) {
  const frame = Math.max(w.block, Math.floor((w.byteRate * 0.1) / w.block) * w.block);
  let best = to; let bestEnergy = Infinity;
  for (let s = from - ((from - w.start) % w.block); s + frame <= to; s += frame) {
    let e = 0;
    for (let i = s; i + 1 < s + frame; i += w.block) { const v = buf.readInt16LE(i); e += v * v; }
    if (e < bestEnergy) { bestEnergy = e; best = s + frame; }
  }
  return best;
}

/** Split a PCM WAV into pieces of at most maxSec, cutting at a pause near each limit. Non-WAV input is returned whole. */
function splitWav(buf, maxSec = 29) {
  const w = parseWav(buf);
  if (!w || !w.byteRate || !w.block) return [buf];
  const maxBytes = Math.floor((maxSec * w.byteRate) / w.block) * w.block;
  if (w.end - w.start <= maxBytes) return [buf];
  const out = [];
  for (let pos = w.start; pos < w.end;) {
    let cut = Math.min(w.end, pos + maxBytes);
    if (cut < w.end && w.bits === 16) cut = quietestCut(buf, w, pos + Math.floor(maxBytes * 0.75), cut);
    out.push(wavFrom(buf.subarray(pos, cut), w));
    pos = cut;
  }
  return out;
}

/**
 * Sarvam AI (https://docs.sarvam.ai), Code Viva only: Saaras model, built for Indian accents and code-mixed
 * Hinglish, Hindi, Tamil, Malayalam. Its REST API takes at most 30 s per request, so longer WAV answers are split
 * at pauses and sent together. `dictionary` becomes Sarvam keyterms (up to 50).
 */
function createSarvam(config, fetchImpl = globalThis.fetch, { timeoutMs = 20000 } = {}) {
  if (!config.sarvamKey) {
    return { enabled: false, async transcribe() { const e = new Error('Sarvam not configured'); e.code = 'stt_unavailable'; throw e; } };
  }
  const fail = (msg, status) => { const e = new Error(msg); e.code = 'stt_error'; if (status) e.status = status; return e; };
  return {
    enabled: true,
    async transcribe({ buffer, langHint, dictionary = [] }) {
      const lang = /^[a-z]{2,3}-IN$/.test(String(langHint || '')) ? langHint : 'unknown';
      const terms = dictionary.slice(0, 50);
      const send = (chunk, withTerms) => {
        const form = new FormData();
        form.append('file', new Blob([chunk], { type: 'audio/wav' }), 'answer.wav');
        form.append('model', config.sarvamModel);
        form.append('mode', 'transcribe');
        form.append('language_code', lang);
        if (withTerms) for (const t of terms) form.append('keyterms', t);
        return fetchImpl(`${config.sarvamBaseUrl}/speech-to-text`, {
          method: 'POST', headers: { 'api-subscription-key': config.sarvamKey }, body: form, signal: AbortSignal.timeout(timeoutMs),
        });
      };
      const one = async (chunk) => {
        let res;
        try {
          res = await send(chunk, terms.length > 0);
          if ((res.status === 400 || res.status === 422) && terms.length) res = await send(chunk, false); // keyterms not accepted: plain request
        } catch (e) {
          throw fail(e && e.name === 'TimeoutError' ? 'Sarvam timed out' : 'Sarvam unreachable');
        }
        if (!res.ok) throw fail(`Sarvam returned HTTP ${res.status}`, res.status);
        const d = await res.json();
        return { text: String((d && d.transcript) || '').trim(), language: d && d.language_code };
      };
      const parts = await Promise.all(splitWav(buffer, 29).map(one));
      const transcript = parts.map((p) => p.text).filter(Boolean).join(' ');
      const language = (parts.find((p) => p.language) || {}).language || lang;
      return { transcript, confidence: transcript ? 'high' : 'low', language, durationSec: wavDurationSec(buffer) };
    },
  };
}

module.exports = { createStt, createWispr, createSarvam, wavDurationSec, splitWav, parseWav };
