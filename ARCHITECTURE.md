# Krikbuzz Live — Architecture & Engineering Design

## System Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients (Mobile / Desktop PWA)"]
        Web["React + Vite PWA\n(Service Worker + localStorage snapshot)"]
        WSClients["50+ Native WS Clients\n/ws?matchId=demo&since=seq"]
    end

    Nginx["Nginx Load Balancer\nHTTP + WS Upgrade\n(or single-origin Express static)"]

    subgraph API["Stateless API Tier (Node 20+ + Express + ws)"]
        API1["api-1\n(Leader Lock Holder for demo sim)"]
        API2["api-2\n(Standby Sim + WS Fan-out)"]
    end

    subgraph Data["Shared State & Persistence"]
        PG[("PostgreSQL 16\n(pg Pool + SQL migrations\nor embedded PGlite fallback)")]
        Redis[("Redis 7\nPub/Sub · Lua Rate Limit · Leader Lock")]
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

```text
  [React + Vite PWA]   [50+ Native WS Clients]
          \                       /
           v                     v
   [Nginx LB (:8080)  OR  Single-Origin Express]
              |                     |
              v                     v
      [api-1 :4000]  <--Redis-->  [api-2 :4000]
       (leader sim)    Pub/Sub     (standby sim)
            |          Lua RL           |
            |          Leader Lock      |
            +---------> [PostgreSQL 16] <+
            |            (or PGlite WASM)
            `-. async setImmediate .-> [LLM Provider / Deterministic Fallback]
