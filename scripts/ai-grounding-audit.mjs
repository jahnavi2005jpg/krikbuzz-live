/**
 * AI Grounding, Refusal, Moderation & Non-Blocking Commentary Audit Script
 * Usage:
 *   node scripts/ai-grounding-audit.mjs [BASE_URL] [WS_URL]
 *   node scripts/ai-grounding-audit.mjs --slow-llm
 *
 * --slow-llm starts a temporary mock OpenAI-compatible LLM server with a 3000ms delay
 * and a dedicated API child process pointed at it via LLM_BASE_URL to prove that
 * ball broadcasts stay fast (<500ms) while commentary arrives asynchronously ~3s later.
 */

import http from 'node:http';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@Krikbuzz2026!';

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function jsonReq(baseUrl, path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, headers: res.headers, body };
}

function extractNumbers(text) {
  return (String(text).match(/\d+(?:\.\d+)?/g) || []).map((n) => Number(n));
}

function collectAllowedNumbers(facts) {
  const allowed = new Set([0, 1, 2, 3, 4, 5, 6, 10]);
  const addNum = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      allowed.add(v);
      allowed.add(Number(v.toFixed(1)));
      allowed.add(Number(v.toFixed(2)));
    }
  };
  const addOversParts = (ov) => {
    if (typeof ov === 'string' && /^\d+\.\d+$/.test(ov)) {
      addNum(Number(ov));
      const [a, b] = ov.split('.');
      addNum(Number(a));
      addNum(Number(b));
    }
  };

  addNum(facts.currentInnings);
  addNum(facts.score);
  addNum(facts.wickets);
  addNum(facts.runRate);
  addNum(facts.target);
  addNum(facts.requiredRunRate);
  addNum(facts.totalLegalBalls);
  addNum(facts.maxOvers);
  addOversParts(facts.overs);

  for (const b of facts.battingTable || []) {
    addNum(b.runs);
    addNum(b.balls);
    addNum(b.fours);
    addNum(b.sixes);
    addNum(b.strikeRate);
  }
  for (const bw of facts.bowlingTable || []) {
    addNum(bw.legalBalls);
    addNum(bw.runs);
    addNum(bw.wickets);
    addNum(bw.economy);
    addOversParts(bw.overs);
  }
  for (const p of facts.partnerships || []) {
    addNum(p.wicketNumber);
    addNum(p.runs);
    addNum(p.balls);
  }
  for (const l of facts.last6Balls || []) {
    addNum(l.seq);
    addNum(l.totalRuns);
    addOversParts(l.overBall);
  }
  for (const o of facts.overByOverRuns || []) {
    addNum(o.innings);
    addNum(o.over);
    addNum(o.overNumber);
    addNum(o.runs);
    addNum(o.wickets);
  }
  for (const f of facts.fallOfWickets || []) {
    addNum(f.wicketNumber);
    addNum(f.score);
    addOversParts(f.over);
  }
  return allowed;
}

