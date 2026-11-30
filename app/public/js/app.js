// Hash router + home / confirm / history / privacy / mic-help screens.
import { h, mount, say, errorText, icon } from './dom.js';
import { api } from './api.js';
import * as idb from './idb.js';
import * as tts from './tts.js';
import { runViva } from './viva.js';
import { runPitch } from './pitch.js';
import { renderReport, renderExample } from './report.js';
import { resumePending, micErrorPanel } from './ui.js';
import { island, pending, reduceMotion, segment, splitHeading } from './islands.js';
import * as fx from './fx.js';

const root = document.getElementById('app');
const state = { config: { stt: false, llm: false, login: false, limits: { maxAnswerSec: 90 } }, bundle: null, mode: 'viva', lang: 'en-IN', report: null, attempts: [], folderCtx: null, example: null };
let cleanup = null;

// React Bits islands on the current screen (their dispose functions); unmounted whenever the screen is rebuilt.
let islands = [];
const track = (dispose) => { islands.push(dispose); };
function disposeIslands() { for (const dispose of islands) dispose(); islands = []; }

export const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

/** Sample bundle, fetched once. getSample() never changes the active bundle; loadSample() makes it active. */
let samplePromise = null;
function getSample() {
  if (!samplePromise) samplePromise = api.sample().catch((e) => { samplePromise = null; throw e; });
  return samplePromise;
}
async function loadSample() {
  const b = await getSample();
  state.bundle = b; state.example = b.exampleFeedback || null;
  return b;
}

// ---- routing ----
async function route() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  disposeIslands();
  disposeModeSwitch();
  fx.stop(); // home and viva start it again in the same tick, so the backdrop keeps running between them
  tts.cancel();
  const [, path = '', arg] = (location.hash || '#/').slice(1).split('/');
  const need = (cond) => { if (!cond) { go('#/'); return false; } return true; };
  window.scrollTo(0, 0);
  switch (path) {
    case '': return home();
    case 'confirm': return need(state.bundle) && confirmView();
    case 'folder': return need(state.folderCtx) && folderView();
    case 'viva': if (need(state.bundle)) { fx.start(); cleanup = runViva({ root, bundle: state.bundle, config: state.config, state, go }); } return null;
    case 'pitch': cleanup = runPitch({ root, config: state.config, state, go }); return null;
    case 'report': return need(state.report) && reportView();
    case 'example': return exampleView();
    case 'history': return arg ? historyDetail(arg) : historyList();
    case 'privacy': return privacyView();
    case 'mic-help': return mount(root, h('div', { class: 'screen' }, h('h1', { class: 'title' }, 'Microphone help'), micErrorPanel({ code: 'denied' }, () => go('#/')), micErrorPanel({ code: 'insecure' })));
    case 'login': return loginView();
    default: return home();
  }
}

// ---- home ----
const OPENERS = {
  viva: {
    title: 'Practise explaining your project out loud.',
    lead: 'An interviewer asks six questions about how your project works and why you built it that way. You answer by voice, and each point you make is checked against your code.',
    steps: [
      ['Pick a project', 'Start with the sample, or paste a link to your own public GitHub repo.'],
      ['Answer out loud', 'Questions on your design choices, how data flows, and what happens when things fail.'],
      ['See the evidence', 'Each point is marked supported or not, with the matching code highlighted.'],
    ],
  },
  pitch: {
    title: 'Practise your project pitch for the HR round.',
    lead: 'Explain who your project is for and how it helps them, in 15 or 30 seconds. You see your pace, filler words and jargon. With AI grading on, you also get a score and a tighter version to read aloud.',
    steps: [
      ['Choose a length', 'Pick 15 or 30 seconds and the language you will speak.'],
      ['Hear the question, then speak', 'A 3, 2, 1 countdown starts the timer. A soft beep warns you 5 seconds before the end.'],
      ['Compare attempts', 'Try again and put any two attempts side by side.'],
    ],
  },
};

