// Shared UI pieces used by viva, pitch and the router.
import { h, sleep, icon } from './dom.js';
import { api } from './api.js';
import * as idb from './idb.js';
import { toWav16k } from './wav.js';

/** Panel shown when the mic can't be used. err.code: denied | insecure | nomic | unsupported | mic_error */
export function micErrorPanel(err, retry) {
  const code = err && err.code;
  if (code === 'insecure') {
    return h('section', { class: 'sheet warn', role: 'alert' },
      h('h2', {}, 'Microphone needs HTTPS'),
      h('p', {}, 'Browsers only allow the microphone on secure pages. This page was opened over plain http from another device, for example from your laptop\'s LAN address.'),
      h('p', {}, 'Ask whoever runs the server to start the HTTPS profile with ', h('code', {}, 'docker compose --profile https up'), '. Then open ', h('code', {}, 'https://<computer-ip>'), ' on your phone and accept the certificate warning once.'));
  }
  if (code === 'denied') return denied(retry);
  return h('section', { class: 'sheet warn', role: 'alert' },
    h('h2', {}, code === 'nomic' ? 'No microphone found' : 'Microphone problem'),
    h('p', {}, (err && err.message) || 'Could not start recording.'),
    retry && h('button', { class: 'btn', type: 'button', onclick: retry }, 'Retry'));
}

function denied(retry) {
  return h('section', { class: 'sheet warn', role: 'alert' },
    h('h2', {}, 'Microphone is blocked'),
    h('p', {}, 'Answers are spoken, so the app needs your microphone. On Android Chrome:'),
    h('ol', { class: 'steps' },
      h('li', {}, 'Tap the lock icon (or the tune icon) at the left of the address bar.'),
      h('li', {}, 'Tap Permissions.'),
      h('li', {}, 'Tap Microphone and choose Allow.'),
      h('li', {}, 'Come back here and tap Retry.')),
    retry && h('button', { class: 'btn primary', type: 'button', onclick: retry }, 'Retry'));
}

/** Audio element for a Blob. Returns {el, revoke}. */
export function audioFor(blob) {
  const url = URL.createObjectURL(blob);
  const el = h('audio', { controls: true, src: url, preload: 'metadata', class: 'audio' });
  return { el, revoke: () => URL.revokeObjectURL(url) };
}

/**
 * Transcript confirm step: Play / Re-record / Keep. `attention` highlights the sheet
 * (low confidence, or speech detected but empty transcript).
 */
export function confirmPanel({ transcript, blob, attention, note, onRerecord, onKeep, keepLabel = 'Keep' }) {
  let player = null;
  const play = h('button', { class: 'btn', type: 'button', onclick: () => {
    if (!blob) return;
    if (!player) player = new Audio(URL.createObjectURL(blob));
    player.currentTime = 0; player.play().catch(() => {});
  } }, icon('play'), 'Play');
  const empty = !transcript || !transcript.trim();
  return h('section', { class: 'sheet confirm' + (attention ? ' attention' : ''), 'aria-label': 'Confirm your answer' },
    h('h2', {}, 'Did we hear you right?'),
    h('blockquote', { class: 'transcript' + (empty ? ' empty' : '') }, empty ? 'No words picked up' : transcript),
    note && h('p', { class: 'note' }, note),
    h('div', { class: 'actions' },
      play,
      h('button', { class: 'btn', type: 'button', onclick: () => { if (player) player.pause(); onRerecord(); } }, 'Re-record'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => { if (player) player.pause(); onKeep(); } }, keepLabel)));
}

/**
 * Save the recording locally FIRST, then get a transcript (server STT if available, else live text).
 * Returns {transcript, confidence, source, note}.
 */
