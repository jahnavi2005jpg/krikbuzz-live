import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Load repo-root .env if present (and fallback to cwd .env)
dotenv.config({ path: resolve(__dirname, '../../../.env') });
dotenv.config();

export type LlmProvider = 'gemini' | 'groq' | 'openrouter' | 'mock';

function parseProvider(value: string | undefined): LlmProvider {
  const normalized = (value ?? '').trim().toLowerCase();
  if (normalized === 'gemini' || normalized === 'groq' || normalized === 'openrouter' || normalized === 'mock') {
    return normalized;
  }
  return 'mock';
}

const rawOrigins = process.env.CORS_ORIGIN ?? 'http://localhost:5173,http://localhost:8080,http://127.0.0.1:5173';

export const config = {
  port: Number.parseInt(process.env.PORT ?? '4000', 10),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  databaseUrl: (process.env.DATABASE_URL ?? '').trim(),
  redisUrl: (process.env.REDIS_URL ?? '').trim(),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-krikbuzz-secret-change-in-production',
  adminEmail: (process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live').trim().toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD ?? 'Admin@Krikbuzz2026!',
  adminName: process.env.ADMIN_NAME ?? 'Match Admin',
  simulatorIntervalMs: Math.max(500, Number.parseInt(process.env.SIMULATOR_INTERVAL_MS ?? '2500', 10)),
  demoMaxOvers: Math.max(1, Math.min(20, Number.parseInt(process.env.DEMO_MAX_OVERS ?? '5', 10))),
  simulatorResetPauseMs: Math.max(1000, Number.parseInt(process.env.SIMULATOR_RESET_PAUSE_MS ?? '6000', 10)),
  simulatorAutostart: (process.env.SIMULATOR_AUTOSTART ?? 'true').toLowerCase() !== 'false',
  llmProvider: parseProvider(process.env.LLM_PROVIDER),
  llmApiKey: (process.env.LLM_API_KEY ?? '').trim(),
  llmModel: (process.env.LLM_MODEL ?? '').trim(),
  llmBaseUrl: (process.env.LLM_BASE_URL ?? '').trim(),
  llmTimeoutMs: Math.max(1500, Number.parseInt(process.env.LLM_TIMEOUT_MS ?? '8000', 10)),
  vapidPublicKey: (process.env.VAPID_PUBLIC_KEY ?? '').trim(),
  vapidPrivateKey: (process.env.VAPID_PRIVATE_KEY ?? '').trim(),
  vapidSubject: (process.env.VAPID_SUBJECT ?? 'mailto:admin@krikbuzz.live').trim(),
  corsOrigins: rawOrigins.split(',').map((s) => s.trim()).filter(Boolean),
  instanceId: process.env.INSTANCE_ID ?? `api-${process.pid}`,
};
