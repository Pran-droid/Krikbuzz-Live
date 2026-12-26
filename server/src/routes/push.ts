import { Router } from 'express';
import { optionalAuth } from '../middleware/auth';
import {
  deletePushSubscription,
  ensureVapidKeys,
  savePushSubscription,
} from '../services/pushService';

export function createPushRouter() {
  const router = Router();

  router.get('/vapid-public-key', async (_req, res, next) => {
    try {
      const publicKey = await ensureVapidKeys();
      res.json({ publicKey });
    } catch (err) {
      next(err);
    }
  });

  router.post('/subscribe', optionalAuth, async (req, res, next) => {
    try {
      const sub = req.body;
      if (
        !sub ||
        typeof sub.endpoint !== 'string' ||
        !sub.keys ||
        typeof sub.keys.p256dh !== 'string' ||
        typeof sub.keys.auth !== 'string'
      ) {
        res.status(400).json({ error: 'Invalid Web Push subscription payload.' });
        return;
      }
      await savePushSubscription(req.user?.id ?? null, {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      });
      res.status(201).json({ subscribed: true });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/subscribe', async (req, res, next) => {
    try {
      const endpoint = String(req.body?.endpoint ?? '');
      if (!endpoint) {
        res.status(400).json({ error: 'Subscription endpoint required.' });
        return;
      }
      await deletePushSubscription(endpoint);
      res.json({ unsubscribed: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
