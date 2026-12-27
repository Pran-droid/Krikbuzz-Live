import fs from 'fs';
import path from 'path';
import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { config } from './config';
import { PubSubBus } from './redis/client';
import { createAskRouter } from './routes/ask';
import { createAuthRouter } from './routes/auth';
import { createChatRouter } from './routes/chat';
import { createHealthRouter } from './routes/health';
import { createMatchesRouter } from './routes/matches';
import { createPredictionsRouter } from './routes/predictions';
import { createPushRouter } from './routes/push';
import { MatchWsHub } from './ws/hub';

export function createExpressApp(
  bus: PubSubBus,
  getHub: () => MatchWsHub | undefined,
) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/health', createHealthRouter());
  app.use('/api/auth', createAuthRouter());
  app.use('/api/matches', createMatchesRouter(getHub));
  app.use('/api/matches', createPredictionsRouter());
  app.use('/api/matches', createChatRouter(bus, getHub));
  app.use('/api/matches', createAskRouter(bus));
  app.use('/api/push', createPushRouter());

  // Serve exported Next.js PWA on the same origin when built
  if (fs.existsSync(config.staticDir)) {
    app.use(
      express.static(config.staticDir, {
        extensions: ['html'],
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.endsWith('.avif')) {
            res.setHeader('Content-Type', 'image/avif');
          }
        },
      }),
    );

    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') {
        next();
        return;
      }
      const indexHtml = path.join(config.staticDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const syntaxErr = err as { type?: string; status?: number; message?: string };
    if (syntaxErr?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON body.' });
      return;
    }
    console.error('[api] Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
