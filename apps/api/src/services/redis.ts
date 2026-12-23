import { Redis } from 'ioredis';
import { config } from '../config.js';

export type PubSubHandler = (matchId: string, serializedPayload: string) => void;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const CHANNEL_PREFIX = 'krikbuzz:match:';
const LOCK_PREFIX = 'krikbuzz:lock:';
const RATE_PREFIX = 'krikbuzz:rl:';

class RedisBus {
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private ready = false;
  private handlers: Set<PubSubHandler> = new Set();
  private memoryRateLimits: Map<string, number[]> = new Map();

  async init(): Promise<void> {
    if (!config.redisUrl) {
      console.log('[redis] REDIS_URL not set — using in-process pub/sub, rate limiter, and single-node lock');
      return;
    }

    try {
      const opts = {
        maxRetriesPerRequest: 2,
        retryStrategy(times: number) {
          if (times > 10) return 5000;
          return Math.min(times * 250, 2000);
        },
        lazyConnect: true,
      };
      this.pubClient = new Redis(config.redisUrl, opts);
      this.subClient = new Redis(config.redisUrl, opts);

      this.pubClient.on('error', (err: Error) => {
        console.warn('[redis] pub error:', err.message);
      });
      this.subClient.on('error', (err: Error) => {
        console.warn('[redis] sub error:', err.message);
      });

      await Promise.all([this.pubClient.connect(), this.subClient.connect()]);
      await this.subClient.psubscribe(`${CHANNEL_PREFIX}*`);
      this.subClient.on('pmessage', (_pattern: string, channel: string, message: string) => {
        const matchId = channel.slice(CHANNEL_PREFIX.length);
        for (const handler of this.handlers) {
          handler(matchId, message);
        }
      });

      this.ready = true;
      console.log('[redis] Connected and subscribed to', `${CHANNEL_PREFIX}*`);
    } catch (err) {
      console.warn('[redis] Failed to connect, falling back to in-process mode:', (err as Error).message);
      await this.close();
    }
  }

  isReady(): boolean {
    return this.ready && this.pubClient?.status === 'ready';
  }

  onMessage(handler: PubSubHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async publish(matchId: string, serializedPayload: string): Promise<void> {
    if (this.isReady() && this.pubClient) {
      try {
        await this.pubClient.publish(`${CHANNEL_PREFIX}${matchId}`, serializedPayload);
        return;
      } catch (err) {
        console.warn('[redis] publish failed, falling back to local dispatch:', (err as Error).message);
      }
    }
    for (const handler of this.handlers) {
      handler(matchId, serializedPayload);
    }
  }

  /**
   * Sliding-window rate limiter using Redis sorted sets when available,
   * with an automatic in-memory fallback for local single-node dev.
   */
  async checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const windowStart = now - windowMs;

    if (this.isReady() && this.pubClient) {
      try {
        const redisKey = `${RATE_PREFIX}${key}`;
        const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;
        const pipeline = this.pubClient.multi();
        pipeline.zremrangebyscore(redisKey, 0, windowStart);
        pipeline.zcard(redisKey);
        const results = await pipeline.exec();
        const currentCount = Number(results?.[1]?.[1] ?? 0);

        if (currentCount >= maxRequests) {
          const oldest = await this.pubClient.zrange(redisKey, 0, 0, 'WITHSCORES');
          const oldestTs = oldest.length >= 2 ? Number(oldest[1]) : now;
          const retryMs = Math.max(1000, windowMs - (now - oldestTs));
          return {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.ceil(retryMs / 1000),
          };
        }

        const addPipe = this.pubClient.multi();
        addPipe.zadd(redisKey, now, member);
        addPipe.pexpire(redisKey, windowMs + 1000);
        await addPipe.exec();

        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - currentCount - 1),
          retryAfterSeconds: 0,
        };
      } catch (err) {
        console.warn('[redis] rate limit fallback to memory:', (err as Error).message);
      }
    }

    // In-memory sliding window fallback
    const timestamps = (this.memoryRateLimits.get(key) ?? []).filter((ts) => ts > windowStart);
    if (timestamps.length >= maxRequests) {
      const oldestTs = timestamps[0] ?? now;
      const retryMs = Math.max(1000, windowMs - (now - oldestTs));
      this.memoryRateLimits.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryMs / 1000),
      };
    }

    timestamps.push(now);
    this.memoryRateLimits.set(key, timestamps);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  /**
   * Acquires or renews a distributed leader lock for the match simulator.
   * When Redis is not configured, returns true so the single local instance leads.
   */
  async acquireOrRenewLeaderLock(lockName: string, ownerId: string, ttlMs: number): Promise<boolean> {
    if (!this.isReady() || !this.pubClient) {
      return true;
    }
    const key = `${LOCK_PREFIX}${lockName}`;
    try {
      const acquired = await this.pubClient.set(key, ownerId, 'PX', ttlMs, 'NX');
      if (acquired === 'OK') return true;

      // Renew if we already hold the lock (atomic Lua check-and-pexpire)
      const lua = `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("pexpire", KEYS[1], ARGV[2])
        else
          return 0
        end
      `;
      const renewed = await this.pubClient.eval(lua, 1, key, ownerId, String(ttlMs));
      return Number(renewed) === 1;
    } catch (err) {
      console.warn('[redis] leader lock error:', (err as Error).message);
      return false;
    }
  }

  async releaseLeaderLock(lockName: string, ownerId: string): Promise<void> {
    if (!this.isReady() || !this.pubClient) return;
    const key = `${LOCK_PREFIX}${lockName}`;
    const lua = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    try {
      await this.pubClient.eval(lua, 1, key, ownerId);
    } catch {
      // ignore on shutdown
    }
  }

  async close(): Promise<void> {
    this.ready = false;
    const pub = this.pubClient;
    const sub = this.subClient;
    this.pubClient = null;
    this.subClient = null;
    if (pub) {
      try {
        await pub.quit();
      } catch {
        pub.disconnect();
      }
    }
    if (sub) {
      try {
        await sub.quit();
      } catch {
        sub.disconnect();
      }
    }
  }
}

export const redisBus = new RedisBus();
