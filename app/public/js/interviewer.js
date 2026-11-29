// On-screen interviewer for HR Pitch: clips of a real person (filmed on a phone, vertical 9:16), switched by what is
// happening, so the student talks to a face instead of a timer. During the pitch it fills the whole screen.
//
//   question   the interviewer asking the question, WITH its own audio, played once (replaces the computer voice)
//   speaking   optional silent talking loop, used when a line is read by the computer voice instead
//   listening  calm, attentive loop while the student is quiet
//   nodding    while the student is talking (after ~0.6 s of voice; back to listening after ~1.2 s of quiet)
//   smile      once when the answer ends, then back to listening
//
// Clips live in /interviewer/ and are listed in /interviewer/clips.json, e.g.
//   {"portrait":"portrait.jpg","question":"question.mp4","listening":"listening.mp4","nodding":"nodding.mp4","smile":"smile.mp4"}
// Any missing clip falls back to "listening", then to the still portrait. With no portrait and no listening clip
// the interviewer is not shown at all and HR Pitch works as before. Reduced motion: the still portrait only.
import { h } from './dom.js';

const BASE = '/interviewer/';
const STATES = ['question', 'speaking', 'listening', 'nodding', 'smile'];
const VOICE_RMS = 0.015;      // same speech threshold as the recorder's VAD
const NOD_AFTER_MS = 600;     // sustained voice before nodding
const CALM_AFTER_MS = 1200;   // quiet before going back to listening
const MIN_SWITCH_MS = 1500;   // no flicker between clips

let manifestPromise = null;
function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch(BASE + 'clips.json', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return manifestPromise;
}

/** Resolves to an interviewer {el, ask, set, listen, cue, destroy, hasQuestion}, or null when no clips are installed. */
export async function createInterviewer() {
  const m = await loadManifest();
  if (!m || typeof m !== 'object' || !(m.portrait || m.listening)) return null;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced && !m.portrait) return null; // reduced motion shows the still portrait only; without one, show nothing

  const el = h('div', { class: 'interviewer', 'aria-hidden': 'true' });
  if (m.portrait) el.append(h('img', { class: 'iv-still', src: BASE + m.portrait, alt: '' }));
  const clips = {};
  let current = null; let mode = 'listening'; let lastSwitch = 0;
  let raf = 0; let getLevel = null; let voiceMs = 0; let quietMs = 0; let lastT = 0; let cueTimer = 0;

  if (!reduced) {
    for (const k of STATES) {
      if (typeof m[k] !== 'string' || !m[k]) continue;
      const v = document.createElement('video');
      v.className = 'iv-clip';
      // Only the question clip carries sound; everything else plays muted so autoplay is always allowed.
      v.muted = k !== 'question'; v.defaultMuted = v.muted; v.playsInline = true; v.preload = 'auto';
      v.loop = k === 'listening' || k === 'nodding' || k === 'speaking';
      if (v.muted) v.setAttribute('muted', '');
      v.setAttribute('playsinline', '');
      v.src = BASE + m[k];
      v.addEventListener('error', () => { delete clips[k]; v.remove(); if (current === v) { current = null; show(mode); } });
      el.append(v);
      clips[k] = v;
    }
  }

  function show(state) {
    const v = clips[state] || clips.listening || null;
    if (v === current) return;
    for (const c of Object.values(clips)) if (c !== v) { c.classList.remove('on'); c.pause(); }
    if (v) {
      try { v.currentTime = 0; } catch { /* not loaded yet */ }
      const p = v.play(); if (p && p.catch) p.catch(() => {});
      v.classList.add('on');
    }
    current = v; lastSwitch = performance.now();
  }

  // The smile plays once, then the interviewer settles back into listening.
  if (clips.smile) clips.smile.addEventListener('ended', () => { if (mode === 'smile') set('listening'); });

  function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; getLevel = null; }

  /** Switch state directly: 'speaking' | 'listening' | 'smile'. Stops voice tracking. */
  function set(state) {
    stopLoop(); clearTimeout(cueTimer);
    mode = STATES.includes(state) ? state : 'listening';
    show(mode);
  }

  /**
   * Play the recorded question with its sound. Resolves true when it played to the end, false when there is no
   * question clip or the browser refused to play sound (the caller then uses the computer voice).
   * Call from a tap (Start), so the browser allows audio.
   */
  function ask() {
    const v = clips.question;
    if (!v) return Promise.resolve(false);
    stopLoop(); clearTimeout(cueTimer);
    mode = 'question';
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return; done = true;
        v.removeEventListener('ended', onEnd); clearTimeout(guard);
        if (mode === 'question') set('listening');
        resolve(ok);
      };
      const onEnd = () => finish(true);
      v.addEventListener('ended', onEnd);
      // Safety net if 'ended' never fires (slow network, tab hidden): clip length + 3 s, at most 40 s.
      const guard = setTimeout(() => finish(true), Math.min(40000, ((v.duration || 30) + 3) * 1000));
      for (const c of Object.values(clips)) if (c !== v) { c.classList.remove('on'); c.pause(); }
      try { v.currentTime = 0; } catch { /* not loaded yet */ }
      v.muted = false;
      current = v; lastSwitch = performance.now(); v.classList.add('on');
      const p = v.play();
      if (p && p.catch) p.catch(() => { v.classList.remove('on'); current = null; finish(false); });
    });
  }

  /** While recording: nod when the student talks, listen when they pause. `level()` returns mic RMS. */
  function listen(level) {
    set('listening');
    getLevel = level; voiceMs = 0; quietMs = 0; lastT = performance.now();
    const tick = (now) => {
      if (!getLevel) return;
      const dt = Math.min(100, now - lastT); lastT = now;
      const loud = (getLevel() || 0) > VOICE_RMS;
      if (loud) { voiceMs += dt; quietMs = 0; } else { quietMs += dt; voiceMs = 0; }
      const canSwitch = now - lastSwitch > MIN_SWITCH_MS;
      if (mode !== 'nodding' && voiceMs > NOD_AFTER_MS && canSwitch) { mode = 'nodding'; show('nodding'); }
      else if (mode === 'nodding' && quietMs > CALM_AFTER_MS && canSwitch) { mode = 'listening'; show('listening'); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  /** A short computer-voiced line during recording: speak briefly, then resume listening. */
  function cue(ms = 1400) {
    const resume = getLevel;
    stopLoop(); mode = 'speaking'; show('speaking');
    cueTimer = setTimeout(() => { if (resume) listen(resume); else set('listening'); }, ms);
  }

  /** Smile, and resolve when it has played (or after `maxMs`). */
  function smile(maxMs = 2500) {
    set('smile');
    const v = clips.smile;
    if (!v) return new Promise((r) => setTimeout(r, 400));
    return new Promise((r) => {
      const t = setTimeout(r, maxMs);
      v.addEventListener('ended', () => { clearTimeout(t); r(); }, { once: true });
    });
  }

  function destroy() {
    stopLoop(); clearTimeout(cueTimer);
    for (const c of Object.values(clips)) { c.pause(); c.removeAttribute('src'); c.load(); }
    el.remove();
  }

  show('listening');
  const str = (v) => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
  // name / role / questionText (the words spoken in the question clip) label the call tile and its captions.
  return { el, ask, set, listen, cue, smile, destroy, hasQuestion: !!clips.question,
    name: str(m.name), role: str(m.role), questionText: str(m.questionText) };
}
