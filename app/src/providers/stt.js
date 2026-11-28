'use strict';
// STT provider interface: { enabled, transcribe({buffer, mime, langHint}) -> {transcript, confidence, language, durationSec} }
// Audio is processed in memory only and never written to disk.

const EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };

function createStt(config, fetchImpl = globalThis.fetch) {
  if (config.sttProvider === 'openai' && config.sttKey) {
    return {
      enabled: true,
      async transcribe({ buffer, mime, langHint }) {
        const base = (mime || 'audio/webm').split(';')[0].trim().toLowerCase();
        const form = new FormData();
        form.append('file', new Blob([buffer], { type: base }), `audio.${EXT[base] || 'webm'}`);
        form.append('model', config.sttModel);
        form.append('response_format', 'verbose_json');
        const lang = typeof langHint === 'string' ? langHint.split('-')[0].toLowerCase() : '';
        if (/^[a-z]{2}$/.test(lang)) form.append('language', lang);
        let res;
        try {
          res = await fetchImpl(`${config.sttBaseUrl}/audio/transcriptions`, {
            method: 'POST',
            headers: { authorization: `Bearer ${config.sttKey}` },
            body: form,
            signal: AbortSignal.timeout(60000),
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
function createWispr(config, fetchImpl = globalThis.fetch) {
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
          signal: AbortSignal.timeout(60000),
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

module.exports = { createStt, createWispr, wavDurationSec };
