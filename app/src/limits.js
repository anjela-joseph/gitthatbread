'use strict';

function today() {
  return new Date().toISOString().slice(0, 10);
}

function getUsage(db, kind) {
  const r = db.prepare('SELECT amount FROM usage WHERE day = ? AND kind = ?').get(today(), kind);
  return r ? r.amount : 0;
}
function addUsage(db, kind, amount) {
  db.prepare(
    'INSERT INTO usage (day, kind, amount) VALUES (?, ?, ?) ON CONFLICT(day, kind) DO UPDATE SET amount = amount + excluded.amount'
  ).run(today(), kind, amount);
}

// Per-IP fixed-window rate limiter (per minute) for /api.
function rateLimiter(perMin) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, 60000);
  timer.unref();
  return (req, res, next) => {
    if (!perMin) return next();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    let h = hits.get(ip);
    if (!h || h.resetAt <= now) {
      h = { count: 0, resetAt: now + 60000 };
      hits.set(ip, h);
    }
    h.count++;
    if (h.count > perMin) {
      res.set('Retry-After', String(Math.ceil((h.resetAt - now) / 1000)));
      return res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many requests from your network. Please wait a minute and try again.', resetAt: new Date(h.resetAt).toISOString() },
      });
    }
    next();
  };
}

// Availability = key configured AND daily cap not reached.
function createAvailability({ db, config, llm, stt, wispr, sarvam }) {
  return {
    sarvam: () => !!(sarvam && sarvam.enabled) && getUsage(db, 'stt_seconds') < config.dailySttSecondsCap,
    wispr: () => !!(wispr && wispr.enabled) && getUsage(db, 'stt_seconds') < config.dailySttSecondsCap,
    llm: () => !!(llm && llm.enabled) && getUsage(db, 'llm') < config.dailyLlmCap,
    stt: () => !!(stt && stt.enabled) && getUsage(db, 'stt_seconds') < config.dailySttSecondsCap,
  };
}

// Wrap an llm provider so each call is counted in `usage`.
function meterLlm(db, llm) {
  if (!llm) return llm;
  return {
    enabled: llm.enabled,
    async complete(args) {
      addUsage(db, 'llm', 1);
      return llm.complete(args);
    },
  };
}

module.exports = { getUsage, addUsage, rateLimiter, createAvailability, meterLlm };
