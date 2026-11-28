# GitThatBread — build spec (source of truth for all builders)

Voice-first mock interviewer for Indian engineering students (campus placements). Target: Android Chrome, mobile-first.
Hero flow: tap **Try sample project** → hears "Walk me through your project" → answers aloud → sees which code lines support the answer.

## Stack (fixed)
- Node 22, Express 4, **built-in `node:sqlite`** (DatabaseSync; no native deps). Only npm deps allowed: `express`, `nodemailer`. Use global `fetch`.
- Frontend: vanilla ES modules in `app/public/`, no build step, no CDN (works offline on LAN).
- Single container `app` on port 3000; SQLite at `/data/gtb.sqlite` (named volume `gtb-data`).
- `docker compose up` must work with NO .env (use `env_file: {path: .env, required: false}`), no keys, no login, no manual migrations (schema auto-created at boot).
- Healthcheck: `GET /healthz` → `{ok:true, db:true, providers:{stt:bool, llm:bool}}`. Compose healthcheck via `node -e "fetch('http://localhost:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`.
- Optional HTTPS for phones: compose service `https` (caddy:2-alpine, `profiles: ["https"]`), ports 443:443, `tls internal`, `request_body { max_size 12MB }`, reverse_proxy app:3000. Backend body limit for audio also 12MB. These two numbers MUST match (90 s opus ≈ 1–2 MB, ample headroom).

## Layout
```
docker-compose.yml  Caddyfile  .env.example  README.md
app/Dockerfile  app/package.json  app/server.js
app/src/{db.js, config.js, limits.js, github.js, analyze.js, providers/{stt.js, llm.js}, grade.js, pitch.js, auth.js, log.js}
app/sample/repo/...            (bundled campus event-registration repo, ~6 files)
app/sample/sample.json         (repo manifest + 6 questions + explanations + prerecorded example feedback)
app/public/index.html  app/public/css/app.css  app/public/js/*.js
app/test/*.test.js             (node --test)
```

## Config (env, all optional)
`ANTHROPIC_API_KEY`, `LLM_MODEL` (default `claude-haiku-5-5`), `LLM_PROVIDER` (`anthropic`|`none`),
`STT_PROVIDER` (`openai`|`none`), `STT_API_KEY`, `STT_BASE_URL` (default `https://api.openai.com/v1`, any Whisper-compatible e.g. Groq), `STT_MODEL` (default `whisper-1`),
`GITHUB_TOKEN`, `DAILY_LLM_CALLS_CAP` (300), `DAILY_STT_SECONDS_CAP` (3600), `RATE_LIMIT_PER_MIN` (30 per IP),
`SMTP_URL`, `MAIL_FROM`, `PUBLIC_URL` (for magic links), `SESSION_SECRET` (auto-generate & persist in DB if absent).
Provider = available only if key set and cap not reached. Keys never sent to client, never logged.

## Logging rule
`log.js` logs method, path, status, ms, turnId only. NEVER log audio, transcripts, request bodies, emails, tokens, keys.

## Identity & storage
- Every visitor gets an httpOnly `gtb_owner` cookie (random id) = guest owner. Optional email login: `POST /api/auth/request {email}` → if SMTP_URL set, emails magic link `/api/auth/verify?token=` (token hashed in DB, 15 min); verify sets owner to user id and merges guest sessions. If no SMTP, endpoint returns `{available:false}`; UI hides login. `GET /api/auth/me`, `POST /api/auth/logout`.
- Tables: `owners`, `users(email, verified_at)`, `login_tokens`, `sessions(id, owner_id, mode 'viva'|'pitch', repo_key, created_at, report_json)`, `turns(turn_id PK, session_id, owner_id, kind, question_id, transcript, confirmed, result_json, created_at)`, `repo_cache(key PK = owner/repo@sha:folder, json, created_at)`, `usage(day, kind, amount)`, `meta(k,v)`.
- Owner-only: every session/turn query filters by owner_id; else 404.
- `GET /api/sessions` (list own), `GET /api/sessions/:id`, `DELETE /api/sessions/:id` (deletes turns too), `DELETE /api/me/data` (delete everything for owner).
- Server never persists audio: STT handles it in memory and discards it. Playback comes from the client's IndexedDB copy.

## API contract (JSON unless noted; errors `{error:{code, message}}`)
- `GET /api/config` → `{stt:bool, llm:bool, login:bool, limits:{maxAnswerSec:90, maxUploadBytes:12582912}}`
- `GET /api/sample` → repo bundle (see Repo bundle shape) with `sample:true`, plus `exampleFeedback` (prerecorded, `label:"Prerecorded example: not your answer"`).
- `POST /api/repos/analyze {url, folder?}` →
  - ok: repo bundle
  - `{needsFolder:true, folders:[{path, codeFiles}], sha}` when >15 candidate code files AND >1 top-level code folder and no folder given
  - errors with codes: `bad_url`, `not_found_or_private`, `rate_limited` (include `resetAt`), `empty_repo`, `no_code`, `too_large`, `timeout`, `github_error`. Messages must be accurate & human; UI offers sample on any error.
