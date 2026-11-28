// HR Pitch: 15 or 30 second spoken pitch with measured (keyless) delivery stats and optional LLM feedback.
import { h, mount, clear, say, uuid, errorText } from './dom.js';
import { api } from './api.js';
import { Recorder } from './recorder.js';
import { LiveSTT, LANGS } from './stt-live.js';
import * as tts from './tts.js';
import { micErrorPanel, confirmPanel, captureTranscript, gradeWithPending, chip } from './ui.js';

export const PITCH_PROMPT = 'Who is your project for, and how does it help them?';

const FILLERS = ['um', 'uh', 'like', 'basically', 'actually', 'you know', 'matlab', 'toh', 'na'];
const JARGON = ['api', 'apis', 'backend', 'frontend', 'rest', 'restful', 'database', 'schema', 'endpoint', 'endpoints', 'framework', 'deploy', 'deployment',
  'microservice', 'microservices', 'jwt', 'crud', 'middleware', 'orm', 'sql', 'nosql', 'docker', 'kubernetes', 'async', 'asynchronous', 'oauth',
  'authentication', 'authorization', 'webhook', 'cache', 'caching', 'latency', 'throughput', 'scalable', 'scalability', 'repository', 'algorithm',
  'architecture', 'json', 'query', 'server', 'client', 'stack', 'pipeline', 'ci/cd', 'mvc', 'regex'];

