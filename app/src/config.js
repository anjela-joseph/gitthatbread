'use strict';
const fs = require('fs');
const path = require('path');

function str(v, d = '') {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : d;
}
function num(v, d) {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : d;
}

// Express "trust proxy": which proxies to believe about the visitor's IP and https. A hop count ("2") or a
// comma-separated list of addresses/subnets. Default trusts private-network proxies (Docker, Caddy).
function trustProxy(v) {
  const s = str(v);
  if (!s) return 'loopback, linklocal, uniquelocal';
  return /^\d+$/.test(s) ? Number(s) : s;
}

// Default model per provider; openai_compat falls back to a known free-tier model by base URL host.
function defaultModel(provider, baseUrl) {
  if (provider === 'anthropic') return 'claude-haiku-5-5';
  if (provider !== 'openai_compat') return '';
  let host = '';
  try { host = new URL(baseUrl).hostname; } catch { /* no default */ }
  const byHost = {
    'api.groq.com': 'openai/gpt-oss-120b',
    'generativelanguage.googleapis.com': 'gemini-2.5-flash',
    'openrouter.ai': 'meta-llama/llama-3.3-70b-instruct:free',
  };
  return byHost[host] || '';
}

function loadConfig(env = process.env) {
  const defaultDb = fs.existsSync('/data') ? '/data/gtb.sqlite' : path.join(process.cwd(), 'data', 'gtb.sqlite');
  const llmBaseUrl = str(env.LLM_BASE_URL).replace(/\/+$/, '');
  const llmProvider = str(env.LLM_PROVIDER) || (str(env.ANTHROPIC_API_KEY) ? 'anthropic' : str(env.LLM_API_KEY) ? 'openai_compat' : 'none');
  return {
    port: num(env.PORT, 3000),
    dbPath: str(env.DB_PATH, defaultDb),
    llmProvider,
    llmModel: str(env.LLM_MODEL, defaultModel(llmProvider, llmBaseUrl)),
    llmBaseUrl,
    llmApiKey: str(env.LLM_API_KEY),
    anthropicKey: str(env.ANTHROPIC_API_KEY),
    sttProvider: str(env.STT_PROVIDER, 'openai'),
    sttKey: str(env.STT_API_KEY),
    sttBaseUrl: str(env.STT_BASE_URL, 'https://api.openai.com/v1').replace(/\/+$/, ''),
    sttModel: str(env.STT_MODEL, 'whisper-1'),
    // Wispr Flow for Code Viva answers (HR Pitch always uses the STT_* provider). Unset = Viva uses STT_* too.
    wisprKey: str(env.WISPR_API_KEY),
    sarvamKey: str(env.SARVAM_API_KEY),
    sarvamBaseUrl: str(env.SARVAM_BASE_URL, 'https://api.sarvam.ai').replace(/\/+$/, ''),
    sarvamModel: str(env.SARVAM_MODEL, 'saaras:v4'),
    wisprBaseUrl: str(env.WISPR_BASE_URL, 'https://platform-api.wisprflow.ai/api/v1/dash').replace(/\/+$/, ''),
    githubToken: str(env.GITHUB_TOKEN),
    dailyLlmCap: num(env.DAILY_LLM_CALLS_CAP, 300),
    llmPromptChars: num(env.LLM_PROMPT_CHARS, 0), // 0 = built-in sizes; set lower for small free-tier token limits
    dailySttSecondsCap: num(env.DAILY_STT_SECONDS_CAP, 3600),
    rateLimitPerMin: num(env.RATE_LIMIT_PER_MIN, 30),
    trustProxy: trustProxy(env.TRUST_PROXY),
    smtpUrl: str(env.SMTP_URL),
    mailFrom: str(env.MAIL_FROM, 'GitThatBread <no-reply@localhost>'),
    publicUrl: str(env.PUBLIC_URL).replace(/\/+$/, ''),
    sessionSecret: str(env.SESSION_SECRET),
    maxAnswerSec: 90,
    maxUploadBytes: 12 * 1024 * 1024,
  };
}

module.exports = { loadConfig };
