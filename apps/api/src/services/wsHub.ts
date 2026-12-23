import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { Database } from '../db/index.js';
import type { BallEvent, WsOutboundEvent } from '../types.js';
import { redisBus } from './redis.js';
import { getBallsSince } from './matchService.js';

interface BufferedEntry {
  type: string;
  seq?: number;
  payload: string;
}

interface ClientSession {
  ws: WebSocket;
  matchId: string;
  since: number;
  state: 'replaying' | 'live';
  lastSentSeq: number;
  buffer: BufferedEntry[];
  isAlive: boolean;
}

const MAX_BUFFERED_AMOUNT = 4 * 1024 * 1024; // 4 MB slow-client safety valve
const REPLAY_CHUNK_SIZE = 500;
const HEARTBEAT_INTERVAL_MS = 25_000;

export class WsHub {
  private wss: WebSocketServer;
  private rooms: Map<string, Set<ClientSession>> = new Map();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private unsubscribeRedis: (() => void) | null = null;

  constructor(httpServer: HttpServer, private db: Database) {
    this.wss = new WebSocketServer({ server: httpServer, path: '/ws' });

    // Fan-out messages received from Redis pub/sub (or local bus fallback)
    this.unsubscribeRedis = redisBus.onMessage((matchId, serializedPayload) => {
      this.fanOutLocal(matchId, serializedPayload);
    });

    this.wss.on('connection', (ws, req) => {
      this.handleConnection(ws, req.url ?? '/ws');
    });

    this.heartbeatTimer = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (!client.isAlive) {
            this.removeClient(client);
            client.ws.terminate();
            continue;
          }
          client.isAlive = false;
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.ping();
          }
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private getRoom(matchId: string): Set<ClientSession> {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(matchId, room);
    }
    return room;
  }

  private removeClient(client: ClientSession): void {
    const room = this.rooms.get(client.matchId);
    if (room) {
      room.delete(client);
      if (room.size === 0) {
        this.rooms.delete(client.matchId);
      }
    }
  }

  private safeSend(client: ClientSession, payload: string): boolean {
    if (client.ws.readyState !== WebSocket.OPEN) {
      this.removeClient(client);
      return false;
    }
    if (client.ws.bufferedAmount > MAX_BUFFERED_AMOUNT) {
      console.warn('[ws] Dropping slow client due to excessive bufferedAmount');
      this.removeClient(client);
      client.ws.close(1013, 'Slow consumer');
      return false;
    }
    try {
      client.ws.send(payload);
      return true;
    } catch {
      this.removeClient(client);
      return false;
    }
  }

  private handleConnection(ws: WebSocket, rawUrl: string): void {
    const url = new URL(rawUrl, 'http://localhost');
    const matchId = (url.searchParams.get('matchId') ?? 'demo').trim() || 'demo';
    const sinceRaw = Number.parseInt(url.searchParams.get('since') ?? '0', 10);
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? sinceRaw : 0;

    // Step 1: IMMEDIATELY register socket in 'replaying' state with temporary buffer
    // BEFORE awaiting any PostgreSQL replay query.
    const session: ClientSession = {
      ws,
      matchId,
      since,
      state: 'replaying',
      lastSentSeq: since,
      buffer: [],
      isAlive: true,
    };

    this.getRoom(matchId).add(session);

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(String(data));
        if (parsed?.type === 'ping') {
          this.safeSend(session, JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      this.removeClient(session);
    });

    ws.on('error', () => {
      this.removeClient(session);
    });

    // Begin chunked DB replay + atomic buffer drain
    void this.replayAndPromote(session);
  }

  private async replayAndPromote(session: ClientSession): Promise<void> {
    try {
      // Step 2 & 3: Query PostgreSQL for all balls where seq > since ORDER BY seq ASC in chunks of 500
      let cursor = session.since;
      while (session.ws.readyState === WebSocket.OPEN) {
        const chunk: BallEvent[] = await getBallsSince(this.db, session.matchId, cursor, REPLAY_CHUNK_SIZE);
        if (chunk.length === 0) break;

        for (const ball of chunk) {
          if (ball.seq <= session.lastSentSeq) continue;
          const ok = this.safeSend(session, JSON.stringify(ball));
          if (!ok) return;
          session.lastSentSeq = ball.seq;
          cursor = ball.seq;
        }

        if (chunk.length < REPLAY_CHUNK_SIZE) break;
      }

      if (session.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(session);
        return;
      }

      // Step 4: Synchronously drain the temporary buffer (no awaits -> atomic in Node event loop).
      // Separate ball messages (deduplicated strictly by seq > lastSentSeq ascending) from non-ball events.
      const bufferedBalls = session.buffer
        .filter((e): e is BufferedEntry & { seq: number } => e.type === 'ball' && typeof e.seq === 'number')
        .sort((a, b) => a.seq - b.seq);

      const bufferedOthers = session.buffer.filter((e) => e.type !== 'ball');
      session.buffer = [];

      for (const entry of bufferedBalls) {
        if (entry.seq > session.lastSentSeq) {
          const ok = this.safeSend(session, entry.payload);
          if (!ok) return;
          session.lastSentSeq = entry.seq;
        }
      }

      for (const entry of bufferedOthers) {
        if (entry.type === 'commentary' && typeof entry.seq === 'number' && entry.seq <= session.since) {
          continue;
        }
        const ok = this.safeSend(session, entry.payload);
        if (!ok) return;
      }

      // Flip state to 'live' atomically in the same event-loop turn
      session.state = 'live';
    } catch (err) {
      console.error('[ws] Replay failed for match', session.matchId, err);
      this.removeClient(session);
      if (session.ws.readyState === WebSocket.OPEN) {
        session.ws.close(1011, 'Replay error');
      }
    }
  }

  /**
   * Publishes an event via Redis pub/sub (or direct local bus if Redis is disabled)
   * so all API instances fan it out to their connected WebSocket clients.
   */
  async broadcast(matchId: string, event: WsOutboundEvent): Promise<void> {
    const serialized = JSON.stringify(event);
    await redisBus.publish(matchId, serialized);
  }

  /**
   * Fans out an already-serialized JSON payload to all local WS clients in the match room.
   * Serializes ZERO times inside the per-client loop.
   */
  fanOutLocal(matchId: string, serializedPayload: string): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    let parsedType = '';
    let parsedSeq: number | undefined;
    try {
      const meta = JSON.parse(serializedPayload) as { type?: string; seq?: number };
      parsedType = meta.type ?? '';
      parsedSeq = typeof meta.seq === 'number' ? meta.seq : undefined;
    } catch {
      return;
    }

    for (const client of Array.from(room)) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }

      if (client.state === 'replaying') {
        client.buffer.push({ type: parsedType, seq: parsedSeq, payload: serializedPayload });
        continue;
      }

      // For live clients, ignore duplicate/out-of-order balls
      if (parsedType === 'ball' && typeof parsedSeq === 'number') {
        if (parsedSeq <= client.lastSentSeq) continue;
        if (this.safeSend(client, serializedPayload)) {
          client.lastSentSeq = parsedSeq;
        }
      } else {
        this.safeSend(client, serializedPayload);
      }
    }
  }

  getConnectedCount(matchId?: string): number {
    if (matchId) return this.rooms.get(matchId)?.size ?? 0;
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribeRedis) {
      this.unsubscribeRedis();
      this.unsubscribeRedis = null;
    }
    this.wss.close();
  }
}
