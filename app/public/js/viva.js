// Code Viva: 6 spoken questions about the repo, voice-only answers.
import { h, mount, clear, say, uuid, errorText, icon } from './dom.js';
import { api } from './api.js';
import { Recorder } from './recorder.js';
import { LiveSTT, sttSupported, LANGS } from './stt-live.js';
import * as tts from './tts.js';
import { detectCommand } from './commands.js';
import { createCodeView, citeLabel } from './codeview.js';
import { createStepper } from './components.js';
import { island, reduceMotion, splitHeading, spotlight } from './islands.js';
import { micErrorPanel, confirmPanel, captureTranscript, gradeWithPending, keywordPanel, verdict, claimItem, VERDICT_LABEL } from './ui.js';

const MIC_LABEL = { idle: 'Tap to answer', speaking: 'Tap to interrupt and answer', recording: 'Tap to stop', busy: 'Please wait' };

/** Returns a cleanup function. Final report data is handed to state.report. */
export function runViva({ root, bundle, config, state, go }) {
  let alive = true;
  let phase = 'busy';              // idle | speaking | recording | busy
  let sessionId = null;
  let qi = 0;
  let followUpUsed = false;        // max ONE follow-up per session
  let retried = false;             // "I don't know" retry used for this question
  let kind = 'main';               // 'main' | 'followup' (what the current recording answers)
  let promptText = '';
  let askToken = 0;
  let rec = null; let live = null; let liveText = '';
  const turns = [];
  const maxSec = (config.limits && config.limits.maxAnswerSec) || 90;

  // ---- DOM ----
  const cv = createCodeView(bundle.files);
  const progress = h('p', { class: 'progress' });
  const segbar = h('div', { class: 'segbar', 'aria-hidden': 'true' });
  const qBox = h('h1', { class: 'question' });
  const notice = h('p', { class: 'notice', hidden: true });
  const liveBox = h('p', { class: 'live', 'aria-label': 'Live transcript' });
  const panel = h('div', { class: 'panel' });
  const countdown = h('div', { class: 'countdown', hidden: true, 'aria-hidden': 'true' });
  const canvas = h('canvas', { class: 'wave', 'aria-hidden': 'true' });
  const micLabel = h('span', { class: 'miclabel' });
  const mic = h('button', { class: 'mic', type: 'button', 'aria-label': 'Record answer', onclick: onMic },
    icon('mic', 'icon i-mic'), icon('stop', 'icon i-stop'));
  const langSel = h('select', { 'aria-label': 'Speech language', onchange: (e) => { state.lang = e.target.value; } },
    LANGS.map(([v, t]) => h('option', { value: v, selected: v === state.lang }, t)));
  const quickBtn = (cmd, ic, text) => h('button', { class: 'quick-btn', type: 'button', onclick: () => command(cmd) }, icon(ic), h('span', {}, text));
  const quick = h('div', { class: 'quick', role: 'group', 'aria-label': 'Question controls' },
    quickBtn('repeat', 'repeat', 'Repeat'), quickBtn('slower', 'slower', 'Slower'),
    quickBtn('skip', 'skip', 'Skip'), quickBtn('idk', 'help', 'I don\'t know'));
  const stepper = createStepper(['Listen', 'Answer', 'Check', 'Feedback'], { label: 'Steps for this question' });
  const dock = h('div', { class: 'dock' },
    h('div', { class: 'dock-in' },
      h('div', { class: 'dock-wave' }, canvas, countdown),
      h('div', { class: 'dock-mic' }, mic, micLabel),
      sttSupported ? null : h('p', { class: 'dock-note' }, 'No live transcript on this browser'),
      quick));

  const evidence = h('section', { class: 'evidence', 'aria-labelledby': 'cv-label' }, h('h2', { class: 'evidence-label', id: 'cv-label' }, 'Where this lives in your code'), cv.el);
  const qCard = h('section', { class: 'q-card', 'aria-label': 'Question' }, qBox, stepper.el);
  const waitSlot = h('div', { class: 'wait', hidden: true });
  let stopCheck = null; // set while the mic check is on screen

  mount(root,
    h('div', { class: 'viva' },
      h('div', { class: 'viva-meta' }, h('div', { class: 'viva-prog' }, progress, segbar), langSel),
      qCard,
      waitSlot, // right under the question, where it is seen without scrolling past the code
      notice,
      evidence, liveBox, panel, dock));
  const unspot = spotlight(qCard, 'q-card'); // React Bits SpotlightCard

  // The slow steps (turning speech into text, then checking it against the code) show a "still working" row:
  // React Bits LatticeLoader with a stopwatch, or the plain line if it can't load.
  let unwait = null;
  function showWait(text) {
    hideWait();
    mount(waitSlot, h('p', { class: 'muted' }, `${text}…`));
    waitSlot.hidden = false;
    if (!reduceMotion()) {
      unwait = island(waitSlot, () => import('./bits/LatticeLoader.js'),
        { label: text, color: 'var(--text-2)', doneColor: 'var(--ok)', errorColor: 'var(--bad)', fontSize: 15, cellSize: 5 });
    }
  }
  function hideWait() {
    if (unwait) { unwait(); unwait = null; }
    waitSlot.hidden = true; clear(waitSlot);
  }

  // The question heading. Each new question rises in with React Bits SplitText, as the home title does.
  let unsplit = null;
  function showQuestion(text, animate = true) {
    if (unsplit) { unsplit(); unsplit = null; }
    qBox.classList.remove('bits-pending'); qBox.removeAttribute('aria-label');
    if (animate) unsplit = splitHeading(qBox, text); else qBox.textContent = text;
  }

  // Space = mic (unless a control has focus, where Space already means "press")
  const onKey = (e) => {
    if (e.code !== 'Space' || /^(BUTTON|SELECT|INPUT|TEXTAREA|AUDIO|A)$/.test(e.target.tagName)) return;
    e.preventDefault(); onMic();
  };
  document.addEventListener('keydown', onKey);

  function setPhase(p) {
    phase = p;
    mic.dataset.phase = p; dock.dataset.phase = p;
    mic.disabled = p === 'busy';
    micLabel.textContent = MIC_LABEL[p];
    mic.setAttribute('aria-label', MIC_LABEL[p]);
    quick.hidden = p === 'busy';
    syncStep();
  }

  /** What the step indicator shows follows the mic phase and what the panel holds. */
  function syncStep() {
    if (phase === 'speaking') return stepper.set(0, kind === 'followup' ? 'One follow-up question. Listen, then tap the mic to answer.' : 'Listen to the question. You can tap the mic to answer before it finishes.');
    if (phase === 'recording') return stepper.set(1, 'Recording. Answer out loud, then tap the mic or pause for 3 seconds.');
    if (phase === 'busy') return null; // the caller says what is happening
    if (panel.querySelector('.confirm')) return stepper.set(2, 'Check what we heard. Keep it to get feedback, or record again.');
    if (panel.querySelector('.result, .compare')) return stepper.set(3, 'Read the feedback, then go to the next question.');
    if (panel.querySelector('.hint')) return stepper.set(1, 'Use the hint, then tap the mic to try once more.');
    return stepper.set(1, 'Tap the mic and answer out loud.');
  }
  const note = (t) => { notice.hidden = !t; notice.textContent = t || ''; };

  // ---- flow ----
  (async function init() {
    setPhase('busy'); showQuestion('Starting…', false); stepper.set(-1, 'Getting your first question ready…');
    try { sessionId = (await api.createSession('viva', bundle.repoKey)).sessionId; }
    catch (e) { mount(panel, errBox(e, init)); return; }
    clear(panel);
    if (!micChecked()) {
      evidence.hidden = true; dock.hidden = true;
      showQuestion('Quick check before your first question');
      stepper.set(-1, 'Make sure the app can hear you, then start.');
      await micCheck();
      if (!alive) return;
      evidence.hidden = false; dock.hidden = false;
    }
    askQuestion();
  })();

  /** Where answer audio goes, from the server's configured speech services (shown before anything is recorded). */
  function audioDisclosure(cfg) {
    if (!cfg || !Array.isArray(cfg.processors)) return 'Your answers may be sent to a speech service. See Privacy.';
    const speech = cfg.processors.filter((p) => p.receives === 'answer audio').map((p) => p.name);
    return speech.length
      ? `Your answers are sent to ${speech.join(' and ')} to be turned into text. Live captions use Chrome's speech service (Google).`
      : 'Your answers are turned into text by your browser (Chrome uses Google).';
  }

  function micChecked() { try { return sessionStorage.getItem('gtb-mic-ok') === '1'; } catch { return false; } }

  /**
   * One check before the first question: asks for the microphone, shows a live level bar, and unlocks
   * "Start the interview" once it hears speech. A blocked or missing mic shows its fix-it steps here,
   * not halfway through question 1. Resolves when the student starts (or skips).
   */
  function micCheck() {
    return new Promise((resolve) => {
      let r = null; let raf = 0; let heardMs = 0; let last = 0; let finished = false;
      const fill = h('span', { class: 'meter-fill' });
      const meter = h('div', { class: 'meter', role: 'meter', 'aria-label': 'Microphone level', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill);
      const status = h('p', { class: 'check-status' }, 'Tap "Test my mic", then say a few words.');
      const startBtn = h('button', { class: 'btn primary big wide', type: 'button', disabled: true, onclick: () => finish(true) }, 'Start the interview');
      const testBtn = h('button', { class: 'btn', type: 'button', onclick: test }, icon('mic'), 'Test my mic');
      const voiceBtn = h('button', { class: 'btn', type: 'button', onclick: () => tts.speak('This is how the interviewer will sound.') }, icon('speaker'), 'Hear the interviewer');
      const card = h('section', { class: 'sheet mic-check', 'aria-labelledby': 'mc-title' },
        h('h2', { id: 'mc-title' }, 'Can the app hear you?'),
        h('p', { class: 'muted' }, 'Answers are spoken, so check your microphone and volume once before the questions start.'),
        h('p', { class: 'muted small' }, audioDisclosure(config)),
        meter, status,
        h('div', { class: 'actions' }, testBtn, voiceBtn),
        startBtn,
        h('button', { class: 'linkbtn', type: 'button', onclick: () => finish(false) }, 'Skip the check'));
      mount(panel, card);

      async function test() {
        testBtn.disabled = true; status.textContent = 'Asking your browser for the microphone…';
        r = new Recorder({});
        try { await r.prepare(); } catch (e) {
          r = null; testBtn.disabled = false;
          mount(panel, micErrorPanel(e, () => { mount(panel, card); test(); }));
          say('Microphone unavailable'); return;
        }
        if (!alive || finished) { r.cancel(); r = null; return; }
        status.textContent = 'Say a few words. The bar moves while you talk.';
        last = performance.now();
        const loop = (now) => {
          if (!r || finished) return;
          const level = Math.min(1, r.rms() * 10);
          fill.style.transform = `scaleX(${level.toFixed(3)})`;
          meter.setAttribute('aria-valuenow', String(Math.round(level * 100)));
          if (level > 0.15) heardMs += now - last;
          last = now;
          if (heardMs > 400 && startBtn.disabled) {
            startBtn.disabled = false; meter.classList.add('ok');
            status.textContent = 'We can hear you. You are ready to start.'; say('We can hear you. You are ready to start.');
          }
          raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
      }
      function stop() { finished = true; cancelAnimationFrame(raf); if (r) { r.cancel(); r = null; } tts.cancel(); }
      function finish(heard) {
        stop(); stopCheck = null;
        if (heard) { try { sessionStorage.setItem('gtb-mic-ok', '1'); } catch { /* private mode */ } }
        clear(panel); resolve();
      }
      stopCheck = stop;
    });
  }

  function question() { return bundle.questions[qi]; }

  async function askQuestion() {
    const q = question(); const token = ++askToken;
    kind = 'main'; retried = false; promptText = q.text;
    progress.textContent = `Question ${qi + 1} of ${bundle.questions.length}`;
    clear(segbar); bundle.questions.forEach((_, i) => segbar.append(h('i', { class: i < qi ? 'done' : i === qi ? 'cur' : '' })));
    showQuestion(q.text); note(null); liveBox.textContent = ''; clear(panel);
    cv.show(q.file, [q]);
    say(`Question ${qi + 1}. ${q.text}`);
    await speakPrompt(promptText, 1.0, token);
  }

  /** Speak the current prompt; mic can interrupt (phase 'speaking'). */
  async function speakPrompt(text, rate, token = askToken) {
    if (!tts.ttsSupported) { setPhase('idle'); return; }
    setPhase('speaking');
    await tts.speak(text, { rate });
    if (alive && token === askToken && phase === 'speaking') setPhase('idle');
  }

  function onMic() {
    if (!alive) return;
    if (phase === 'speaking') { setPhase('busy'); tts.cancel(); startRecording(); }
    else if (phase === 'idle') { setPhase('busy'); startRecording(); }
    else if (phase === 'recording') rec.stop('tap');
  }

  async function startRecording() {
    clear(panel); liveText = ''; liveBox.textContent = ''; countdown.hidden = true; note(null);
    const r = new Recorder({
      canvas, maxSec, countdownFrom: 15,
      onInitialSilence: (n) => onInitialSilence(n),
      onCountdown: (s) => { countdown.hidden = false; countdown.textContent = `${s} s left`; if (s === 15) say('15 seconds left'); },
      onStop: (res) => onRecorded(res),
    });
    try { await r.prepare(); } catch (e) {
      setPhase('idle'); mount(panel, micErrorPanel(e, () => { clear(panel); setPhase('busy'); startRecording(); })); say('Microphone unavailable'); return;
    }
    if (!alive) { r.cancel(); return; }
    rec = r;
    live = new LiveSTT((fin, interim) => { liveText = (fin + ' ' + interim).trim(); liveBox.textContent = liveText; });
    live.start(state.lang);
    r.begin();
    setPhase('recording'); say('Recording. Speak now.');
  }

  async function onInitialSilence(n) {
    if (n === 1) {
      note('Want me to repeat the question?'); say('Want me to repeat the question?');
      rec.paused = true;
      await tts.speak(promptText);
      if (rec) { rec.paused = false; rec.lastMark = performance.now(); }
    } else {
      rec.stop('no_speech'); // second silent interval: no answer, move on
    }
  }

  async function onRecorded({ blob, reason, speech, durationSec }) {
    const spokenLive = live ? live.stop() : '';
    live = null; rec = null; countdown.hidden = true; setPhase('busy');
    if (!alive) return;
    if (reason === 'no_speech') { note('No answer heard. Moving on.'); return finishTurn({ transcript: '', mode: 'graded', local: { verdict: 'no_answer' }, noGradeCall: true }); }

    const turnId = uuid();
    say('Transcribing'); stepper.set(2, 'Turning your answer into text…');
    showWait('Transcribing your answer');
    const cap = await captureTranscript({ turnId, blob, kind: 'viva', lang: state.lang, liveText: spokenLive || liveText, config, repoKey: bundle.repoKey });
    hideWait();
    if (!alive) return;
    liveBox.textContent = '';

    // Whole answer is a command? Handle without grading.
    const cmd = detectCommand(cap.transcript);
    if (cmd) return command(cmd, true);

    const notes = [];
    if (reason === 'cap') notes.push(`Answer capped at ${maxSec} s. The summary below comes from what was recorded.`);
    if (cap.note) notes.push(cap.note);
    const empty = !cap.transcript.trim();
    const attention = cap.confidence === 'low' || (speech && empty) || empty;
    if (cap.confidence === 'low' && !empty) notes.push('We are not sure we heard this correctly. Play it back and re-record if it is wrong.');
    if (empty) notes.push(speech ? 'We heard you but could not make out words. Play it back, or re-record.' : 'We did not hear anything. Check the mic and try again.');
    mount(panel, confirmPanel({
      transcript: cap.transcript, blob, attention, note: notes.join(' '),
      onRerecord: () => { clear(panel); note(null); setPhase('idle'); },
      onKeep: () => keep(turnId, cap.transcript, durationSec),
    }));
    setPhase('idle'); say('Check your transcript, then Keep or Re-record.');
  }

  /** Grade only happens here, after the learner pressed Keep. */
  async function keep(turnId, transcript, durationSec) {
    setPhase('busy'); clear(panel);
    const q = question(); const isFU = kind === 'followup';
    if (!transcript.trim()) return finishTurn({ turnId, transcript: '', local: { verdict: 'no_answer' }, noGradeCall: false, gradePayload: gp(turnId, '', isFU) });
    if (!config.llm && !bundle.sample) return compare(turnId, transcript);
    say('Grading');
    stepper.set(3, 'Checking your answer against the code…');
    showWait('Checking against your code');
    const payload = gp(turnId, transcript, isFU);
    let r;
    try { r = await gradeWithPending(turnId, 'viva', payload, () => api.grade(turnId, payload)); }
    catch (e) { hideWait(); mount(panel, errBox(e, () => keep(turnId, transcript, durationSec))); setPhase('idle'); return; }
    hideWait();
    if (!alive) return;
    if (!r || r.available === false) return compare(turnId, transcript);
    finishTurn({ turnId, transcript, result: r, isFU });
    void q;
  }

  const gp = (turnId, transcript, isFU) => ({ sessionId, repoKey: bundle.repoKey, questionId: question().id, transcript, isFollowUp: isFU || undefined });

  /** Compare mode: no score ever. Play own recording, show/hear sample explanation, cited lines highlighted. */
  async function compare(turnId, transcript) {
    const q = question();
    const { getRecording } = await import('./idb.js');
    const recd = await getRecording(turnId);
    const expl = q.explanation;
    const speakBtn = expl ? h('button', { class: 'btn', type: 'button', onclick: () => tts.speak(expl) }, icon('speaker'), 'Hear it') : null;
    let player = null;
    cv.show(q.file, [q]);
    mount(panel, h('section', { class: 'sheet compare' },
      h('h2', {}, 'Compare with the sample answer'),
      h('p', { class: 'note' }, 'AI grading is not available, so there is no score. Listen to yourself, then compare with the model answer and the highlighted lines.'),
      recd && recd.blob ? h('button', { class: 'btn', type: 'button', onclick: () => {
        if (!player) player = new Audio(URL.createObjectURL(recd.blob));
        player.currentTime = 0; player.play().catch(() => {});
      } }, icon('play'), 'Play your recording') : null,
      transcript ? h('blockquote', { class: 'transcript' }, transcript) : null,
      expl ? [h('h3', {}, 'Model answer'), h('p', { class: 'feedback' }, expl), citeButtons(q.explanationCitations), speakBtn]
        : h('p', {}, 'There is no written model answer for this question. The highlighted code is where this part of your project lives: check that your answer explains why it works this way, not just what it does.'),
      nextBtn()));
    turns.push({ turnId, question: promptQuestion(q), transcript, result: null, mode: 'compare' });
    setPhase('idle'); say('Compare mode. No score.');
  }

  function promptQuestion(q) { return kind === 'followup' ? { ...q, text: promptText } : q; }

  function citeButtons(list) {
    if (!list || !list.length) return null;
    return h('span', { class: 'cites' }, list.map((c) => h('button', { class: 'cite', type: 'button', onclick: () => cv.show(c.file, [c]) }, citeLabel(c))));
  }

  /** Record the turn locally, optionally grade server-side (no_answer/unsure), show result, offer follow-up. */
  async function finishTurn({ turnId = uuid(), transcript, result, local, noGradeCall = true, gradePayload, isFU = kind === 'followup' }) {
    let r = result;
    if (!r) {
      r = local;
      if (!noGradeCall && gradePayload) { // server stores it so the report counts it; failure is fine
        try { const s = await api.grade(turnId, gradePayload); if (s && s.available !== false && s.verdict) r = s; } catch { /* keep local */ }
      }
    }
    const q = question();
    turns.push({ turnId, question: promptQuestion(q), transcript, result: r, mode: 'graded' });
    showResult(r, isFU);
  }

  function showResult(r, isFU) {
    const q = question();
    const kw = r.method === 'keyword';
    const claims = kw ? [] : (r.claims || []).map((c) => claimItem(c, citeButtons(c.citations)));
    const allCites = (r.claims || []).flatMap((c) => c.citations || []).filter((c) => c.file === q.file);
    if (allCites.length) cv.show(q.file, allCites);
    mount(panel, h('section', { class: 'sheet result' },
      verdict(r.verdict),
      keywordPanel(r),
      r.feedback ? h('p', { class: 'feedback' }, r.feedback) : null,
      claims.length ? h('ul', { class: 'claims' }, claims) : null,
      kw && q.explanation ? [h('h3', {}, 'Compare with the sample answer'), h('p', { class: 'feedback' }, q.explanation), citeButtons(q.explanationCitations),
        h('button', { class: 'btn', type: 'button', onclick: () => tts.speak(q.explanation) }, icon('speaker'), 'Hear it')]
        : (r.citedExplanation ? h('details', {}, h('summary', {}, 'Cited explanation'), h('p', {}, r.citedExplanation)) : null),
      (!r.followUp || followUpUsed || isFU) ? nextBtn() : null));
    say(`Result: ${VERDICT_LABEL[r.verdict] || r.verdict}. ${r.feedback || ''}`);
    if (r.followUp && !followUpUsed && !isFU) { // exactly one follow-up per session
      followUpUsed = true; kind = 'followup'; promptText = r.followUp;
      showQuestion(r.followUp);
      panel.firstChild.append(h('div', { class: 'followup' }, h('p', { class: 'muted' }, 'Follow-up question'), h('strong', {}, r.followUp),
        h('p', { class: 'muted small' }, 'Tap the mic to answer it.')));
      speakPrompt(r.followUp, 1.0);
    } else setPhase('idle');
  }

  function nextBtn() {
    const last = qi === bundle.questions.length - 1;
    return h('button', { class: 'btn primary big wide', type: 'button', onclick: next }, last ? 'Finish and see report' : 'Next question');
  }

  async function next() {
    askToken++; tts.cancel();
    if (qi < bundle.questions.length - 1) { qi++; askQuestion(); } else finish();
  }

  async function finish() {
    setPhase('busy'); clear(panel);
    stepper.set(3, 'Building your report…');
    mount(panel, h('p', { class: 'muted' }, 'Building your report…'));
    let report = null;
    try { report = await api.finish(sessionId); } catch { /* local fallback in report.js */ }
    state.report = { bundle, turns, report, sessionId };
    go('#/report');
  }

  // ---- voice commands (typed buttons and whole-answer speech both land here) ----
  async function command(cmd, fromSpeech = false) {
    if (!alive) return;
    if (phase === 'recording') { rec && rec.cancel(); live && live.stop(); rec = null; live = null; countdown.hidden = true; }
    tts.cancel(); clear(panel); const q = question();
    if (cmd === 'repeat') return speakPrompt(promptText, 1.0);
    if (cmd === 'slower') return speakPrompt(promptText, 0.8);
    if (cmd === 'skip') {
      turns.push({ turnId: null, question: promptQuestion(q), transcript: '', result: { verdict: 'skipped', feedback: 'Skipped. Marked as not covered.' }, mode: 'skipped' });
      note('Skipped. Marked as not covered.'); return next();
    }
    if (cmd === 'idk') {
      if (!retried && kind === 'main') {
        retried = true;
        const hint = hintFor(q);
        mount(panel, h('section', { class: 'sheet hint' }, h('h2', {}, 'Hint'), h('p', { class: 'feedback' }, hint), h('p', { class: 'muted small' }, 'Tap the mic and try once more.')));
        say('Hint. ' + hint); await speakPrompt('Here is a hint. ' + hint, 1.0); return;
      }
      const turnId = uuid();
      return finishTurn({ turnId, transcript: 'I don\'t know', local: { verdict: 'unsure', feedback: 'Marked as unsure. Check the cited lines and revise this area.' }, noGradeCall: false, gradePayload: gp(turnId, 'I don\'t know', kind === 'followup') });
    }
    void fromSpeech;
  }

  function hintFor(q) {
    if (q.explanation) { const m = q.explanation.match(/^.*?[.!?](\s|$)/); return (m ? m[0] : q.explanation).trim(); }
    const f = bundle.files.find((x) => x.path === q.file);
    return f && f.summary ? `Look at ${q.file}: ${f.summary}` : `Look at the highlighted lines in ${q.file}.`;
  }

  function errBox(e, retry) {
    return h('section', { class: 'sheet warn', role: 'alert' }, h('p', { class: 'err' }, errorText(e)), h('button', { class: 'btn primary', type: 'button', onclick: retry }, 'Try again'));
  }

  return function cleanup() {
    alive = false; askToken++;
    if (unsplit) unsplit();
    unspot();
    hideWait();
    if (stopCheck) stopCheck();
    document.removeEventListener('keydown', onKey);
    if (rec) rec.cancel(); if (live) live.stop(); tts.cancel();
  };
}
