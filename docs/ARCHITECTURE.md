# Krikbuzz Live — Architecture & Implementation Plan

## System Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients (Mobile / Desktop PWA)"]
        Web["React + Vite PWA\n(Service Worker + localStorage snapshot)"]
        WSClients["50+ Native WS Clients\n/ws?matchId=demo&since=seq"]
    end

    Nginx["Nginx Load Balancer\nHTTP + WS Upgrade"]

    subgraph API["Stateless API Tier (Node 20 + Express + ws)"]
        API1["api-1\n(Leader Lock Holder for demo sim)"]
        API2["api-2\n(Standby Sim + WS Fan-out)"]
    end

    subgraph Data["Shared State & Persistence"]
        PG[("PostgreSQL 16\n(pg Pool + SQL migrations)")]
        Redis[("Redis 7\nPub/Sub · Rate Limit · Leader Lock")]
    end

    subgraph AsyncAI["Non-Blocking AI Layer"]
        LLM["Gemini / Groq / OpenRouter\n(or deterministic fallback)"]
    end

    Web --> Nginx
    WSClients --> Nginx
    Nginx --> API1
    Nginx --> API2
    API1 <--> PG
    API2 <--> PG
    API1 <--> Redis
    API2 <--> Redis
    API1 -.->|async fire-and-forget| LLM
    API2 -.->|async fire-and-forget| LLM
