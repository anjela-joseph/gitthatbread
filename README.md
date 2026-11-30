# GitThatBread

A voice-first mock interviewer for Indian engineering students getting ready for campus placements. In **Code Viva**, you paste a link to your own public GitHub project. The app asks you six questions about it out loud, the way an interviewer would ("Walk me through your project", "What happens if two people book the last seat at once?"). You answer by speaking, and it checks your answer against your real code, showing which lines support what you said and which claims the code contradicts. In **HR Pitch**, you get 15 or 30 seconds to say who your project is for and how it helps them; it counts filler words and pace, scores clarity and delivery, and reads back a tighter version. Built for Android Chrome, works in English, Hinglish, Hindi, Tamil and Malayalam, and runs with no API keys at all (with fewer features).

## Quickstart (no keys needed)

```sh
git clone https://github.com/anjela-joseph/gitthatbread
cd gitthatbread
docker compose up
```

The first build takes a minute or two. Then open **http://localhost:3000** in Chrome and tap **Try sample project**. You play the student who built a small campus event-registration app; the interviewer asks the first question and you answer aloud.

With no keys you get the full sample project (graded by a keyword check), live captions from Chrome's own speech recognition, and compare mode for your own repositories (your recording next to a model explanation, no score). Add keys below for AI grading and accurate server-side transcription.

Needs Docker with Compose v2 (Docker Desktop on Windows or Mac). Nothing else.

## Add API keys

```sh
cp .env.example .env      # then fill in the keys you have
docker compose up -d --force-recreate
```

`.env.example` documents every setting. Three ready-made setups:

**1. No keys.** Leave `.env` out entirely. Sample project, keyword check, compare mode.

