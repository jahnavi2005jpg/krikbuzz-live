import webPush from 'web-push';
import crypto from 'node:crypto';
import { config } from '../config.js';
import type { Database } from '../db/index.js';
import type { BallEvent } from '../types.js';

let configured = false;

export function initWebPush(): void {
  if (config.vapidPublicKey && config.vapidPrivateKey) {
    webPush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
    configured = true;
    console.log('[push] Web Push VAPID configured');
  } else {
    console.log('[push] VAPID keys not set — Web Push endpoint running in dry/disabled mode');
  }
}

export function isPushEnabled(): boolean {
  return configured;
}

export async function savePushSubscription(
  db: Database,
  params: {
    userId: string | null;
    matchId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO push_subscriptions (id, user_id, match_id, endpoint, p256dh, auth)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (endpoint) DO UPDATE
     SET user_id = COALESCE(EXCLUDED.user_id, push_subscriptions.user_id),
         match_id = EXCLUDED.match_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth`,
    [crypto.randomUUID(), params.userId, params.matchId, params.endpoint, params.p256dh, params.auth],
  );
}

export async function notifyWicketSubscribers(db: Database, ball: BallEvent): Promise<void> {
  if (!configured || !ball.isWicket) return;

  const subs = await db.query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1`,
    [ball.matchId],
  );
  if (subs.rows.length === 0) return;

  const payload = JSON.stringify({
    title: `WICKET! ${ball.runs}/${ball.wickets} (${ball.overs})`,
    body: `${ball.bowler} removes ${ball.batter}${ball.dismissalType ? ` (${ball.dismissalType})` : ''}!`,
    matchId: ball.matchId,
    seq: ball.seq,
    url: '/',
  });

  await Promise.allSettled(
    subs.rows.map(async (sub) => {
      try {
        await webPush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
        );
      } catch (err: any) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          await db.query('DELETE FROM push_subscriptions WHERE id = $1', [sub.id]);
        } else {
          console.warn('[push] notification failed:', err?.message ?? err);
        }
      }
    }),
  );
}
