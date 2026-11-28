// Hash router + home / confirm / history / privacy / mic-help screens.
import { h, mount, say, errorText } from './dom.js';
import { api } from './api.js';
import * as idb from './idb.js';
import * as tts from './tts.js';
import { runViva } from './viva.js';
import { runPitch } from './pitch.js';
import { renderReport, renderExample } from './report.js';
import { resumePending, micErrorPanel } from './ui.js';

const root = document.getElementById('app');
const state = { config: { stt: false, llm: false, login: false, limits: { maxAnswerSec: 90 } }, bundle: null, mode: 'viva', lang: 'en-IN', report: null, attempts: [], folderCtx: null, example: null };
let cleanup = null;

export const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

async function loadSample() {
  const b = await api.sample();
  state.bundle = b; state.example = b.exampleFeedback || null;
  return b;
}

// ---- routing ----
async function route() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  tts.cancel();
  const [, path = '', arg] = (location.hash || '#/').slice(1).split('/');
  const need = (cond) => { if (!cond) { go('#/'); return false; } return true; };
  window.scrollTo(0, 0);
  switch (path) {
    case '': return home();
    case 'confirm': return need(state.bundle) && confirmView();
    case 'folder': return need(state.folderCtx) && folderView();
    case 'viva': if (need(state.bundle)) cleanup = runViva({ root, bundle: state.bundle, config: state.config, state, go }); return null;
    case 'pitch': cleanup = runPitch({ root, config: state.config, state, go }); return null;
    case 'report': return need(state.report) && reportView();
    case 'example': return exampleView();
    case 'history': return arg ? historyDetail(arg) : historyList();
    case 'privacy': return privacyView();
    case 'mic-help': return mount(root, h('h1', {}, 'Microphone help'), micErrorPanel({ code: 'denied' }, () => go('#/')), micErrorPanel({ code: 'insecure' }));
    case 'login': return loginView();
    default: return home();
  }
}

// ---- home ----
function home() {
  const { config } = state;
  const status = config.llm
    ? 'AI grading is on.'
    : 'AI grading off: sample project uses keyword check; your own repos use compare mode.';
  const sttNote = config.stt ? 'Server speech-to-text is on.' : 'Using your browser\'s speech recognition for transcripts.';
  const err = h('div', { class: 'errslot', role: 'alert' });
  const urlIn = h('input', { type: 'url', id: 'repo', placeholder: 'https://github.com/owner/repo', autocomplete: 'off', inputmode: 'url', 'aria-label': 'GitHub repository URL' });
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Mode' },
    ['viva', 'pitch'].map((m) => h('button', { class: 'tab' + (state.mode === m ? ' on' : ''), type: 'button', 'aria-pressed': state.mode === m ? 'true' : 'false',
      onclick: () => { state.mode = m; home(); } }, m === 'viva' ? 'Code Viva' : 'HR Pitch')));

  const sampleBtn = h('button', { class: 'btn primary big', type: 'button', onclick: async (e) => {
    e.target.disabled = true; mount(err);
    try { await loadSample(); go('#/viva'); } catch (x) { e.target.disabled = false; mount(err, h('p', {}, errorText(x))); }
  } }, 'Try sample project');

  const analyze = async (btn) => {
    const url = urlIn.value.trim();
    if (!url) { mount(err, h('p', {}, 'Paste a GitHub link first.')); urlIn.focus(); return; }
    btn.disabled = true; mount(err, h('p', { class: 'muted' }, 'Reading the repository… this can take a few seconds.')); say('Analyzing repository');
    try {
      const r = await api.analyze(url);
      if (r.needsFolder) { state.folderCtx = { url, ...r }; return go('#/folder'); }
      state.bundle = r; go('#/confirm');
    } catch (x) {
      btn.disabled = false;
      let msg = errorText(x);
      if (x.code === 'rate_limited' && x.data?.error?.resetAt) msg += ` You can try again around ${new Date(x.data.error.resetAt).toLocaleTimeString()}.`;
      mount(err, h('p', {}, msg), h('p', { class: 'muted' }, 'You can still practise with the built-in sample.'), h('button', { class: 'btn', type: 'button', onclick: () => sampleBtn.click() }, 'Try sample project'));
    }
  };
  const goBtn = h('button', { class: 'btn', type: 'button', onclick: (e) => analyze(e.target) }, 'Analyze');

  mount(root,
    h('section', { class: 'hero' },
      h('h1', {}, 'Get grilled on your own code.'),
      h('p', { class: 'lead' }, 'A voice-only mock interviewer. Answer aloud, see which lines back you up.')),
    tabs,
    state.mode === 'viva'
      ? h('div', {}, sampleBtn,
        h('form', { class: 'repoform', onsubmit: (e) => { e.preventDefault(); analyze(goBtn); } },
          h('label', { for: 'repo' }, 'Or use your own public GitHub repo'), h('div', { class: 'row' }, urlIn, goBtn)), err)
      : h('div', {}, h('p', {}, 'Practise a 15 or 30 second pitch about your project for HR rounds.'),
        h('button', { class: 'btn primary big', type: 'button', onclick: () => go('#/pitch') }, 'Start HR pitch')),
    h('p', { class: 'status' }, status, ' ', sttNote),
    h('p', { class: 'links' }, h('a', { href: '#/history' }, 'History'), ' · ', h('a', { href: '#/privacy' }, 'Privacy and delete my data'), ' · ', h('a', { href: '#/mic-help' }, 'Mic help')));
}