**2. Free tier: Groq for both grading and speech** (key from https://console.groq.com/keys)

```ini
LLM_PROVIDER=openai_compat
LLM_API_KEY=gsk_your_key
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_PROMPT_CHARS=14000
STT_API_KEY=gsk_your_key
STT_BASE_URL=https://api.groq.com/openai/v1
STT_MODEL=whisper-large-v3-turbo
```

`LLM_PROMPT_CHARS=14000` keeps each grading request inside Groq's free limit of 8,000 tokens a minute.

**3. Full: Anthropic grading, Wispr Flow + Sarvam for Code Viva, OpenAI Whisper for HR Pitch**

```ini
ANTHROPIC_API_KEY=sk-ant-your_key
WISPR_API_KEY=your_wispr_key
SARVAM_API_KEY=your_sarvam_key
STT_API_KEY=sk-your_openai_key
GITHUB_TOKEN=github_pat_your_token
```

Check what is switched on with `curl http://localhost:3000/healthz` (no secrets in the output), or open **Privacy** in the app, which lists every outside service and what it receives.

### Where keys are used

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | empty | AI grading with Claude. |
| `LLM_API_KEY` | empty | AI grading with any OpenAI-compatible chat API (Groq, Gemini, OpenRouter). Needs `LLM_BASE_URL`. |
| `LLM_BASE_URL` | empty | Base URL of that API, e.g. `https://api.groq.com/openai/v1`. |
| `LLM_MODEL` | by provider | `claude-haiku-5-5` for Anthropic; `openai/gpt-oss-120b` on Groq, `gemini-2.5-flash` on Gemini, `meta-llama/llama-3.3-70b-instruct:free` on OpenRouter. Any other host must set it. |
| `LLM_PROVIDER` | auto | `anthropic`, `openai_compat` or `none`. Auto: Anthropic if its key is set, else OpenAI-compatible if `LLM_API_KEY` is set, else off. |
| `LLM_PROMPT_CHARS` | `0` | Max characters of code per grading request. `0` = built-in sizes. Lower it for small free tiers. |
| `WISPR_API_KEY` | empty | Wispr Flow transcribes Code Viva answers, with your project's terms (stack, file names) as its dictionary. |
| `WISPR_BASE_URL` | `https://platform-api.wisprflow.ai/api/v1/dash` | Wispr Flow API base. |
| `SARVAM_API_KEY` | empty | Sarvam AI transcribes Code Viva answers; built for Indian accents and code-mixed Hinglish. |
| `SARVAM_BASE_URL` | `https://api.sarvam.ai` | Sarvam API base. |
| `SARVAM_MODEL` | `saaras:v4` | Sarvam speech model. |
| `STT_PROVIDER` | `openai` | `openai` or `none`. On only when `STT_API_KEY` is set. |
| `STT_API_KEY` | empty | Any Whisper-compatible speech API. Used for HR Pitch and as Code Viva's last fallback. |
| `STT_BASE_URL` | `https://api.openai.com/v1` | e.g. `https://api.groq.com/openai/v1` for Groq. |
| `STT_MODEL` | `whisper-1` | e.g. `whisper-large-v3-turbo` on Groq. |
| `GITHUB_TOKEN` | empty | Raises GitHub's limit from 60 to 5,000 requests an hour. Without it a server manages only a few new repo analyses an hour. Fine-grained token, public repositories read-only. |
| `DAILY_LLM_CALLS_CAP` | `300` | AI grading calls per day for the whole server. |
| `DAILY_STT_SECONDS_CAP` | `3600` | Seconds of audio sent to speech services per day. |
| `RATE_LIMIT_PER_MIN` | `30` | Requests per minute per IP address. |
| `TRUST_PROXY` | private networks | Which proxies to believe about the visitor's IP and https. Set `2` on Railway, or every visitor shares one rate limit. |
| `SMTP_URL` | empty | Turns on email magic-link login. Without it everyone is a guest, identified by a browser cookie. |
| `MAIL_FROM` | `GitThatBread <no-reply@localhost>` | Sender of login emails. |
| `PUBLIC_URL` | empty | Base URL inside login links, e.g. `https://192.168.1.20`. |
| `SESSION_SECRET` | generated | Signs login cookies. Generated once and stored in the database if empty. |
| `GTB_HOST` | `localhost` | The address phones open with the HTTPS profile; the certificate is issued for it. |
| `PORT` | `3000` | Port inside the container. |
| `DB_PATH` | `/data/gtb.sqlite` | SQLite file (in the `gtb-data` volume under Docker). |

Daily caps reset at midnight UTC (5:30 AM IST). When a cap is reached that service switches off until the reset and the app falls back as if it had no key.

### Which speech engine hears what

- **Code Viva:** Wispr Flow, then Sarvam, then the `STT_*` engine. The first one that returns text wins; a slow engine is abandoned after 20 to 30 seconds and the next is tried.
- **HR Pitch:** always the `STT_*` engine, because Wispr Flow removes filler words and self-corrections, and those are exactly what the pitch feedback measures.
- **Live captions while you speak:** Chrome's built-in speech recognition (Chrome sends that audio to Google).

## Use it on a phone

Chrome only allows the microphone on `https://` pages or on `localhost`, so `http://192.168.x.x:3000` will not record.

**One phone over USB** (quickest): enable USB debugging, connect the phone, then

```sh
adb reverse tcp:3000 tcp:3000
```

and open http://localhost:3000 in Chrome on the phone.

**Any phone on the same Wi-Fi:** run the bundled HTTPS proxy (Caddy with its own local certificate).

1. Find this computer's LAN IP: `ipconfig` on Windows (IPv4 Address), `ipconfig getifaddr en0` on Mac, `hostname -I` on Linux.
2. Add it to `.env` as `GTB_HOST=192.168.1.20` (your IP), then start with the profile:
   ```sh
   docker compose --profile https up -d
   ```
3. Copy the certificate authority out once:
   ```sh
   docker compose cp https:/data/caddy/pki/authorities/local/root.crt ./gtb-root.crt
   ```
4. Send `gtb-root.crt` to the phone and install it: Settings → Security → Encryption & credentials → Install a certificate → CA certificate (menu names vary by phone; search Settings for "CA certificate").
5. Open **https://192.168.1.20** on the phone.

If the phone cannot connect, allow Docker through the computer's firewall for private networks.

## Put it online (Railway)

Hosted, anyone with the link can use the app on any phone (Railway serves it over HTTPS), with no keys or setup of their own. Everyone shares your keys, so the daily caps above protect your quota.

One-time setup with the Railway CLI (`npm i -g @railway/cli`), run inside `app/`:

```sh
railway login
railway init --name gitthatbread
railway add --service gitthatbread
railway service link gitthatbread
railway volume add --mount-path /data
railway variable set --skip-deploys RAILWAY_RUN_UID=0 TRUST_PROXY=2 PORT=3000
railway up
railway domain --port 3000
```

- On Windows Git Bash, start the `volume add` line with `MSYS_NO_PATHCONV=1`, or `/data` is rewritten to a Windows path.
- Add the settings from your `.env` under **Variables** in the Railway dashboard. For keys from the terminal, use `railway variable set --stdin LLM_API_KEY` and paste the key, so it stays out of your shell history.
- The volume keeps sessions, progress and daily caps across restarts. `RAILWAY_RUN_UID=0` lets the app write to it, because Railway mounts volumes as root. `TRUST_PROXY=2` matches Railway's two proxy hops; without it every visitor shares one rate limit.
- Optional: set **Settings → Deploy → Healthcheck Path** to `/healthz`, so a broken deploy never replaces a working one.

To deploy changes later, run `railway up` from `app/`. `.railwayignore` keeps your local database and `node_modules` out of the upload.

## HR Pitch interviewer video

In HR Pitch, tapping Start opens a video-call screen: the interviewer in the main tile asks the question in her own voice, listens while you talk and smiles when you finish, while your own camera shows you to yourself in a small self-view, with live captions and call controls. Practising feels like facing a person on a call rather than talking to a screen. Your camera is only shown on your screen; video is never recorded or sent. She is a fictional AI presenter made on HeyGen's free plan, so her video carries HeyGen's watermark.

The clips live in `app/public/interviewer/` and are listed in `clips.json`. To swap in your own interviewer, film a vertical phone video, cut it into `question.mp4` (with audio), `listening.mp4` and `nodding.mp4` (silent loops), `smile.mp4` and `portrait.jpg`, list them in `clips.json`, and rebuild with `docker compose up -d --build`. Set `clips.json` to `{}` to turn the interviewer off. The exact clip spec is in [SPEC.md](SPEC.md#hr-pitch-interviewer).

## Troubleshooting

- **"The microphone needs a secure https:// link"**: you opened a plain `http://` LAN address. Use one of the phone setups above.
- **Mic blocked**: in Chrome tap the lock icon → Permissions → Microphone → Allow, then Retry.
- **"GitHub is limiting requests right now"**: the server has used its 60 GitHub requests for the hour. Set `GITHUB_TOKEN`, or try the sample project meanwhile.
- **"The AI grader hit its usage limit"**: your provider's rate limit (common on free tiers). Wait a minute; on Groq keep `LLM_PROMPT_CHARS=14000` or lower.
- **AI grading or server speech shows as off**: check `curl http://localhost:3000/healthz`, then the key names in `.env`, then run `docker compose up -d --force-recreate` so the container picks up the file.
- **Logs**: `docker compose logs -f app` prints one line per request (method, path, status, time). Logs never contain audio, transcripts, emails or keys.
- **Port 3000 already in use**: change `"3000:3000"` in `docker-compose.yml` to e.g. `"8080:3000"` and open http://localhost:8080.

## Upgrading

```sh
git pull
docker compose up -d --build
```

Sessions and progress live in the `gtb-data` Docker volume and survive upgrades; the database tables are created automatically at startup, so there are no migrations to run. `docker compose down -v` deletes all saved data.

## Privacy

- The server never stores audio: it passes each answer to the speech service in memory and then drops it. Your recordings are kept only in your own browser so you can replay them.
- Keys stay on the server: they are never sent to the browser and never logged.
- The **Privacy** screen lists every outside service the server is set up to use and what each receives, and has a button to delete all your data.

## Development

```sh
cd app
npm ci
npm test       # node:test, no keys or network needed
npm start      # Node 22.13 or newer; reads ../.env
```

Node 22, Express 4 and the built-in `node:sqlite`; vanilla JavaScript in `app/public/` with no build step. A few decorative touches use [React Bits](https://reactbits.dev) components (`app/public/js/bits/`) and a backdrop on the home and Code Viva screens: React Bits Aero Shards on wide screens with WebGPU, otherwise a [Vanta.js](https://www.vantajs.com) fog. Their libraries are pre-bundled into `app/public/vendor/` and committed, so nothing extra runs at deploy time. After changing one of those library versions in `app/package.json`, run `npm run vendor` to rebuild them. Layout:

```
docker-compose.yml   app container, plus the optional https (Caddy) profile
Caddyfile            HTTPS for phones on the LAN
app/server.js        API routes
app/src/             config, database, GitHub analysis, grading, speech and LLM providers
app/public/          the web app (installable PWA); vendor/ holds the pre-bundled React, GSAP, Motion, Vanta and vgpu
app/scripts/         npm run vendor: rebuilds app/public/vendor/
app/sample/          the bundled sample project and its six questions
app/test/            tests
SPEC.md              full behaviour and API spec
TODOS.md             open work
```