// Code Viva / HR Pitch switch. Once React Bits RubberSegment is up, the same element is reused when home
// re-renders, so its highlight slides across while the rest of home changes. Rebuilt on route changes.
const MODES = [{ value: 'viva', label: 'Code Viva' }, { value: 'pitch', label: 'HR Pitch' }];
let modeSw = null; // { el, live, dispose }
function disposeModeSwitch() { if (modeSw) { modeSw.dispose(); modeSw = null; } }
function pickMode(m) {
  if (state.mode === m) return;
  state.mode = m;
  const focused = modeSw && modeSw.el.contains(document.activeElement) ? document.activeElement : null;
  home();
  if (focused && focused.isConnected) focused.focus(); // re-rendering moves the switch; keyboard users keep their place
}
function modeSwitch() {
  if (modeSw && modeSw.live) return modeSw.el;
  disposeModeSwitch();
  const plain = h('div', { class: 'seg', role: 'group', 'aria-label': 'Interview type' },
    MODES.map(({ value, label }) => h('button', { class: 'seg-btn' + (state.mode === value ? ' on' : ''), type: 'button',
      'aria-pressed': state.mode === value ? 'true' : 'false', onclick: () => pickMode(value) }, label)));
  const sw = { el: h('div', { class: 'seg-wrap modes' }, plain), live: false };
  sw.dispose = segment(sw.el, { items: MODES, value: state.mode, label: 'Interview type',
    onChange: (m) => setTimeout(() => pickMode(m)), // after the click finishes, so the slide starts first
    onReady: () => { sw.live = true; } });
  modeSw = sw;
  return sw.el;
}

function home() {
  const { config, mode } = state;
  const o = OPENERS[mode];
  disposeIslands(); // switching Code Viva / HR Pitch re-renders home without a route change
  fx.start();
  const err = h('div', { class: 'errslot', role: 'alert' });
  const urlIn = h('input', { type: 'url', id: 'repo', placeholder: 'https://github.com/owner/repo', autocomplete: 'off', inputmode: 'url' });
  const modes = modeSwitch();

  const sampleBtn = h('button', { class: 'btn primary big', type: 'button', onclick: async (e) => {
    const btn = e.currentTarget; btn.disabled = true; mount(err);
    try { await loadSample(); go('#/viva'); } catch (x) { btn.disabled = false; mount(err, h('p', { class: 'err' }, errorText(x))); }
  } }, icon('mic'), 'Try sample project');

  const analyze = async (btn) => {
    const url = urlIn.value.trim();
    if (!url) { mount(err, h('p', { class: 'err' }, 'Paste a GitHub link first.')); urlIn.focus(); return; }
    btn.disabled = true; mount(err, h('p', { class: 'muted' }, 'Reading the repository. This can take a few seconds.')); say('Analyzing repository');
    try {
      const r = await api.analyze(url);
      if (r.needsFolder) { state.folderCtx = { url, ...r }; return go('#/folder'); }
      state.bundle = r; go('#/confirm');
    } catch (x) {
      btn.disabled = false;
      let msg = errorText(x);
      if (x.code === 'rate_limited' && x.data?.error?.resetAt) msg += ` You can try again around ${new Date(x.data.error.resetAt).toLocaleTimeString()}.`;
      mount(err, h('p', { class: 'err' }, msg), h('p', { class: 'muted' }, 'You can still practise with the built-in sample.'),
        h('button', { class: 'btn', type: 'button', onclick: () => sampleBtn.click() }, 'Try sample project'));
    }
  };
  const goBtn = h('button', { class: 'btn', type: 'button', onclick: (e) => analyze(e.currentTarget) }, 'Analyze');

  const status = h('ul', { class: 'status', 'aria-label': 'What is switched on' },
    h('li', { class: config.llm ? 'on' : 'off' }, config.llm ? 'AI grading is on.'
      : 'AI grading is off. The sample project uses a keyword check, and your own repos use compare mode.'),
    h('li', { class: config.stt || config.wispr || config.sarvam ? 'on' : 'off' }, config.stt || config.wispr || config.sarvam ? 'Server speech-to-text is on.' : 'Transcripts come from your browser\'s speech recognition.'));

  const action = mode === 'viva'
    ? [h('div', { class: 'cta' }, sampleBtn, h('p', { class: 'cta-note' }, 'Six questions about a small campus event-registration app built with Express and SQLite.')),
      h('form', { class: 'repoform', onsubmit: (e) => { e.preventDefault(); analyze(goBtn); } },
        h('label', { for: 'repo' }, icon('github'), 'Or use your own public GitHub repo'), h('div', { class: 'inline' }, urlIn, goBtn),
        codeDisclosure(config)),
      err]
    : h('div', { class: 'cta' }, h('button', { class: 'btn primary big', type: 'button', onclick: () => go('#/pitch') }, icon('mic'), 'Start HR pitch'));

  const title = h('h1', { class: 'home-title' });
  track(splitHeading(title, o.title)); // React Bits SplitText: the words rise in

  mount(root, h('div', { class: 'home' },
    h('section', { class: 'home-main' },
      modes,
      title,
      h('p', { class: 'lead' }, o.lead),
      action),
    h('section', { class: 'how', 'aria-labelledby': 'how-title' },
      h('h2', { id: 'how-title' }, 'How it works'),
      h('ol', { class: 'how-steps' }, o.steps.map(([t, d]) => h('li', {}, h('strong', {}, t), h('span', {}, d))))),
    h('footer', { class: 'home-foot' },
      status,
      h('nav', { class: 'footlinks', 'aria-label': 'Help and data' },
        h('a', { href: '#/mic-help' }, 'Mic help'), h('a', { href: '#/privacy' }, 'Privacy and delete my data')))));
}

