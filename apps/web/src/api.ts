import type {
  AskResponse,
  AuthUser,
  BallEvent,
  ChatMessage,
  LeaderboardEntry,
  MatchSnapshot,
  PredictionBucket,
  UserPrediction,
} from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data?: Record<string, any>,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}, token?: string | null): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    const retryHeader = res.headers.get('Retry-After');
    const retryAfter = retryHeader ? Number.parseInt(retryHeader, 10) : body?.retryAfter;
    throw new ApiError(
      res.status,
      body?.error || body?.reason || `Request failed (${res.status})`,
      body ?? undefined,
      Number.isFinite(retryAfter) ? retryAfter : undefined,
    );
  }

  return body as T;
}

export const api = {
  getMatches: () => request<{ matches: MatchSnapshot[] }>('/api/matches'),

  getBallsSince: (matchId: string, since: number) =>
    request<{ balls: BallEvent[] }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`),

  signup: (payload: { email: string; password: string; name: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitPrediction: (
    matchId: string,
    payload: { innings: number; over: number; bucket: PredictionBucket },
    token: string,
  ) =>
    request<{ prediction: UserPrediction }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { method: 'POST', body: JSON.stringify(payload) },
      token,
    ),

  getMyPredictions: (matchId: string, token: string) =>
    request<{ predictions: UserPrediction[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
      {},
      token,
    ),

  getLeaderboard: (matchId: string) =>
    request<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),

  getChat: (matchId: string) =>
    request<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(matchId)}/chat`),

  sendChat: (matchId: string, text: string, token: string) =>
    request<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) },
      token,
    ),

  askMatch: (matchId: string, question: string, token?: string | null) =>
    request<AskResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      { method: 'POST', body: JSON.stringify({ question }) },
      token,
    ),

  simulate: (
    matchId: string,
    action: 'step' | 'start' | 'stop' | 'wicket' | 'boundary',
    token: string,
  ) =>
    request<any>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      { method: 'POST', body: JSON.stringify({ action }) },
      token,
    ),

  getPushPublicKey: () => request<{ publicKey: string | null; enabled: boolean }>('/api/push/public-key'),

  subscribePush: (matchId: string, subscription: PushSubscriptionJSON, token?: string | null) =>
    request<{ status: string; enabled: boolean }>(
      '/api/push/subscribe',
      { method: 'POST', body: JSON.stringify({ matchId, subscription }) },
      token,
    ),
};
