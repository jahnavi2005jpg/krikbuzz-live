# Krikbuzz Live

A production-grade, mobile-first **real-time cricket match centre with AI**, built with native WebSockets (`ws`), PostgreSQL, Redis Pub/Sub (multi-instance ready), React + Tailwind PWA, and strictly grounded zero-hallucination AI Q&A.

- **Live Demo URL:** *(deploying Dec 26 — placeholder, URL will be added after deployment)*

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

### Test Logins
- **Seeded Admin (idempotent on boot):**
  - **Email:** `admin@krikbuzz.live` (override via `ADMIN_EMAIL`)
  - **Password:** `Admin@Krikbuzz2026!` (override via `ADMIN_PASSWORD`)
- **Fan Accounts:** Evaluators can sign up **any email** via the UI or `POST /api/auth/signup` — the server ALWAYS forces `role = "fan"` regardless of request payload.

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
| `LLM_MODEL` | Override model name | provider default (`gemini-3.5-flash-lite` for Gemini, `openai/gpt-oss-20b` for Groq) |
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
| `POST /api/matches/:id/predictions` | Bearer | `201`, `400` bad bucket, `409` locked over or duplicate (`23505`). Body `{ innings, over, bucket }` — `over` is **0-indexed** (`0` = Over 1, `1` = Over 2, etc.) |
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

## Feature Status

| Requirement | Area | Status | Notes |
| --- | --- | --- | --- |
| **M1** | Auth & RBAC (`signup`, `login`, JWT, forced `fan`, admin-only `/simulate`) | Local Verified | `contract-test.mjs` verified `401` / `403` / `200`, `409` dup email, `bcrypt` cost 10 |
| **M2** | Live Feed & Cricket Math (`overs`, `runRate`, wides/no-balls, `demo` sim) | Local Verified | `npm test` (11/11) + `contract-test.mjs` + monotonic `last_seq` |
| **M3** | Native WS Realtime (`/ws`, gap-free buffer-then-replay) | Local Verified | 50-client test: `p50 14ms / p95 21ms / p99 22ms / max 22ms`, replay `[37,38,39,40,41]` |
| **M4** | Over Predictions & Live Leaderboard (`0-5`, `6-10`, `11+`) | Local Verified | 3×3 matrix (`10`/`3`/`0`), lock `409`, `UNIQUE` `409` (`23505`) |
| **M5** | Fan Chat (`429` rate limit + `422` pre-persist moderation) | Local Verified | Atomic Lua Redis limiter (`redis.ts`) + in-memory fallback; `422` absent from DB & WS |
| **M6** | Grounded AI (`/ask`, refusals, non-blocking commentary) | Local Verified (mock/fallback) / Pending Live Verification | 5 DB stats Q&As, 3 refusals, `--slow-llm` (`58ms` vs `3091ms`); live external LLM key not yet configured |
| **M7** | Mobile-First Dark UI, A11y & States | Local Verified | `5513124` fixed innings-break live recovery & RRR reset; `vite build` passes |
| **G1** | Multi-Instance WS Hub (Redis Pub/Sub + 2 APIs + Nginx) | Static Only / Pending Live Verification | Code, Lua scripts, Dockerfiles, and `nginx.conf` audited; Docker/WSL not installed locally |
| **G2** | Async AI Innings Summary (3 Highlights) | Local Verified (deterministic) / Pending Live Verification | Generates 3 grounded bullets on innings end; live external LLM untested |
| **Bonus 1** | Offline-Capable PWA (`manifest.json`, `sw.js`, offline banner) | Local Verified | App shell cache + `localStorage` snapshot fallback implemented & built |
| **Bonus 2** | Web Push Wicket Alerts (VAPID) | Static Only / Pending Live Verification | `/api/push/*`, `push.ts`, and `sw.js` listener implemented; VAPID keys not set locally |
| **Bonus 3** | Voice "Ask the Match" (`SpeechRecognition` + `speechSynthesis`) | Static Only / Pending Live Verification | Graceful unsupported fallback in `AskMatchTab.tsx`; manual browser mic test pending |

## AI Usage Log

### Where AI helped
- Generated most of the monorepo scaffold, API routes, native WebSocket hub, PostgreSQL migrations, match simulator, React PWA UI, test scripts, Docker/Nginx configs, and initial documentation under my prompts and rubric checklist.

