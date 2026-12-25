import http from 'node:http';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { config } from './config.js';
import { closeDb, runMigrationsAndSeed } from './db/index.js';
import { isValidPredictionBucket, isPredictionLocked } from './domain/predictions.js';
import { optionalAuth, requireAdmin, requireAuth, signToken } from './services/auth.js';
import {
  computeGroundedFacts,
  getAllMatchSnapshots,
  getBallsCountInOver,
  getBallsSince,
  getLeaderboard,
  getMatchRow,
  getMatchSnapshot,
  getRecentChatMessages,
  getUserPredictions,
  matchExists,
  saveChatMessage,
} from './services/matchService.js';
import { answerMatchQuestion, isRealLlmConfigured, moderateChatMessage } from './services/ai.js';
import { initWebPush, isPushEnabled, savePushSubscription } from './services/push.js';
import { redisBus } from './services/redis.js';
import { WsHub } from './services/wsHub.js';
import { MatchSimulator } from './simulator/engine.js';

const signupSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(6).max(128),
  name: z.string().trim().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0).max(50),
  bucket: z.string(),
});

const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(400, 'Message cannot exceed 400 characters'),
});

const askSchema = z.object({
  question: z.string().trim().min(1, 'Question cannot be empty').max(500, 'Question cannot exceed 500 characters'),
});

const simulateSchema = z
  .object({
    action: z.enum(['step', 'start', 'stop', 'wicket', 'boundary']).optional().default('step'),
  })
  .optional();

const pushSubscribeSchema = z.object({
  matchId: z.string().trim().min(1).default('demo'),
  subscription: z.object({
    endpoint: z.string().url(),
    keys: z.object({
      p256dh: z.string().min(1),
      auth: z.string().min(1),
    }),
  }),
});

function matchIdParam(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : String(raw);
}

