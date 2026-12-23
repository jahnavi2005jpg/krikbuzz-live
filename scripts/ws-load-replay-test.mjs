/**
 * 50-Concurrent-WebSocket-Client Latency + Gap-Free Reconnect Replay Load Test
 * Usage: node scripts/ws-load-replay-test.mjs [API_BASE_URL] [WS_URL]
 */

const BASE_URL = (process.argv[2] || process.env.API_BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
const WS_URL = (process.argv[3] || process.env.WS_URL || BASE_URL.replace(/^http/, 'ws') + '/ws').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@Krikbuzz2026!';

const CLIENT_COUNT = 50;
const INITIAL_BALLS = 5;
const DISCONNECT_COUNT = 5;
const MISSED_BALLS = 3;

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function jsonReq(path, opts = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`${path} failed (${res.status}): ${JSON.stringify(body)}`);
  return body;
}

function openClient(id, since) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}?matchId=demo&since=${since}`);
    const state = {
      id,
      ws,
      balls: [],
      seenSeqs: new Set(),
      latencies: [],
      lastSeq: since,
      duplicateCount: 0,
      gapCount: 0,
      error: null,
    };

    ws.addEventListener('message', (event) => {
      const receivedAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.type === 'ball') {
        if (state.seenSeqs.has(msg.seq)) {
          state.duplicateCount += 1;
          return;
        }
        if (state.balls.length > 0 && msg.seq !== state.lastSeq + 1) {
          state.gapCount += 1;
        }
        state.seenSeqs.add(msg.seq);
        state.balls.push(msg);
        state.lastSeq = msg.seq;
        if (typeof msg.emittedAt === 'number') {
          state.latencies.push(Math.max(0, receivedAt - msg.emittedAt));
        }
      }
    });

    ws.addEventListener('open', () => resolve(state));
    ws.addEventListener('error', (err) => {
      state.error = err;
      reject(new Error(`Client ${id} failed to connect`));
    });
  });
}

async function waitForAll(clients, predicate, timeoutMs = 10_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (clients.every(predicate)) return;
    await sleep(40);
  }
  const lagging = clients.filter((c) => !predicate(c)).map((c) => `${c.id}(lastSeq=${c.lastSeq},count=${c.balls.length})`);
  throw new Error(`Timeout waiting for ${label}. Lagging clients: ${lagging.slice(0, 10).join(', ')}`);
}

async function main() {
  console.log(`\n=== Krikbuzz Live 50-Client WS Latency & Reconnect Replay Test ===`);
  console.log(`API: ${BASE_URL} | WS: ${WS_URL}\n`);

  // Authenticate admin and pause auto-simulator briefly so emitted seqs are deterministic
  const adminLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  const adminHeaders = { Authorization: `Bearer ${adminLogin.token}` };

  await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'stop' }),
  });

  try {
    const matchesData = await jsonReq('/api/matches');
    const demo = matchesData.matches.find((m) => m.id === 'demo');
    assert(demo, 'demo match missing');
    const startSeq = demo.lastSeq;
    console.log(`Starting from lastSeq = ${startSeq}. Connecting ${CLIENT_COUNT} concurrent WS clients...`);

    const clients = await Promise.all(Array.from({ length: CLIENT_COUNT }, (_, i) => openClient(i + 1, startSeq)));
    console.log(`All ${clients.length} WS clients connected.`);

    // Trigger 5 consecutive balls and measure per-client delivery latency
    const triggeredSeqs = [];
    for (let i = 0; i < INITIAL_BALLS; i += 1) {
      const res = await jsonReq('/api/matches/demo/simulate', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'step' }),
      });
      triggeredSeqs.push(res.seq);
      const targetSeq = res.seq;
      await waitForAll(clients, (c) => c.seenSeqs.has(targetSeq), 5000, `ball seq ${targetSeq}`);
    }

    const allLatencies = clients.flatMap((c) => c.latencies).sort((a, b) => a - b);
    const p50 = percentile(allLatencies, 50);
    const p95 = percentile(allLatencies, 95);
    const p99 = percentile(allLatencies, 99);
    const max = allLatencies[allLatencies.length - 1] ?? 0;

    console.log(`\nPhase 1 — 50-Client Live Broadcast (${INITIAL_BALLS} balls, ${allLatencies.length} deliveries):`);
    console.log(`  Latency ms -> p50: ${p50}ms | p95: ${p95}ms | p99: ${p99}ms | max: ${max}ms`);
    assert(max < 1000, `Max delivery latency ${max}ms exceeded 1000ms SLA!`);
    for (const c of clients) {
      assert(c.duplicateCount === 0, `Client ${c.id} saw ${c.duplicateCount} duplicate(s)`);
      assert(c.gapCount === 0, `Client ${c.id} saw ${c.gapCount} gap(s)`);
      for (const s of triggeredSeqs) {
        assert(c.seenSeqs.has(s), `Client ${c.id} missed seq ${s}`);
      }
    }
    console.log(`  [PASS] All ${CLIENT_COUNT} clients received all ${INITIAL_BALLS} balls in strict order with 0 gaps, 0 duplicates, max < 1000ms.`);

    // Phase 2 — Disconnect 5 clients, bowl 3 missed balls, reconnect with ?since=<lastSeenSeq>
    const lastSeenBeforeDrop = triggeredSeqs[triggeredSeqs.length - 1];
    const droppedIndices = [0, 1, 2, 3, 4];
    for (const idx of droppedIndices) {
      clients[idx].ws.close();
    }
    await sleep(150);

    const missedSeqs = [];
    for (let i = 0; i < MISSED_BALLS; i += 1) {
      const res = await jsonReq('/api/matches/demo/simulate', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'step' }),
      });
      missedSeqs.push(res.seq);
    }

    // Reconnect the 5 dropped clients passing ?since=<lastSeenBeforeDrop>
    const reconnected = await Promise.all(
      droppedIndices.map((idx) => openClient(`reconnect-${idx + 1}`, lastSeenBeforeDrop)),
    );

    // Trigger 2 more live balls while reconnected clients resume live stream
    const resumeSeqs = [];
    for (let i = 0; i < 2; i += 1) {
      const res = await jsonReq('/api/matches/demo/simulate', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'step' }),
      });
      resumeSeqs.push(res.seq);
    }

    const expectedAfterReconnect = [...missedSeqs, ...resumeSeqs];
    const finalSeq = expectedAfterReconnect[expectedAfterReconnect.length - 1];
    await waitForAll(reconnected, (c) => c.seenSeqs.has(finalSeq), 5000, `reconnect catch-up to seq ${finalSeq}`);

    for (const c of reconnected) {
      const got = c.balls.map((b) => b.seq);
      assert(c.duplicateCount === 0, `${c.id} received ${c.duplicateCount} duplicate(s) on reconnect`);
      assert(c.gapCount === 0, `${c.id} received ${c.gapCount} gap(s) on reconnect`);
      assert(
        JSON.stringify(got) === JSON.stringify(expectedAfterReconnect),
        `${c.id} seq mismatch! Expected ${JSON.stringify(expectedAfterReconnect)}, got ${JSON.stringify(got)}`,
      );
    }
    console.log(`\nPhase 2 — Reconnect Replay (${DISCONNECT_COUNT} clients dropped for ${MISSED_BALLS} balls + 2 live):`);
    console.log(`  [PASS] All ${DISCONNECT_COUNT} reconnected clients received exact seqs ${JSON.stringify(expectedAfterReconnect)} with ZERO gaps or duplicates.`);

    // Cleanly close all sockets
    for (const c of [...clients, ...reconnected]) {
      try {
        c.ws.close();
      } catch {
        // ignore
      }
    }

    console.log('\n50-CLIENT LOAD & RECONNECT REPLAY TEST PASSED!\n');
  } finally {
    // Restart simulator so the app stays live
    await jsonReq('/api/matches/demo/simulate', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'start' }),
    }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('\nLOAD TEST FAILED:', err);
  process.exit(1);
});