```

## Database Schema (PostgreSQL)

Idempotent SQL migrations in `apps/api/src/db/migrations/001_init.sql`:

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `users` | `id UUID PK`, `email UNIQUE`, `password_hash`, `name`, `role IN ('fan','admin') DEFAULT 'fan'`, `created_at` | Auth accounts; server always forces `'fan'` on signup |
| `matches` | `id TEXT PK`, `title`, `team_a`, `team_b`, `status IN ('live','innings_break','completed')`, `max_overs`, `current_innings`, `current_over`, `batting_team`, `bowling_team`, `target`, `innings_summary_1 JSONB`, `innings_summary_2 JSONB`, `loop_count`, `last_seq`, `updated_at` | Authoritative match state & atomic monotonic `last_seq` counter |
| `balls` | `id BIGSERIAL PK`, `match_id FK`, `seq INT`, `loop_count INT`, `innings INT`, `over INT`, `ball_in_over INT`, `batter`, `bowler`, `runs_off_bat`, `extras`, `extra_type`, `total_runs`, `is_legal`, `is_wicket`, `dismissal_type`, `score_runs`, `score_wickets`, `legal_balls_total`, `overs_display`, `run_rate NUMERIC(6,2)`, `commentary`, `created_at`, `UNIQUE(match_id, seq)` | Append-only delivery ledger indexed on `(match_id, seq)` |
| `predictions` | `id UUID PK`, `match_id`, `user_id FK`, `innings`, `over`, `bucket IN ('0-5','6-10','11+')`, `points`, `scored`, `created_at`, `UNIQUE(match_id, innings, over, user_id)` | Over-runs predictions with DB-enforced one-vote-per-over |
| `chat_messages` | `id UUID PK`, `match_id`, `user_id FK`, `user_name`, `text`, `created_at` | Moderated fan chat indexed on `(match_id, created_at DESC)` |
| `push_subscriptions` | `id UUID PK`, `user_id FK NULL`, `match_id`, `endpoint UNIQUE`, `p256dh`, `auth`, `created_at` | Web Push VAPID subscriptions for wicket alerts |

## API & WebSocket Contract Mapping

- `GET /api/health` → `200 { status: "ok" }`
- `POST /api/auth/signup` → `201 { token, user }` (`role: "fan"` forced server-side; `409` duplicate email)
- `POST /api/auth/login` → `200 { token, user }` (`401` invalid credentials)
- `GET /api/matches` → `200 { matches: [...] }`
- `GET /api/matches/:id/balls?since=<seq>` → `200 { balls: [...] }` (strictly `seq > since ORDER BY seq ASC`, `404` missing match)
- `POST /api/matches/:id/predictions` (Auth) → `201` (valid), `400` (bad bucket), `409` (locked over or duplicate `23505`)
- `GET /api/matches/:id/predictions/me` (Auth) → `200 { predictions: [...] }`
- `GET /api/matches/:id/leaderboard` → `200 { leaderboard: [...] }`
- `GET /api/matches/:id/chat` → `200 { messages: [...] }`
- `POST /api/matches/:id/chat` (Auth) → `201` (allowed), `429` + `Retry-After` (>5/10s), `422` (moderation block)
- `POST /api/matches/:id/ask` → `200 { answer, groundedFacts, refused }`
- `POST /api/matches/:id/simulate` (Admin) → `401`/`403`/`200`
- `GET /api/push/public-key` & `POST /api/push/subscribe` → VAPID wicket alerts
- `WS /ws?matchId=<id>&since=<seq>` → Native `ws` gap-free buffer-then-replay protocol

## Phased Implementation Checklist

1. **Phase 1:** Scaffold TypeScript monorepo (`apps/api`, `apps/web`, `scripts`, `docs`), git init, env example.
2. **Phase 2:** PostgreSQL schema & idempotent migrations, `pg` pool + local WASM Postgres fallback, pure domain modules (`cricket.ts`, `predictions.ts`) + unit tests.
3. **Phase 3:** Express REST API, JWT auth middleware, atomic ball persistence service, native `ws` hub with gap-free reconnect replay, Redis pub/sub + rate limiter + leader lock, always-live `demo` simulator.
4. **Phase 4:** Async AI commentary, strict pre-persist chat moderation, grounded zero-hallucination `/ask` engine, G2 3-highlight innings summaries, Web Push wicket alerts.
5. **Phase 5:** Mobile-first stadium-night React + Vite + Tailwind PWA (`manifest.json`, `sw.js`, offline snapshot banner, voice ask, push toggle, Live Feed / Predict & Board / Fan Chat / Ask the Match tabs, admin modal).
6. **Phase 6:** `docker-compose.yml` (Postgres 16, Redis 7, `api-1`, `api-2`, Nginx), `README.md`, `docs/WALKTHROUGH.md`.
7. **Phase 7:** Unit tests, `scripts/contract-test.mjs`, `scripts/ws-load-replay-test.mjs`, `npm run build`, live browser verification (`375x812` and `1440x900`).

## Key Risk Areas & Mitigations

1. **Gap/duplicate race during WS reconnect:** Solved via synchronous register-in-`replaying`-buffer → chunked DB replay (`seq > since`) → synchronous drain where `msg.seq > lastSentSeq` → flip to `live`, plus client `Map<number, Ball>` deduplication.
2. **Concurrent simulator double-bowling in 2-instance deployment:** Solved via Redis distributed leader lock (`SET NX PX` with lease renewal) AND atomic `UPDATE matches SET last_seq = last_seq + 1 ... RETURNING last_seq` inside the ball transaction.
3. **AI latency or hallucination blocking live feed:** Ball commit + WS broadcast completes strictly before firing async commentary (`setImmediate` / detached promise with timeout). `/ask` passes only DB-computed JSON facts with `temperature: 0` and deterministic fallback when no API key is present.
4. **Match looping breaking monotonic `seq` or prediction uniqueness:** `loop_count` tracks the current match cycle on `matches` and `balls`. On `match_reset`, `last_seq` continues strictly monotonically, scoreboard calculations filter to the current `loop_count`, and active `predictions` for `demo` are cleared so the next round accepts fresh votes under `UNIQUE(match_id, innings, over, user_id)`.
5. **Local environment without Docker/Postgres installed:** Production uses `pg` + `ioredis` directly; when `DATABASE_URL` is omitted locally, an embedded real PostgreSQL WASM engine (`@electric-sql/pglite`) runs the exact same SQL migrations and parameterized queries so every test executes with genuine PostgreSQL semantics.