export async function captureTranscript({ turnId, blob, kind, lang, liveText, config, repoKey }) {
  try { await idb.saveRecording(turnId, blob, { kind }); } catch { /* storage blocked: continue */ }
  let note = null;
  // Code Viva goes to Wispr or Sarvam when the server has one: they take 16 kHz WAV (Sarvam is split into 30 s
  // pieces on the server), so convert first. The original recording stays in IndexedDB for playback.
  // HR Pitch always uses the server's Whisper.
  const vivaWav = kind === 'viva' && config && (config.wispr || config.sarvam);
  let upload = blob;
  if (vivaWav) {
    try { upload = await toWav16k(blob); } catch { /* conversion failed: send the original, server uses Whisper */ }
  }
  const serverCanTranscribe = config && (config.stt || (upload !== blob && vivaWav));
  if (serverCanTranscribe) {
    await idb.savePending({ turnId, kind, stage: 'transcribe', lang, repoKey });
    try {
      const r = await api.transcribe(turnId, upload, lang, { kind, repoKey });
      await idb.deletePending(turnId);
      if (r && r.available !== false && typeof r.transcript === 'string') {
        return { transcript: r.transcript, confidence: r.confidence || 'high', source: 'server', note };
      }
    } catch { note = 'Could not reach speech-to-text, so this is the live browser transcript.'; }
  }
  return { transcript: liveText || '', confidence: liveText ? 'high' : 'low', source: 'live', note };
}

/** Run a grade call with a pending record so it resumes after reload. */
export async function gradeWithPending(turnId, kind, payload, call) {
  await idb.savePending({ turnId, kind, stage: 'grade', payload });
  const r = await call();
  await idb.deletePending(turnId);
  return r;
}

/** Resume unfinished turns found in IndexedDB. Returns number resumed. Best effort. */
export async function resumePending() {
  const list = await idb.listPending();
  let n = 0;
  for (const p of list) {
    try {
      if (p.stage === 'transcribe') {
        const rec = await idb.getRecording(p.turnId);
        if (rec && rec.blob) await api.transcribe(p.turnId, rec.blob, p.lang, { kind: p.kind, repoKey: p.repoKey }); // server caches transcript
      } else if (p.stage === 'grade' && p.payload) {
        await (p.kind === 'pitch' ? api.pitchGrade(p.turnId, p.payload) : api.grade(p.turnId, p.payload));
      }
      await idb.deletePending(p.turnId); n++;
    } catch { /* leave for next reload */ }
    await sleep(0);
  }
  return n;
}

export const VERDICT_LABEL = {
  correct: 'Correct', partial: 'Partly right', incorrect: 'Not quite', no_answer: 'No answer', unsure: 'Unsure', skipped: 'Skipped',
};
export const STATUS_LABEL = {
  explained: 'Explained', partial: 'Partial', couldnt_explain: 'Couldn\'t explain', unsure: 'Unsure', not_covered: 'Not covered',
  supported: 'Supported', unsupported: 'Unsupported',
};

/** Banner + concept checklist for keyword-method grades (no AI, no score). Returns null for other grades. */
export function keywordPanel(r) {
  if (!r || r.method !== 'keyword') return null;
  const items = (r.claims || []).map((c) => {
    const found = c.status === 'supported';
    return h('li', {}, chip(found ? 'supported' : 'unsure', found ? 'Found' : 'Missing'), h('span', { class: 'claim-text' }, c.text));
  });
  return h('div', { class: 'keyword-check' },
    h('p', { class: 'kw-banner', role: 'note' }, h('strong', {}, r.label || 'Keyword check, not AI grading'), '. It looks for key words only and cannot judge meaning.'),
    items.length ? h('ul', { class: 'claims' }, items) : null);
}

export function chip(kind, text) { return h('span', { class: 'chip ' + kind }, text); }

/** Large verdict line with its status glyph. */
export function verdict(v, label) { return h('p', { class: 'verdict ' + v }, label || VERDICT_LABEL[v] || v); }

/** One claim: status, the claim in plain text, then the lines that back it. */
export function claimItem(c, cites) {
  return h('li', {}, chip(c.status, STATUS_LABEL[c.status] || c.status), h('p', { class: 'claim-text' }, c.text), cites || null);
}