// ---- repo confirm ----
function confirmView() {
  const b = state.bundle;
  mount(root, h('div', { class: 'screen confirm' },
    h('h1', { class: 'title' }, `${b.owner}/${b.repo}`),
    h('p', { class: 'meta' }, b.sample ? 'Bundled sample project' : `Commit ${String(b.sha || '').slice(0, 7)}${b.folder ? `, folder ${b.folder}` : ''}`),
    h('p', { class: 'lead' }, `You'll get ${b.questions.length} questions about these ${b.files.length} files.`),
    h('ul', { class: 'files' }, b.files.map((f) => h('li', {}, h('code', { class: 'path' }, f.path), f.summary ? h('p', { class: 'sum' }, f.summary) : null))),
    h('div', { class: 'actions sticky-actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Back'),
      h('button', { class: 'btn primary big', type: 'button', onclick: () => go('#/viva') }, 'Start Code Viva'))));
}

function folderView() {
  const ctx = state.folderCtx;
  const err = h('div', { class: 'errslot', role: 'alert' });
  mount(root, h('div', { class: 'screen' },
    h('h1', { class: 'title' }, 'Pick a folder'),
    h('p', { class: 'lead' }, 'This repo has code in several top-level folders. Which one should the questions cover?'),
    h('ul', { class: 'choices' }, ctx.folders.map((f) => h('li', {}, h('button', { class: 'btn choice', type: 'button', onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true; mount(err, h('p', { class: 'muted' }, 'Reading folder…'));
      try { state.bundle = await api.analyze(ctx.url, f.path); go('#/confirm'); }
      catch (x) { btn.disabled = false; mount(err, h('p', { class: 'err' }, errorText(x)), h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Back')); }
    } }, h('span', { class: 'path' }, f.path), h('span', { class: 'count' }, `${f.codeFiles} code files`))))),
    err,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Back'))));
}

// ---- report ----
function reportView() {
  const { bundle, turns, report } = state.report;
  const exBtn = state.example ? h('button', { class: 'btn', type: 'button', onclick: () => go('#/example') }, 'See example AI feedback') : null;
  mount(root, renderReport({ bundle, turns, report,
    foot: h('div', { class: 'actions' }, exBtn, h('button', { class: 'btn primary', type: 'button', onclick: () => go('#/') }, 'Practise again')) }));
  say('Report ready');
}

async function exampleView() {
  const back = () => h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => history.back() }, 'Back'));
  try { if (!state.example) await loadSample(); } catch (x) { return mount(root, h('div', { class: 'screen' }, h('p', { class: 'err' }, errorText(x)), back())); }
  if (!state.example) return mount(root, h('div', { class: 'screen' }, h('p', {}, 'No example available.'), back()));
  if (!state.bundle) await loadSample();
  mount(root, renderExample(state.bundle, state.example, back()));
}

