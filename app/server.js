'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');

// Local (non-Docker) runs: load ../.env or ./.env if present. Docker passes env via compose.
for (const p of [path.join(__dirname, '..', '.env'), path.join(__dirname, '.env')]) {
  try { process.loadEnvFile(p); break; } catch { /* missing file is fine */ }
}

const { loadConfig } = require('./src/config');
const { openDb, getSecret } = require('./src/db');
const { requestLogger, logError } = require('./src/log');
const { rateLimiter, createAvailability, meterLlm, addUsage, getUsage } = require('./src/limits');
const { createGithub, GhError } = require('./src/github');
const { analyzeRepo, buildSampleBundle } = require('./src/analyze');
const { createStt, createWispr, createSarvam } = require('./src/providers/stt');
const { createLlm } = require('./src/providers/llm');
const { gradeKeyword } = require('./src/keywordGrade');
const { gradeAnswer, isIDontKnow, noAnswerResult, idkResult } = require('./src/grade');
const { analyzeText, gradePitch } = require('./src/pitch');
const { createAuth, createMailer } = require('./src/auth');

class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const TURN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const GH_STATUS = { bad_url: 400, not_found_or_private: 404, rate_limited: 429, empty_repo: 422, no_code: 422, too_large: 422, timeout: 504, github_error: 502 };
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const VERDICT_FILE_STATUS = { correct: 'explained', partial: 'partial', incorrect: 'couldnt_explain', no_answer: 'couldnt_explain', unsure: 'unsure' };

function hostOf(url) {
  try { return new URL(url).hostname || null; } catch { return null; }
}

/**
 * Outside services that receive the user's data, for the privacy screen. Built from configured providers
 * (enabled = key and required settings present), not from today's caps, so the list does not change when a
 * daily limit is hit. Hostnames only: never keys, userinfo, paths or query strings.
 */
function listProcessors({ config, llm, stt, wispr, sarvam }) {
  const out = [];
  const add = (name, host, receives) => { if (host) out.push({ name, host, receives }); };
  if (wispr && wispr.enabled) add('Wispr Flow', hostOf(config.wisprBaseUrl), 'answer audio');
  if (sarvam && sarvam.enabled) add('Sarvam AI', hostOf(config.sarvamBaseUrl), 'answer audio');
  if (stt && stt.enabled) add('Speech-to-text', hostOf(config.sttBaseUrl), 'answer audio');
  if (llm && llm.enabled) {
    add('AI grading', config.llmProvider === 'anthropic' ? 'api.anthropic.com' : hostOf(config.llmBaseUrl), 'transcripts and the analyzed repository code');
  }
  if (config.smtpUrl) add('Email', hostOf(config.smtpUrl), 'your email address, for login links');
  return out;
}

