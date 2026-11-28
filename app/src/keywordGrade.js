'use strict';
// Keyless keyword check for the bundled sample repo. NOT AI grading: no score, never 'incorrect'.
const { cleanCitations } = require('./analyze');

const LABEL = 'Keyword check, not AI grading';
// Indic scripts have no reliable word boundaries after punctuation stripping: match by substring.
const INDIC = /[ऀ-ॿ஀-௿ഀ-ൿ]/;

function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function mentions(normText, keyword) {
  const k = normalizeText(keyword);
  if (!k) return false;
  if (INDIC.test(k)) return normText.includes(k);
  return (' ' + normText + ' ').includes(' ' + k + ' ');
}

function verdictFor(hits, n) {
  if (n > 0 && hits >= Math.ceil(0.75 * n)) return 'correct';
  if (hits >= 1) return 'partial';
  return 'unsure';
}

function gradeKeyword({ bundle, question, rubric, transcript, isFollowUp = false }) {
  const norm = normalizeText(transcript);
  const items = (Array.isArray(rubric) ? rubric : []).map((r) => ({
    r, hit: (r.keywords || []).some((k) => mentions(norm, k)),
  }));
  const hits = items.filter((i) => i.hit).length;
  const missed = items.filter((i) => !i.hit);
  const claims = items.map(({ r, hit }) => {
    const { citations } = cleanCitations(bundle, r.citation ? [r.citation] : []);
    return { text: r.concept, status: hit ? 'supported' : 'unsure', citations };
  });
  const mentioned = items.filter((i) => i.hit).map((i) => i.r.concept);
  const missing = missed.map((i) => i.r.concept);
  const feedback = [
    mentioned.length ? `You mentioned: ${mentioned.join('; ')}.` : 'None of the expected ideas were detected.',
    missing.length ? `Not detected: ${missing.join('; ')}.` : null,
    'This only checks for key words; it cannot judge whether your explanation is right.',
  ].filter(Boolean).join(' ');
  return {
    verdict: verdictFor(hits, items.length),
    claims,
    feedback,
    citedExplanation: question.explanation || null,
    followUp: !isFollowUp && missed.length ? (missed[0].r.followUp || null) : null,
    weakestClaim: missed.length ? missed[0].r.concept : null,
    revisionConcepts: missing,
    explanationCitations: question.explanationCitations || [],
    method: 'keyword',
    label: LABEL,
  };
}

module.exports = { gradeKeyword, normalizeText, verdictFor, LABEL };