// ---- repo confirm ----
function confirmView() {
  const b = state.bundle;
  mount(root,
    h('h1', {}, `${b.owner}/${b.repo}`),
    h('p', { class: 'muted' }, b.sample ? 'Bundled sample project' : `Commit ${String(b.sha || '').slice(0, 7)}${b.folder ? ' · folder ' + b.folder : ''}`),
    h('p', {}, `We will ask ${b.questions.length} questions about these ${b.files.length} files:`),
    h('ul', { class: 'files' }, b.files.map((f) => h('li', {}, h('strong', {}, f.path), h('br'), h('span', { class: 'muted' }, f.summary || '')))),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary big', type: 'button', onclick: () => go('#/viva') }, 'Start Code Viva'),
      h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Back')));
}

function folderView() {
  const ctx = state.folderCtx;
  const err = h('div', { role: 'alert' });
  mount(root, h('h1', {}, 'Pick a folder'),
    h('p', {}, 'This repo has code in several top-level folders. Which one should we quiz you on?'),
    h('ul', { class: 'files' }, ctx.folders.map((f) => h('li', {}, h('button', { class: 'btn', type: 'button', onclick: async (e) => {
      e.target.disabled = true; mount(err, h('p', { class: 'muted' }, 'Reading folder…'));
      try { state.bundle = await api.analyze(ctx.url, f.path); go('#/confirm'); }
      catch (x) { e.target.disabled = false; mount(err, h('p', {}, errorText(x)), h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Back')); }
    } }, `${f.path} (${f.codeFiles} code files)`)))), err,
    h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, 'Back'));
}

// ---- report ----
function reportView() {
  const { bundle, turns, report } = state.report;
  const exBtn = state.example ? h('button', { class: 'btn', type: 'button', onclick: () => go('#/example') }, 'See example AI feedback') : null;
  mount(root, renderReport({ bundle, turns, report }),
    h('div', { class: 'row' }, exBtn, h('button', { class: 'btn primary', type: 'button', onclick: () => go('#/') }, 'Practise again')));
  say('Report ready');
}

async function exampleView() {
  try { if (!state.example) await loadSample(); } catch (x) { return mount(root, h('p', {}, errorText(x))); }
  if (!state.example) return mount(root, h('p', {}, 'No example available.'), h('button', { class: 'btn', onclick: () => go('#/') }, 'Back'));
  if (!state.bundle) await loadSample();
  mount(root, renderExample(state.bundle, state.example), h('button', { class: 'btn', type: 'button', onclick: () => history.back() }, 'Back'));
}

// ---- history ----
async function historyList() {
  mount(root, h('h1', {}, 'History'), h('p', { class: 'muted' }, 'Loading…'));
  let list;
  try { const r = await api.sessions(); list = Array.isArray(r) ? r : (r.sessions || []); }
  catch (x) { return mount(root, h('h1', {}, 'History'), h('p', {}, errorText(x))); }
  const del = async (s, li) => { try { await api.deleteSession(s.id); li.remove(); say('Deleted'); } catch (x) { say(errorText(x)); } };
  mount(root, h('h1', {}, 'History'),
    list.length ? h('ul', { class: 'hist' }, list.map((s) => {
      const li = h('li', { class: 'card' });
      const when = s.created_at || s.createdAt;
      li.append(h('a', { href: `#/history/${encodeURIComponent(s.id)}` }, `${s.mode === 'pitch' ? 'HR Pitch' : 'Code Viva'} · ${s.repo_key || s.repoKey || ''}`),
        h('p', { class: 'muted small' }, when ? new Date(when).toLocaleString() : ''),
        h('button', { class: 'btn small', type: 'button', onclick: () => del(s, li) }, 'Delete'));
      return li;
    })) : h('p', { class: 'muted' }, 'No sessions yet.'),
    h('p', {}, h('a', { href: '#/privacy' }, 'Delete all my data')), h('p', {}, h('a', { href: '#/' }, 'Home')));
}

async function historyDetail(id) {
  mount(root, h('p', { class: 'muted' }, 'Loading…'));
  let s;
  try { s = await api.session(decodeURIComponent(id)); } catch (x) { return mount(root, h('p', {}, errorText(x)), h('a', { href: '#/history' }, 'Back')); }
  let report = s.report || s.report_json || null;
  if (typeof report === 'string') { try { report = JSON.parse(report); } catch { report = null; } }
  const b = state.bundle && state.bundle.repoKey === (s.repo_key || s.repoKey) ? state.bundle : null;
  const turns = ((report && report.turns) || s.turns || []).map((t) => ({
    turnId: t.turnId || t.turn_id, transcript: t.transcript,
    result: t.result || (typeof t.result_json === 'string' ? safeJson(t.result_json) : t.result_json) || null,
    question: (b && b.questions.find((q) => q.id === (t.questionId || t.question_id))) || { text: t.questionText || t.question_id || 'Question' },
  }));
  mount(root, h('p', {}, h('a', { href: '#/history' }, 'Back to history')), renderReport({ bundle: b, turns, report }));
}
const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

// ---- privacy ----
function privacyView() {
  const out = h('p', { role: 'status' });
  const sure = h('button', { class: 'btn danger', type: 'button', hidden: true, onclick: async () => {
    try { await api.deleteAll(); await idb.clearRecordings(); await idb.clearPending(); state.report = null; state.attempts = []; mount(out, 'Everything was deleted from the server and this device.'); sure.hidden = true; }
    catch (x) { mount(out, errorText(x)); }
  } }, 'Yes, delete everything');
  mount(root, h('h1', {}, 'Privacy'),
    h('ul', {},
      h('li', {}, 'Your voice recordings stay on this device (IndexedDB). The server handles audio in memory for transcription and discards it.'),
      h('li', {}, 'The server stores transcripts, grades and reports for your sessions, linked to an anonymous cookie (or your email, if you log in).'),
      h('li', {}, 'Logs never contain audio, transcripts, or emails.')),
    h('div', { class: 'row' },
      h('button', { class: 'btn danger', type: 'button', onclick: () => { sure.hidden = false; sure.focus(); } }, 'Delete all my data'), sure),
    out, h('p', {}, h('a', { href: '#/history' }, 'Delete individual sessions in History')), h('p', {}, h('a', { href: '#/' }, 'Home')));
}

// ---- optional email login (only if /api/config login:true) ----
function loginView() {
  const out = h('p', { role: 'status' });
  const email = h('input', { type: 'email', id: 'email', autocomplete: 'email', required: true, 'aria-label': 'Email' });
  mount(root, h('h1', {}, 'Log in'), h('p', { class: 'muted' }, 'Optional. We email you a one-time link so your history follows you across devices.'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      try { const r = await api.authRequest(email.value.trim()); mount(out, r && r.available === false ? 'Login is not available.' : 'Check your email for the link (valid 15 minutes).'); }
      catch (x) { mount(out, errorText(x)); }
    } }, email, h('button', { class: 'btn primary', type: 'submit' }, 'Send link')), out);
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
  try { state.config = { ...state.config, ...(await api.config()) }; } catch { /* offline: defaults, banner shows */ }
  initLogin();
  window.addEventListener('hashchange', route);
  route();
  resumePending().then((n) => { if (n) say(`Resumed ${n} unfinished answer${n > 1 ? 's' : ''}.`); });
})();
