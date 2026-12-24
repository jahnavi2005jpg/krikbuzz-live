# Krikbuzz Live — Evaluation Walkthrough Guide

Concise answers to the 3 core architecture walkthrough questions, backed by exact file paths in this repository.

---

## 1. How does a reconnecting fan get every missed ball without gaps or duplicates?

### Server-side buffer-then-replay protocol (`apps/api/src/services/wsHub.ts`)
1. **Immediate buffered registration (`handleConnection`):** The moment a client opens `WS /ws?matchId=demo&since=N`, the server synchronously registers the socket in the match room with `state = 'replaying'`, `lastSentSeq = since`, and an empty `buffer[]` **before** awaiting PostgreSQL.
2. **Monotonic DB replay (`replayAndPromote`):** The server queries `getBallsSince(db, matchId, cursor, 500)` (`SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`) in chunks of 500 (`apps/api/src/services/matchService.ts`). Each ball is sent in ascending `seq` order and updates `session.lastSentSeq`.
3. **Atomic drain & promote:** Because Node.js runs single-threaded between `await` points, draining `session.buffer` (filtering strictly to `entry.seq > session.lastSentSeq` sorted ascending) and flipping `session.state = 'live'` execute synchronously with **zero** `await`s in between — eliminating the classic check-then-subscribe gap race.
4. **Monotonic sequence guarantee (`recordBallTransaction`):** Inside a single PostgreSQL transaction, `UPDATE matches SET last_seq = last_seq + 1 ... RETURNING *` assigns `seq` with a `UNIQUE(match_id, seq)` constraint (`apps/api/src/db/migrations/001_init.sql`). Even across demo match loops (`resetMatchForNextLoop`), `last_seq` never resets backwards — only `loop_count` increments — so reconnecting clients with an older `since` never collide.

### Client-side deduplication & prediction UI (`apps/web/src/hooks/useMatchSocket.ts`, `apps/web/src/App.tsx`, `apps/web/src/components/PredictBoardTab.tsx`)
- The React app stores deliveries in a `Map<number, BallEvent>` keyed by `seq` (idempotent merge, preserving async commentary if already attached).
- `highestSeqRef` tracks the maximum `seq` received and is passed as `?matchId=demo&since=<highestSeq>` on reconnect with exponential backoff + random jitter.
- `apps/web/src/components/PredictBoardTab.tsx` locks predictions on the upcoming over, displays user badges (`Pending`, `+10 Exact`, `+3 Close`, `0`), and updates the leaderboard live when `"type": "prediction_scored"` / `"type": "leaderboard"` events arrive.

---

## 2. How do we stop the AI from inventing stats (and keep commentary non-blocking)?

### Non-blocking commentary (`apps/api/src/simulator/engine.ts` → `stepOnce`)
1. `recordBallTransaction` commits the delivery and updates match totals + over-end prediction scoring atomically.
2. `wsHub.broadcast(matchId, result.ball)` immediately publishes the ball (with `commentary: null`) to Redis / connected WebSocket clients (<50 ms local target).
3. Only **after** the broadcast finishes does `setImmediate(() => void runAsyncPostBallJobs(...))` invoke `generateBallCommentary`. When the LLM (or deterministic template fallback) responds, it saves the line to PostgreSQL and broadcasts `{ type: "commentary", seq, commentary }` to patch the matching card in place.

### Strictly grounded Q&A (`apps/api/src/services/matchService.ts` + `apps/api/src/services/ai.ts`)
1. **Zero LLM math:** `computeGroundedFacts` aggregates `score`, `wickets`, `overs` (base-6 `14 -> "2.2"`), `runRate` (exact decimal `runs / (legalBalls / 6)`), `battingTable`, `bowlingTable`, `partnerships`, `last6Balls`, `overByOverRuns`, `fallOfWickets`, `topScorer`, and `bestBowler` strictly in TypeScript/SQL from the `balls` table.
2. **Closed-world prompt + `temperature: 0`:** `answerMatchQuestion` sends **only** that JSON fact sheet with strict system rules to copy numbers verbatim and never extrapolate.
3. **Hard refusal guardrails:** Out-of-scope patterns (weather, pitch report, player age, future winner, off-topic trivia) immediately return `{ refused: true, answer: "I can't answer that because it isn't in the live match data..." }`. When `LLM_API_KEY` is missing, `deterministicAskResponder` still answers strictly from `GroundedFacts` and refuses unsupported queries.
4. **Pre-persist chat moderation & atomic rate limiting:** `POST /api/matches/:id/chat` (`apps/api/src/server.ts`) enforces sliding-window rate limits (`5 / 10s`) via the atomic Lua script in `apps/api/src/services/redis.ts` (`checkRateLimit`, with in-memory fallback when Redis is absent) and runs `moderateChatMessage` (local profanity/slur/threat filter + LLM check when configured) **before** `saveChatMessage` or `wsHub.broadcast`, returning HTTP `422` on violations. Multi-instance simulator leadership uses `acquireOrRenewLeaderLock` / `releaseLeaderLock` (`SET NX PX` + Lua renew/release) in the same file (`apps/api/src/services/redis.ts`).

---

## 3. What breaks first at 100,000 concurrent fans, and how do we scale?

### What breaks first (in order)
1. **Single-node WebSocket FDs, memory & event-loop fan-out:** Even with pre-serialized JSON (`fanOutLocal` in `apps/api/src/services/wsHub.ts`), 100k TLS/WS sockets exceed typical default OS file-descriptor limits (`ulimit -n`), consume ~3–6 GB of RAM in Node socket buffers, and saturate a single CPU core during bursty events (chat fan-out amplification: 100 chat msgs/sec × 100k clients = **10M WS frames/sec**!).
2. **Thundering-herd reconnects & PostgreSQL read storms:** After a transient network blip or deploy restart, 100k clients simultaneously opening `/ws?since=N` issue 100k parallel `SELECT * FROM balls WHERE seq > $2` queries, exhausting the `pg` connection pool (`max: 20`).
3. **Redis Pub/Sub single-thread bottleneck & LLM quota:** Every chat/ball event fanned out across dozens of Node replicas saturates one Redis pub/sub thread; uncached `/ask` or per-chat LLM moderation bursts hit provider rate limits/timeouts.

### Exact scaling plan
1. **Horizontal WS Gateway Tier:** Run ~20–30 stateless WS gateway pods (Node/uWebSockets.js or Go/Rust) behind an L4/L7 load balancer with tuned `ulimit -n`, TCP keepalives, and Redis Cluster / NATS JetStream sharded by `matchId`.
2. **Kill chat amplification:** Separate hot **ball/score** broadcast channel from **chat** (batch/coalesce chat messages into 250–500 ms micro-batches, cap chat delivery to room shards of 500–2,000 fans, or paginate pull-based chat at extreme spikes).
3. **Cache replay payloads in Redis/CDN:** Store the last 200 serialized balls in a Redis List/Stream (`XRANGE` / in-process ring buffer per match replica) so 99% of reconnecting clients catch up in O(1) memory with **zero** PostgreSQL queries; add a PgBouncer pool + read replica for cold replays.
4. **Decoupled AI worker pool:** Move commentary, innings summaries, and moderation onto a bounded queue (BullMQ/Kafka) with circuit breakers, semantic/TTL caching for common `/ask` queries (e.g., `"who is the top scorer?"` keyed by `(matchId, lastSeq)`), and fast local rule-based moderation ahead of LLM calls.
5. **Graceful reconnect jitter:** Already started in `useMatchSocket.ts` (exponential backoff + jitter); at 100k scale, widen jitter window and return HTTP `503` + `Retry-After` admission control during overload.
