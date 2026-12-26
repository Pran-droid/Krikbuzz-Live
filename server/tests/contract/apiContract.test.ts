import http from 'http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createExpressApp } from '../../src/app';
import { config } from '../../src/config';
import { pool, runMigrations } from '../../src/db/pool';
import { createPubSubBus, PubSubBus } from '../../src/redis/client';
import { ensureSeededAdminAndDemoMatch } from '../../src/services/authService';
import { createMatchWsHub, MatchWsHub } from '../../src/ws/hub';

interface RunningServer {
  httpServer: http.Server;
  bus: PubSubBus;
  hub: MatchWsHub;
  baseUrl: string;
  wsBaseUrl: string;
}

async function bootTestServer(redisUrl: string): Promise<RunningServer> {
  const bus = createPubSubBus(redisUrl);
  if (redisUrl) {
    // Wait briefly for ioredis pub/sub clients to reach ready state
    const deadline = Date.now() + 5000;
    while (!bus.isRedisConnected() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  let hub: MatchWsHub | undefined;
  const app = createExpressApp(bus, () => hub);
  const httpServer = http.createServer(app);
  hub = await createMatchWsHub(httpServer, bus);

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address() as { port: number };
  return {
    httpServer,
    bus,
    hub,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    wsBaseUrl: `ws://127.0.0.1:${addr.port}`,
  };
}

async function closeTestServer(srv: RunningServer) {
  await srv.hub.close();
  await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
  await srv.bus.close();
}

function connectWs(url: string): Promise<{ ws: WebSocket; messages: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const messages: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(url);
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(String(data)) as Record<string, unknown>);
      } catch {
        // ignore
      }
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', (err) => reject(err));
  });
}

