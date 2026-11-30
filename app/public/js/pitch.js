// HR Pitch: 15 or 30 second spoken pitch with measured (keyless) delivery stats and optional LLM feedback.
import { h, mount, clear, say, uuid, errorText, icon } from './dom.js';
import { api } from './api.js';
import { Recorder } from './recorder.js';
import { LiveSTT, LANGS } from './stt-live.js';
import * as tts from './tts.js';
import { micErrorPanel, confirmPanel, captureTranscript, gradeWithPending, chip } from './ui.js';
import { countUp } from './components.js';
import { createInterviewer } from './interviewer.js';
import { segment } from './islands.js';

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
  let unseg = null; // dispose() of the length switch's RubberSegment island
  let iv = null; // on-screen interviewer; null until its clips load (or when none are installed)
  const attempts = state.attempts || (state.attempts = []);

  const ivSlot = h('div', { class: 'iv-slot' });
  const stage = h('div', { class: 'stage' });
  const attemptsBox = h('section', { class: 'sheet' });
  const compareBox = h('div', {});
  const canvas = h('canvas', { class: 'wave', 'aria-hidden': 'true' });
  const picks = new Set();

  mount(root, h('div', { class: 'pitch' },
    h('h1', { class: 'page-title' }, 'HR pitch'),
    ivSlot,
    h('section', { class: 'q-card', 'aria-label': 'The question' },
      h('p', { class: 'q-kicker' }, icon('speaker'), 'You will be asked'),
      h('p', { class: 'question' }, PITCH_PROMPT),
      h('p', { class: 'muted' }, 'Keep it short and plain: who it helps, what you built, and what changed for them.')),
    stage, attemptsBox, compareBox));
  renderAttempts();
  home();
  createInterviewer().then((x) => {
    if (!x) return;
    if (!alive) { x.destroy(); return; }
    iv = x; ivSlot.append(x.el);
  });

  // ---- screens ----
  function home() {
    if (unseg) { unseg(); unseg = null; }
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Pitch length' },
      [15, 30].map((s) => h('button', { class: 'seg-btn' + (s === windowSec ? ' on' : ''), type: 'button', 'aria-pressed': s === windowSec ? 'true' : 'false', onclick: () => { windowSec = s; home(); } }, `${s} seconds`)));
    const segWrap = h('div', { class: 'seg-wrap' }, seg);
    // React Bits RubberSegment: the highlight slides between 15 and 30 seconds. Nothing else on this
    // screen depends on the length, so a pick only records it.
    unseg = segment(segWrap, { items: [15, 30].map((s) => ({ value: s, label: `${s} seconds` })), value: windowSec, label: 'Pitch length',
      onChange: (s) => { windowSec = s; } });
    const langSel = h('select', { id: 'pitch-lang', onchange: (e) => { state.lang = e.target.value; } },
      LANGS.map(([v, t]) => h('option', { value: v, selected: v === state.lang }, t)));
    mount(stage, h('section', { class: 'sheet' },
      h('div', { class: 'field' }, h('span', { class: 'field-label', id: 'pitch-len' }, 'Length'), segWrap),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'pitch-lang' }, 'Language you will speak'), langSel),
      h('button', { class: 'btn primary big loaf wide', type: 'button', onclick: start }, icon('mic'), 'Start')));
    seg.setAttribute('aria-labelledby', 'pitch-len');
  }

  async function start() {
    if (!alive) return;
    cued = false; liveText = '';
    if (iv) return startLive();
    mount(stage, h('section', { class: 'sheet stage-center' }, h('p', { class: 'muted' }, 'Listen to the question, then get ready.')));
    say(PITCH_PROMPT);
    await tts.speak(PITCH_PROMPT);
    if (!alive) return;

    const timer = h('div', { class: 'timer', 'aria-hidden': 'true' }, '0', h('small', {}, ` / ${windowSec} s`));
    rec = new Recorder({
      canvas, maxSec: windowSec, vadStop: false, initialSilenceMs: 0, countdownFrom: 0,
      onTick: (el) => onTick(el, timer),
      onStop: (res) => onRecorded(res),
    });
    try { await rec.prepare(); } catch (e) { rec = null; mount(stage, micErrorPanel(e, start)); say('Microphone unavailable'); return; }
    if (!alive) { rec.cancel(); return; }

    // 3-2-1, then recording and timer start together
    const big = h('div', { class: 'bignum', 'aria-hidden': 'true' });
    mount(stage, h('section', { class: 'sheet stage-center' }, big, h('p', { class: 'muted' }, 'Get ready')));
    for (const n of [3, 2, 1]) {
      if (!alive) return;
      big.textContent = n; say(String(n)); tts.beep(660, 90);
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!alive) { rec.cancel(); return; }
    live = new LiveSTT((fin, interim) => { liveText = (fin + ' ' + interim).trim(); });
    live.start(state.lang);
    rec.begin(); tts.beep(988, 120); say('Go');
    mount(stage, h('section', { class: 'sheet stage-center' }, timer, canvas,
      h('button', { class: 'btn rec big', type: 'button', onclick: () => rec && rec.stop('tap') }, icon('stop'), 'Stop')));
  }

  /**
   * Interview mode (when interviewer clips are installed): a video call. The interviewer is the main tile; the
   * student's own camera is a small self-view, shown only on this screen (never recorded or sent). She asks the
   * question in her recorded voice (computer voice only if there is no question clip), then listens while the
   * student answers. Captions, an answer timer and call controls (camera, captions, end) sit around the tiles.
   */
  let liveUi = null; let cam = null; let answering = false;
  const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

  async function startLive() {
    answering = false;
    const ivName = iv.name || 'Priya';
    const timer = h('div', { class: 'call-timer', 'aria-hidden': 'true' }, `${clock(0)} / ${clock(windowSec)}`);
    const note = h('p', { class: 'call-note', 'aria-hidden': 'true' });
    const caption = h('p', { class: 'call-caption', 'aria-hidden': 'true' });
    const bars = () => h('span', { class: 'call-bars', 'aria-hidden': 'true' }, h('i', {}), h('i', {}), h('i', {}));
    const mainTile = h('div', { class: 'call-tile call-main' }, iv.el, note,
      h('span', { class: 'call-label' }, bars(), `${ivName} · ${iv.role || 'HR interviewer'}`));
    const camVideo = h('video', { class: 'call-cam', muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true' });
    camVideo.muted = true;
    const selfTile = h('div', { class: 'call-tile call-self no-cam' }, camVideo,
      h('div', { class: 'call-avatar', 'aria-hidden': 'true' }, 'You'), h('span', { class: 'call-label' }, bars(), 'You'));
    const micDot = h('span', { class: 'call-btn call-mic', 'aria-hidden': 'true' }, icon('mic'));
    const camBtn = h('button', { class: 'call-btn', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Camera self-view', onclick: () => (cam ? stopCam() : startCam()) },
      icon('camera', 'icon i-on'), icon('camoff', 'icon i-off'));
    const ccBtn = h('button', { class: 'call-btn', type: 'button', 'aria-pressed': 'true', 'aria-label': 'Captions', onclick: () => toggleCaptions() }, icon('captions'));
    const endBtn = h('button', { class: 'call-btn call-end', type: 'button', 'aria-label': 'Leave the interview', onclick: () => endCall() }, icon('hangup'));
    const overlay = h('div', { class: 'iv-live call', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Interview call' },
      h('div', { class: 'call-top' },
        h('div', { class: 'call-title' }, h('strong', {}, 'HR interview'), h('span', {}, 'Campus placement · practice round')), timer),
      h('div', { class: 'call-stage' }, mainTile, selfTile),
      caption,
      h('div', { class: 'call-controls' }, micDot, camBtn, ccBtn, endBtn));
    const onKey = (e) => { if (e.code === 'Space' && answering && rec) { e.preventDefault(); rec.stop('tap'); } };
    document.addEventListener('keydown', onKey);
    liveUi = { overlay, timer, note, caption, mainTile, selfTile, camVideo, camBtn, ccBtn, endBtn, micDot, onKey, loudAt: 0 };
    document.body.append(overlay); document.body.classList.add('iv-live-on');
    if (overlay.requestFullscreen) overlay.requestFullscreen().catch(() => { /* still a full-window overlay */ });
    note.textContent = 'Joining…';

    // Ask for the mic first (permission prompt), so the answer can start the moment the question ends.
    rec = new Recorder({
      canvas, maxSec: windowSec, vadStop: false, initialSilenceMs: 0, countdownFrom: 0,
      onTick: (el) => onLiveTick(el),
      onStop: (res) => onRecorded(res),
    });
    try { await rec.prepare(); } catch (e) { rec = null; exitLive(); mount(stage, micErrorPanel(e, start)); say('Microphone unavailable'); return; }
    if (!alive || !rec) { if (rec) rec.cancel(); return; }
    await startCam(); // camera self-view; if it is refused or missing, the tile just shows "You"
    if (!alive || !rec || !liveUi) return;
    note.textContent = '';

    say(PITCH_PROMPT);
    mainTile.dataset.speaking = '1';
    setCaption(ivName, iv.questionText || PITCH_PROMPT);
    const voiced = await iv.ask();
    if (!alive || !rec || !liveUi) return;
    if (!voiced) { setCaption(ivName, PITCH_PROMPT); iv.set('speaking'); await tts.speak(PITCH_PROMPT); iv.set('listening'); }
    if (!alive || !rec || !liveUi) return;
    mainTile.dataset.speaking = '0';
    await new Promise((r) => setTimeout(r, 500));
    if (!alive || !rec || !liveUi) return;
    live = new LiveSTT((fin, interim) => { liveText = (fin + ' ' + interim).trim(); if (answering) setCaption('You', liveText); });
    live.start(state.lang);
    rec.begin(); answering = true; tts.beep(988, 120); say('Your turn. Recording.');
    setCaption('', '');
    note.textContent = 'Your turn';
    setTimeout(() => { if (liveUi && liveUi.note.textContent === 'Your turn') liveUi.note.textContent = ''; }, 1500);
    endBtn.setAttribute('aria-label', 'End your answer'); endBtn.focus();
    iv.listen(() => (rec ? rec.rms() : 0)); // livelier while the student talks
  }

  /** Captions under the tiles: who is speaking and what they said (the student's from live speech recognition). */
  function setCaption(who, text) {
    if (!liveUi) return;
    const t = String(text || '');
    const shown = t.length > 160 ? '…' + t.slice(-160) : t;
    mount(liveUi.caption, shown ? [h('b', {}, who + ': '), shown] : []);
  }

  function toggleCaptions() {
    if (!liveUi) return;
    const on = liveUi.ccBtn.getAttribute('aria-pressed') !== 'true';
    liveUi.ccBtn.setAttribute('aria-pressed', String(on));
    liveUi.overlay.classList.toggle('cc-off', !on);
  }

  /** The student's own camera, for the self-view tile only: it is never recorded, uploaded or stored. */
  async function startCam() {
    if (!liveUi || cam || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 540 } }, audio: false });
      if (!liveUi) { s.getTracks().forEach((t) => t.stop()); return; }
      cam = s; liveUi.camVideo.srcObject = s;
      const p = liveUi.camVideo.play(); if (p && p.catch) p.catch(() => {});
      liveUi.selfTile.classList.remove('no-cam'); liveUi.camBtn.setAttribute('aria-pressed', 'true');
    } catch { /* refused, busy or no camera: the self-view shows "You" */ }
  }

  function stopCam() {
    if (cam) cam.getTracks().forEach((t) => t.stop());
    cam = null;
    if (liveUi) { liveUi.camVideo.srcObject = null; liveUi.selfTile.classList.add('no-cam'); liveUi.camBtn.setAttribute('aria-pressed', 'false'); }
  }

  /** End button: while answering it ends the answer; before that it leaves the interview. */
  function endCall() {
    if (answering && rec) { rec.stop('tap'); return; }
    const r = rec; rec = null; if (r) r.cancel();
    if (live) { live.stop(); live = null; }
    tts.cancel();
    exitLive(); home();
    say('Left the interview.');
  }

  /** Answer timer, speaking ring on the self-view, mic level; at limit-5 s a beep, a vibration and an amber timer. */
  function onLiveTick(elapsed) {
    if (!liveUi) return;
    const s = Math.min(windowSec, Math.floor(elapsed));
    liveUi.timer.textContent = `${clock(s)} / ${clock(windowSec)}`;
    const level = rec ? rec.rms() : 0; const now = performance.now();
    if (level > 0.015) liveUi.loudAt = now;
    liveUi.selfTile.dataset.speaking = now - liveUi.loudAt < 350 ? '1' : '0';
    liveUi.micDot.style.setProperty('--lvl', Math.min(1, level * 14).toFixed(2));
    if (!cued && elapsed >= windowSec - 5 && windowSec > 5) {
      cued = true; tts.beep(740, 120);
      if (navigator.vibrate) navigator.vibrate(80);
      liveUi.timer.classList.add('warn');
      say('5 seconds left');
    }
  }

  function exitLive() {
    answering = false;
    stopCam();
    if (!liveUi) return;
    const { overlay, onKey } = liveUi; liveUi = null;
    document.removeEventListener('keydown', onKey);
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    if (iv) { iv.set('listening'); ivSlot.append(iv.el); }
    overlay.remove(); document.body.classList.remove('iv-live-on');
  }

  /** Soft beep + "5 seconds" spoken cue at limit-5 (mic paused so the cue isn't treated as speech). */
  function onTick(elapsed, timer) {
    timer.firstChild.nodeValue = String(Math.min(windowSec, Math.floor(elapsed)));
    if (!cued && elapsed >= windowSec - 5 && windowSec > 5) {
      cued = true; tts.beep(740, 120);
      tts.speak('5 seconds', { rate: 1.1 });
      say('5 seconds left');
    }
  }

  async function onRecorded({ blob, durationSec }) {
    const spoken = live ? live.stop() : '';
    live = null; rec = null;
    if (liveUi) {
      answering = false; liveUi.endBtn.disabled = true; liveUi.selfTile.dataset.speaking = '0'; setCaption('', '');
      await iv.smile(); exitLive();
    }
    if (!alive) return;
    mount(stage, h('section', { class: 'sheet stage-center' }, h('p', { class: 'muted' }, 'Transcribing…')));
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
      } catch (e) { if (alive) stage.append(h('p', { class: 'err' }, 'AI feedback failed: ' + errorText(e))); }
    }
  }

  function renderResult(a) {
    const m = a.analysis; const l = a.llm;
    const stat = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
    mount(stage, h('section', { class: 'sheet result' },
      h('h2', {}, `Attempt ${a.n}`),
      h('p', { class: 'muted' }, 'Measured from your transcript. This is not a score.'),
      h('dl', { class: 'stats' },
        stat('Duration', [countUp(h('span', { class: 'num' }), a.durationSec, { decimals: 1 }), `s of ${a.windowSec}`]),
        stat('Pace', m.words ? [countUp(h('span', { class: 'num' }), m.wpm), 'words/min'] : 'n/a'),
        stat('Fillers', m.fillers.length ? m.fillers.map((f) => `${f.word} \u00D7${f.count}`).join(', ') : 'None found'),
        stat('Jargon', m.jargon.length ? m.jargon.join(', ') : 'None found')),
      l ? llmBlock(l) : (config.llm ? h('p', { class: 'muted' }, 'Getting AI feedback…') : h('p', { class: 'muted' }, 'AI feedback is off, so you get the measured stats only. Compare attempts below to see whether you improved.')),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Done'),
        h('button', { class: 'btn primary', type: 'button', onclick: home }, 'Try again'))));
    say(`Attempt ${a.n} measured.`);
  }

  function llmBlock(l) {
    const gap = (k, t) => h('li', {}, t, chip(l.gaps && l.gaps[k] ? 'explained' : 'couldnt_explain', l.gaps && l.gaps[k] ? 'Covered' : 'Missing'));
    const list = (xs) => h('ul', {}, (xs || []).map((x) => h('li', {}, x)));
    return h('div', { class: 'llm' },
      h('p', { class: 'score' }, countUp(h('strong', {}), l.score, { duration: 1100 }), h('span', {}, 'out of 100')),
      h('div', { class: 'subscores' },
        h('div', {}, h('h3', {}, 'Clarity', h('span', {}, l.clarity ? l.clarity.score : '?')), list(l.clarity && l.clarity.reasons)),
        h('div', {}, h('h3', {}, 'Delivery', h('span', {}, l.delivery ? l.delivery.score : '?')), list(l.delivery && l.delivery.reasons))),
      h('h3', {}, 'Problem, action, result'),
      h('ul', { class: 'gaps' }, gap('problem', 'Problem'), gap('action', 'Action'), gap('result', 'Result')),
      l.unsupportedClaims && l.unsupportedClaims.length ? [h('h3', {}, 'Claims without evidence'), list(l.unsupportedClaims)] : null,
      l.rewrite ? [h('h3', {}, 'A tighter version'), h('blockquote', { class: 'rewrite' }, l.rewrite),
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          if (iv) iv.set('speaking');
          await tts.speak(l.rewrite);
          if (iv) iv.set('listening');
        } }, icon('speaker'), 'Read aloud')] : null);
  }

  // ---- attempts + side-by-side compare ----
  function renderAttempts() {
    if (!attempts.length) { mount(attemptsBox, h('h2', {}, 'Attempts'), h('p', { class: 'muted' }, 'Each attempt shows up here. Tick any two to compare them side by side.')); return; }
    mount(attemptsBox, h('h2', {}, 'Attempts'),
      h('ul', { class: 'attempts' }, attempts.map((a) => h('li', {},
        h('label', { class: 'pick' },
          h('input', { type: 'checkbox', checked: picks.has(a.n), onchange: (e) => { e.target.checked ? picks.add(a.n) : picks.delete(a.n); renderCompare(); } }),
          h('span', {}, h('strong', {}, `Attempt ${a.n}`), `${a.windowSec} s, ${a.analysis.wpm} wpm, ${a.analysis.fillerTotal} fillers${a.llm ? `, ${a.llm.score}/100` : ''}`))))),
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
      h('blockquote', { class: 'transcript' + (a.transcript ? '' : ' empty') }, a.transcript || 'No words picked up'));
    mount(compareBox, h('section', { class: 'sheet' }, h('h2', {}, 'Side by side'), h('div', { class: 'cmp' }, sel.map(col))));
  }

  return function cleanup() {
    alive = false; if (unseg) unseg(); if (rec) rec.cancel(); if (live) live.stop(); tts.cancel();
    exitLive();
    if (iv) iv.destroy();
  };
}
