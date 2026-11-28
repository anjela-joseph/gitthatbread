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

module.exports = { createStt };
