# TODOS

Deferred work from the SPEC.md review (2026-11-29). Each item says why it was deferred and where to start. P1 = do next, P2 = this season, P3 = later.

## P1

### Run the Eng review on the amended spec
- **What:** An engineering review of SPEC.md (architecture, test plan, failure modes for the Wave 2 requirements).
- **Why:** The review stopped before its engineering pass; nothing in Wave 2 has had an engineering review.
- **Context:** Start with the transcribe chain, `processors`, and the DX requirements.
- **Effort:** ~2h

### HR Pitch interviewer: replace the watermarked clips
- **What:** The shipped interviewer clips come from HeyGen's free plan: they carry HeyGen's watermark and the source has no distinct nods (the `nodding` loop is just livelier listening). Replace them with a paid HeyGen export or the owner's own ~30 s vertical video of asking the question and then listening (shooting guide below). Cut it with ffmpeg into `question.mp4` (with audio), `listening.mp4` and `nodding.mp4` (silent seamless loops), `smile.mp4` (silent, once) and `portrait.jpg`, then list them in `app/public/interviewer/clips.json`. The full-screen interview mode and all switching logic are already built (`app/public/js/interviewer.js`, `pitch.js`).
- **Shooting guide:** phone held vertically on a stand at eye level, front camera, 1080p 30 fps; face and shoulders in frame, look into the lens; light from in front (face a window), quiet room, plain background. Script: 2 s neutral → say exactly "Who is your project for, and how does it help them?" (if the wording differs, update `PITCH_PROMPT` in pitch.js to match) → about 20 s listening silently with small natural nods every few seconds and normal blinking, eyes on the lens → a warm smile and nod for 2–3 s → hold still 1 s. Send the original file (not via WhatsApp, which compresses it).
- **Check after cutting:** lips in sync with the voice, loops have no visible jump, each clip ≤ ~2 MB.

### Default model may spend its token budget thinking
- **What:** Verify with one live call whether `claude-haiku-5-5` (default `LLM_MODEL`) truncates JSON at `max_tokens` 900/1200/3000 because adaptive thinking is on by default.
- **Why:** Truncated JSON → retry → 503 `llm_invalid`, so the student sees "try again" more often than needed.
- **Context:** If confirmed: set `output_config:{effort:'low'}` or disable thinking, raise `max_tokens`, and treat `stop_reason` `max_tokens`/`refusal` as distinct failures in `app/src/providers/llm.js`.
- **Effort:** ~1h

### LLM auth errors look retryable and are not logged
- **What:** `llmFailure` (server.js:121) maps 401/403/404 to a retryable 503 with no log; the client retries 6 times and each try is metered (~12 of `DAILY_LLM_CALLS_CAP` per answer on a bad key).
- **Context:** Add an `llm_miss` warn line like `stt_miss`, `retryable:false` for auth/model errors, and stop client retries on it.
- **Effort:** ~2h

### Grading-accuracy eval and an "I disagree" flag
- **What:** ~40 labelled answers on the sample repo across English, Hinglish, Hindi, Tamil, Malayalam and correct/partial/wrong; track verdict agreement and valid-citation rate; gate prompt/model changes on it. Add a per-turn "I disagree" flag stored in `turns`.
- **Why:** Trust in the grade is the product. No measurement exists today.
- **Context:** Also covers the design finding that "unsure" means three things (student said so / unverifiable / LLM failure): add `unsureReason`.
- **Effort:** ~2 days

## P2

- **Question rotation + "Practise this project again".** Re-serving the same 6 cached questions trains memorisation. Add a pool of 2-3 questions per kind (weighted to weak kinds and concepts), sample variants in sample.json, then the History button with `/api/progress.last`. Effort: ~1.5 days.
- **20-clip word-error-rate test to settle the engine order.** Indian-English and Hinglish technical answers through Wispr, Sarvam and Groq Whisper; keep Wispr first only if it wins. Effort: ~4h.
- **Per-owner daily quotas** under the global caps, so one student cannot drain the server's speech seconds. Effort: ~4h.
- **Campus NAT and the per-IP rate limit.** `RATE_LIMIT_PER_MIN=30` is shared by a whole campus behind one IP; document it and consider keying on the owner cookie too.
- **`STT_MODEL` per-host default.** The spec suggests Groq for `STT_BASE_URL`, but the default `whisper-1` is not a Groq model; add host defaults (api.groq.com → `whisper-large-v3-turbo`) or refuse at boot with a reason.
- **Boot provider summary.** One startup line naming why each provider is off (env var names only) and `providerReasons` in `/healthz`.
- **End interview / back / resume (design F11).** Confirm sheet, report so far, resume landing after reload, stop-and-keep audio when the tab hides mid-answer.
- **Multi-file code panel with distinct highlight kinds (design F3).** Citations to other files; question focus vs supported vs unsupported treatments, never colour alone.
- **History delete ordering.** Server DELETE first, then IndexedDB; report partial failure with retry.

## P3

- **STT circuit breaker + engine health in `/healthz`.**
- **Live-transcript (Web Speech) off toggle.**
- **Placement-cell edition.** Batch readiness and weakest-concept heatmap for a college's placement cell.
- **Shareable report card / PDF.**
- **Home and report ordering (design F1, F4); pitch compare layout at 360 px (F22).**
- **DESIGN.md** via `/design-consultation`, promoting the tokens in `app/public/css/base.css`.
- **Error-code registry** in SPEC (all codes the server emits, with anchors); consider RFC 9457 bodies; split `rate_limited` into GitHub vs app limiter codes.
- **Daily-cap reset time** (UTC midnight = 05:30 IST) shown in the UI instead of "AI grading is off".
- **`VIVA_STT_ENGINES`** env to set the engine order; env-tunable STT timeouts.
- **Local DB path** is relative to the working directory (`./data/` is not gitignored at the repo root).
- **Silence auto-stop:** the design review suggested 5 s with a "keep talking" ring instead of 3 s; kept at 3 s by decision.
