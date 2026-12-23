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
| `DATABASE_URL` | PostgreSQL connection URI (empty → embedded PGlite) | — |
| `REDIS_URL` | Redis URI for Pub/Sub, rate limit, leader lock | — |
| `JWT_SECRET` | Secret for signing Bearer JWT tokens | dev fallback |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Seeded admin account credentials | `admin@krikbuzz.live` |
| `SIMULATOR_INTERVAL_MS` | Auto-bowl interval in ms | `2500` |
| `DEMO_MAX_OVERS` | Overs per innings for `demo` loop | `5` |
| `LLM_PROVIDER` | `gemini` \| `groq` \| `openrouter` \| `mock` | `mock` |
| `LLM_API_KEY` | Provider API key (missing → deterministic fallbacks) | — |
| `LLM_MODEL` | Override model name | provider default |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push keys for wicket alerts | — |

## Exact API & WebSocket Contract

| Endpoint | Auth | Response / Behavior |
| --- | --- | --- |
| `GET /api/health` | Public | `200 { "status": "ok" }` |
| `POST /api/auth/signup` | Public | `201 { token, user }` (`role: "fan"` forced; `409` duplicate email) |
| `POST /api/auth/login` | Public | `200 { token, user }` (`401` invalid credentials) |
| `GET /api/matches` | Public | `200 { matches: [...] }` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `200 { balls: [...] }` strictly `seq > since` ascending (`404` unknown match) |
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
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) for deep architecture notes and evaluation walkthrough answers.
