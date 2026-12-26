import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { PubSubBus } from '../redis/client';
import {
  ChatError,
  getRecentChatMessages,
  postChatMessage,
} from '../services/chatService';
import { MatchWsHub } from '../ws/hub';

export function createChatRouter(
  bus: PubSubBus,
  getHub: () => MatchWsHub | undefined,
) {
  const router = Router();

  router.get('/:id/chat', async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const messages = await getRecentChatMessages(matchId);
      res.json({ messages });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const { text } = req.body ?? {};
      const message = await postChatMessage({
        matchId,
        user: req.user!,
        text: String(text ?? ''),
        bus,
      });

      const hub = getHub();
      if (hub) {
        await hub.publishEvent(matchId, 'chat', {
          type: 'chat',
          matchId,
          message,
        });
      }

      res.status(201).json({ message });
    } catch (err) {
      if (err instanceof ChatError) {
        if (err.retryAfterSec) {
          res.setHeader('Retry-After', String(err.retryAfterSec));
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  return router;
}