function createApp(opts = {}) {
  const config = opts.config || loadConfig();
  const db = opts.db || openDb(config.dbPath);
  const secret = getSecret(db, config.sessionSecret);
  const llmRaw = opts.llm || createLlm(config);
  const llm = meterLlm(db, llmRaw);
  const stt = opts.stt || createStt(config);
  const wispr = opts.wispr || createWispr(config);
  const sarvam = opts.sarvam || createSarvam(config);
  const github = opts.github || createGithub({ token: config.githubToken });
  const mailer = opts.mailer !== undefined ? opts.mailer : createMailer(config);
  const avail = createAvailability({ db, config, llm, stt, wispr, sarvam });
  const processors = listProcessors({ config, llm: llmRaw, stt, wispr, sarvam });
  const sample = buildSampleBundle(opts.sampleDir);
  const auth = createAuth({ db, config, secret, mailer });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use(requestLogger(opts.logSink));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'microphone=(self)' });
    next();
  });

  app.get('/healthz', (req, res) => {
    let dbOk = false;
    try { db.prepare('SELECT 1').get(); dbOk = true; } catch { /* reported below */ }
    res.status(dbOk ? 200 : 503).json({ ok: dbOk, db: dbOk, providers: { stt: avail.stt(), llm: avail.llm(), wispr: avail.wispr(), sarvam: avail.sarvam() } });
  });

  const jsonParser = express.json({ limit: '256kb' });
  app.use('/api', rateLimiter(config.rateLimitPerMin));
  app.use('/api', jsonParser);
  app.use('/api', auth.owner);

  // ---------- helpers ----------
  /** Uncommon words a Code Viva answer is likely to contain: stack names, file names, repo name. For Wispr's dictionary. */
  function projectTerms(repoKey) {
    const b = repoKey ? getBundle(repoKey) : null;
    if (!b) return [];
    const words = [b.repo, ...((b.overview && b.overview.stack) || []).map((s) => s.name)];
    for (const f of b.files || []) { const base = f.path.split('/').pop(); words.push(base, base.replace(/\.[^.]+$/, '')); }
    return [...new Set(words.filter((w) => typeof w === 'string' && w.length > 2 && w.length <= 40))].slice(0, 60);
  }

  function getBundle(repoKey) {
    if (typeof repoKey !== 'string' || repoKey.length > 400) return null;
    if (repoKey === sample.bundle.repoKey) return sample.bundle;
    const r = db.prepare('SELECT json FROM repo_cache WHERE key = ?').get(repoKey);
    if (!r) return null;
    try { return JSON.parse(r.json); } catch { return null; }
  }
  function questionFor(bundle, id) {
    const q = bundle.questions.find((x) => x.id === id);
    if (!q) return null;
    return bundle.sample ? { ...q, revisionConcepts: sample.revision[q.id] || [] } : q;
  }
  function checkTurnId(id) {
    if (!TURN_ID_RE.test(id)) throw new AppError(400, 'bad_turn_id', 'Invalid turn id.');
    return id;
  }
  function getTurn(turnId, ownerId) {
    const t = db.prepare('SELECT * FROM turns WHERE turn_id = ?').get(turnId);
    if (t && t.owner_id !== ownerId) throw new AppError(404, 'not_found', 'Not found.');
    return t || null;
  }
  function getSession(id, ownerId) {
    if (!SESSION_ID_RE.test(String(id))) throw new AppError(404, 'not_found', 'Not found.');
    const s = db.prepare('SELECT * FROM sessions WHERE id = ? AND owner_id = ?').get(id, ownerId);
    if (!s) throw new AppError(404, 'not_found', 'Not found.');
    return s;
  }
  const inflight = new Map();
  function once(key, fn) {
    let p = inflight.get(key);
    if (!p) {
      p = Promise.resolve().then(fn).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    return p;
  }
  function llmFailure(e) {
    if (e instanceof AppError) return e;
    // Unusable output twice: a 503 that is never stored under the turnId, so the next try grades for real.
    if (e && e.code === 'llm_invalid') return new AppError(503, 'llm_invalid', 'The AI grader returned an unusable answer. Please try again.');
    if (e && (e.status === 429 || e.status === 413)) {
      return new AppError(503, 'llm_rate_limited', 'The AI grader hit its usage limit. Wait a minute and try again.');
    }
    return new AppError(503, 'llm_unavailable', 'The AI grader did not respond. Please retry.');
  }

  // ---------- public config / sample ----------
  app.get('/api/config', (req, res) => {
    res.json({ stt: avail.stt(), llm: avail.llm(), wispr: avail.wispr(), sarvam: avail.sarvam(), login: auth.available(), limits: { maxAnswerSec: config.maxAnswerSec, maxUploadBytes: config.maxUploadBytes }, processors });
  });

  app.get('/api/sample', (req, res) => {
    res.json({ ...sample.bundle, exampleFeedback: sample.exampleFeedback });
  });

  // ---------- auth ----------
  app.use('/api/auth', auth.router);

  // ---------- repo analysis ----------
  app.post('/api/repos/analyze', ah(async (req, res) => {
    const { url, folder } = req.body || {};
    try {
      const out = await analyzeRepo({ url, folder, db, github, llm, llmAvailable: avail.llm, promptChars: config.llmPromptChars });
      res.json(out);
    } catch (e) {
      if (e instanceof GhError) {
        throw new AppError(GH_STATUS[e.code] || 502, e.code, e.message, e.extra || {});
      }
      throw e;
    }
  }));

  // ---------- transcribe ----------
  app.post('/api/turns/:turnId/transcribe', express.raw({ type: 'audio/*', limit: '12mb' }), ah(async (req, res) => {
    const turnId = checkTurnId(req.params.turnId);
    const existing = getTurn(turnId, req.ownerId);
    if (existing && existing.stt_json) return res.json(JSON.parse(existing.stt_json));
    const body = req.body;
    if (!Buffer.isBuffer(body)) throw new AppError(415, 'unsupported_media', 'Send raw audio with Content-Type audio/webm, audio/ogg or audio/mp4.');
    if (body.length === 0) throw new AppError(400, 'empty_audio', 'The recording was empty.');
    const mime = String(req.headers['content-type'] || 'audio/webm');
    // Code Viva: WAV answers try Wispr, then Sarvam (whichever have keys), then Whisper with the project's terms as a hint.
    // HR Pitch always uses Whisper with no hint: its filler-word count needs the raw words.
    const kind = req.get('x-turn-kind') === 'viva' ? 'viva' : 'pitch';
    const isWav = /^audio\/(wav|x-wav|wave)$/i.test(mime.split(';')[0].trim());
    const vivaEngines = kind === 'viva' && isWav ? [['wispr', wispr, avail.wispr], ['sarvam', sarvam, avail.sarvam]].filter(([, , ok]) => ok()) : [];
    if (!vivaEngines.length && !avail.stt()) return res.json({ available: false });
    const langHint = String(req.get('x-lang-hint') || '').slice(0, 10);
    const terms = kind === 'viva' ? projectTerms(String(req.get('x-repo-key') || '').slice(0, 300)) : [];
    const result = await once('stt:' + turnId, async () => {
      let r = null; let engine = 'whisper';
      for (const [name, provider] of vivaEngines) {
        try { r = await provider.transcribe({ buffer: body, mime, langHint, dictionary: terms }); engine = name; break; } catch { /* next one */ }
      }
      if (!r) {
        if (!avail.stt()) throw new AppError(503, 'stt_unavailable', 'The speech service did not respond. Please retry.');
        try {
          r = await stt.transcribe({ buffer: body, mime, langHint, prompt: terms.join(', ') });
        } catch {
          throw new AppError(503, 'stt_unavailable', 'The speech service did not respond. Please retry.');
        }
      }
      addUsage(db, 'stt_seconds', Math.max(1, Math.ceil(r.durationSec || 1)));
      const out = { transcript: r.transcript, confidence: r.confidence, language: r.language, engine };
      db.prepare(
        `INSERT INTO turns (turn_id, owner_id, kind, stt_json, created_at) VALUES (?, ?, 'stt', ?, ?)
         ON CONFLICT(turn_id) DO UPDATE SET stt_json = excluded.stt_json WHERE owner_id = excluded.owner_id`
      ).run(turnId, req.ownerId, JSON.stringify(out), Date.now());
      return out;
    });
    res.json(result);
  }));

  // ---------- sessions ----------
  app.post('/api/sessions', ah(async (req, res) => {
    const { mode, repoKey } = req.body || {};
    if (mode !== 'viva' && mode !== 'pitch') throw new AppError(400, 'bad_mode', 'mode must be "viva" or "pitch".');
    let key = null;
    if (mode === 'viva') {
      if (!getBundle(repoKey)) throw new AppError(404, 'repo_not_found', 'That repository is not loaded. Analyze it again or use the sample project.');
      key = repoKey;
    }
    const id = crypto.randomBytes(12).toString('hex');
    db.prepare('INSERT INTO sessions (id, owner_id, mode, repo_key, created_at) VALUES (?, ?, ?, ?, ?)').run(id, req.ownerId, mode, key, Date.now());
    res.status(201).json({ sessionId: id });
  }));

  // ---------- progress across sessions ----------
  // Each question kind is a skill an interviewer probes; follow-ups are skipped so a question counts once.
  const SKILLS = {
    walkthrough: 'Explaining the whole project', design: 'Defending design choices', flow: 'Tracing how data flows',
    structure: 'Explaining how the code is organised', failure: 'Handling failures and edge cases', tradeoff: 'Trade-offs and scaling',
  };
  app.get('/api/progress', (req, res) => {
    const rows = db.prepare("SELECT repo_key, report_json FROM sessions WHERE owner_id = ? AND mode = 'viva' AND report_json IS NOT NULL ORDER BY created_at DESC LIMIT 50").all(req.ownerId);
    const skills = new Map(); const concepts = new Map(); const bundles = new Map(); let sessions = 0;
    for (const r of rows) {
      let rep; try { rep = JSON.parse(r.report_json); } catch { continue; }
      const turns = (rep.turns || []).filter((t) => t.kind !== 'followup' && t.result && t.result.verdict);
      if (!turns.length) continue;
      sessions++;
      if (!bundles.has(r.repo_key)) bundles.set(r.repo_key, getBundle(r.repo_key));
      const bundle = bundles.get(r.repo_key);
      for (const t of turns) {
        const q = bundle && bundle.questions.find((x) => x.id === t.questionId);
        if (q && SKILLS[q.kind]) {
          const sk = skills.get(q.kind) || { kind: q.kind, label: SKILLS[q.kind], answered: 0, strong: 0 };
          sk.answered++; if (t.result.verdict === 'correct') sk.strong++;
          skills.set(q.kind, sk);
        }
        if (t.result.verdict !== 'correct') {
          for (const c of t.result.revisionConcepts || []) if (typeof c === 'string' && c.trim()) concepts.set(c.trim(), (concepts.get(c.trim()) || 0) + 1);
        }
      }
    }
    const order = Object.keys(SKILLS);
    res.json({
      sessions,
      skills: [...skills.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
      concepts: [...concepts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 6),
    });
  });

  app.get('/api/sessions', (req, res) => {
    const rows = db.prepare('SELECT id, mode, repo_key, created_at, report_json FROM sessions WHERE owner_id = ? ORDER BY created_at DESC LIMIT 100').all(req.ownerId);
    res.json(rows.map((r) => ({ id: r.id, mode: r.mode, repoKey: r.repo_key, createdAt: r.created_at, finished: !!r.report_json })));
  });

  app.get('/api/sessions/:id', ah(async (req, res) => {
    const s = getSession(req.params.id, req.ownerId);
    const turns = db.prepare("SELECT turn_id, kind, question_id, transcript, result_json, created_at FROM turns WHERE session_id = ? AND owner_id = ? ORDER BY created_at").all(s.id, req.ownerId);
    res.json({
      id: s.id, mode: s.mode, repoKey: s.repo_key, createdAt: s.created_at,
      report: s.report_json ? JSON.parse(s.report_json) : null,
      turns: turns.map((t) => ({ turnId: t.turn_id, kind: t.kind, questionId: t.question_id, transcript: t.transcript, result: t.result_json ? JSON.parse(t.result_json) : null, createdAt: t.created_at })),
    });
  }));

  app.delete('/api/sessions/:id', ah(async (req, res) => {
    const s = getSession(req.params.id, req.ownerId);
    db.prepare('DELETE FROM turns WHERE session_id = ? AND owner_id = ?').run(s.id, req.ownerId);
    db.prepare('DELETE FROM sessions WHERE id = ? AND owner_id = ?').run(s.id, req.ownerId);
    res.json({ ok: true });
  }));

  app.delete('/api/me/data', (req, res) => {
    const o = req.ownerId;
    db.prepare('DELETE FROM turns WHERE owner_id = ?').run(o);
    db.prepare('DELETE FROM sessions WHERE owner_id = ?').run(o);
    if (o.startsWith('user:')) {
      const u = db.prepare('SELECT email FROM users WHERE id = ?').get(o.slice(5));
      if (u) db.prepare('DELETE FROM login_tokens WHERE email = ?').run(u.email);
      db.prepare('DELETE FROM users WHERE id = ?').run(o.slice(5));
    }
    db.prepare('DELETE FROM owners WHERE id = ?').run(o);
    const fresh = 'g_' + crypto.randomBytes(16).toString('hex');
    auth.setOwnerCookie(req, res, fresh);
    db.prepare('INSERT OR IGNORE INTO owners (id, created_at) VALUES (?, ?)').run(fresh, Date.now());
    res.json({ ok: true });
  });

  // ---------- viva grading ----------
  app.post('/api/turns/:turnId/grade', ah(async (req, res) => {
    const turnId = checkTurnId(req.params.turnId);
    const existing = getTurn(turnId, req.ownerId);
    if (existing && existing.result_json) return res.json(JSON.parse(existing.result_json));
    const b = req.body || {};
    const keywordMode = !avail.llm() && b.repoKey === sample.bundle.repoKey;
    if (!avail.llm() && !keywordMode) {
      const t0 = typeof b.transcript === "string" ? b.transcript.trim() : null;
      if (b.confirmed !== true || t0 === null || (t0 && !isIDontKnow(t0))) return res.json({ available: false });
    }
    if (b.confirmed !== true) throw new AppError(400, 'not_confirmed', 'The transcript must be confirmed (confirmed: true) before grading.');
    const session = getSession(b.sessionId, req.ownerId);
    if (session.mode !== 'viva') throw new AppError(400, 'bad_session', 'This session is not a code viva.');
    const bundle = getBundle(b.repoKey);
    if (!bundle || b.repoKey !== session.repo_key) throw new AppError(404, 'repo_not_found', 'That repository is not loaded for this session.');
    const question = questionFor(bundle, b.questionId);
    if (!question) throw new AppError(400, 'bad_question', 'Unknown question id.');
    if (typeof b.transcript !== 'string') throw new AppError(400, 'bad_transcript', 'transcript must be a string.');
    const isFollowUp = b.isFollowUp === true;
    const followUpText = typeof b.followUpText === 'string' ? b.followUpText.slice(0, 300) : '';
    const transcript = b.transcript.slice(0, 6000);

    const result = await once('grade:' + turnId, async () => {
      let out;
      const t = transcript.trim();
      if (!t) out = noAnswerResult(question);
      else if (isIDontKnow(t)) out = idkResult(question);
      else {
        if (keywordMode) {
          out = gradeKeyword({ bundle, question, rubric: sample.rubrics[question.id], transcript: t, isFollowUp });
        } else {
          try {
            out = await gradeAnswer({ llm, bundle, question, transcript: t, isFollowUp, followUpText, promptChars: config.llmPromptChars });
          } catch (e) {
            throw llmFailure(e);
          }
        }
      }
      if (out.followUp) {
        const claim = db.prepare('UPDATE sessions SET followup_used = 1 WHERE id = ? AND owner_id = ? AND followup_used = 0').run(session.id, req.ownerId);
        if (claim.changes !== 1) out.followUp = null;
      }
      db.prepare(
        `INSERT INTO turns (turn_id, session_id, owner_id, kind, question_id, transcript, confirmed, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(turn_id) DO UPDATE SET session_id = excluded.session_id, kind = excluded.kind, question_id = excluded.question_id,
           transcript = excluded.transcript, confirmed = 1, result_json = excluded.result_json WHERE owner_id = excluded.owner_id`
      ).run(turnId, session.id, req.ownerId, isFollowUp ? 'followup' : 'viva', question.id, transcript, JSON.stringify(out), Date.now());
      return out;
    });
    res.json(result);
  }));

  // ---------- finish / report ----------
  function buildReport(session, bundle) {
    const turns = db.prepare("SELECT turn_id, kind, question_id, transcript, result_json FROM turns WHERE session_id = ? AND owner_id = ? AND result_json IS NOT NULL ORDER BY created_at").all(session.id, session.owner_id);
    const parsed = turns.map((t) => ({ turnId: t.turn_id, kind: t.kind, questionId: t.question_id, transcript: t.transcript, result: JSON.parse(t.result_json) }));
    const byFile = new Map();
    for (const t of parsed) {
      const q = bundle.questions.find((x) => x.id === t.questionId);
      if (!q) continue;
      const st = VERDICT_FILE_STATUS[t.result.verdict] || 'unsure';
      byFile.set(q.file, [...(byFile.get(q.file) || []), st]);
    }
    const fileMap = bundle.files.map((f) => {
      const sts = byFile.get(f.path);
      let status = 'not_covered';
      if (sts && sts.length) {
        const set = new Set(sts);
        if (set.size === 1) status = sts[0];
        else if (set.has('explained') && (set.has('couldnt_explain') || set.has('partial'))) status = 'partial';
        else status = ['couldnt_explain', 'partial', 'unsure', 'explained'].find((s) => set.has(s));
      }
      return { file: f.path, status };
    });
    // Revision concepts: from LLM grades if any, else sample/question topics, else generic.
    const concepts = [];
    const add = (c) => { if (typeof c === 'string' && c && !concepts.includes(c)) concepts.push(c); };
    const weak = parsed.filter((t) => t.result.verdict !== 'correct');
    let source = 'generic';
    (weak.length ? weak : parsed).forEach((t) => (t.result.revisionConcepts || []).forEach(add));
    if (concepts.length) source = bundle.sample ? 'sample' : 'llm';
    if (concepts.length && parsed.some((t) => t.result && t.result.method === 'keyword')) source = 'keyword';
    if (concepts.length < 3) {
      const qs = weak.length ? weak.map((t) => bundle.questions.find((x) => x.id === t.questionId)).filter(Boolean) : bundle.questions;
      qs.forEach((q) => ((bundle.sample ? sample.revision[q.id] : null) || []).forEach(add));
      if (concepts.length >= 3 && bundle.sample) source = 'sample';
    }
    if (concepts.length < 3 && bundle.sample) bundle.questions.forEach((q) => (sample.revision[q.id] || []).forEach(add));
    if (concepts.length < 3) {
      source = concepts.length ? source : 'questions';
      bundle.questions.forEach((q) => add(`How ${q.file} fits into the project`));
    }
    return { fileMap, turns: parsed, revisionConcepts: concepts.slice(0, 5), source, repoKey: bundle.repoKey, finishedAt: Date.now() };
  }

  app.post('/api/sessions/:id/finish', ah(async (req, res) => {
    const s = getSession(req.params.id, req.ownerId);
    if (s.report_json) return res.json(JSON.parse(s.report_json));
    let report;
    if (s.mode === 'viva') {
      const bundle = getBundle(s.repo_key);
      if (!bundle) throw new AppError(404, 'repo_not_found', 'The repository for this session is no longer available.');
      report = buildReport(s, bundle);
    } else {
      const turns = db.prepare("SELECT turn_id, transcript, result_json FROM turns WHERE session_id = ? AND owner_id = ? ORDER BY created_at").all(s.id, req.ownerId);
      report = { attempts: turns.map((t) => ({ turnId: t.turn_id, transcript: t.transcript, result: t.result_json ? JSON.parse(t.result_json) : null })), finishedAt: Date.now() };
    }
    db.prepare('UPDATE sessions SET report_json = ? WHERE id = ? AND owner_id = ?').run(JSON.stringify(report), s.id, req.ownerId);
    res.json(report);
  }));

  // ---------- pitch ----------
  app.post('/api/pitch/:turnId/grade', ah(async (req, res) => {
    const turnId = checkTurnId(req.params.turnId);
    const existing = getTurn(turnId, req.ownerId);
    if (existing && existing.result_json && existing.kind === 'pitch') return res.json(JSON.parse(existing.result_json));
    const b = req.body || {};
    const transcript = typeof b.transcript === 'string' ? b.transcript.slice(0, 3000) : '';
    const durationSec = Number(b.durationSec);
    const measuredOf = () => analyzeText(transcript, Number.isFinite(durationSec) ? durationSec : 0);
    if (!avail.llm()) return res.json({ available: false, measured: measuredOf() });
    if (b.confirmed !== true) throw new AppError(400, 'not_confirmed', 'The transcript must be confirmed (confirmed: true) before grading.');
    if (b.windowSec !== 15 && b.windowSec !== 30) throw new AppError(400, 'bad_window', 'windowSec must be 15 or 30.');
    if (!Number.isFinite(durationSec) || durationSec < 0 || durationSec > 120) throw new AppError(400, 'bad_duration', 'durationSec must be between 0 and 120.');
    let sessionId = null;
    if (b.sessionId !== undefined && b.sessionId !== null) sessionId = getSession(b.sessionId, req.ownerId).id;
    const result = await once('pitch:' + turnId, async () => {
      let out;
      try {
        out = await gradePitch({ llm, transcript, durationSec, windowSec: b.windowSec });
      } catch (e) {
        throw llmFailure(e);
      }
      if (!out) throw new AppError(503, 'llm_invalid', 'The AI grader returned an unusable answer. Please retry.');
      db.prepare(
        `INSERT INTO turns (turn_id, session_id, owner_id, kind, transcript, confirmed, result_json, created_at)
         VALUES (?, ?, ?, 'pitch', ?, 1, ?, ?)
         ON CONFLICT(turn_id) DO UPDATE SET session_id = excluded.session_id, kind = 'pitch', transcript = excluded.transcript,
           confirmed = 1, result_json = excluded.result_json WHERE owner_id = excluded.owner_id`
      ).run(turnId, sessionId, req.ownerId, transcript, JSON.stringify(out), Date.now());
      return out;
    });
    res.json(result);
  }));

  app.use('/api', (req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'No such API endpoint.' } });
  });

  // ---------- static ----------
  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir, { index: 'index.html', maxAge: 0 }));
  app.get('*', (req, res, next) => {
    if (req.method !== 'GET' || path.extname(req.path)) return next();
    res.sendFile(path.join(publicDir, 'index.html'), (err) => { if (err) next(); });
  });

  // ---------- errors ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') {
      req.resume();
      return res.status(413).json({ error: { code: 'too_large', message: 'That upload is too large (limit 12 MB for audio, 256 KB for JSON).' } });
    }
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
      return res.status(400).json({ error: { code: 'bad_json', message: 'The request body was not valid JSON.' } });
    }
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
    }
    if (err && err.status && err.code && err.status < 500) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    }
    if (err && err.status === 502 && err.code === 'mail_error') {
      return res.status(502).json({ error: { code: 'mail_error', message: err.message } });
    }
    logError(`unhandled ${err && err.name ? err.name : 'error'}`);
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong on our side. Please try again.' } });
  });

  return { app, db, config, close: () => { try { db.close(); } catch { /* already closed */ } } };
}

module.exports = { createApp, AppError };

if (require.main === module) {
  const { app, config } = createApp();
  const server = app.listen(config.port, () => {
    console.log(JSON.stringify({ t: new Date().toISOString(), msg: 'listening', port: config.port }));
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