async function waitForCondition(fn: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Condition timed out after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('Krikbuzz Live Contract, Realtime (50 clients), & G1 Redis Pub/Sub', () => {
  let srvA: RunningServer;
  let srvB: RunningServer;
  let fanToken = '';
  let fan2Token = '';
  let adminToken = '';

  beforeAll(async () => {
    await runMigrations();
    // Clean test state while keeping schema intact
    await pool.query(
      `TRUNCATE TABLE chat_messages, predictions, innings_summaries, balls, push_subscriptions RESTART IDENTITY CASCADE`,
    );
    await pool.query(`DELETE FROM matches WHERE id = 'demo'`);
    await ensureSeededAdminAndDemoMatch();

    const redisUrl = config.redisUrl || 'redis://localhost:6379';
    srvA = await bootTestServer(redisUrl);
    srvB = await bootTestServer(redisUrl);
  }, 30_000);

  afterAll(async () => {
    if (srvA) await closeTestServer(srvA);
    if (srvB) await closeTestServer(srvB);
    await pool.end();
  });

  it('M1: enforces health, fan signup (ignores forged role), and admin-only simulation', async () => {
    const healthRes = await request(srvA.baseUrl).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toEqual({ status: 'ok' });

    const signupEmail = `fan-${Date.now()}@test.com`;
    const signupRes = await request(srvA.baseUrl)
      .post('/api/auth/signup')
      .send({ email: signupEmail, password: 'Password123!', name: 'Test Fan', role: 'admin' });
    expect(signupRes.status).toBe(201);
    expect(signupRes.body.token).toBeTruthy();
    expect(signupRes.body.user.role).toBe('fan');
    fanToken = signupRes.body.token;

    const signup2Res = await request(srvA.baseUrl)
      .post('/api/auth/signup')
      .send({ email: `fan2-${Date.now()}@test.com`, password: 'Password123!', name: 'Fan Two' });
    expect(signup2Res.status).toBe(201);
    fan2Token = signup2Res.body.token;

    const adminLoginRes = await request(srvA.baseUrl)
      .post('/api/auth/login')
      .send({ email: config.adminEmail, password: config.adminPassword });
    expect(adminLoginRes.status).toBe(200);
    expect(adminLoginRes.body.user.role).toBe('admin');
    adminToken = adminLoginRes.body.token;

    // Unauthenticated simulate -> 401
    const unauthSim = await request(srvA.baseUrl).post('/api/matches/demo/simulate').send({});
    expect(unauthSim.status).toBe(401);

    // Fan simulate -> 403
    const fanSim = await request(srvA.baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({});
    expect(fanSim.status).toBe(403);
  });

  it('M4: locks predictions on over start, prevents double predictions, and updates leaderboard', async () => {
    // Predict Over 1 before ball 1 (bucket '6-10' for fan1, '0-5' for fan2)
    const p1 = await request(srvA.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(p1.status).toBe(201);

    // Duplicate prediction rejected -> 409
    const pDup = await request(srvA.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(pDup.status).toBe(409);

    const p2 = await request(srvA.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(p2.status).toBe(201);

    // Admin simulates Ball 1 of Over 1 (2 runs) -> Over 1 locks immediately
    const sim1 = await request(srvA.baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsBatter: 2 });
    expect(sim1.status).toBe(200);
    expect(sim1.body.ball.seq).toBe(1);

    const latePred = await request(srvA.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(latePred.status).toBe(409);

    // Simulate remaining 5 balls of Over 1: 4 + 1 + 0 + 1 + 0 = 6 -> total 8 runs (bucket '6-10')
    for (const runsBatter of [4, 1, 0, 1, 0]) {
      const r = await request(srvA.baseUrl)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsBatter });
      expect(r.status).toBe(200);
    }

    const lbRes = await request(srvA.baseUrl).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard.length).toBeGreaterThanOrEqual(2);
    expect(lbRes.body.leaderboard[0].name).toBe('Test Fan');
    expect(lbRes.body.leaderboard[0].points).toBe(10); // Exact 6-10
    expect(lbRes.body.leaderboard[1].name).toBe('Fan Two');
    expect(lbRes.body.leaderboard[1].points).toBe(3); // Adjacent 0-5
  });

  it('M3 & G1: delivers balls to 50 clients within 1s, replays missed balls in order, and fans out across 2 instances via Redis', async () => {
    const matchesRes = await request(srvA.baseUrl).get('/api/matches');
    expect(matchesRes.status).toBe(200);
    const currentSeq: number = matchesRes.body.matches[0].latestSeq;

    // 1. Connect 50 concurrent clients across Server A and Server B (25 each)
    const clients = await Promise.all(
      Array.from({ length: 50 }, (_, idx) => {
        const srv = idx % 2 === 0 ? srvA : srvB;
        return connectWs(`${srv.wsBaseUrl}/ws?matchId=demo&since=${currentSeq}`);
      }),
    );

    const startTime = Date.now();
    // Simulate 2 balls on Server A
    await request(srvA.baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsBatter: 4 });
    await request(srvA.baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsBatter: 6 });

    const expectedSeq1 = currentSeq + 1;
    const expectedSeq2 = currentSeq + 2;

    await waitForCondition(() =>
      clients.every(
        (c) =>
          c.messages.filter((m) => m.type === 'ball').length >= 2 &&
          c.messages.some((m) => m.type === 'ball' && m.seq === expectedSeq2),
      ),
    1000);

    const elapsedMs = Date.now() - startTime;
    expect(elapsedMs).toBeLessThan(1000);

    for (const c of clients) {
      const ballSeqs = c.messages
        .filter((m) => m.type === 'ball')
        .map((m) => Number(m.seq));
      expect(ballSeqs).toEqual([expectedSeq1, expectedSeq2]);
    }

    // 2. Reconnect replay test: disconnect 10 clients, emit 3 balls, reconnect with since=expectedSeq2 while emitting 1 more ball
    const disconnected = clients.slice(0, 10);
    for (const c of disconnected) c.ws.close();

    for (const runsBatter of [1, 2, 0]) {
      await request(srvA.baseUrl)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsBatter });
    }

    const reconnected = await Promise.all(
      disconnected.map((_, idx) => {
        const srv = idx % 2 === 0 ? srvB : srvA;
        return connectWs(`${srv.wsBaseUrl}/ws?matchId=demo&since=${expectedSeq2}`);
      }),
    );

    await request(srvA.baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isWicket: true, wicketType: 'bowled' });

    const finalSeq = expectedSeq2 + 4;
    await waitForCondition(
      () =>
        reconnected.every((c) =>
          c.messages.some((m) => m.type === 'ball' && m.seq === finalSeq),
        ),
      2000,
    );

    for (const c of reconnected) {
      const seqs = c.messages
        .filter((m) => m.type === 'ball')
        .map((m) => Number(m.seq));
      expect(seqs).toEqual([
        expectedSeq2 + 1,
        expectedSeq2 + 2,
        expectedSeq2 + 3,
        expectedSeq2 + 4,
      ]);
    }

    // Verify REST replay endpoint matches
    const restBalls = await request(srvB.baseUrl).get(
      `/api/matches/demo/balls?since=${expectedSeq2}`,
    );
    expect(restBalls.status).toBe(200);
    expect(restBalls.body.balls.map((b: { seq: number }) => b.seq)).toEqual([
      expectedSeq2 + 1,
      expectedSeq2 + 2,
      expectedSeq2 + 3,
      expectedSeq2 + 4,
    ]);

    for (const c of clients.slice(10)) c.ws.close();
    for (const c of reconnected) c.ws.close();
  });

  it('M5: supports realtime chat, blocks abuse with 422, and enforces 5/10s rate limit with 429', async () => {
    const abused = await request(srvA.baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Go fuck yourself asshole' });
    expect(abused.status).toBe(422);

    for (let i = 1; i <= 5; i++) {
      const ok = await request(srvA.baseUrl)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: `What a strike! Shot #${i}` });
      expect(ok.status).toBe(201);
    }

    const throttled = await request(srvA.baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Message 6 should hit rate limit' });
    expect(throttled.status).toBe(429);
  });

  it('M6: answers grounded questions from stored match data and refuses external queries', async () => {
    const ansRes = await request(srvA.baseUrl)
      .post('/api/matches/demo/ask')
      .send({ question: 'Who is the top scorer?' });
    expect(ansRes.status).toBe(200);
    expect(typeof ansRes.body.answer).toBe('string');
    expect(ansRes.body.answer.length).toBeGreaterThan(5);

    const refRes = await request(srvA.baseUrl)
      .post('/api/matches/demo/ask')
      .send({ question: "What is Virat Kohli's ODI career batting average?" });
    expect(refRes.status).toBe(200);
    expect(refRes.body.answer.toLowerCase()).toMatch(/can't|cannot|not contain|does not/);
  });
});