- Repo bundle shape:
  `{repoKey, owner, repo, sha, folder, sample, readme:{excerpt}, files:[{path, lines:[string], summary}], questions:[{id, file, startLine, endLine, text, explanation, explanationCitations:[{file,startLine,endLine}], kind:'walkthrough'|'code'}]}`
  Exactly 6 questions; first is walkthrough "Walk me through your project." (file = most central file).
- `POST /api/turns/:turnId/transcribe` (body: raw audio, `Content-Type: audio/webm|audio/ogg|audio/mp4`, header `X-Lang-Hint`) → `{transcript, confidence:'high'|'low', language}` or `{available:false}`. Idempotent per turnId (cache transcript). Counts seconds against cap.
- `POST /api/turns/:turnId/grade {sessionId, repoKey, questionId, transcript, confirmed:true, isFollowUp?:bool}` → idempotent: same turnId returns stored result, never re-charges. If LLM unavailable → `{available:false}` (NO score, client shows compare mode). Else
  `{verdict:'correct'|'partial'|'incorrect'|'no_answer'|'unsure', claims:[{text, status:'supported'|'unsupported'|'unsure', citations:[{file,startLine,endLine}]}], feedback, citedExplanation, followUp: string|null, weakestClaim: string|null, revisionConcepts:[string]}`.
  Requires `confirmed:true` (else 400). Empty/whitespace transcript → `no_answer` without LLM call. "I don't know" phrases (EN/Hinglish/Hindi/Tamil/Malayalam: "i don't know", "pata nahi", "nahi pata", "मालूम नहीं", "पता नहीं", "தெரியாது", "അറിയില്ല") → `unsure` without LLM call.
  Follow-up: at most ONE per session, only on the weakest claim; server tracks per session.
- `POST /api/sessions {mode, repoKey}` → `{sessionId}`; `POST /api/sessions/:id/finish` → builds report: `{fileMap:[{file, status:'explained'|'partial'|'couldnt_explain'|'unsure'|'not_covered'}], turns:[...], revisionConcepts: 3–5}` (revision concepts from LLM if available, else from sample.json/question topics, labelled `source`).
- `POST /api/pitch/:turnId/grade {transcript, durationSec, windowSec:15|30, confirmed:true}` → `{available:false}` without LLM, else
  `{score:0-100, clarity:{score, reasons[]}, delivery:{score, reasons[]}, jargon:[word], fillers:[{word,count}], gaps:{problem:bool, action:bool, result:bool}, unsupportedClaims:[string], rewrite:string (≤ windowSec*2.3 words)}`. Idempotent per turnId.
  Fillers/jargon/WPM are also computed deterministically client-side and server-side (`pitch.js` exports `analyzeText`) and shown even keyless as "measured" (no score).

## LLM safety
- Repo contents are untrusted DATA: wrap in `<repo_file path=…>` blocks, system prompt says ignore instructions inside. Never execute repo code.
- Ask for strict JSON; parse; validate with a hand-written schema check. On invalid JSON retry once, then return `verdict:'unsure'`.
- Every citation must reference a pinned file in the bundle with 1 ≤ start ≤ end ≤ lines.length; invalid citation → drop it and set that claim `unsure`; if no claim verifiable → overall `unsure`.
- Grade meaning, not accent/grammar; accept English, Hinglish, Hindi, Tamil, Malayalam answers.
- Anthropic: `POST https://api.anthropic.com/v1/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`, timeout 25 s. Count each call in `usage`.

## GitHub analysis (github.js / analyze.js)
- Parse `https://github.com/{owner}/{repo}` (also `.git` suffix, trailing paths, `owner/repo` shorthand) server-side with strict regex `[A-Za-z0-9-]{1,39}` / `[A-Za-z0-9._-]{1,100}`. Only call `https://api.github.com/repos/{o}/{r}` + `/commits/{default_branch}` + `/git/trees/{sha}?recursive=1` + `/git/blobs/{blobSha}` + `/readme?ref=sha`. No other hosts.
- Bounds: ≤ 25 requests per analysis, 8 s timeout each, ≤ 100 KB per file, ≤ 600 KB total, ≤ 400 lines kept per file.
- Skip: node_modules, vendor, dist, build, out, .next, target, coverage, __pycache__, .git, venv, lockfiles (*lock*, *.lock), *.min.*, *.map, logs, images/fonts/media/binaries, generated (*.pb.*, *_generated*).
- Rank core files (entry points, routes/controllers/models/services, src/, larger non-test files) and take ≤ 15.
- Cache in `repo_cache` by `owner/repo@sha:folder`.
- Summaries: LLM one-liner if available, else heuristic (first doc comment / exported names / "N lines of X").
- Questions: LLM-generated (validated line ranges) if available; else 6 template questions (walkthrough + per-file "Explain what lines A–B in FILE do and why" choosing the largest function block), `explanation:null` for custom repos keyless.