### Where I checked and directed fixes
- Ran unit, contract, 50-client WebSocket load/replay, and single-origin smoke checks.
- Tested the live UI in Edge InPrivate including auth, predictions, chat, innings transition, and Ask Match.
- Identified and directed fixes for:
  - `apps/web/src/App.tsx` innings-break recovery & RRR reset (`5513124`).
  - AI Q&A grounding regex (`c59c42f`), atomic Lua Redis rate limiter (`c59c42f`), and contract-test timing stabilization (`c59c42f`).
  - Tightened production CORS (`NODE_ENV === 'production'`) and optional single-origin static serving in `apps/api/src/server.ts`.
  - Secret-history audit (confirming `.env`, `.pglite`, and keys remain untracked) and replacing deprecated LLM model defaults (`gemini-3.5-flash-lite` for Gemini, `openai/gpt-oss-20b` for Groq).
  - Kept unverified local Docker G1 runtime, live external LLM calls, and VAPID push delivery labeled honestly.

### Where I didn't use AI
- Scope and hosting choices for Jan 31 uptime.
- Generating and managing local keys and environment variables.
- GitHub repository setup.
- Manual browser verification.

### Runtime LLM usage
- **Ball-by-ball commentary (`apps/api/src/services/ai.ts`):** async via `setImmediate` after DB commit & WS broadcast; never blocks live delivery. Falls back to deterministic cricket templates if `LLM_API_KEY` is missing or errors.
- **Chat moderation:** hybrid fast local profanity/slur/threat filter + optional LLM JSON check run **before** persisting or broadcasting (`422` on block).
- **Grounded "Ask the Match" (`POST /api/matches/:id/ask`):** passes only DB-computed JSON facts (`temperature: 0`) with explicit refusal guardrails; deterministic fact-sheet responder runs when no API key is configured.
- **Innings summary (G2):** async 3-highlight summary generated from full innings DB stats at innings end, with deterministic fallback.

## Verification Results & Known Limitations (`c59c42f` / `5513124`)

### Verified locally
- **Latest verified commits:** `5513124` (UI build & innings-break/RRR reset fix in `apps/web/src/App.tsx`) alongside `c59c42f` (backend AI regex, atomic Redis Lua limiter, contract-test stability, and grounding audit).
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

See [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) for deep architecture notes and evaluation walkthrough answers.

## Live Deployment Verification (Dec 26, 2026)

- **Live URL:** `https://krikbuzzapi-production-b8c7c3bd.up.railway.app`
- **Health & match feed:** `GET /api/health` returned `{"status":"ok"}`; `GET /api/matches` served live `demo` match (`loopCount: 24`, ~2.50s/ball cadence across `seq 1443`–`1458`). Wides (`seq 1451`, `1453`) kept `isLegal: false`, `legalBalls`, and `overs` unchanged.
- **Replay & history:** `GET /api/matches/demo/balls?since=0` returned `1458` balls matching `lastSeq: 1458`.
- **Auth & RBAC:** `POST /api/auth/signup` and `/login` issued Bearer tokens with `role: "fan"`. `POST /api/matches/demo/simulate` returned `HTTP 401` (unauthenticated) and `HTTP 403` (fan token).
- **Predictions & leaderboard:** Valid next-over prediction (`innings: 1, over: 1, bucket: "6-10"`) accepted; duplicate and locked current-over predictions both returned `HTTP 409`. `GET /api/matches/demo/leaderboard` confirmed automatic scoring (`3` pts, `adjacentHits: 1`, `rank: 1`).
- **Chat moderation & rate limit:** Clean message accepted; abusive test string blocked with `HTTP 422`; burst test returned `200, 200, 200, 429, 429, 429`.
- **Ask the match:** Returned grounded innings 1 stats (`Rohit Sharma`, 25 off 17, SR 147.1) and refused an unanswerable Wi-Fi password query.
- **WebSocket replay:** Connecting to `/ws?matchId=demo&since=1609` (`lastSeq: 1612`) replayed `1610`, `1611`, `1612` strictly in order before streaming live balls `1613` (`age_ms=844`) and `1614` (`age_ms=262`).
- **50-client WS fan-out test:** `PASS 50/50 | seq=1689 | spread_ms=19 | min_age_ms=248 | max_age_ms=266` (`spread_ms` measured locally; `age_ms` may include minor local-to-server clock offset).
- **Operational notes:** During this check, `inningsSummary1.generatedBy` reported `"deterministic"` (non-blocking fallback active). At ~2.5s/ball, unpruned storage grows by ~1,440 balls/hour (~34,560 balls/day, or ~1.24M rows across ~36 days through Jan 31).
