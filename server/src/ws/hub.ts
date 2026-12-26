import http from 'http';
import { URL } from 'url';
import WebSocket, { WebSocketServer } from 'ws';
import { pool } from '../db/pool';
import { BallRecord, calculateRunRate, formatOvers } from '../domain/cricket';
import { matchChannel, PubSubBus } from '../redis/client';

interface ClientSlot {
  ws: WebSocket;
  matchId: string;
  status: 'replaying' | 'live';
  lastSentSeq: number;
  buffer: Array<{ seq: number; serialized: string }>;
  isAlive: boolean;
}

interface BusEnvelope {
  type: string;
  matchId: string;
  seq?: number;
  payload: unknown;
}

export function serializeBallMessage(ball: BallRecord) {
  return {
    type: 'ball' as const,
    seq: ball.seq,
    matchId: ball.matchId,
    cycle: ball.cycle,
    innings: ball.innings,
    overNum: ball.overNum,
    over: ball.overNum,
    ballInOver: ball.ballInOver,
    isLegal: ball.isLegal,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsBatter: ball.runsBatter,
    runsExtras: ball.runsExtras,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedBatter: ball.dismissedBatter,
    teamRuns: ball.teamRuns,
    teamWickets: ball.teamWickets,
    legalBalls: ball.legalBalls,
    overs: ball.overs,
    runRate: ball.runRate,
    commentary: ball.commentary,
    createdAt: ball.createdAt,
  };
}

