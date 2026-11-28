'use strict';
// Logs method, path (no query string), status, duration and turnId only.
// Never logs bodies, audio, transcripts, emails, tokens or keys.
const TURN_RE = /^\/api\/(?:turns|pitch)\/([A-Za-z0-9_-]{1,64})\//;

function requestLogger(sink = (line) => console.log(line)) {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const p = req.path || '';
      const m = TURN_RE.exec(p);
      const entry = { t: new Date().toISOString(), method: req.method, path: m ? p.replace(m[1], ':turnId') : p, status: res.statusCode, ms: Math.round(ms) };
      if (m) entry.turnId = m[1];
      sink(JSON.stringify(entry));
    });
    next();
  };
}

function logError(message) {
  // Only a short, fixed message: callers must not pass user data.
  console.error(JSON.stringify({ t: new Date().toISOString(), level: 'error', message: String(message).slice(0, 200) }));
}

module.exports = { requestLogger, logError };
