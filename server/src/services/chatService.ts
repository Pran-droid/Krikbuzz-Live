import crypto from 'crypto';
import { pool } from '../db/pool';
import { PubSubBus } from '../redis/client';
import { AuthUser } from './authService';
import { moderateChatMessage } from './aiService';

export class ChatError extends Error {
  status: number;
  retryAfterSec?: number;
  constructor(status: number, message: string, retryAfterSec?: number) {
    super(message);
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface ChatMessageRecord {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export async function getRecentChatMessages(
  matchId: string,
  limit = 50,
): Promise<ChatMessageRecord[]> {
  const res = await pool.query(
    `SELECT id, match_id, user_id, user_name, text, created_at
     FROM chat_messages
     WHERE match_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [matchId, limit],
  );
  return res.rows.reverse().map((row) => ({
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function postChatMessage(input: {
  matchId: string;
  user: AuthUser;
  text: string;
  bus: PubSubBus;
}): Promise<ChatMessageRecord> {
  const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [input.matchId]);
  if (matchCheck.rowCount === 0) {
    throw new ChatError(404, 'Match not found.');
  }

  const trimmed = String(input.text ?? '').trim();
  if (!trimmed || trimmed.length > 500) {
    throw new ChatError(400, 'Chat message must be between 1 and 500 characters.');
  }

  // Enforce rate limit (5 delivered messages per 10 seconds per user) BEFORE calling Gemini moderation
  const rlKey = `ratelimit:chat:${input.matchId}:${input.user.id}`;
  const rl = await input.bus.checkRateLimit(rlKey, 5, 10_000, { record: false });
  if (!rl.allowed) {
    throw new ChatError(
      429,
      `Rate limit exceeded: max 5 messages per 10 seconds. Try again in ${rl.retryAfterSec}s.`,
      rl.retryAfterSec,
    );
  }

  // Secondary flood guard on repeated blocked messages so moderation spam can't exhaust LLM quota
  const floodRl = await input.bus.checkRateLimit(`ratelimit:chat-attempts:${input.user.id}`, 15, 10_000);
  if (!floodRl.allowed) {
    throw new ChatError(
      429,
      `Too many chat attempts. Try again in ${floodRl.retryAfterSec}s.`,
      floodRl.retryAfterSec,
    );
  }

  const mod = await moderateChatMessage(trimmed);
  if (!mod.allowed) {
    throw new ChatError(422, mod.reason || 'Message blocked by AI moderation.');
  }

  // Record the delivered message slot and re-verify atomically under concurrent bursts
  const committedRl = await input.bus.checkRateLimit(rlKey, 5, 10_000, { record: true });
  if (!committedRl.allowed) {
    throw new ChatError(
      429,
      `Rate limit exceeded: max 5 messages per 10 seconds. Try again in ${committedRl.retryAfterSec}s.`,
      committedRl.retryAfterSec,
    );
  }

  const id = crypto.randomUUID();
  const res = await pool.query(
    `INSERT INTO chat_messages (id, match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, match_id, user_id, user_name, text, created_at`,
    [id, input.matchId, input.user.id, input.user.name, trimmed],
  );
  const row = res.rows[0];
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: row.created_at.toISOString(),
  };
}