function mapBallRow(row: Record<string, unknown>): BallRecord {
  const legalBalls = Number(row.legal_balls);
  const teamRuns = Number(row.team_runs);
  return {
    seq: Number(row.seq),
    matchId: String(row.match_id),
    cycle: Number(row.cycle),
    innings: Number(row.innings) as 1 | 2,
    overNum: Number(row.over_num),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    batter: String(row.batter),
    nonStriker: String(row.non_striker),
    bowler: String(row.bowler),
    runsBatter: Number(row.runs_batter),
    runsExtras: Number(row.runs_extras),
    extraType: (row.extra_type as BallRecord['extraType']) ?? null,
    totalRuns: Number(row.total_runs),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type ? String(row.wicket_type) : null,
    dismissedBatter: row.dismissed_batter ? String(row.dismissed_batter) : null,
    teamRuns,
    teamWickets: Number(row.team_wickets),
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(teamRuns, legalBalls),
    commentary: row.commentary ? String(row.commentary) : null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export interface MatchWsHub {
  publishEvent: (matchId: string, type: string, payload: unknown, seq?: number) => Promise<void>;
  getConnectedCount: (matchId?: string) => number;
  close: () => Promise<void>;
}

export async function createMatchWsHub(
  httpServer: http.Server,
  bus: PubSubBus,
): Promise<MatchWsHub> {
  const wss = new WebSocketServer({ noServer: true });
  const clientsByMatch = new Map<string, Set<ClientSlot>>();

  const addClient = (slot: ClientSlot) => {
    let set = clientsByMatch.get(slot.matchId);
    if (!set) {
      set = new Set();
      clientsByMatch.set(slot.matchId, set);
    }
    set.add(slot);
  };

  const removeClient = (slot: ClientSlot) => {
    const set = clientsByMatch.get(slot.matchId);
    if (!set) return;
    set.delete(slot);
    if (set.size === 0) {
      clientsByMatch.delete(slot.matchId);
    }
  };

  // Deliver an envelope received from Redis Pub/Sub (or local bus) to all local match subscribers
  const handleBusMessage = (rawMessage: string) => {
    let envelope: BusEnvelope;
    try {
      envelope = JSON.parse(rawMessage) as BusEnvelope;
    } catch {
      return;
    }

    const clients = clientsByMatch.get(envelope.matchId);
    if (!clients || clients.size === 0) return;

    // Serialize once for all N clients on this instance
    const serialized = JSON.stringify(envelope.payload);
    const seq = typeof envelope.seq === 'number' ? envelope.seq : undefined;

    for (const slot of clients) {
      if (slot.ws.readyState !== WebSocket.OPEN) continue;

      if (slot.status === 'replaying') {
        if (envelope.type === 'ball' && seq !== undefined) {
          slot.buffer.push({ seq, serialized });
        }
        continue;
      }

      if (envelope.type === 'ball' && seq !== undefined) {
        if (seq <= slot.lastSentSeq) continue;
        slot.lastSentSeq = seq;
      }

      try {
        slot.ws.send(serialized);
      } catch {
        // Ignore broken socket; heartbeat/close handler cleans up
      }
    }
  };

  const unsubscribeBus = await bus.subscribe('*', (msg) => {
    handleBusMessage(msg);
  });

  const replayMissedBalls = async (slot: ClientSlot) => {
    try {
      // Loop until DB has no newer balls and the live buffer is completely drained
      // This eliminates the classic gap/out-of-order race between DB read and pub/sub join.
      for (let round = 0; round < 5; round++) {
        if (slot.ws.readyState !== WebSocket.OPEN) return;

        const res = await pool.query(
          `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
          [slot.matchId, slot.lastSentSeq],
        );

        for (const row of res.rows) {
          if (slot.ws.readyState !== WebSocket.OPEN) return;
          const ball = mapBallRow(row);
          if (ball.seq > slot.lastSentSeq) {
            slot.ws.send(JSON.stringify(serializeBallMessage(ball)));
            slot.lastSentSeq = ball.seq;
          }
        }

        if (slot.buffer.length === 0) {
          // Verify no new ball arrived right while sending DB rows
          const checkRes = await pool.query(
            `SELECT 1 FROM balls WHERE match_id = $1 AND seq > $2 LIMIT 1`,
            [slot.matchId, slot.lastSentSeq],
          );
          if (checkRes.rowCount === 0 && slot.buffer.length === 0) {
            break;
          }
          continue;
        }

        const pending = slot.buffer.splice(0, slot.buffer.length);
        pending.sort((a, b) => a.seq - b.seq);
        for (const item of pending) {
          if (slot.ws.readyState !== WebSocket.OPEN) return;
          if (item.seq > slot.lastSentSeq) {
            slot.ws.send(item.serialized);
            slot.lastSentSeq = item.seq;
          }
        }
      }

      if (slot.ws.readyState === WebSocket.OPEN) {
        slot.status = 'live';
      }
    } catch (err) {
      console.error('[ws] Replay failed:', (err as Error).message);
      if (slot.ws.readyState === WebSocket.OPEN) {
        slot.ws.close(1011, 'Replay error');
      }
    }
  };

  const onUpgrade = (
    request: http.IncomingMessage,
    socket: import('stream').Duplex,
    head: Buffer,
  ) => {
    const parsed = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (parsed.pathname !== '/ws') {
      return;
    }

    const matchId = parsed.searchParams.get('matchId')?.trim() || '';
    const rawSince = parsed.searchParams.get('since');
    const parsedSince = rawSince !== null && rawSince !== '' ? Number(rawSince) : 0;
    const since = Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.trunc(parsedSince) : 0;

    if (!matchId) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, async (ws) => {
      try {
        const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [matchId]);
        if (matchCheck.rowCount === 0) {
          ws.close(4004, 'Match not found');
          return;
        }

        const slot: ClientSlot = {
          ws,
          matchId,
          status: 'replaying',
          lastSentSeq: since,
          buffer: [],
          isAlive: true,
        };

        addClient(slot);

        ws.on('pong', () => {
          slot.isAlive = true;
        });

        ws.on('close', () => {
          removeClient(slot);
        });

        ws.on('error', () => {
          removeClient(slot);
        });

        await replayMissedBalls(slot);
      } catch {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1011, 'Internal server error');
        }
      }
    });
  };

  httpServer.on('upgrade', onUpgrade);

  const heartbeat = setInterval(() => {
    for (const clients of clientsByMatch.values()) {
      for (const slot of clients) {
        if (!slot.isAlive) {
          removeClient(slot);
          slot.ws.terminate();
          continue;
        }
        slot.isAlive = false;
        if (slot.ws.readyState === WebSocket.OPEN) {
          slot.ws.ping();
        }
      }
    }
  }, 25_000);
  heartbeat.unref();

  return {
    async publishEvent(matchId: string, type: string, payload: unknown, seq?: number) {
      const envelope: BusEnvelope = { type, matchId, seq, payload };
      await bus.publish(matchChannel(matchId), JSON.stringify(envelope));
    },

    getConnectedCount(matchId?: string) {
      if (matchId) {
        return clientsByMatch.get(matchId)?.size ?? 0;
      }
      let total = 0;
      for (const set of clientsByMatch.values()) total += set.size;
      return total;
    },

    async close() {
      clearInterval(heartbeat);
      httpServer.off('upgrade', onUpgrade);
      await unsubscribeBus();
      for (const clients of clientsByMatch.values()) {
        for (const slot of clients) {
          slot.ws.close(1001, 'Server shutting down');
        }
      }
      clientsByMatch.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