async function bootstrap() {
  const db = await runMigrationsAndSeed();
  await redisBus.init();
  initWebPush();

  if (!isRealLlmConfigured()) {
    console.log('[ai] Running in deterministic mode (configure LLM_PROVIDER + LLM_API_KEY for live LLM)');
  } else {
    console.log(`[ai] Enabled provider: ${config.llmProvider} (model: ${config.llmModel || 'default'})`);
  }

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        if (config.nodeEnv === 'production') {
          return callback(null, false);
        }
        return callback(null, true); // Allow local dev/proxy origins safely
      },
      credentials: true,
    }),
  );

  const server = http.createServer(app);
  const wsHub = new WsHub(server, db);
  const simulator = new MatchSimulator(db, wsHub);

  /* ----------------------------- Health Check ----------------------------- */
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  /* --------------------------------- Auth --------------------------------- */
  app.post('/api/auth/signup', async (req: Request, res: Response) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid signup payload', details: parsed.error.flatten() });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const name = parsed.data.name.trim();
    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const id = crypto.randomUUID();

    // SECURITY: Always force role = 'fan' server-side regardless of request body!
    const role = 'fan' as const;

    try {
      await db.query(
        `INSERT INTO users (id, email, password_hash, name, role)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, email, passwordHash, name, role],
      );
      const user = { id, email, name, role };
      const token = signToken(user);
      res.status(201).json({ token, user });
    } catch (err: any) {
      if (err?.code === '23505') {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      throw err;
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid login payload' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const result = await db.query<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      role: 'fan' | 'admin';
    }>('SELECT id, email, name, password_hash, role FROM users WHERE email = $1', [email]);

    const row = result.rows[0];
    if (!row) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const ok = await bcrypt.compare(parsed.data.password, row.password_hash);
    if (!ok) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const user = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role === 'admin' ? ('admin' as const) : ('fan' as const),
    };
    const token = signToken(user);
    res.json({ token, user });
  });

  /* ------------------------------- Matches -------------------------------- */
  app.get('/api/matches', async (_req: Request, res: Response) => {
    const matches = await getAllMatchSnapshots(db);
    res.json({ matches });
  });

  app.get('/api/matches/:id', async (req: Request, res: Response) => {
    const snapshot = await getMatchSnapshot(db, matchIdParam(req));
    if (!snapshot) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    res.json({ match: snapshot });
  });

  app.get('/api/matches/:id/balls', async (req: Request, res: Response) => {
    const matchId = matchIdParam(req);
    const exists = await matchExists(db, matchId);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const sinceRaw = Number.parseInt(String(req.query.since ?? '0'), 10);
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? sinceRaw : 0;
    const balls = await getBallsSince(db, matchId, since, 10000);
    res.json({ balls });
  });

  app.get('/api/matches/:id/facts', async (req: Request, res: Response) => {
    const facts = await computeGroundedFacts(db, matchIdParam(req));
    if (!facts) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    res.json({ facts });
  });

  /* ----------------------------- Predictions ------------------------------ */
  app.post('/api/matches/:id/predictions', requireAuth, async (req: Request, res: Response) => {
    const matchId = matchIdParam(req);
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid prediction payload', details: parsed.error.flatten() });
      return;
    }

    if (!isValidPredictionBucket(parsed.data.bucket)) {
      res.status(400).json({ error: 'bucket must be one of "0-5", "6-10", "11+"' });
      return;
    }

    const match = await getMatchRow(db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const ballsInOver = await getBallsCountInOver(
      db,
      matchId,
      Number(match.loop_count),
      parsed.data.innings,
      parsed.data.over,
    );

    const lockCheck = isPredictionLocked({
      matchStatus: match.status,
      currentInnings: Number(match.current_innings),
      currentOver: Number(match.current_over),
      targetInnings: parsed.data.innings,
      targetOver: parsed.data.over,
      ballsInTargetOver: ballsInOver,
      maxOvers: Number(match.max_overs),
    });

    if (lockCheck.locked) {
      res.status(409).json({ error: lockCheck.reason || 'Prediction window is locked' });
      return;
    }

    const id = crypto.randomUUID();
    try {
      await db.query(
        `INSERT INTO predictions (id, match_id, user_id, innings, over, bucket)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, matchId, req.user!.id, parsed.data.innings, parsed.data.over, parsed.data.bucket],
      );
      res.status(201).json({
        prediction: {
          id,
          matchId,
          userId: req.user!.id,
          innings: parsed.data.innings,
          over: parsed.data.over,
          bucket: parsed.data.bucket,
          scored: false,
          points: null,
        },
      });
    } catch (err: any) {
      if (err?.code === '23505') {
        res.status(409).json({ error: 'You have already submitted a prediction for this over' });
        return;
      }
      throw err;
    }
  });

  app.get('/api/matches/:id/predictions/me', requireAuth, async (req: Request, res: Response) => {
    const id = matchIdParam(req);
    const exists = await matchExists(db, id);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const predictions = await getUserPredictions(db, id, req.user!.id);
    res.json({ predictions });
  });

  app.get('/api/matches/:id/leaderboard', async (req: Request, res: Response) => {
    const id = matchIdParam(req);
    const exists = await matchExists(db, id);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const leaderboard = await getLeaderboard(db, id);
    res.json({ leaderboard });
  });

  /* --------------------------------- Chat --------------------------------- */
  app.get('/api/matches/:id/chat', async (req: Request, res: Response) => {
    const id = matchIdParam(req);
    const exists = await matchExists(db, id);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const messages = await getRecentChatMessages(db, id, 50);
    res.json({ messages });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req: Request, res: Response) => {
    const matchId = matchIdParam(req);
    const exists = await matchExists(db, matchId);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid chat message' });
      return;
    }

    // 1. Sliding window rate limit: 5 messages per 10 seconds per user
    const rl = await redisBus.checkRateLimit(`chat:${req.user!.id}`, 5, 10_000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait before sending another message.',
        retryAfter: rl.retryAfterSeconds,
      });
      return;
    }

    // 2. AI Moderation BEFORE persisting or broadcasting
    const moderation = await moderateChatMessage(parsed.data.text);
    if (!moderation.allowed) {
      res.status(422).json({
        error: 'Message blocked by moderation',
        reason: moderation.reason ?? 'Content violates community guidelines',
      });
      return;
    }

    // 3. Persist & broadcast
    const saved = await saveChatMessage(db, matchId, req.user!.id, req.user!.name, parsed.data.text);
    await wsHub.broadcast(matchId, {
      type: 'chat',
      ...saved,
    });

    res.status(201).json({ message: saved });
  });

  /* --------------------------- Grounded Ask API --------------------------- */
  app.post('/api/matches/:id/ask', optionalAuth, async (req: Request, res: Response) => {
    const matchId = matchIdParam(req);
    const exists = await matchExists(db, matchId);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid question' });
      return;
    }

    // Light rate limiting per user or IP
    const rlKey = `ask:${req.user?.id ?? req.ip ?? 'anon'}`;
    const rl = await redisBus.checkRateLimit(rlKey, 20, 60_000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({ error: 'Too many questions. Please try again shortly.' });
      return;
    }

    const groundedFacts = await computeGroundedFacts(db, matchId);
    if (!groundedFacts) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const result = await answerMatchQuestion(parsed.data.question, groundedFacts);
    res.json({
      answer: result.answer,
      groundedFacts,
      refused: result.refused,
    });
  });

  /* ------------------------- Admin Simulator Route ------------------------ */
  app.post('/api/matches/:id/simulate', requireAdmin, async (req: Request, res: Response) => {
    const matchId = matchIdParam(req);
    const exists = await matchExists(db, matchId);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const parsed = simulateSchema.safeParse(req.body ?? {});
    const action = parsed.success && parsed.data ? parsed.data.action : 'step';

    if (action === 'start') {
      simulator.start();
      res.json({ status: 'running', action: 'start' });
      return;
    }
    if (action === 'stop') {
      simulator.stop();
      res.json({ status: 'stopped', action: 'stop' });
      return;
    }

    const forced = action === 'wicket' ? 'wicket' : action === 'boundary' ? 'boundary' : null;
    const ball = await simulator.stepOnce(matchId, forced);
    res.json({ status: 'ok', action, ball, ...ball });
  });

  /* --------------------------- Web Push (Bonus 2) ------------------------- */
  app.get('/api/push/public-key', (_req: Request, res: Response) => {
    res.json({
      publicKey: config.vapidPublicKey || null,
      enabled: isPushEnabled(),
    });
  });

  app.post('/api/push/subscribe', optionalAuth, async (req: Request, res: Response) => {
    const parsed = pushSubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid push subscription payload' });
      return;
    }
    const exists = await matchExists(db, parsed.data.matchId);
    if (!exists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    await savePushSubscription(db, {
      userId: req.user?.id ?? null,
      matchId: parsed.data.matchId,
      endpoint: parsed.data.subscription.endpoint,
      p256dh: parsed.data.subscription.keys.p256dh,
      auth: parsed.data.subscription.keys.auth,
    });
    res.status(201).json({ status: 'subscribed', enabled: isPushEnabled() });
  });

  /* ---------------- Optional Single-Origin Static Frontend ---------------- */
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const webDistDir = resolve(__dirname, '../../web/dist');
  const webIndexHtml = join(webDistDir, 'index.html');
  if (existsSync(webDistDir) && existsSync(webIndexHtml)) {
    console.log(`[api] Serving compiled frontend from ${webDistDir}`);
    app.use(express.static(webDistDir));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (req.path === '/api' || req.path.startsWith('/api/') || req.path === '/ws' || req.path.startsWith('/ws/')) {
        next();
        return;
      }
      res.sendFile(webIndexHtml);
    });
  }

  /* ----------------------------- Error Handler ---------------------------- */
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[api] Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  server.listen(config.port, () => {
    console.log(`[api] Krikbuzz Live API listening on http://localhost:${config.port} (WS at /ws, DB mode: ${db.mode})`);
    if (config.simulatorAutostart) {
      simulator.start();
    }
  });

  const shutdown = async () => {
    console.log('\n[api] Shutting down gracefully...');
    simulator.stop();
    wsHub.close();
    await redisBus.close();
    server.close();
    await closeDb();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

bootstrap().catch((err) => {
  console.error('[api] Fatal startup error:', err);
  process.exit(1);
});
