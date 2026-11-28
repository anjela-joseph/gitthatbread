'use strict';
const { createApp } = require('../server');
const { loadConfig } = require('../src/config');

async function startServer({ llm, stt, wispr, sarvam, env = {} } = {}) {
  const config = loadConfig({ DB_PATH: ':memory:', RATE_LIMIT_PER_MIN: '100000', ...env });
  const { app, close } = createApp({ config, llm, stt, wispr, sarvam, mailer: null, logSink: () => {} });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  function client() {
    let cookie = '';
    return async function call(method, path, { json, body, headers = {} } = {}) {
      const h = { ...headers };
      if (cookie) h.cookie = cookie;
      if (json !== undefined) { h['content-type'] = 'application/json'; body = JSON.stringify(json); }
      const res = await fetch(base + path, { method, headers: h, body });
      const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of sc) cookie = c.split(';')[0];
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data };
    };
  }
  return { base, client, close: async () => { await new Promise((r) => server.close(r)); close(); } };
}

function fakeLlm(responder) {
  const llm = { enabled: true, calls: 0, async complete(args) { llm.calls++; return responder(args, llm.calls); } };
  return llm;
}

const GOOD_GRADE = JSON.stringify({
  verdict: 'correct',
  claims: [{ text: 'Uses a transaction', status: 'supported', citations: [{ file: 'routes/registrations.js', startLine: 14, endLine: 25 }] }],
  feedback: 'Good answer.', citedExplanation: 'The check and insert share a transaction.',
  followUp: 'What does immediate() do?', weakestClaim: 'Uses a transaction', revisionConcepts: ['Transactions'],
});

module.exports = { startServer, fakeLlm, GOOD_GRADE };