// ---- history ----
async function historyList() {
  mount(root, h('div', { class: 'screen' }, h('h1', { class: 'title' }, 'History'), h('p', { class: 'muted' }, 'Loading…')));
  let list; let progress = null;
  try {
    const [r, pg] = await Promise.all([api.sessions(), api.progress().catch(() => null)]);
    list = Array.isArray(r) ? r : (r.sessions || []); progress = pg;
  }
  catch (x) { return mount(root, h('div', { class: 'screen' }, h('h1', { class: 'title' }, 'History'), h('p', { class: 'err' }, errorText(x)))); }
  const del = async (s, li) => { try { await api.deleteSession(s.id); li.remove(); say('Deleted'); } catch (x) { say(errorText(x)); } };
  mount(root, h('div', { class: 'screen' },
    h('h1', { class: 'title' }, 'History'),
    progressSection(progress),
    list.length ? h('ul', { class: 'rows' }, list.map((s) => {
      const li = h('li', {});
      const when = s.created_at || s.createdAt;
      const repo = repoLabel(s.repo_key || s.repoKey);
      const name = s.mode === 'pitch' ? 'HR Pitch' : 'Code Viva';
      li.append(
        h('a', { class: 'row-main', href: `#/history/${encodeURIComponent(s.id)}` },
          h('span', { class: 'row-title' }, name),
          repo ? h('span', { class: 'row-sub' }, repo) : null,
          when ? h('span', { class: 'row-date' }, new Date(when).toLocaleString()) : null),
        h('button', { class: 'btn small', type: 'button', 'aria-label': `Delete ${name} session${when ? ' from ' + new Date(when).toLocaleString() : ''}`, onclick: () => del(s, li) }, 'Delete'));
      return li;
    })) : h('div', { class: 'empty-state' },
      h('p', { class: 'lead' }, 'No sessions yet. Each viva you finish is saved here with its report.'),
      h('a', { class: 'btn primary', href: '#/' }, 'Start practising')),
    h('nav', { class: 'footlinks', 'aria-label': 'History links' }, h('a', { href: '#/privacy' }, 'Delete all my data'), h('a', { href: '#/' }, 'Home'))));
}

/** Where a repo's code goes when it is analyzed: shown before the student presses Analyze. */
function codeDisclosure(config) {
  const ai = Array.isArray(config.processors) && config.processors.find((p) => p.name === 'AI grading');
  return ai ? h('p', { class: 'muted small' }, `Analyzing sends this repository's code to ${ai.host}.`) : null;
}

