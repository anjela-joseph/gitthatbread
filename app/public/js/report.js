// Report rendering: file map + legend, per-turn claims with clickable citations,
// audio playback (IndexedDB), revision concepts. Also the prerecorded example view.
import { h } from './dom.js';
import { createCodeView, citeLabel } from './codeview.js';
import { getRecording } from './idb.js';
import { audioFor, chip, keywordPanel, VERDICT_LABEL, STATUS_LABEL } from './ui.js';

const FILE_STATUSES = ['explained', 'partial', 'couldnt_explain', 'unsure', 'not_covered'];

function legend() {
  return h('ul', { class: 'legend', 'aria-label': 'Legend' },
    FILE_STATUSES.map((s) => h('li', {}, chip(s, STATUS_LABEL[s]))));
}

/** Local fallback when /finish fails: derive file status from the best verdict per file. */
export function localFileMap(bundle, turns) {
  const rank = { correct: 'explained', partial: 'partial', incorrect: 'couldnt_explain', unsure: 'unsure', no_answer: 'couldnt_explain' };
  const map = new Map((bundle?.files || []).map((f) => [f.path, 'not_covered']));
  const order = ['not_covered', 'couldnt_explain', 'unsure', 'partial', 'explained'];
  for (const t of turns) {
    if (!t.result || !t.question) continue;
    const s = rank[t.result.verdict]; if (!s) continue;
    const cur = map.get(t.question.file) || 'not_covered';
    if (order.indexOf(s) > order.indexOf(cur)) map.set(t.question.file, s);
  }
  return [...map].map(([file, status]) => ({ file, status }));
}

/**
 * opts: {bundle, turns:[{turnId, question, transcript, result, mode, followUpOf}], report, banner, cv}
 * turns[].result is a grade object, or null in compare mode.
 */
export function renderReport({ bundle, turns, report, banner, title = 'Your report' }) {
  const files = bundle ? bundle.files : [];
  const cv = files.length ? createCodeView(files) : null;
  const jump = (c) => { if (!cv) return; cv.show(c.file, [c]); cv.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };

  const fileMap = (report && report.fileMap) || (bundle ? localFileMap(bundle, turns) : []);
  const concepts = (report && report.revisionConcepts) || [];

  const cites = (list) => (list && list.length
    ? h('span', { class: 'cites' }, list.map((c) => h('button', { class: 'cite', type: 'button', onclick: () => jump(c) }, citeLabel(c))))
    : null);

  const turnCards = turns.map((t, i) => {
    const r = t.result;
    const audioSlot = h('div', { class: 'audio-slot' });
    if (t.turnId) {
      getRecording(t.turnId).then((rec) => { if (rec && rec.blob) audioSlot.append(audioFor(rec.blob).el); });
    }
    return h('article', { class: 'card turn' },
      h('h3', {}, `${i + 1}. ${t.question ? t.question.text : (t.title || 'Answer')}`),
      r ? chip(r.verdict, VERDICT_LABEL[r.verdict] || r.verdict) : chip('unsure', t.mode === 'compare' ? 'Compared, not scored' : 'Not graded'),
      t.transcript ? h('blockquote', { class: 'transcript' }, t.transcript) : null,
      audioSlot,
      r && r.feedback ? h('p', {}, r.feedback) : null,
      keywordPanel(r),
      r && r.method !== 'keyword' && r.claims && r.claims.length ? h('ul', { class: 'claims' }, r.claims.map((c) =>
        h('li', {}, chip(c.status, STATUS_LABEL[c.status] || c.status), ' ', c.text, ' ', cites(c.citations)))) : null,
      r && r.citedExplanation ? h('details', { open: true }, h('summary', {}, 'Cited explanation'), h('p', {}, r.citedExplanation)) : null,
      !r && t.question && t.question.explanation ? h('details', {}, h('summary', {}, 'Sample explanation'),
        h('p', {}, t.question.explanation), cites(t.question.explanationCitations)) : null);
  });

  return h('div', { class: 'report' },
    h('h1', {}, title),
    banner || null,
    h('section', { class: 'card' },
      h('h2', {}, 'File map'),
      legend(),
      h('ul', { class: 'filemap' }, fileMap.map((f) =>
        h('li', {}, chip(f.status, STATUS_LABEL[f.status] || f.status), ' ',
          h('button', { class: 'linkbtn', type: 'button', onclick: () => jump({ file: f.file, startLine: 1, endLine: 1 }) }, f.file))))),
    cv ? h('div', { class: 'card cvwrap' }, h('h2', {}, 'Code'), cv.el) : null,
    h('h2', {}, 'Your answers'),
    turnCards.length ? turnCards : h('p', { class: 'muted' }, 'No answers were recorded.'),
    concepts.length ? h('section', { class: 'card' },
      h('h2', {}, 'Revise these concepts'),
      h('ul', {}, concepts.map((c) => h('li', {}, typeof c === 'string' ? c : (c.title || c.text || JSON.stringify(c)))))) : null,
    report && report.source ? h('p', { class: 'muted small' }, `Revision concepts source: ${report.source}`) : null);
}

/** Prerecorded example. Tolerant of shape: {label, questionId, fictionalAnswer, grade|…, report}. */
export function renderExample(bundle, ex) {
  const grade = (ex && (ex.grade || ex)) || {};
  const q = (ex && ex.question && typeof ex.question === 'object') ? ex.question
    : bundle.questions.find((x) => x.id === (ex && ex.questionId)) || bundle.questions[0];
  const label = (ex && ex.label) || 'Prerecorded example: not your answer';
  const banner = h('div', { class: 'example-banner', role: 'note' }, h('strong', {}, label.toUpperCase()),
    h('span', {}, ' This is a fictional answer so you can see what feedback looks like. It is not your answer and not your score.'));
  return renderReport({
    bundle,
    turns: [{ question: q, transcript: ex && (ex.fictionalAnswer || ex.transcript), result: grade, turnId: null }],
    report: ex && ex.report,
    banner, title: 'Example AI feedback',
  });
}
