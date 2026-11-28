// Line-numbered code panel with file tabs and highlighted line ranges.
import { h, clear } from './dom.js';

/**
 * createCodeView(files) -> {el, show(file, ranges, {scroll}), highlight(ranges)}
 * files: [{path, lines:[string]}]; ranges: [{startLine, endLine, file?}] (1-based, inclusive)
 */
export function createCodeView(files) {
  const tabs = h('div', { class: 'cv-tabs', role: 'tablist', 'aria-label': 'Files' });
  const body = h('div', { class: 'cv-body', tabindex: '0', role: 'region', 'aria-label': 'Code' });
  const el = h('section', { class: 'codeview' }, tabs, body);
  let current = null; let ranges = [];

  files.forEach((f) => {
    tabs.append(h('button', { class: 'cv-tab', role: 'tab', type: 'button', 'data-path': f.path, onclick: () => show(f.path, []) }, f.path.split('/').pop()));
  });

  function render() {
    const f = files.find((x) => x.path === current);
    clear(body);
    if (!f) { body.append(h('p', { class: 'muted pad' }, 'No file selected.')); return; }
    f.lines.forEach((text, i) => {
      const n = i + 1;
      const hot = ranges.some((r) => n >= r.startLine && n <= r.endLine);
      body.append(h('div', { class: 'cv-line' + (hot ? ' hot' : ''), 'data-n': n },
        h('span', { class: 'cv-n', 'aria-hidden': 'true' }, n), h('code', {}, text || ' ')));
    });
    tabs.querySelectorAll('.cv-tab').forEach((b) => {
      const on = b.dataset.path === current;
      b.setAttribute('aria-selected', on ? 'true' : 'false'); b.classList.toggle('on', on);
      b.title = b.dataset.path;
    });
  }

  function scrollToFirst() {
    const first = body.querySelector('.cv-line.hot');
    if (!first) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    body.scrollTo({ top: Math.max(0, first.offsetTop - 24), behavior: reduce ? 'auto' : 'smooth' });
  }

  function show(path, rs = [], { scroll = true } = {}) {
    if (!files.some((f) => f.path === path)) return false;
    current = path; ranges = rs.filter((r) => !r.file || r.file === path);
    render(); if (scroll) scrollToFirst();
    return true;
  }

  function highlight(rs) { ranges = rs; render(); scrollToFirst(); }

  if (files.length) show(files[0].path, [], { scroll: false }); else render();
  return { el, show, highlight };
}

/** Short label for a citation chip, e.g. "routes/events.js:12-30" */
export function citeLabel(c) {
  return `${c.file}:${c.startLine}${c.endLine !== c.startLine ? '-' + c.endLine : ''}`;
}