/** Deterministic delivery stats (same logic as the server's analyzeText). No score is derived from it. */
export function analyzeText(text, durationSec) {
  const t = (text || '').toLowerCase();
  const words = t.match(/[\p{L}\p{M}\p{N}'/]+/gu) || [];
  const fillers = [];
  for (const f of FILLERS) {
    const re = new RegExp(`(^|[^\\p{L}])${f}(?=$|[^\\p{L}])`, 'gu');
    const n = (t.match(re) || []).length;
    if (n) fillers.push({ word: f, count: n });
  }
  const jargon = [...new Set(words.filter((w) => JARGON.includes(w)))];
  const wpm = durationSec > 0 ? Math.round(words.length / (durationSec / 60)) : 0;
  return { words: words.length, wpm, fillers, fillerTotal: fillers.reduce((a, b) => a + b.count, 0), jargon };
}

export function runPitch({ root, config, state, go }) {
  let alive = true; let rec = null; let live = null; let liveText = '';
  let windowSec = 15; let cued = false;
  const attempts = state.attempts || (state.attempts = []);

  const stage = h('div', { class: 'stage' });
  const attemptsBox = h('section', { class: 'card' });
  const compareBox = h('div', {});
  const canvas = h('canvas', { class: 'wave', 'aria-hidden': 'true' });
  const picks = new Set();

  mount(root, h('div', { class: 'pitch' },
    h('h1', {}, 'HR pitch practice'),
    h('p', { class: 'muted' }, 'Short, clear, no jargon. You will hear: ', h('em', {}, `"${PITCH_PROMPT}"`)),
    stage, attemptsBox, compareBox));
  renderAttempts();
  home();

  // ---- screens ----
  function home() {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Pitch length' },
      [15, 30].map((s) => h('button', { class: 'btn' + (s === windowSec ? ' primary' : ''), type: 'button', 'aria-pressed': s === windowSec ? 'true' : 'false', onclick: () => { windowSec = s; home(); } }, `${s} seconds`)));
    const langSel = h('select', { 'aria-label': 'Speech language', onchange: (e) => { state.lang = e.target.value; } },
      LANGS.map(([v, t]) => h('option', { value: v, selected: v === state.lang }, t)));
    mount(stage, h('section', { class: 'card' }, seg, h('label', { class: 'field' }, 'Language ', langSel),
      h('button', { class: 'btn primary big', type: 'button', onclick: start }, 'Start')));
  }

  async function start() {
    if (!alive) return;
    cued = false; liveText = '';
    mount(stage, h('section', { class: 'card center' }, h('p', { class: 'big-q' }, PITCH_PROMPT), h('p', { class: 'muted' }, 'Listen, then get ready…')));
    say(PITCH_PROMPT);
    await tts.speak(PITCH_PROMPT);
    if (!alive) return;

    const timer = h('div', { class: 'timer', 'aria-hidden': 'true' }, `0 / ${windowSec} s`);
    rec = new Recorder({
      canvas, maxSec: windowSec, vadStop: false, initialSilenceMs: 0, countdownFrom: 0,
      onTick: (el) => onTick(el, timer),
      onStop: (res) => onRecorded(res),
    });
    try { await rec.prepare(); } catch (e) { rec = null; mount(stage, micErrorPanel(e, start)); say('Microphone unavailable'); return; }
    if (!alive) { rec.cancel(); return; }

    // 3-2-1, then recording and timer start together
    const big = h('div', { class: 'bignum', 'aria-hidden': 'true' });
    mount(stage, h('section', { class: 'card center' }, big, h('p', { class: 'muted' }, 'Get ready')));
    for (const n of [3, 2, 1]) {
      if (!alive) return;
      big.textContent = n; say(String(n)); tts.beep(660, 90);
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!alive) { rec.cancel(); return; }
    live = new LiveSTT((fin, interim) => { liveText = (fin + ' ' + interim).trim(); });
    live.start(state.lang);
    rec.begin(); tts.beep(988, 120); say('Go');
    mount(stage, h('section', { class: 'card center' }, timer, canvas,
      h('button', { class: 'btn primary big', type: 'button', onclick: () => rec && rec.stop('tap') }, 'Stop')));
  }

  /** Soft beep + "5 seconds" spoken cue at limit-5 (mic paused so the cue isn't treated as speech). */
  function onTick(elapsed, timer) {
    timer.textContent = `${Math.min(windowSec, Math.floor(elapsed))} / ${windowSec} s`;
    if (!cued && elapsed >= windowSec - 5 && windowSec > 5) {
      cued = true; tts.beep(740, 120);
      tts.speak('5 seconds', { rate: 1.1 });
      say('5 seconds left');
    }
  }

  async function onRecorded({ blob, durationSec }) {
    const spoken = live ? live.stop() : '';
    live = null; rec = null;
    if (!alive) return;
    mount(stage, h('p', { class: 'muted' }, 'Transcribing…'));
    const turnId = uuid();
    const cap = await captureTranscript({ turnId, blob, kind: 'pitch', lang: state.lang, liveText: spoken || liveText, config });
    if (!alive) return;
    const empty = !cap.transcript.trim();
    mount(stage, confirmPanel({
      transcript: cap.transcript, blob, attention: empty || cap.confidence === 'low',
      note: [cap.note, empty ? 'No words were picked up. Re-record, or keep to see timing only.' : (cap.confidence === 'low' ? 'We may have misheard. Play it back to check.' : '')].filter(Boolean).join(' '),
      onRerecord: home,
      onKeep: () => keep(turnId, cap.transcript, durationSec),
    }));
    say('Check your transcript, then Keep or Re-record.');
  }

  async function keep(turnId, transcript, durationSec) {
    const analysis = analyzeText(transcript, durationSec);
    const attempt = { n: attempts.length + 1, turnId, windowSec, durationSec, transcript, analysis, llm: null };
    attempts.push(attempt);
    renderResult(attempt);
    renderAttempts();
    if (config.llm && transcript.trim()) {
      const payload = { transcript, durationSec: Math.round(durationSec * 10) / 10, windowSec };
      try {
        const r = await gradeWithPending(turnId, 'pitch', payload, () => api.pitchGrade(turnId, payload));
        if (r && r.available !== false) { attempt.llm = r; if (alive) { renderResult(attempt); renderAttempts(); } }
      } catch (e) { if (alive) stage.append(h('p', { class: 'note' }, 'AI feedback failed: ' + errorText(e))); }
    }
  }

  function renderResult(a) {
    const m = a.analysis; const l = a.llm;
    mount(stage, h('section', { class: 'card result' },
      h('h2', {}, `Attempt ${a.n}`),
      h('p', { class: 'muted small' }, 'Measured from your transcript. This is not a score.'),
      h('dl', { class: 'stats' },
        h('div', {}, h('dt', {}, 'Duration'), h('dd', {}, `${a.durationSec.toFixed(1)} s of ${a.windowSec} s`)),
        h('div', {}, h('dt', {}, 'Pace'), h('dd', {}, m.words ? `${m.wpm} words/min` : 'n/a')),
        h('div', {}, h('dt', {}, 'Fillers'), h('dd', {}, m.fillers.length ? m.fillers.map((f) => `${f.word} ×${f.count}`).join(', ') : 'none found')),
        h('div', {}, h('dt', {}, 'Jargon'), h('dd', {}, m.jargon.length ? m.jargon.join(', ') : 'none found'))),
      l ? llmBlock(l) : (config.llm ? h('p', { class: 'muted' }, 'Getting AI feedback…') : h('p', { class: 'muted' }, 'AI feedback is off, so you only get the measured stats above. Compare attempts below to see if you improved.')),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: home }, 'Try again'),
        h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Done'))));
    say(`Attempt ${a.n} measured.`);
  }

  function llmBlock(l) {
    const gap = (k, t) => h('li', {}, chip(l.gaps && l.gaps[k] ? 'explained' : 'couldnt_explain', l.gaps && l.gaps[k] ? 'Covered' : 'Missing'), ' ', t);
    const list = (xs) => h('ul', {}, (xs || []).map((x) => h('li', {}, x)));
    return h('div', { class: 'llm' },
      h('p', { class: 'score' }, h('strong', {}, String(l.score)), ' / 100'),
      h('h3', {}, `Clarity: ${l.clarity ? l.clarity.score : '?'}`), list(l.clarity && l.clarity.reasons),
      h('h3', {}, `Delivery: ${l.delivery ? l.delivery.score : '?'}`), list(l.delivery && l.delivery.reasons),
      h('h3', {}, 'Problem / Action / Result'),
      h('ul', { class: 'gaps' }, gap('problem', 'Problem'), gap('action', 'Action'), gap('result', 'Result')),
      l.unsupportedClaims && l.unsupportedClaims.length ? h('div', {}, h('h3', {}, 'Claims without evidence'), list(l.unsupportedClaims)) : null,
      l.rewrite ? h('div', {}, h('h3', {}, 'A tighter version'), h('p', { class: 'rewrite' }, l.rewrite),
        h('button', { class: 'btn', type: 'button', onclick: () => tts.speak(l.rewrite) }, 'Read aloud')) : null);
  }

  // ---- attempts + side-by-side compare ----
  function renderAttempts() {
    if (!attempts.length) { mount(attemptsBox, h('h2', {}, 'Attempts'), h('p', { class: 'muted' }, 'Your attempts will show up here. Pick any two to compare.')); return; }
    mount(attemptsBox, h('h2', {}, 'Attempts'),
      h('ul', { class: 'attempts' }, attempts.map((a) => h('li', {},
        h('label', { class: 'pick' },
          h('input', { type: 'checkbox', checked: picks.has(a.n), onchange: (e) => { e.target.checked ? picks.add(a.n) : picks.delete(a.n); renderCompare(); } }),
          ` Attempt ${a.n}: ${a.windowSec} s, ${a.analysis.wpm} wpm, ${a.analysis.fillerTotal} fillers${a.llm ? `, ${a.llm.score}/100` : ''}`)))),
      h('p', { class: 'muted small' }, 'Tick two attempts to compare them side by side.'));
    renderCompare();
  }

  function renderCompare() {
    const sel = attempts.filter((a) => picks.has(a.n)).slice(-2);
    if (sel.length !== 2) { clear(compareBox); return; }
    const col = (a) => h('div', { class: 'cmpcol' }, h('h3', {}, `Attempt ${a.n}`),
      h('p', {}, `${a.durationSec.toFixed(1)} s, ${a.analysis.wpm} wpm`),
      h('p', {}, `Fillers: ${a.analysis.fillerTotal}`), h('p', {}, `Jargon: ${a.analysis.jargon.length ? a.analysis.jargon.join(', ') : 'none'}`),
      a.llm ? h('p', {}, `Score ${a.llm.score}/100`) : null,
      h('blockquote', { class: 'transcript' }, a.transcript || '(empty)'));
    mount(compareBox, h('section', { class: 'card' }, h('h2', {}, 'Side by side'), h('div', { class: 'cmp' }, sel.map(col))));
  }

  return function cleanup() {
    alive = false; if (rec) rec.cancel(); if (live) live.stop(); tts.cancel();
  };
}
