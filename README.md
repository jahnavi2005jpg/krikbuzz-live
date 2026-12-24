# Krikbuzz Live

A production-grade, mobile-first **real-time cricket match centre with AI**, built with native WebSockets (`ws`), PostgreSQL, Redis Pub/Sub (multi-instance ready), React + Tailwind PWA, and strictly grounded zero-hallucination AI Q&A.

## Highlights

- **Gap-Free Native WebSocket Hub (`/ws`)**: Buffer-then-replay protocol backed by PostgreSQL monotonic `seq` counters (`UNIQUE(match_id, seq)`), Redis Pub/Sub fan-out across `api-1` & `api-2`, single-serialize broadcasts, and client `Map<number, Ball>` deduplication.
- **Always-Live `demo` Simulator**: Auto-starts on boot with Redis distributed leader election so only one API replica bowls deliveries, loops infinitely through 5-over innings (configurable via `DEMO_MAX_OVERS`), and triggers async G2 **3-highlight innings summaries**.
- **Non-Blocking AI Pipeline**: Every ball commits and broadcasts immediately (<50 ms local target). Commentary (`type: "commentary"`), Web Push wicket alerts, and innings summaries execute asynchronously in the background.
- **Zero-Hallucination Math & `/ask`**: All cricket math (base-6 overs `14 -> "2.2"`, decimal run rate, batting/bowling tables, prediction scoring) runs in deterministic TypeScript/SQL. `/ask` passes only DB-computed JSON (`temperature: 0`) and explicitly refuses out-of-scope questions (weather, pitch report, age, future winner).
- **Predictions & Leaderboard**: Atomic per-over predictions (`0-5`, `6-10`, `11+`), lock checks, DB `UNIQUE(match_id, innings, over, user_id)` returning `409` on duplicates, exact `+10` / adjacent `+3` / miss `0` scoring.
- **Moderated Rate-Limited Fan Chat**: Redis sorted-set sliding window (`5 msgs / 10s` -> `429` + `Retry-After`), pre-persist moderation (`422` on abusive content — never saved or broadcast).
- **Mobile-First PWA + Bonuses**: Stadium-night dark UI optimized for `375px` mobile and 3-column desktop, `manifest.json` + Service Worker (`sw.js`) offline snapshot banner, VAPID Web Push wicket alerts, and Voice "Ask the Match" (`SpeechRecognition` + `speechSynthesis`).

## Quick Start (Docker Compose — Full 2-Instance G1 Stack)

```bash
cp .env.example .env
docker compose up --build
```

Services started:
- **Nginx + React PWA**: http://localhost:8080 (proxies `/api` and upgrades `/ws` across `api-1` & `api-2`)
- **PostgreSQL 16**: `localhost:5432`
- **Redis 7**: `localhost:6379`

## Quick Start (Local Development without Docker)

```bash
npm install
# Optional: set DATABASE_URL & REDIS_URL in .env.
# If DATABASE_URL is left empty, the API automatically boots embedded real PostgreSQL WASM (PGlite)
# running the exact same idempotent SQL migrations and parameterized queries.
npm run dev:api   # http://localhost:4000 (WS at ws://localhost:4000/ws)
npm run dev:web   # http://localhost:5173 (proxies /api and /ws to :4000)
```

### Default Admin Credentials (seeded idempotently on boot)
- **Email:** `admin@krikbuzz.live` (override via `ADMIN_EMAIL`)
- **Password:** `Admin@Krikbuzz2026!` (override via `ADMIN_PASSWORD`)

> Signup (`POST /api/auth/signup`) ALWAYS forces `role = "fan"` server-side regardless of request payload.

## Environment Variables (`.env.example`)

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | API HTTP/WS port | `4000` |
| `CORS_ORIGIN` | Comma-separated allowed CORS origins | `http://localhost:5173,http://localhost:8080` |
| `DATABASE_URL` | PostgreSQL connection URI (empty → embedded PGlite) | — |
| `REDIS_URL` | Redis URI for Pub/Sub, rate limit, leader lock | — |
| `JWT_SECRET` | Secret for signing Bearer JWT tokens | dev fallback |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Seeded admin account credentials | `admin@krikbuzz.live` |
| `SIMULATOR_INTERVAL_MS` | Auto-bowl interval in ms | `2500` |
| `DEMO_MAX_OVERS` | Overs per innings for `demo` loop | `5` |
| `SIMULATOR_RESET_PAUSE_MS` | Pause before innings 2 / next demo loop reset (ms) | `6000` |
| `SIMULATOR_AUTOSTART` | Auto-start the `demo` simulator on server boot | `true` |
| `LLM_PROVIDER` | `gemini` \| `groq` \| `openrouter` \| `mock` | `mock` |
| `LLM_API_KEY` | Provider API key (missing → deterministic fallbacks) | — |
| `LLM_MODEL` | Override model name | provider default (`gemini-2.5-flash` for Gemini) |
| `LLM_BASE_URL` | Optional OpenAI-compatible endpoint override (used by `--slow-llm`) | provider default |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push keys for wicket alerts | — |

## Exact API & WebSocket Contract

