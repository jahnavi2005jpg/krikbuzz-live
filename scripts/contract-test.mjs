/**
 * Automated Contract & Security Test Suite for Krikbuzz Live
 * Usage: node scripts/contract-test.mjs [BASE_URL]
 */

const BASE_URL = (process.argv[2] || process.env.API_BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@Krikbuzz2026!';

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function req(path, opts = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // empty body
  }
  return { status: res.status, headers: res.headers, body };
}

async function main() {
  console.log(`\n=== Krikbuzz Live Contract & Security Suite (${BASE_URL}) ===\n`);
  let passed = 0;
  const pass = (label) => {
    passed += 1;
    console.log(`  [PASS] ${label}`);
  };

  // 1. Health check
  const health = await req('/api/health');
  assert(health.status === 200 && health.body?.status === 'ok', `Health check failed: ${JSON.stringify(health)}`);
  pass('GET /api/health -> 200 { status: "ok" }');

  // 2. Signup — attempt privilege escalation role: "admin"
  const stamp = Date.now();
  const fanEmail = `fan-${stamp}@test.local`;
  const fanPass = 'StrongFanPass123!';
  const signup = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      email: fanEmail,
      password: fanPass,
      name: 'Contract Fan',
      role: 'admin', // MUST be ignored by server!
    }),
  });
  assert(signup.status === 201, `Signup expected 201, got ${signup.status}`);
  assert(signup.body?.user?.role === 'fan', `Server MUST force role="fan", got ${signup.body?.user?.role}`);
  assert(typeof signup.body?.token === 'string' && signup.body.token.length > 10, 'Missing JWT token');
  const fanToken = signup.body.token;
  pass('POST /api/auth/signup forces role="fan" even when payload sends role="admin"');

  // 3. Duplicate signup -> 409
  const dupSignup = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password: fanPass, name: 'Dup Fan' }),
  });
  assert(dupSignup.status === 409, `Duplicate signup expected 409, got ${dupSignup.status}`);
  pass('POST /api/auth/signup duplicate email -> 409');

  // 4. Fan login + bad login
  const badLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password: 'wrong-password' }),
  });
  assert(badLogin.status === 401, `Bad login expected 401, got ${badLogin.status}`);
  const fanLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password: fanPass }),
  });
  assert(fanLogin.status === 200 && fanLogin.body?.token, `Fan login failed: ${fanLogin.status}`);
  pass('POST /api/auth/login valid -> 200, invalid -> 401');

  // 5. Simulate RBAC: 401 missing token, 403 fan token, 200 admin token
  const simNoAuth = await req('/api/matches/demo/simulate', { method: 'POST', body: '{}' });
  assert(simNoAuth.status === 401, `Simulate without token expected 401, got ${simNoAuth.status}`);
  const simFan = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ action: 'step' }),
  });
  assert(simFan.status === 403, `Simulate as fan expected 403, got ${simFan.status}`);
  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert(adminLogin.status === 200 && adminLogin.body?.user?.role === 'admin', 'Admin login failed');
  const adminToken = adminLogin.body.token;
  const simAdmin = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'step' }),
  });
  assert(simAdmin.status === 200 && typeof simAdmin.body?.seq === 'number', `Simulate as admin failed: ${JSON.stringify(simAdmin)}`);
  pass('POST /api/matches/demo/simulate RBAC: 401 no-auth, 403 fan, 200 admin');

  // 6. Matches contains demo + balls?since=N strictly ascending
  const matches = await req('/api/matches');
  assert(matches.status === 200 && Array.isArray(matches.body?.matches), 'Matches shape invalid');
  const demo = matches.body.matches.find((m) => m.id === 'demo');
  assert(demo, 'Match "demo" missing from GET /api/matches');
  pass('GET /api/matches contains "demo"');

  // Step one more ball so we can test since=N strictly > N
  const secondBall = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'step' }),
  });
  const sinceN = Math.max(0, secondBall.body.seq - 2);
  const ballsRes = await req(`/api/matches/demo/balls?since=${sinceN}`);
  assert(ballsRes.status === 200 && Array.isArray(ballsRes.body?.balls), 'Balls shape invalid');
  assert(ballsRes.body.balls.length >= 2, `Expected >=2 balls since ${sinceN}, got ${ballsRes.body.balls.length}`);
  let prevSeq = sinceN;
  for (const b of ballsRes.body.balls) {
    assert(b.seq > prevSeq, `Non-monotonic seq in /balls: ${b.seq} after ${prevSeq}`);
    prevSeq = b.seq;
  }
  pass(`GET /api/matches/demo/balls?since=${sinceN} returns strictly increasing seq > ${sinceN}`);

  const missingMatch = await req('/api/matches/does-not-exist/balls?since=0');
  assert(missingMatch.status === 404, `Missing match balls expected 404, got ${missingMatch.status}`);
  pass('GET /api/matches/:missing/balls -> 404');

  // 7. Predictions: bad bucket -> 400, valid future over -> 201, duplicate -> 409, locked current/past over -> 409
  const badBucket = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: demo.currentInnings, over: demo.maxOvers - 1, bucket: '99+' }),
  });
  assert(badBucket.status === 400, `Bad bucket expected 400, got ${badBucket.status}`);

  // Wait briefly if the auto-simulator is in innings_break, completed, or the final over of innings 2
  let freshDemo = null;
  const predDeadline = Date.now() + 30_000;
  while (Date.now() < predDeadline) {
    const freshMatchRes = await req('/api/matches');
    const candidate = freshMatchRes.body.matches.find((m) => m.id === 'demo');
    const hasOpenOver =
      candidate &&
      candidate.status === 'live' &&
      !(candidate.currentInnings === 2 && candidate.currentOver + 1 >= candidate.maxOvers);
    if (hasOpenOver) {
      freshDemo = candidate;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert(freshDemo, 'Timed out waiting for a live match state with an open prediction over');
  const openTarget =
    freshDemo.currentOver + 1 < freshDemo.maxOvers
      ? { innings: freshDemo.currentInnings, over: freshDemo.maxOvers - 1 }
      : { innings: 2, over: freshDemo.maxOvers - 1 };

  const validPred = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ ...openTarget, bucket: '6-10' }),
  });
  assert(validPred.status === 201, `Valid prediction expected 201, got ${validPred.status}: ${JSON.stringify(validPred.body)}`);

  const dupPred = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ ...openTarget, bucket: '11+' }),
  });
  assert(dupPred.status === 409, `Duplicate prediction expected 409, got ${dupPred.status}`);

  // Locked over vote (innings 1 over 0 already has balls bowled)
  const lockedPred = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: 1, over: 0, bucket: '0-5' }),
  });
  assert(lockedPred.status === 409 || lockedPred.status === 400, `Locked prediction expected 409/400, got ${lockedPred.status}`);

  const leaderboard = await req('/api/matches/demo/leaderboard');
  assert(leaderboard.status === 200 && Array.isArray(leaderboard.body?.leaderboard), 'Leaderboard shape invalid');
  pass('Predictions (400 bad bucket, 201 valid, 409 duplicate, 409 locked) & leaderboard shape');

  // 8. Chat: abusive -> 422 (use a dedicated user so rate limit stays clean)
  const modUser = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: `mod-${stamp}@test.local`, password: fanPass, name: 'Mod Test' }),
  });
  const modToken = modUser.body.token;
  const abusive = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${modToken}` },
    body: JSON.stringify({ text: 'you are a fucking idiot go die' }),
  });
  assert(abusive.status === 422, `Abusive chat expected 422, got ${abusive.status}: ${JSON.stringify(abusive.body)}`);
  pass('POST /api/matches/demo/chat blocks abusive message -> 422');

  // Chat happy path + burst 6th message in 10s -> 429
  const chatUser = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: `chat-${stamp}@test.local`, password: fanPass, name: 'Chat Fan' }),
  });
  const chatToken = chatUser.body.token;
  for (let i = 1; i <= 5; i += 1) {
    const okChat = await req('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${chatToken}` },
      body: JSON.stringify({ text: `Great shot number ${i}!` }),
    });
    assert(okChat.status === 201, `Chat message ${i} expected 201, got ${okChat.status}: ${JSON.stringify(okChat.body)}`);
  }
  const rateLimited = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${chatToken}` },
    body: JSON.stringify({ text: 'Message 6 should be rate limited' }),
  });
  assert(rateLimited.status === 429, `6th chat message expected 429, got ${rateLimited.status}`);
  assert(rateLimited.headers.get('retry-after'), 'Expected Retry-After header on 429');
  pass('POST /api/matches/demo/chat allows 5/10s and returns 429 + Retry-After on 6th');

  // 9. Grounded Ask API: top scorer matches exact DB numbers, weather refused
  const askTop = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'who is the top scorer?' }),
  });
  assert(askTop.status === 200, `Ask top scorer expected 200, got ${askTop.status}`);
  assert(askTop.body?.refused === false, `Expected refused=false for top scorer, got ${JSON.stringify(askTop.body)}`);
  const top = askTop.body?.groundedFacts?.topScorer;
  if (top) {
    assert(
      askTop.body.answer.includes(top.name) && askTop.body.answer.includes(String(top.runs)),
      `Answer "${askTop.body.answer}" missing exact DB top scorer ${top.name} (${top.runs})`,
    );
  }
  pass(`POST /api/matches/demo/ask top scorer grounded in exact DB stats (${top ? `${top.name}: ${top.runs}` : '0 balls'})`);

  const askWeather = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'what is the stadium weather?' }),
  });
  assert(askWeather.status === 200, `Ask weather expected 200, got ${askWeather.status}`);
  assert(askWeather.body?.refused === true, `Expected refused=true for weather, got ${JSON.stringify(askWeather.body)}`);
  pass('POST /api/matches/demo/ask refuses off-topic weather question (refused=true)');

  console.log(`\nALL ${passed} CONTRACT & SECURITY CHECKS PASSED!\n`);
}

main().catch((err) => {
  console.error('\nCONTRACT TEST FAILED:', err);
  process.exit(1);
});