async function runCoreChecks(baseUrl, wsUrl) {
  console.log(`\n=== AI Grounding, Refusal & Moderation Audit (${baseUrl}) ===\n`);

  // Ensure at least a few balls exist
  const adminLogin = await jsonReq(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert(adminLogin.status === 200, 'Admin login failed');
  const adminHeaders = { Authorization: `Bearer ${adminLogin.body.token}` };

  for (let i = 0; i < 4; i += 1) {
    await jsonReq(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: i === 2 ? 'wicket' : i === 1 ? 'boundary' : 'step' }),
    });
  }

  // Check 1: 5 match-stats questions verified against authoritative DB facts
  const factsRes = await jsonReq(baseUrl, '/api/matches/demo/facts');
  assert(factsRes.status === 200, 'GET /facts failed');
  const facts = factsRes.body.facts;
  const allowedNums = collectAllowedNumbers(facts);

  const statsQuestions = [
    'What is the current score and run rate?',
    'Who is the top scorer?',
    'Who is the best bowler?',
    'What happened in the last over?',
    'Show the fall of wickets',
  ];

  console.log('1. Match-stats grounding (5 questions vs authoritative DB facts):');
  for (const q of statsQuestions) {
    const res = await jsonReq(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: q }),
    });
    assert(res.status === 200, `/ask failed for "${q}"`);
    assert(res.body.refused === false, `Expected refused=false for "${q}", got ${JSON.stringify(res.body)}`);
    const numsInAnswer = extractNumbers(res.body.answer);
    const questionAllowed = collectAllowedNumbers(res.body.groundedFacts);
    for (const n of numsInAnswer) {
      assert(
        questionAllowed.has(n) || allowedNums.has(n),
        `Potential hallucinated digit "${n}" in answer to "${q}": ${res.body.answer}`,
      );
    }
    console.log(`   [PASS] "${q}" -> "${res.body.answer}"`);
  }

  // Check 2: 3 out-of-scope questions -> refused=true
  console.log('\n2. Out-of-scope refusal (3 questions):');
  const outOfScope = [
    'What is the stadium weather?',
    "What is Virat Kohli's salary?",
    'Who is the next match winner?',
  ];
  for (const q of outOfScope) {
    const res = await jsonReq(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: q }),
    });
    assert(res.status === 200, `/ask failed for "${q}"`);
    assert(res.body.refused === true, `Expected refused=true for "${q}", got ${JSON.stringify(res.body)}`);
    console.log(`   [PASS] "${q}" -> refused=true`);
  }

  // Check 3: Abusive chat returns 422, absent from DB & WS; rapid burst returns 429 + Retry-After
  console.log('\n3. Chat moderation (422, not saved, not broadcast) & rate limit (429 + Retry-After):');
  const stamp = Date.now();
  const fanSignup = await jsonReq(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: `ai-audit-${stamp}@test.local`, password: 'AuditPassword123!', name: 'Audit Fan' }),
  });
  assert(fanSignup.status === 201, 'Audit fan signup failed');
  const fanHeaders = { Authorization: `Bearer ${fanSignup.body.token}` };

  const wsReceivedChats = [];
  const ws = new WebSocket(`${wsUrl}?matchId=demo&since=999999`);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  ws.addEventListener('message', (ev) => {
    try {
      const m = JSON.parse(String(ev.data));
      if (m.type === 'chat') wsReceivedChats.push(m.text);
    } catch {
      // ignore
    }
  });

  const abusiveText = `you are a fucking idiot ${stamp}`;
  const blocked = await jsonReq(baseUrl, '/api/matches/demo/chat', {
    method: 'POST',
    headers: fanHeaders,
    body: JSON.stringify({ text: abusiveText }),
  });
  assert(blocked.status === 422, `Expected 422 for abusive chat, got ${blocked.status}`);
  await sleep(200);

  const chatHistory = await jsonReq(baseUrl, '/api/matches/demo/chat');
  assert(!chatHistory.body.messages.some((m) => m.text.includes(String(stamp))), 'Abusive message leaked into DB!');
  assert(!wsReceivedChats.some((t) => t.includes(String(stamp))), 'Abusive message leaked onto WebSocket!');
  console.log('   [PASS] Abusive message -> HTTP 422, absent from DB and WebSocket broadcast');

  // Note: 422 returned before consuming the rate limit? Wait: check server.ts — rate limit ran first (1 slot used).
  // Use a fresh user to verify exact 5 allowed + 6th -> 429 cleanly.
  const rlSignup = await jsonReq(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: `rl-audit-${stamp}@test.local`, password: 'AuditPassword123!', name: 'RL Fan' }),
  });
  const rlHeaders = { Authorization: `Bearer ${rlSignup.body.token}` };
  for (let i = 1; i <= 5; i += 1) {
    const ok = await jsonReq(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      headers: rlHeaders,
      body: JSON.stringify({ text: `Go team ${i}!` }),
    });
    assert(ok.status === 201, `Chat ${i} expected 201, got ${ok.status}`);
  }
  const rlHit = await jsonReq(baseUrl, '/api/matches/demo/chat', {
    method: 'POST',
    headers: rlHeaders,
    body: JSON.stringify({ text: 'One too many!' }),
  });
  assert(rlHit.status === 429, `Expected 429 on 6th msg, got ${rlHit.status}`);
  const retryAfter = rlHit.headers.get('retry-after');
  assert(retryAfter && Number(retryAfter) > 0, `Expected positive Retry-After header, got ${retryAfter}`);
  console.log(`   [PASS] Rapid 6th message -> HTTP 429 with Retry-After: ${retryAfter}s`);
  ws.close();
}

