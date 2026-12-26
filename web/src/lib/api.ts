import {
  AuthUser,
  BallMessage,
  ChatMessage,
  LeaderboardEntry,
  MatchSnapshot,
  PredictionBucket,
  PredictionRecord,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  signup(email: string, password: string, name: string) {
    return request<{ token: string; user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: { email, password, name },
    });
  },
  login(email: string, password: string) {
    return request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
  },
  me(token: string) {
    return request<{ user: AuthUser }>('/api/auth/me', { token });
  },
  getMatches() {
    return request<{ matches: MatchSnapshot[] }>('/api/matches');
  },
  getBallsSince(matchId: string, since: number) {
    return request<{ balls: BallMessage[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`,
    );
  },
  placePrediction(
    matchId: string,
    token: string,
    payload: { innings: number; over: number; bucket: PredictionBucket },
  ) {
    return request<{ prediction: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { method: 'POST', token, body: payload },
    );
  },
  getMyPredictions(matchId: string, token: string) {
    return request<{ predictions: PredictionRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
      { token },
    );
  },
  getLeaderboard(matchId: string) {
    return request<{ leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
    );
  },
  getChat(matchId: string) {
    return request<{ messages: ChatMessage[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
    );
  },
  sendChat(matchId: string, token: string, text: string) {
    return request<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', token, body: { text } },
    );
  },
  askMatch(matchId: string, question: string, token?: string | null) {
    return request<{ answer: string }>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      { method: 'POST', token, body: { question } },
    );
  },
  simulateBall(
    matchId: string,
    token: string,
    override?: {
      runsBatter?: number;
      extraType?: 'wide' | 'noball' | null;
      isWicket?: boolean;
      wicketType?: string;
      reset?: boolean;
    },
  ) {
    return request<{ ball?: BallMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      { method: 'POST', token, body: override ?? {} },
    );
  },
  getVapidPublicKey() {
    return request<{ publicKey: string }>('/api/push/vapid-public-key');
  },
  subscribePush(sub: PushSubscriptionJSON, token?: string | null) {
    return request<{ subscribed: boolean }>('/api/push/subscribe', {
      method: 'POST',
      token,
      body: sub,
    });
  },
  unsubscribePush(endpoint: string) {
    return request<{ unsubscribed: boolean }>('/api/push/subscribe', {
      method: 'DELETE',
      body: { endpoint },
    });
  },
};
