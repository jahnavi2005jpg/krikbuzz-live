import { useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessage,
  ConnectionState,
  InningsSummary,
  LeaderboardEntry,
} from '../types';

export interface SocketHandlers {
  onBall: (ball: BallEvent) => void;
  onCommentary: (seq: number, commentary: string) => void;
  onChat: (msg: ChatMessage) => void;
  onLeaderboard: (leaderboard: LeaderboardEntry[]) => void;
  onPredictionScored: (event: { innings: number; over: number; actualRuns: number; actualBucket: string; scoredCount: number }) => void;
  onInningsSummary: (innings: number, summary: InningsSummary) => void;
  onMatchStatus: (status: {
    status: 'live' | 'innings_break' | 'completed';
    currentInnings: number;
    currentOver: number;
    battingTeam: string;
    bowlingTeam: string;
    target: number | null;
    resultText?: string | null;
  }) => void;
  onMatchReset: (event: { loopCount: number; lastSeq: number; teamA: string; teamB: string }) => void;
}

export function useMatchSocket(matchId: string, initialSince: number, handlers: SocketHandlers) {
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [highestSeq, setHighestSeq] = useState<number>(initialSince);
  const highestSeqRef = useRef<number>(initialSince);
  const handlersRef = useRef<SocketHandlers>(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (initialSince > highestSeqRef.current) {
      highestSeqRef.current = initialSince;
      setHighestSeq(initialSince);
    }
  }, [initialSince]);

  useEffect(() => {
    let unmounted = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;

    const buildWsUrl = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${highestSeqRef.current}`;
    };

    const scheduleReconnect = () => {
      if (unmounted) return;
      if (!navigator.onLine) {
        setConnectionState('offline');
      } else {
        setConnectionState('reconnecting');
      }
      // Exponential backoff + random jitter (max 15s)
      const base = Math.min(15_000, 500 * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * 400);
      attempt = Math.min(attempt + 1, 6);
      reconnectTimer = window.setTimeout(connect, base + jitter);
    };

    const connect = () => {
      if (unmounted) return;
      if (attempt === 0) setConnectionState('connecting');
      else setConnectionState('reconnecting');

      try {
        ws = new WebSocket(buildWsUrl());
      } catch {
        scheduleReconnect();
        return;
      }

      ws.addEventListener('open', () => {
        if (unmounted) {
          ws?.close();
          return;
        }
        attempt = 0;
        setConnectionState('live');
        pingTimer = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20_000);
      });

      ws.addEventListener('message', (event) => {
        let msg: any;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }

        switch (msg.type) {
          case 'ball': {
            if (typeof msg.seq === 'number' && msg.seq > highestSeqRef.current) {
              highestSeqRef.current = msg.seq;
              setHighestSeq(msg.seq);
            }
            handlersRef.current.onBall(msg as BallEvent);
            break;
          }
          case 'commentary':
            handlersRef.current.onCommentary(msg.seq, msg.commentary);
            break;
          case 'chat':
            handlersRef.current.onChat({
              id: msg.id,
              matchId: msg.matchId,
              userId: msg.userId,
              userName: msg.userName,
              text: msg.text,
              createdAt: msg.createdAt,
            });
            break;
          case 'leaderboard':
            handlersRef.current.onLeaderboard(msg.leaderboard || []);
            break;
          case 'prediction_scored':
            handlersRef.current.onPredictionScored(msg);
            break;
          case 'innings_summary':
            handlersRef.current.onInningsSummary(msg.innings, msg.summary);
            break;
          case 'match_status':
            handlersRef.current.onMatchStatus(msg);
            break;
          case 'match_reset':
            if (typeof msg.lastSeq === 'number' && msg.lastSeq > highestSeqRef.current) {
              highestSeqRef.current = msg.lastSeq;
              setHighestSeq(msg.lastSeq);
            }
            handlersRef.current.onMatchReset(msg);
            break;
          default:
            break;
        }
      });

      ws.addEventListener('close', () => {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        ws?.close();
      });
    };

    const handleOnline = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      attempt = 0;
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        connect();
      }
    };

    const handleOffline = () => {
      setConnectionState('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      unmounted = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      ws?.close();
    };
  }, [matchId]);

  return { connectionState, highestSeq };
}