/** Patterns across finished vivas: how often each skill was explained well, and concepts that keep coming up. */
function progressSection(p) {
  if (!p || !p.sessions) return null;
  const rated = p.skills.filter((s) => s.answered);
  const weakest = rated.slice().sort((a, b) => a.strong / a.answered - b.strong / b.answered)[0];
  const next = weakest && weakest.strong < weakest.answered ? ` Practise next: ${weakest.label.toLowerCase()}.` : '';
  return h('section', { class: 'progress-sec', 'aria-labelledby': 'pg-title' },
    h('h2', { id: 'pg-title' }, 'Your progress'),
    h('p', { class: 'muted' }, `From ${p.sessions} finished viva${p.sessions === 1 ? '' : 's'}.${next}`),
    rated.length ? h('ul', { class: 'skills' }, rated.map((sk) => {
      const strong = h('span', {}, sk.strong);
      // React Bits CountUp: the number counts up as the bar below it fills.
      if (!reduceMotion()) track(island(strong, () => import('./bits/CountUp.js'), { to: sk.strong, duration: 1.1 }, pending(strong)));
      return h('li', {},
        h('div', { class: 'skill-head' }, h('span', { class: 'skill-name' }, sk.label), h('span', { class: 'skill-count' }, strong, ` of ${sk.answered} explained well`)),
        h('div', { class: 'skill-bar', 'aria-hidden': 'true' }, h('span', { style: `transform:scaleX(${(sk.strong / sk.answered).toFixed(3)})` })));
    })) : null,
    p.concepts.length ? [
      h('h3', {}, 'Keeps coming up'),
      h('ul', { class: 'missed' }, p.concepts.map((c) => h('li', {}, h('span', {}, c.name), h('span', { class: 'missed-count' }, `${c.count} ${c.count === 1 ? 'time' : 'times'}`)))),
    ] : null);
}

async function historyDetail(id) {
  mount(root, h('div', { class: 'screen' }, h('p', { class: 'muted' }, 'Loading…')));
  let s;
  try { s = await api.session(decodeURIComponent(id)); }
  catch (x) { return mount(root, h('div', { class: 'screen' }, h('p', { class: 'err' }, errorText(x)), h('a', { class: 'backlink', href: '#/history' }, 'Back to history'))); }
  let report = s.report || s.report_json || null;
  if (typeof report === 'string') { try { report = JSON.parse(report); } catch { report = null; } }
  const b = state.bundle && state.bundle.repoKey === (s.repo_key || s.repoKey) ? state.bundle : null;
  const turns = ((report && report.turns) || s.turns || []).map((t) => ({
    turnId: t.turnId || t.turn_id, transcript: t.transcript,
    result: t.result || (typeof t.result_json === 'string' ? safeJson(t.result_json) : t.result_json) || null,
    question: (b && b.questions.find((q) => q.id === (t.questionId || t.question_id))) || { text: t.questionText || t.question_id || 'Question' },
  }));
  mount(root, renderReport({ bundle: b, turns, report, subtitle: repoLabel(s.repo_key || s.repoKey) || null,
    lead: h('a', { class: 'backlink', href: '#/history' }, 'Back to history') }));
}
const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
/** 'owner/repo@sha:folder' -> 'owner/repo' or 'owner/repo, folder src' */
const repoLabel = (key) => { if (!key) return ''; const [name, rest = ''] = String(key).split('@'); const folder = rest.split(':')[1]; return folder ? `${name}, folder ${folder}` : name; };

