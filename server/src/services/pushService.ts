import crypto from 'crypto';
import webpush from 'web-push';
import { config } from '../config';
import { pool } from '../db/pool';
import { BallRecord } from '../domain/cricket';

let initializedVapid = false;
let activePublicKey = config.vapidPublicKey;
let activePrivateKey = config.vapidPrivateKey;

export async function ensureVapidKeys(): Promise<string> {
  if (initializedVapid && activePublicKey) {
    return activePublicKey;
  }

  if (!activePublicKey || !activePrivateKey) {
    const existing = await pool.query(
      `SELECT value FROM app_settings WHERE key = 'vapid_keys'`,
    );
    if (existing.rowCount && existing.rows[0]?.value?.publicKey && existing.rows[0]?.value?.privateKey) {
      activePublicKey = existing.rows[0].value.publicKey;
      activePrivateKey = existing.rows[0].value.privateKey;
    } else {
      const generated = webpush.generateVAPIDKeys();
      activePublicKey = generated.publicKey;
      activePrivateKey = generated.privateKey;
      await pool.query(
        `INSERT INTO app_settings (key, value)
         VALUES ('vapid_keys', $1::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [JSON.stringify({ publicKey: activePublicKey, privateKey: activePrivateKey })],
      );
      // Re-read in case another instance won the race
      const reRead = await pool.query(
        `SELECT value FROM app_settings WHERE key = 'vapid_keys'`,
      );
      if (reRead.rowCount) {
        activePublicKey = reRead.rows[0].value.publicKey;
        activePrivateKey = reRead.rows[0].value.privateKey;
      }
    }
  }

  webpush.setVapidDetails(config.vapidSubject, activePublicKey, activePrivateKey);
  initializedVapid = true;
  return activePublicKey;
}

export async function savePushSubscription(
  userId: string | null,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
): Promise<void> {
  await pool.query(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, keys_json)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = COALESCE(EXCLUDED.user_id, push_subscriptions.user_id),
           keys_json = EXCLUDED.keys_json`,
    [
      crypto.randomUUID(),
      userId,
      subscription.endpoint,
      JSON.stringify(subscription.keys),
    ],
  );
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  await pool.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
}

export async function notifyWicketPush(ball: BallRecord): Promise<void> {
  if (!ball.isWicket) return;
  try {
    await ensureVapidKeys();
    const res = await pool.query(
      `SELECT id, endpoint, keys_json FROM push_subscriptions`,
    );
    if (!res.rowCount) return;

    const payload = JSON.stringify({
      title: `WICKET! ${ball.dismissedBatter || ball.batter} OUT`,
      body: `${ball.bowler} strikes (${ball.wicketType || 'out'})! Score: ${ball.teamRuns}/${ball.teamWickets} (${ball.overs} ov)`,
      matchId: ball.matchId,
      seq: ball.seq,
      tag: `krikbuzz-wicket-${ball.seq}`,
    });

    await Promise.allSettled(
      res.rows.map(async (row) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: row.endpoint,
              keys: row.keys_json,
            },
            payload,
          );
        } catch (err: unknown) {
          const pushErr = err as { statusCode?: number; body?: string; message?: string };
          const status = pushErr.statusCode;
          console.warn(
            `[push] Delivery failed (${status ?? 'unknown'}):`,
            pushErr.body || pushErr.message,
          );
          if (status === 400 || status === 401 || status === 403 || status === 404 || status === 410) {
            await pool.query(`DELETE FROM push_subscriptions WHERE id = $1`, [row.id]);
          }
        }
      }),
    );
  } catch (err) {
    console.warn('[push] Wicket notification dispatch failed:', (err as Error).message);
  }
}