| Endpoint | Auth | Response / Behavior |
| --- | --- | --- |
| `GET /api/health` | Public | `200 { "status": "ok" }` |
| `POST /api/auth/signup` | Public | `201 { token, user }` (`role: "fan"` forced; `409` duplicate email) |
| `POST /api/auth/login` | Public | `200 { token, user }` (`401` invalid credentials) |
| `GET /api/matches` | Public | `200 { matches: [...] }` |
| `GET /api/matches/:id` | Public | `200 { match: ... }` (`404` unknown match) |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `200 { balls: [...] }` strictly `seq > since` ascending (`404` unknown match) |
| `GET /api/matches/:id/facts` | Public | `200 { facts: ... }` authoritative DB-aggregated match facts (`404` unknown match) |
| `POST /api/matches/:id/predictions` | Bearer | `201`, `400` bad bucket, `409` locked over or duplicate (`23505`) |
| `GET /api/matches/:id/predictions/me` | Bearer | `200 { predictions: [...] }` |
| `GET /api/matches/:id/leaderboard` | Public | `200 { leaderboard: [...] }` sorted by `points DESC, exactHits DESC, name ASC` |
| `GET /api/matches/:id/chat` | Public | `200 { messages: [...] }` |
| `POST /api/matches/:id/chat` | Bearer | `201`, `429` + `Retry-After` (>5/10s), `422` moderation block |
| `POST /api/matches/:id/ask` | Optional | `200 { answer, groundedFacts, refused }` |
| `POST /api/matches/:id/simulate` | Admin | `401` missing/bad JWT, `403` fan, `200` `{ action: "step"\|"start"\|"stop"\|"wicket"\|"boundary" }` |
| `GET /api/push/public-key` | Public | `{ publicKey, enabled }` |
| `POST /api/push/subscribe` | Optional | `201 { status: "subscribed", enabled }` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Events: `ball`, `commentary`, `chat`, `leaderboard`, `prediction_scored`, `innings_summary`, `match_status`, `match_reset`, `pong` |

## Testing & Verification

```bash
# 1. Domain unit tests (cricket math + prediction scoring matrix & lock checks)
npm test

# 2. Build both API & Web (strict TypeScript)
npm run build

# 3. Contract & security suite (against running API)
node scripts/contract-test.mjs http://localhost:4000

# 4. 50-concurrent-WS-client latency + gap-free reconnect replay test
node scripts/ws-load-replay-test.mjs http://localhost:4000 ws://localhost:4000/ws

# 5. AI grounding, out-of-scope refusal, chat 422/429 audit
node scripts/ai-grounding-audit.mjs http://localhost:4000 ws://localhost:4000/ws

# 6. Non-blocking async commentary audit (3s mock slow LLM via LLM_BASE_URL)
node scripts/ai-grounding-audit.mjs --slow-llm
```

## Verification Results & Known Limitations (`c59c42f`)

### Verified locally
- `npm run build` — passed (strict TypeScript build across `apps/api` and `apps/web`).
- `npm test` — **11/11** passed (`cricket.test.ts` and `predictions.test.ts`).
- `node scripts/contract-test.mjs` — **13/13** passed (auth, forced `role="fan"`, RBAC `401`/`403`/`200`, `since=N`, predictions `400`/`201`/`409`, chat `422`/`429`, grounded `/ask` & weather refusal).
- `node scripts/ws-load-replay-test.mjs` — 50 concurrent WS clients passed with 0 gaps and 0 duplicates: **p50 14ms / p95 21ms / p99 22ms / max 22ms**; reconnect replay caught up exactly `[37,38,39,40,41]`.
- `node scripts/ai-grounding-audit.mjs` — core grounding (5 stats questions vs. DB facts, 3 refusals, `422` absent from DB & WS, `429` + `Retry-After`) passed.
- `node scripts/ai-grounding-audit.mjs --slow-llm` — ball broadcast arrived in **58ms** while delayed mock LLM commentary arrived **3091ms** later asynchronously.

### Not runtime-verified locally
- **G1 Docker Compose multi-instance runtime** (`api-1`, `api-2`, Redis 7, Postgres 16, Nginx): neither Docker Desktop nor WSL is installed on the local verification machine (statically audited only).
- **Live external LLM provider call:** local `.env` uses `LLM_PROVIDER=mock` with no `LLM_API_KEY` set (deterministic fallbacks verified; live external provider call untested).
- **Web Push (VAPID) delivery:** `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are empty in local `.env` (endpoints and `sw.js` listener implemented, live delivery untested).
- **Voice "Ask the Match" microphone flow:** implemented in `apps/web/src/components/AskMatchTab.tsx` with browser fallback; manual microphone interaction was not tested.

### Known G1 static caveats
- `POST /api/matches/:id/simulate` (`start`/`stop`) only toggles the **local** replica's `setInterval` timer rather than broadcasting a cluster-wide pause flag; on a 2-instance stack, the peer replica may still acquire the leader lock.
- On a transient Redis outage (`redisBus.isReady() === false`), `acquireOrRenewLeaderLock` in `apps/api/src/services/redis.ts` falls back to returning `true` (potential dual-leader bowling rate spike; Postgres `UNIQUE(match_id, seq)` prevents sequence collisions).
- `rosterByMatch` in `apps/api/src/simulator/engine.ts` is process-local; if the leader replica crashes mid-innings and the standby takes over, batter/bowler rotation indices reset to `0` (score, overs, and `seq` remain accurate from PostgreSQL).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) for deep architecture notes and evaluation walkthrough answers.