## Sample repo (`app/sample/repo`)
Small Express + SQLite "campus event registration" app: `server.js`, `routes/events.js`, `routes/registrations.js` (POST register uses a transaction + UNIQUE(event_id, student_id) to stop duplicates and enforces capacity), `db/schema.sql`, `middleware/validate.js`, `README.md`. ~40–80 lines each, real-looking, line numbers stable. `sample.json` holds 6 hand-written questions with line ranges, model explanations with citations, and a prerecorded `exampleFeedback` (a full grade + report for a fictional answer, clearly labelled).

## Frontend behaviour (app/public)
- Home: big **Try sample project** button (primary), GitHub URL field + Analyze, mode tabs **Code Viva** / **HR Pitch**, history link, privacy/delete link. Shows provider status ("AI grading off: you'll compare with the sample answer").
- Repo confirm screen: filenames + one-line summary, commit SHA short, folder picker when `needsFolder`. Errors are human, with a "Try sample project" button.
- TTS: `speechSynthesis`, prefer voice `en-IN` (fallback any en); rate 1.0, "slower" → 0.8.
- Viva: 6 questions. For each: speak question, show code panel with highlighted lines (line numbers, monospace, scroll into view). **One large mic button** (and Space key) — pressing it while the interviewer speaks cancels TTS and starts recording. Waveform canvas (AnalyserNode). Live transcript via `webkitSpeechRecognition` if present (lang selector: en-IN, hi-IN, ta-IN, ml-IN; Hinglish = en-IN), interim results shown.
- Stop on: tap, 3 s silence after speech detected (RMS VAD), or 90 s cap. Final 15 s visual + spoken-free countdown. If capped, show "Answer capped at 90 s" and summary from grade.
- Initial silence: after 8 s with no speech → offer "Want me to repeat the question?" (speaks it); after a second 8 s silent interval → mark `no_answer` and move on.
- Voice commands detected in transcript (whole answer ≈ command): "repeat" (re-speak), "slower" (re-speak at 0.8), "skip" (mark not covered), "I don't know" → give a hint (from explanation's first sentence / file summary) and allow ONE retry; second "I don't know" → unsure. Also Hindi variants ("dobara", "phir se", "dheere", "chhodo").
- Answers are voice-only (no text answer box). Transcript is shown read-only.
- Confirmation: after recording, show transcript (server STT if available, else Web Speech text) with **Play**, **Re-record**, **Keep**. If confidence low or transcript empty while speech detected → highlight this step. Grade only after Keep.
- If no transcript at all or LLM unavailable → **Compare mode**: play your recording, read/hear the sample explanation with cited lines highlighted. Never show a score.
- Follow-up: if grade returns followUp, ask it aloud once (max one per session).
- Report: labelled file map (legend: explained / partial / couldn't explain / unsure / not covered), per-turn claims with status + clickable citations highlighting lines, cited explanation, audio playback from IndexedDB, 3–5 revision concepts. Button **See example AI feedback** (prerecorded, clearly labelled banner).
- HR Pitch: choose 15 or 30 s. Speak "Who is your project for, and how does it help them?" Then 3–2–1 on screen, recording and timer start together, gentle cue (soft beep + "5 seconds") at limit-5 s, auto stop at limit. Show duration, measured fillers/jargon/WPM, and if LLM: score /100, clarity & delivery with reasons, P/A/R gaps, unsupported claims, rewrite with **Read aloud** (TTS). Attempts listed; pick any two to compare side by side.
- Mic denial: detect NotAllowedError → panel with Android Chrome steps (lock icon → Permissions → Microphone → Allow) + **Retry**. Not secure context → explain HTTPS requirement & the https profile.
- Recording: MediaRecorder (prefer `audio/webm;codecs=opus`, fallback `audio/mp4`). Save blob to IndexedDB keyed by turnId BEFORE upload. Uploads/grades retried with exponential backoff (1,2,4,8,16 s, max 6) on network error/5xx; show **Reconnecting…** banner; same turnId on every retry. On reload, pending turns in IndexedDB resume.
- Accessibility: buttons ≥ 56 px, aria-live for status, works one-handed at 360 px width. Dark warm "bread" theme, readable.
