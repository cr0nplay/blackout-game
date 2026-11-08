/** Browser identity is separate from the existing local game saves. */
export const RANKING_IDENTITY_KEY = 'blackout-online-player-v1';
export const RANKING_PROMPT_KEY = 'blackout-online-prompt-v1';
export const REPLAY_CHUNK_SIZE = 250;

export interface PlayerIdentity { playerId: string; token: string; nickname: string }
export interface RankingConfig { rulesVersion: string; turnstileSiteKey: string | null; turnstileRequired: boolean }
export interface RankingEntry {
  rank: number; playerId: string; nickname: string; score: number; lines: number;
  maxCombo: number; durationMs: number; dateISO: string;
}
export interface OnlineAttempt { id: string; score: number; lines: number; maxCombo: number; durationMs: number; dateISO: string }
export interface LeaderboardResponse {
  entries: RankingEntry[]; myRank: RankingEntry | null; personalBest: number;
  period: 'all' | 'week'; weekStart: string;
}
export interface AttemptsResponse { attempts: OnlineAttempt[]; personalBest: number }
export interface OnlineSession { sessionId: string; seed: number; rulesVersion: string; expiresAt: string }
export interface ResultSubmission {
  sessionId: string; score: number; lines: number; maxCombo: number; durationMs: number; tape: number[];
}
export interface AcceptedResult { accepted: true; result: OnlineAttempt; rank: number }
export interface SessionVerificationStatus { sessionId: string; sequence: number; accepted: boolean; result?: OnlineAttempt; rank?: number }
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
interface ClientOptions {
  storage?: StorageLike | null;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  isOnline?: () => boolean;
}

export class RankingError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 0) {
    super(message); this.name = 'RankingError';
  }
}

function browserStorage(): StorageLike | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function normalizeNickname(value: string): string {
  const nickname = value.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  if (/[<>]/u.test(nickname)) throw new RankingError('INVALID_NICKNAME', 'Нік не може містити HTML або знаки < і >.');
  if (Array.from(nickname).length < 3 || Array.from(nickname).length > 20) throw new RankingError('INVALID_NICKNAME', 'Вкажіть нік від 3 до 20 символів.');
  return nickname;
}

function isIdentity(value: unknown): value is PlayerIdentity {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.playerId === 'string' && item.playerId.length > 0 && item.playerId.length <= 100
    && typeof item.token === 'string' && item.token.length >= 20 && item.token.length <= 300
    && typeof item.nickname === 'string' && Array.from(item.nickname).length >= 3 && Array.from(item.nickname).length <= 20;
}

/** No retries for writes: a lost response is never presented as a confirmed score. */
export class RankingClient {
  private identity: PlayerIdentity | null = null;
  private storage: StorageLike | null;
  private fetcher: typeof fetch;
  private timeoutMs: number;
  private online: () => boolean;
  private promptDismissed = false;
  credentialsPersisted = false;

  constructor(options: ClientOptions = {}) {
    this.storage = options.storage === undefined ? browserStorage() : options.storage;
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.online = options.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
    try {
      const stored = JSON.parse(this.storage?.getItem(RANKING_IDENTITY_KEY) ?? 'null');
      if (isIdentity(stored)) { this.identity = stored; this.credentialsPersisted = true; }
      this.promptDismissed = this.storage?.getItem(RANKING_PROMPT_KEY) === 'seen';
    } catch { /* Damaged/blocked online storage never affects local game saves. */ }
  }

  get player(): PlayerIdentity | null { return this.identity ? { ...this.identity } : null; }
  get needsProfile(): boolean { return this.identity === null; }
  get shouldPrompt(): boolean { return this.needsProfile && !this.promptDismissed; }

  dismissProfilePrompt(): void {
    this.promptDismissed = true;
    try { this.storage?.setItem(RANKING_PROMPT_KEY, 'seen'); } catch { /* Session-only preference. */ }
  }

  private persistIdentity(): void {
    this.credentialsPersisted = false;
    if (!this.identity) return;
    try {
      if (this.storage) { this.storage.setItem(RANKING_IDENTITY_KEY, JSON.stringify(this.identity)); this.credentialsPersisted = true; }
    } catch { /* Identity remains usable in memory for this browser session. */ }
  }

  private requirePlayer(): PlayerIdentity {
    if (!this.identity) throw new RankingError('PROFILE_REQUIRED', 'Оберіть нік для глобального рейтингу. Локальна гра доступна без нього.');
    return this.identity;
  }