```

## Database Schema & Data Model (PostgreSQL)

Idempotent SQL migrations in `apps/api/src/db/migrations/001_init.sql` (applied on startup in both `pg` and embedded PGlite modes):

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `users` | `id UUID PK`, `email UNIQUE`, `password_hash`, `name`, `role IN ('fan','admin') DEFAULT 'fan'`, `created_at` | Auth accounts; server always forces `'fan'` on signup and seeds one admin from `ADMIN_EMAIL` / `ADMIN_PASSWORD` |
| `matches` | `id TEXT PK`, `title`, `team_a`, `team_b`, `status IN ('live','innings_break','completed')`, `max_overs`, `current_innings`, `current_over`, `batting_team`, `bowling_team`, `target`, `innings_summary_1 JSONB`, `innings_summary_2 JSONB`, `loop_count`, `last_seq`, `updated_at` | Authoritative match state & atomic monotonic `last_seq` counter |
| `balls` | `id BIGSERIAL PK`, `match_id FK`, `seq INT`, `loop_count INT`, `innings INT`, `over INT`, `ball_in_over INT`, `batter`, `bowler`, `runs_off_bat`, `extras`, `extra_type`, `total_runs`, `is_legal`, `is_wicket`, `dismissal_type`, `score_runs`, `score_wickets`, `legal_balls_total`, `overs_display`, `run_rate NUMERIC(6,2)`, `commentary`, `created_at`, `UNIQUE(match_id, seq)` | Append-only delivery ledger indexed on `(match_id, seq)` and `(match_id, loop_count, innings, over)` |
| `predictions` | `id UUID PK`, `match_id`, `user_id FK`, `innings`, `over`, `bucket IN ('0-5','6-10','11+')`, `points`, `scored`, `created_at`, `UNIQUE(match_id, innings, over, user_id)` | Over-runs predictions (`over` is 0-indexed) with DB-enforced one-vote-per-over |
| `chat_messages` | `id UUID PK`, `match_id`, `user_id FK`, `user_name`, `text`, `created_at` | Moderated fan chat indexed on `(match_id, created_at DESC)` |
| `push_subscriptions` | `id UUID PK`, `user_id FK NULL`, `match_id`, `endpoint UNIQUE`, `p256dh`, `auth`, `created_at` | Web Push VAPID subscriptions for wicket alerts |

### Core Data Flow Guarantees
- **Strictly monotonic `seq`:** `UPDATE matches SET last_seq = last_seq + 1 ... RETURNING *` executes inside the same transaction as inserting into `balls` (`apps/api/src/services/matchService.ts`). On demo match loop resets, `loop_count` increments and `predictions` are cleared while `last_seq` keeps rising.
- **Idempotent boot seeding:** `runMigrationsAndSeed()` (`apps/api/src/db/index.ts`) applies SQL migrations statement-by-statement and inserts the admin account + `'demo'` match using `ON CONFLICT ... DO NOTHING`.

## API & WebSocket Contract Mapping

- `GET /api/health` → `200 { status: "ok" }`
- `POST /api/auth/signup` → `201 { token, user }` (`role: "fan"` forced server-side; `409` duplicate email)
- `POST /api/auth/login` → `200 { token, user }` (`401` invalid credentials)
- `GET /api/matches` → `200 { matches: [...] }`
- `GET /api/matches/:id` → `200 { match: ... }` (`404` unknown match)
- `GET /api/matches/:id/balls?since=<seq>` → `200 { balls: [...] }` (strictly `seq > since ORDER BY seq ASC`, `404` missing match)
- `GET /api/matches/:id/facts` → `200 { facts: ... }` (authoritative DB-computed match stats)
- `POST /api/matches/:id/predictions` (Auth) → `201` (valid), `400` (bad bucket), `409` (locked over or duplicate `23505`); `over` is **0-indexed** (`0` = Over 1)
- `GET /api/matches/:id/predictions/me` (Auth) → `200 { predictions: [...] }`
- `GET /api/matches/:id/leaderboard` → `200 { leaderboard: [...] }`
- `GET /api/matches/:id/chat` → `200 { messages: [...] }`
- `POST /api/matches/:id/chat` (Auth) → `201` (allowed), `429` + `Retry-After` (>5/10s), `422` (moderation block)
- `POST /api/matches/:id/ask` → `200 { answer, groundedFacts, refused }`
- `POST /api/matches/:id/simulate` (Admin) → `401` / `403` / `200`
- `GET /api/push/public-key` & `POST /api/push/subscribe` → VAPID wicket alerts
- `WS /ws?matchId=<id>&since=<seq>` → Native `ws` gap-free buffer-then-replay protocol

## Engineering Trade-offs

1. **Native `ws` vs. Socket.IO**
   - *Choice:* Native WebSockets (`ws`) mounted on the HTTP server at `/ws`.
   - *Why:* Automated raw-WebSocket evaluators and standard browser `WebSocket` clients connect with zero protocol overhead, fewer bytes per frame, and explicit control over buffering, chunked replay, `bufferedAmount` backpressure, and pre-serialized JSON fan-out.
   - *Trade-off:* No built-in Socket.IO fallback transports or automatic room abstractions — implemented directly in `apps/api/src/services/wsHub.ts` (~275 lines).

2. **Embedded PGlite Fallback vs. Production PostgreSQL (`pg`)**
   - *Choice:* Use `pg.Pool` whenever `DATABASE_URL` is configured (production / Docker Compose), and fall back to `@electric-sql/pglite` (real PostgreSQL compiled to WASM) when `DATABASE_URL` is empty.
   - *Why:* Keeps production on real PostgreSQL while enabling zero-Docker local CI, unit/contract tests, and the 50-client WS load test against genuine Postgres SQL, constraints (`23505`), `JSONB`, and transactions.
   - *Trade-off:* PGlite is single-connection and serializes queries via an in-process promise queue (`txChain`); it is strictly for local dev/CI/single-node demos, never multi-instance deployments.

3. **Async Non-Blocking LLM Decoupling**
   - *Choice:* Commit the ball + assign `seq` + score predictions + broadcast `type: "ball"` (with `commentary: null`) **before** scheduling LLM calls via `setImmediate`.
   - *Why:* Ensures LLM latency, rate limits, or outages never stall live score delivery (`58ms` ball broadcast vs. `3091ms` mock LLM commentary lag verified by `--slow-llm`).
   - *Trade-off:* Ball cards briefly render a shimmer `"Generating commentary..."` state until the follow-up `type: "commentary"` message arrives; deterministic fallbacks activate when `LLM_API_KEY` is missing or times out.

4. **G1 Multi-Instance Redis Single-Leader Caveats**
   - *Choice:* Redis Pub/Sub (`krikbuzz:match:*`), atomic Lua sliding-window chat rate limiter (`checkRateLimit`), and `SET NX PX` + Lua leader lock (`acquireOrRenewLeaderLock`) for the `demo` simulator.
   - *Why:* Lets `api-1` and `api-2` fan out shared events while preventing two replicas from bowling simultaneously in normal operation.
   - *Known caveats:*
     - `POST /api/matches/:id/simulate` (`start`/`stop`) only toggles the **local** replica's `setInterval` timer rather than broadcasting a cluster-wide pause flag.
     - If Redis disconnects mid-match (`redisBus.isReady() === false`), `acquireOrRenewLeaderLock` falls back to returning `true` (potential dual-leader bowling spike; Postgres `UNIQUE(match_id, seq)` prevents sequence collisions).
     - `rosterByMatch` in `apps/api/src/simulator/engine.ts` is process-local, so failover resets striker/bowler indices to `0` (score, overs, and `seq` remain accurate from PostgreSQL).

5. **Optional Single-Origin Static Serving vs. Nginx Split**
   - *Choice:* `apps/api/src/server.ts` serves `apps/web/dist` automatically when compiled frontend files exist, adding an SPA fallback strictly for non-`/api` and non-`/ws` GET requests while leaving Nginx/Docker Compose unchanged.
   - *Why:* Allows deploying UI + `/api` + `/ws` on one HTTPS origin without CORS friction on simple hosts (e.g., Render/Railway/Fly), while Docker Compose continues serving static assets through Nginx in front of `api-1`/`api-2`.

## Key Risk Areas & Mitigations

1. **Gap/duplicate race during WS reconnect:** Synchronous register-in-`replaying`-buffer → chunked DB replay (`seq > since`) → synchronous drain where `msg.seq > lastSentSeq` → flip to `live`, plus client `Map<number, Ball>` deduplication.
2. **Concurrent simulator double-bowling:** Redis distributed leader lock (`SET NX PX` + Lua renew) plus atomic `UPDATE matches SET last_seq = last_seq + 1 ... RETURNING last_seq` inside the ball transaction.
3. **LLM hallucinations or off-topic drift:** All cricket math runs deterministically in TypeScript/SQL; `/ask` sends only the DB-computed JSON fact sheet (`temperature: 0`) plus regex refusal guardrails for out-of-scope questions.
4. **Match looping breaking monotonic `seq`:** `loop_count` scopes scoreboard stats to the active round while `last_seq` increases strictly monotonically across resets.
5. **Cross-origin security in production:** `NODE_ENV=production` denies unknown `Origin` headers unless matched in `CORS_ORIGIN` (or `*`), while still allowing same-origin (`!origin`) and automated CLI/test clients.

See [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) for concise evaluation walkthrough answers mapped directly to source files.