// ---- privacy ----
function privacyView() {
  const out = h('p', { role: 'status' });
  const deleteEverything = async () => {
    try { await api.deleteAll(); await idb.clearRecordings(); await idb.clearPending(); state.report = null; state.attempts = []; mount(out, 'Everything was deleted from the server and this device.'); sure.hidden = true; }
    catch (x) { mount(out, errorText(x)); }
  };
  const sure = h('button', { class: 'btn danger', type: 'button', hidden: true, onclick: deleteEverything }, 'Yes, delete everything');
  const actions = h('div', { class: 'actions' },
    h('button', { class: 'btn danger', type: 'button', onclick: () => { sure.hidden = false; sure.focus(); } }, 'Delete all my data'), sure);
  // React Bits HoldButton: one button you press and hold for 2 seconds (Enter or Space on a keyboard) instead
  // of the two-click confirm above, which stays as the fallback.
  if (!reduceMotion()) {
    track(island(actions, () => import('./bits/HoldButton.js'), {
      children: 'Hold to delete everything', doneLabel: 'Deleting…', size: 'lg', radius: 10, holdTime: 2000, resetAfter: 1600,
      backgroundColor: 'var(--surface)', textColor: 'var(--bad)', fillColor: 'var(--bad)', fillTextColor: 'var(--on-rec)',
      onHold: deleteEverything,
      onTap: () => mount(out, 'Keep holding the button for 2 seconds to delete everything.'),
    }));
  }
  // Which outside services get the user's data comes from the server's configured providers (not today's caps).
  const procs = state.config.processors;
  const outside = !Array.isArray(procs)
    ? h('p', { class: 'muted' }, 'Couldn\'t load which services are enabled. Reload when you are online.')
    : procs.length
      ? [h('h2', {}, 'Services that receive your data'),
        h('ul', { class: 'facts' }, procs.map((p) => h('li', {}, `${p.name} (${p.host}) receives ${p.receives}.`)))]
      : h('p', { class: 'muted' }, 'This server sends nothing to outside services: no speech or AI keys are set.');
  mount(root, h('div', { class: 'screen' },
    h('h1', { class: 'title' }, 'Privacy'),
    h('ul', { class: 'facts' },
      h('li', {}, 'Recordings are saved on this device; this server does not store audio.'),
      h('li', {}, 'In the HR pitch interview, your camera only shows you to yourself as a self-view. Video is never recorded or sent.'),
      h('li', {}, 'The server keeps transcripts, grades and reports for your sessions, linked to an anonymous cookie, or to your email if you log in.'),
      h('li', {}, 'Server logs never contain audio, transcripts or emails.'),
      h('li', {}, 'The live transcript uses your browser\'s own speech recognition. In Chrome, that sends your audio to Google.')),
    outside,
    h('section', { class: 'sheet danger-zone' },
      h('h2', {}, 'Delete everything'),
      h('p', { class: 'muted' }, 'Removes every session, transcript and grade from the server, and every recording from this device. This cannot be undone.'),
      actions,
      out),
    h('nav', { class: 'footlinks', 'aria-label': 'Privacy links' }, h('a', { href: '#/history' }, 'Delete single sessions in History'), h('a', { href: '#/' }, 'Home'))));
}

// ---- optional email login (only if /api/config login:true) ----
function loginView() {
  const out = h('p', { role: 'status' });
  const email = h('input', { type: 'email', id: 'email', autocomplete: 'email', required: true });
  mount(root, h('div', { class: 'screen' },
    h('h1', { class: 'title' }, 'Log in'),
    h('p', { class: 'lead' }, 'Optional. We email you a one-time link so your history follows you to other devices.'),
    h('form', { class: 'field', onsubmit: async (e) => {
      e.preventDefault();
      try { const r = await api.authRequest(email.value.trim()); mount(out, r && r.available === false ? 'Login is not available.' : 'Check your email for the link. It works for 15 minutes.'); }
      catch (x) { mount(out, errorText(x)); }
    } }, h('label', { class: 'field-label', for: 'email' }, 'Email'), h('div', { class: 'inline' }, email, h('button', { class: 'btn primary', type: 'submit' }, 'Send link'))),
    out));
}

async function initLogin() {
  if (!state.config.login) return;
  const slot = document.getElementById('loginSlot'); if (!slot) return;
  try {
    const me = await api.authMe();
    if (me && (me.email || me.user)) {
      slot.append(h('button', { class: 'linkbtn', type: 'button', onclick: async () => { await api.logout(); location.reload(); } }, 'Log out'));
      return;
    }
  } catch { /* treat as logged out */ }
  slot.append(h('a', { href: '#/login' }, 'Log in'));
}

// ---- boot ----
(async function boot() {
  try { state.config = { ...state.config, ...(await api.config()) }; } catch { /* offline: keep defaults */ }
  initLogin();
  window.addEventListener('hashchange', route);
  route();
  resumePending().then((n) => { if (n) say(`Resumed ${n} unfinished answer${n > 1 ? 's' : ''}.`); });
  // Installable app + offline screens (service workers need HTTPS or localhost).
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