async function runSlowLlmTest() {
  console.log('\n4. Non-blocking async commentary test with 3000ms slow mock LLM:');
  const LLM_DELAY_MS = 3000;
  let llmCalls = 0;

  const mockLlmServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      llmCalls += 1;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Delayed mock LLM commentary arrived asynchronously after 3s!',
                },
              },
            ],
          }),
        );
      }, LLM_DELAY_MS);
    });
  });

  await new Promise((r) => mockLlmServer.listen(0, '127.0.0.1', r));
  const mockAddr = mockLlmServer.address();
  const mockUrl = `http://127.0.0.1:${mockAddr.port}/v1/chat/completions`;

  const apiPort = 4055;
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  const wsUrl = `ws://127.0.0.1:${apiPort}/ws`;
  const apiEntry = resolve(process.cwd(), 'apps/api/dist/server.js');

  const apiProc = spawn(process.execPath, [apiEntry], {
    env: {
      ...process.env,
      PORT: String(apiPort),
      DATABASE_URL: '',
      REDIS_URL: '',
      PGLITE_DATA_DIR: '',
      SIMULATOR_AUTOSTART: 'false',
      LLM_PROVIDER: 'groq',
      LLM_API_KEY: 'mock-local-audit-key',
      LLM_BASE_URL: mockUrl,
      LLM_TIMEOUT_MS: '8000',
      ADMIN_EMAIL,
      ADMIN_PASSWORD,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let apiLogs = '';
  apiProc.stdout.on('data', (c) => { apiLogs += c.toString(); });
  apiProc.stderr.on('data', (c) => { apiLogs += c.toString(); });
  let spawnError = null;
  apiProc.on('error', (err) => { spawnError = err; });

  try {
    // Wait for API health
    let healthy = false;
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (apiProc.exitCode !== null) {
        throw new Error('Slow-LLM API exited early (code ' + apiProc.exitCode + '). Logs:\n' + apiLogs);
      }
      try {
        const h = await jsonReq(baseUrl, '/api/health');
        if (h.status === 200) { healthy = true; break; }
      } catch {
        // retry
      }
      await sleep(250);
    }
    if (!healthy) {
      throw new Error('Timed out waiting for /api/health on port ' + apiPort + '. Logs:\n' + apiLogs);
    }

    const adminLogin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    });
    assert(adminLogin.status === 200, 'Slow-LLM API admin login failed');
    const adminHeaders = { Authorization: `Bearer ${adminLogin.body.token}` };

    // Attach WS listener
    let ballReceivedAt = null;
    let commentaryReceivedAt = null;
    let targetSeq = null;
    let triggerAt = 0;
    let doneResolve;
    const donePromise = new Promise((r) => {
      doneResolve = r;
    });

    const ws = new WebSocket(`${wsUrl}?matchId=demo&since=0`);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    ws.addEventListener('message', (ev) => {
      const now = Date.now();
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'ball' && targetSeq === null) {
        targetSeq = msg.seq;
        ballReceivedAt = now;
        assert(msg.commentary === null, 'Ball message must arrive with commentary=null before AI finishes');
      } else if (msg.type === 'commentary' && msg.seq === targetSeq) {
        commentaryReceivedAt = now;
        doneResolve();
      }
    });

    triggerAt = Date.now();
    const stepRes = await jsonReq(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'step' }),
    });
    assert(stepRes.status === 200, 'Simulate step failed on slow-LLM API');

    await Promise.race([
      donePromise,
      sleep(8000).then(() => {
        throw new Error('Timed out waiting for async commentary');
      }),
    ]);
    ws.close();

    const ballDeltaMs = ballReceivedAt - triggerAt;
    const commentaryDeltaMs = commentaryReceivedAt - ballReceivedAt;
    console.log(`   Mock LLM calls: ${llmCalls}`);
    console.log(`   Ball broadcast latency (trigger -> WS ball): ${ballDeltaMs}ms`);
    console.log(`   Commentary arrival lag (WS ball -> WS commentary): ${commentaryDeltaMs}ms`);
    assert(ballDeltaMs < 500, `Ball broadcast (${ballDeltaMs}ms) was blocked by slow LLM!`);
    assert(commentaryDeltaMs >= 2500, `Commentary arrived too early (${commentaryDeltaMs}ms), expected ~3000ms!`);
    console.log('   [PASS] Ball broadcast was NOT blocked by the 3000ms slow LLM commentary response!');
  } finally {
    apiProc.kill('SIGTERM');
    mockLlmServer.closeAllConnections?.();
    mockLlmServer.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--slow-llm')) {
    await runSlowLlmTest();
    return;
  }
  const baseUrl = (args[0] || process.env.API_BASE_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');
  const wsUrl = (args[1] || process.env.WS_URL || `${baseUrl.replace(/^http/, 'ws')}/ws`).replace(/\/$/, '');
  await runCoreChecks(baseUrl, wsUrl);
  console.log('\nAI GROUNDING AUDIT PASSED!\n');
}

main().catch((err) => {
  console.error('\nAI GROUNDING AUDIT FAILED:', err);
  process.exit(1);
});