  private async request<T>(path: string, method = 'GET', body?: unknown, authenticated = false): Promise<T> {
    if (!this.online()) throw new RankingError('OFFLINE', 'Немає інтернету. Локальна гра та ваші збереження працюють далі.');
    if (authenticated) this.requirePlayer();
    const headers = new Headers({ Accept: 'application/json' });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (this.identity) { headers.set('X-Player-Id', this.identity.playerId); headers.set('Authorization', `Bearer ${this.identity.token}`); }
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), this.timeoutMs);
    try {
      const response = await this.fetcher(`/api/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: abort.signal, credentials: 'same-origin', cache: 'no-store' });
      let data: unknown;
      try { data = await response.json(); } catch { throw new RankingError('INVALID_RESPONSE', 'Сервер рейтингу поки не відповідає. Спробуйте пізніше.', response.status); }
      if (!response.ok) {
        const error = (data as { error?: { code?: unknown; message?: unknown } })?.error;
        throw new RankingError(typeof error?.code === 'string' ? error.code : 'SERVER_ERROR', typeof error?.message === 'string' ? error.message : 'Не вдалося зв’язатися з рейтингом. Спробуйте пізніше.', response.status);
      }
      return data as T;
    } catch (error) {
      if (error instanceof RankingError) throw error;
      if (abort.signal.aborted) throw new RankingError('TIMEOUT', 'Сервер не встиг відповісти. Результат не підтверджено; локальна спроба збережена.');
      throw new RankingError('NETWORK', 'З’єднання з рейтингом втрачено. Локальна гра та ваші збереження працюють далі.');
    } finally { clearTimeout(timeout); }
  }

  async createOrRename(value: string): Promise<PlayerIdentity> {
    const nickname = normalizeNickname(value);
    const response = await this.request<Partial<PlayerIdentity>>('player', 'POST', { nickname });
    const identity = { playerId: response.playerId, token: response.token ?? this.identity?.token, nickname: response.nickname };
    if (!isIdentity(identity)) throw new RankingError('INVALID_RESPONSE', 'Сервер не підтвердив збереження профілю. Спробуйте ще раз.');
    this.identity = identity; this.persistIdentity(); this.dismissProfilePrompt();
    return { ...identity };
  }

  async getConfig(): Promise<RankingConfig> {
    const result = await this.request<RankingConfig>('config');
    if (!result || typeof result.rulesVersion !== 'string' || typeof result.turnstileRequired !== 'boolean'
      || result.turnstileSiteKey !== null && typeof result.turnstileSiteKey !== 'string') throw new RankingError('INVALID_RESPONSE', 'Налаштування рейтингу недоступні.');
    return result;
  }

  async leaderboard(period: 'all' | 'week'): Promise<LeaderboardResponse> {
    const result = await this.request<LeaderboardResponse>(`leaderboard?period=${period}`);
    if (!result || !Array.isArray(result.entries) || !Number.isFinite(result.personalBest)) throw new RankingError('INVALID_RESPONSE', 'Таблицю рейтингу не вдалося прочитати.');
    return result;
  }

  async attempts(): Promise<AttemptsResponse> {
    const result = await this.request<AttemptsResponse>('attempts', 'GET', undefined, true);
    if (!result || !Array.isArray(result.attempts) || !Number.isFinite(result.personalBest)) throw new RankingError('INVALID_RESPONSE', 'Історію спроб не вдалося прочитати.');
    return result;
  }

  async startSession(turnstileToken?: string): Promise<OnlineSession> {
    const result = await this.request<OnlineSession>('sessions', 'POST', turnstileToken ? { turnstileToken } : {}, true);
    if (!result || typeof result.sessionId !== 'string' || !Number.isInteger(result.seed) || typeof result.rulesVersion !== 'string'
      || typeof result.expiresAt !== 'string' || !Number.isFinite(Date.parse(result.expiresAt))) throw new RankingError('INVALID_RESPONSE', 'Сервер не підтвердив початок рейтингової партії.');
    return result;
  }

  async sessionStatus(sessionId: string): Promise<SessionVerificationStatus> {
    const result = await this.request<SessionVerificationStatus>(`sessions?sessionId=${encodeURIComponent(sessionId)}`, 'GET', undefined, true);
    if (!result || result.sessionId !== sessionId || !Number.isInteger(result.sequence) || result.sequence < 0 || typeof result.accepted !== 'boolean') {
      throw new RankingError('INVALID_RESPONSE', 'Стан перевірки партії не підтверджено.');
    }
    return result;
  }

  async submitResult(submission: ResultSubmission, onProgress?: (completed: number, total: number) => void): Promise<AcceptedResult> {
    const total = Math.max(1, Math.ceil(submission.tape.length / REPLAY_CHUNK_SIZE));
    for (let sequence = 0; sequence < total; sequence++) {
      const final = sequence === total - 1;
      const chunk = {
        sessionId: submission.sessionId, sequence, final,
        tape: submission.tape.slice(sequence * REPLAY_CHUNK_SIZE, (sequence + 1) * REPLAY_CHUNK_SIZE),
        ...(final ? { score: submission.score, lines: submission.lines, maxCombo: submission.maxCombo, durationMs: submission.durationMs } : {}),
      };
      let result: AcceptedResult | { accepted: false; sequence: number };
      try { result = await this.request<AcceptedResult | { accepted: false; sequence: number }>('results', 'POST', chunk, true); }
      catch (error) {
        // A response can disappear after D1 committed it. Read server state once;
        // never repeat a possibly committed write or infer acceptance locally.
        if (!(error instanceof RankingError) || !['NETWORK', 'TIMEOUT'].includes(error.code)) throw error;
        try {
          const status = await this.sessionStatus(submission.sessionId);
          if (final && status.accepted && status.result && status.rank !== undefined) result = { accepted: true, result: status.result, rank: status.rank };
          else if (!final && !status.accepted && status.sequence === sequence + 1) result = { accepted: false, sequence: status.sequence };
          else throw error;
        } catch { throw error; }
      }
      if (!final) {
        if (result?.accepted !== false || result.sequence !== sequence + 1) throw new RankingError('UNCONFIRMED', 'Сервер не підтвердив перевірку партії. Локальна спроба збережена.');
        onProgress?.(sequence + 1, total);
        continue;
      }
      if (result?.accepted !== true || !result.result || typeof result.result.id !== 'string' || !Number.isInteger(result.rank) || result.rank < 1
        || !Number.isSafeInteger(result.result.score) || !Number.isSafeInteger(result.result.lines) || !Number.isSafeInteger(result.result.maxCombo)
        || !Number.isFinite(result.result.durationMs) || typeof result.result.dateISO !== 'string') {
        throw new RankingError('UNCONFIRMED', 'Сервер не підтвердив результат. Локальна спроба збережена.');
      }
      onProgress?.(total, total);
      return result;
    }
    throw new RankingError('UNCONFIRMED', 'Сервер не підтвердив результат. Локальна спроба збережена.');
  }
}
