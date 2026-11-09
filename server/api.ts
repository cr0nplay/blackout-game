import { RULES_VERSION, ReplayError, createReplayCheckpoint, isSupportedRulesVersion, verifyReplayChunk, type ReplayCheckpoint, type ReplayResult } from '../src/ranking/replay';
import { endpointId, parsePushSubscription, pushPublicKey, sendFeedbackPush, validPushEndpoint, validSubscriptionPoint } from './push';

/** The subset of the D1 API used here; no runtime dependency on Wrangler. */
export interface D1Result<T = Record<string, unknown>> {
  success: boolean;
  results?: T[];
  meta?: { changes?: number };
}
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
export interface D1Database {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<D1Result[]>;
}
export interface RankingEnv {
  DB?: D1Database;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  FEEDBACK_ADMIN_TOKEN?: string;
  FEEDBACK_VAPID_PUBLIC_KEY?: string;
  FEEDBACK_VAPID_PRIVATE_KEY?: string;
  FEEDBACK_VAPID_SUBJECT?: string;
}
export interface ApiOptions {
  now?: () => number;
  fetch?: typeof fetch;
  waitUntil?: (promise: Promise<unknown>) => void;
}
interface Player { id: string; nickname: string; renamed_at: number }
interface GameSession {
  id: string; player_id: string; seed: number; rules_version: string;
  created_at: number; expires_at: number; used_at: number | null;
  verification_state: string | null; verification_sequence: number; replay_hash: string;
}
interface AttemptRow {
  id: string; player_id: string; nickname?: string; score: number; lines: number;
  max_combo: number; duration_ms: number; created_at: number; place?: number;
}
interface FeedbackRow {
  id: string; kind: string; nickname: string; message: string; created_at: number;
  status: string; reply: string; replied_at: number | null; receipt_hash: string | null;
}
function feedbackItem(row: FeedbackRow) {
  return { id: row.id, kind: row.kind, nickname: row.nickname, message: row.message,
    createdAt: row.created_at, status: row.status, reply: row.reply || null, repliedAt: row.replied_at, canReadReply: row.receipt_hash !== null };
}

const MAX_BODY_BYTES = 64 * 1024;
const SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[0-9a-f]{64}$/i;
const securityHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter?: number, readonly expectedSequence?: number) { super(message); }
}
function json(value: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { ...securityHeaders, ...extra } });
}
function fail(status: number, code: string, message: string): never { throw new ApiError(status, code, message); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'INVALID_BODY', 'Потрібен JSON-об’єкт.');
  return value as Record<string, unknown>;
}
async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) fail(415, 'JSON_REQUIRED', 'Надішліть дані у форматі JSON.');
  const declared = request.headers.get('Content-Length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) fail(413, 'BODY_TOO_LARGE', 'Партія перевищує допустимий розмір.');
  const reader = request.body?.getReader();
  if (!reader) fail(400, 'INVALID_BODY', 'Відсутні дані запиту.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); fail(413, 'BODY_TOO_LARGE', 'Партія перевищує допустимий розмір.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))); }
  catch (error) { if (error instanceof ApiError) throw error; fail(400, 'INVALID_JSON', 'Не вдалося прочитати JSON.'); }
}
function checkOrigin(request: Request): void {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) fail(403, 'ORIGIN_REJECTED', 'Запит з іншого сайту заборонено.');
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail(403, 'ORIGIN_REJECTED', 'Запит з іншого сайту заборонено.');
}
export function normalizeNickname(value: unknown): string {
  if (typeof value !== 'string') fail(400, 'INVALID_NICKNAME', 'Введіть ім’я від 3 до 20 символів.');
  // No HTML is accepted. Removed controls include bidi overrides and invisible formatting marks.
  const nickname = value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/gu, ' ').trim();
  if (/[<>]/u.test(nickname) || Array.from(nickname).length < 3 || Array.from(nickname).length > 20) fail(400, 'INVALID_NICKNAME', 'Ім’я: 3–20 символів, без HTML.');
  return nickname;
}
async function sha256(value: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), v => v.toString(16).padStart(2, '0')).join('');
}
function newToken(): string { return Array.from(crypto.getRandomValues(new Uint8Array(32)), v => v.toString(16).padStart(2, '0')).join(''); }
async function authenticate(request: Request, db: D1Database, optional = false): Promise<Player | null> {
  const playerId = request.headers.get('X-Player-Id');
  const auth = request.headers.get('Authorization');
  if (optional && !playerId && !auth) return null;
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!playerId || !UUID.test(playerId) || !TOKEN.test(token)) fail(401, 'AUTH_REQUIRED', 'Оберіть ім’я гравця для онлайн-рейтингу.');
  const player = await db.prepare('SELECT id, nickname, renamed_at FROM players WHERE id = ? AND token_hash = ?').bind(playerId, await sha256(token)).first<Player>();
  if (!player) fail(401, 'AUTH_INVALID', 'Не вдалося підтвердити гравця. Створіть новий профіль у налаштуваннях рейтингу.');
  return player;
}
async function rate(db: D1Database, key: string, maximum: number, windowMs: number, now: number): Promise<void> {
  const bucket = Math.floor(now / windowMs);
  const expires = (bucket + 1) * windowMs;
  const row = await db.prepare('INSERT INTO rate_limits (key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count').bind(`${key}:${bucket}`, expires).first<{ count: number }>();
  if (!row || row.count > maximum) throw new ApiError(429, 'RATE_LIMITED', 'Забагато запитів. Спробуйте трохи пізніше.', Math.max(1, Math.ceil((expires - now) / 1000)));
}
function weekStart(now: number): number {
  const date = new Date(now);
  const day = (date.getUTCDay() + 6) % 7;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day);
}
function attempt(row: AttemptRow) {
  return { id: row.id, score: row.score, lines: row.lines, maxCombo: row.max_combo, durationMs: row.duration_ms, dateISO: new Date(row.created_at).toISOString() };
}
function entry(row: AttemptRow) {
  return { rank: row.place!, playerId: row.player_id, nickname: row.nickname!, score: row.score, lines: row.lines, maxCombo: row.max_combo, durationMs: row.duration_ms, dateISO: new Date(row.created_at).toISOString() };
}
const RANKED = `WITH candidates AS (
  SELECT a.*, p.nickname, ROW_NUMBER() OVER (PARTITION BY a.player_id ORDER BY a.score DESC, a.created_at ASC, a.id ASC) AS player_order
  FROM attempts a JOIN players p ON p.id = a.player_id WHERE a.created_at >= ?
), ranked AS (
  SELECT *, ROW_NUMBER() OVER (ORDER BY score DESC, created_at ASC, id ASC) AS place FROM candidates WHERE player_order = 1
)`;
async function best(db: D1Database, playerId: string | undefined): Promise<number> {
  if (!playerId) return 0;
  return (await db.prepare('SELECT COALESCE(MAX(score), 0) AS score FROM attempts WHERE player_id = ?').bind(playerId).first<{ score: number }>())?.score ?? 0;
}
async function playerRank(db: D1Database, playerId: string, from = 0): Promise<AttemptRow | null> {
  return db.prepare(`${RANKED} SELECT * FROM ranked WHERE player_id = ?`).bind(from, playerId).first<AttemptRow>();
}
function turnstileConfig(env: RankingEnv) {
  const key = env.TURNSTILE_SITE_KEY?.trim() ?? '';
  const secret = env.TURNSTILE_SECRET_KEY?.trim() ?? '';
  if (!!key !== !!secret) fail(503, 'TURNSTILE_UNAVAILABLE', 'Перевірка гравця тимчасово недоступна. Локальна гра працює.');
  return { key, secret };
}
async function verifyTurnstile(request: Request, body: Record<string, unknown>, env: RankingEnv, fetcher: typeof fetch): Promise<void> {
  const { secret } = turnstileConfig(env);
  if (!secret) return;
  if (typeof body.turnstileToken !== 'string' || body.turnstileToken.length > 2048 || !body.turnstileToken) fail(403, 'TURNSTILE_REQUIRED', 'Пройдіть перевірку перед початком партії.');
  const form = new FormData();
  form.set('secret', secret); form.set('response', body.turnstileToken);
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) form.set('remoteip', ip);
  let payload: { success?: boolean; hostname?: string; action?: string };
  try {
    const response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error('siteverify');
    payload = await response.json() as typeof payload;
  } catch { fail(503, 'TURNSTILE_UNAVAILABLE', 'Не вдалося перевірити гравця. Спробуйте ще раз.'); }
  if (!payload.success || payload.hostname !== new URL(request.url).hostname || payload.action !== 'ranked_session') fail(403, 'TURNSTILE_REJECTED', 'Перевірку не пройдено. Спробуйте ще раз.');
}

/** All writes use bound parameters. D1 batch gives the result claim atomicity. */
export async function handleApi(request: Request, env: RankingEnv, options: ApiOptions = {}): Promise<Response> {
  try {
    const url = new URL(request.url), path = url.pathname.replace(/\/$/, '');
    const now = (options.now ?? Date.now)();
    if (!['GET', 'POST'].includes(request.method)) return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Цей метод не підтримується.' } }, 405, { Allow: 'GET, POST' });
    if (request.method === 'POST') checkOrigin(request);
    if (path === '/api/config' && request.method === 'GET') {
      const { key } = turnstileConfig(env);
      return json({ rulesVersion: RULES_VERSION, turnstileSiteKey: key || null, turnstileRequired: !!key });
    }
    const db = env.DB;
    if (!db) fail(503, 'DATABASE_UNAVAILABLE', 'Онлайн-рейтинг тимчасово недоступний. Локальна гра працює.');
    if (path === '/api/health' && request.method === 'GET') {
      // A schema probe detects a missing migration without exposing bindings or rows.
      await db.prepare('SELECT p.id, s.verification_sequence, a.replay_hash, r.key, f.receipt_hash, f.reply, f.replied_at, ps.id, pl.feedback_id FROM players p LEFT JOIN game_sessions s ON 0 LEFT JOIN attempts a ON 0 LEFT JOIN rate_limits r ON 0 LEFT JOIN feedback f ON 0 LEFT JOIN feedback_push_subscriptions ps ON 0 LEFT JOIN feedback_push_links pl ON 0 LIMIT 1').first();
      return json({ ok: true, rulesVersion: RULES_VERSION });
    }
    const known = ['/api/player', '/api/leaderboard', '/api/attempts', '/api/sessions', '/api/results', '/api/feedback', '/api/feedback/status', '/api/feedback/admin', '/api/feedback/push', '/api/feedback/push/config'];
    if (!known.includes(path)) fail(404, 'NOT_FOUND', 'Такого API не існує.');
    const allowedMethods = ['/api/sessions', '/api/feedback/admin'].includes(path) ? ['GET', 'POST'] : ['/api/leaderboard', '/api/attempts', '/api/feedback/push/config'].includes(path) ? ['GET'] : ['POST'];
    if (!allowedMethods.includes(request.method)) return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Цей метод не підтримується.' } }, 405, { Allow: allowedMethods.join(', ') });
    const ipHash = await sha256(`blackout-ip-v1:${request.headers.get('CF-Connecting-IP') ?? 'local'}`);
    // Every request costs one atomic counter increment, before parsing large replays.
    await rate(db, `request:${ipHash}`, 1200, 60_000, now);
    await db.prepare('DELETE FROM rate_limits WHERE expires_at <= ?').bind(now).run();
    if (path === '/api/feedback/push/config') return json({ publicKey: pushPublicKey(env) });
    if (path === '/api/feedback/push') {
      await rate(db, `feedback-push:${ipHash}`, 20, 60_000, now);
      if (!pushPublicKey(env)) fail(503, 'PUSH_UNAVAILABLE', 'Push-сповіщення тимчасово недоступні.');
      const body = await readBody(request);
      if (!Array.isArray(body.receipts) || !body.receipts.length || body.receipts.length > 50) fail(400, 'INVALID_RECEIPTS', 'Потрібен ключ хоча б одного звернення.');
      const receiptPairs: { id: string; hash: string }[] = [];
      for (const value of body.receipts) {
        const receipt = object(value);
        if (typeof receipt.id !== 'string' || !UUID.test(receipt.id) || typeof receipt.token !== 'string' || !TOKEN.test(receipt.token)) fail(400, 'INVALID_RECEIPTS', 'Невірний ключ звернення.');
        if (!receiptPairs.some(pair => pair.id === receipt.id)) receiptPairs.push({ id: receipt.id, hash: await sha256(receipt.token) });
      }
      const matches = await db.prepare(`SELECT id FROM feedback WHERE ${receiptPairs.map(() => '(id=? AND receipt_hash=?)').join(' OR ')}`).bind(...receiptPairs.flatMap(pair => [pair.id, pair.hash])).all<{ id: string }>();
      const authorized = (matches.results ?? []).map(row => row.id);
      if (!authorized.length) fail(403, 'RECEIPT_REQUIRED', 'Не вдалося підтвердити доступ до звернення.');
      if (body.subscription === null) {
        if (!validPushEndpoint(body.endpoint)) fail(400, 'INVALID_SUBSCRIPTION', 'Невірна адреса push-підписки.');
        const id = await endpointId(body.endpoint);
        await db.prepare(`DELETE FROM feedback_push_links WHERE feedback_id IN (${authorized.map(() => '?').join(',')}) AND subscription_id=?`).bind(...authorized, id).run();
        await db.prepare('DELETE FROM feedback_push_subscriptions WHERE id=? AND NOT EXISTS (SELECT 1 FROM feedback_push_links WHERE subscription_id=?)').bind(id, id).run();
        return json({ accepted: true });
      }
      const subscription = parsePushSubscription(body.subscription);
      if (!subscription || !await validSubscriptionPoint(subscription)) fail(400, 'INVALID_SUBSCRIPTION', 'Браузер передав непідтримувану push-підписку.');
      const id = await endpointId(subscription.endpoint);
      const existing = await db.prepare('SELECT p256dh, auth FROM feedback_push_subscriptions WHERE id=?').bind(id).first<{ p256dh: string; auth: string }>();
      if (existing && (existing.p256dh !== subscription.keys.p256dh || existing.auth !== subscription.keys.auth)) fail(409, 'SUBSCRIPTION_CONFLICT', 'Оновіть push-підписку в браузері.');
      await db.batch([
        db.prepare('INSERT INTO feedback_push_subscriptions(id,endpoint,p256dh,auth,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING').bind(id, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, now),
        db.prepare(`INSERT INTO feedback_push_links(feedback_id,subscription_id) SELECT id,? FROM feedback WHERE id IN (${authorized.map(() => '?').join(',')}) AND (SELECT COUNT(*) FROM feedback_push_links WHERE feedback_id=feedback.id)<10 ON CONFLICT DO NOTHING`).bind(id, ...authorized),
      ]);
      const linked = await db.prepare(`SELECT COUNT(*) AS n FROM feedback_push_links WHERE subscription_id=? AND feedback_id IN (${authorized.map(() => '?').join(',')})`).bind(id, ...authorized).first<{ n: number }>();
      if (linked?.n !== authorized.length) {
        await db.prepare('DELETE FROM feedback_push_subscriptions WHERE id=? AND NOT EXISTS (SELECT 1 FROM feedback_push_links WHERE subscription_id=?)').bind(id, id).run();
        fail(429, 'PUSH_DEVICE_LIMIT', 'Для цього звернення вже підключено 10 пристроїв.');
      }
      return json({ accepted: true });
    }
    if (path === '/api/feedback/admin') {
      checkOrigin(request);
      await rate(db, `feedback-admin:${ipHash}`, 60, 60_000, now);
      const secret = env.FEEDBACK_ADMIN_TOKEN ?? '';
      if (!TOKEN.test(secret)) fail(503, 'ADMIN_UNAVAILABLE', 'Панель розробника ще не налаштована.');
      const supplied = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
      // Compare fixed-length digests without an early exit on matching prefixes.
      const expectedHash = await sha256(secret), actualHash = await sha256(supplied.slice(0, 256));
      let mismatch = 0;
      for (let i = 0; i < expectedHash.length; i++) mismatch |= expectedHash.charCodeAt(i) ^ actualHash.charCodeAt(i);
      if (mismatch || !TOKEN.test(supplied)) fail(401, 'ADMIN_AUTH_REQUIRED', 'Невірний ключ доступу розробника.');
      if (request.method === 'GET') {
        const rows = await db.prepare('SELECT * FROM feedback ORDER BY created_at DESC, id DESC LIMIT 100').all<FeedbackRow>();
        return json({ items: (rows.results ?? []).map(feedbackItem) });
      }
      const body = await readBody(request);
      if (typeof body.id !== 'string' || !UUID.test(body.id)) fail(400, 'INVALID_REQUEST_ID', 'Оберіть звернення.');
      if (typeof body.status !== 'string' || !['new', 'reviewed', 'resolved'].includes(body.status)) fail(400, 'INVALID_STATUS', 'Оберіть статус звернення.');
      if (typeof body.reply !== 'string') fail(400, 'INVALID_REPLY', 'Введіть текст відповіді.');
      const reply = body.reply.normalize('NFKC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
      if (Array.from(reply).length > 2000) fail(400, 'INVALID_REPLY', 'Відповідь має містити не більше 2000 символів.');
      const previous = await db.prepare('SELECT reply FROM feedback WHERE id=?').bind(body.id).first<{ reply: string }>();
      const saved = await db.prepare('UPDATE feedback SET status = ?, replied_at = CASE WHEN reply = ? THEN replied_at ELSE ? END, reply = ? WHERE id = ?')
        .bind(body.status, reply, reply ? now : null, reply, body.id).run();
      if (saved.meta?.changes !== 1) fail(404, 'FEEDBACK_NOT_FOUND', 'Звернення не знайдено.');
      const row = await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(body.id).first<FeedbackRow>();
      if (reply && previous?.reply !== reply) {
        const delivery = sendFeedbackPush(db, env, body.id, options.fetch);
        if (options.waitUntil) options.waitUntil(delivery); else await delivery;
      }
      return json({ item: feedbackItem(row!) });
    }
    if (path === '/api/feedback/status') {
      await rate(db, `feedback-status:${ipHash}`, 60, 60_000, now);
      const body = await readBody(request);
      if (!Array.isArray(body.receipts) || body.receipts.length > 50) fail(400, 'INVALID_RECEIPTS', 'Передайте не більше 50 ключів звернень.');
      const pairs: { id: string; hash: string }[] = [];
      for (const value of body.receipts) {
        const receipt = object(value);
        if (typeof receipt.id !== 'string' || !UUID.test(receipt.id) || typeof receipt.token !== 'string' || !TOKEN.test(receipt.token)) fail(400, 'INVALID_RECEIPTS', 'Невірний ключ звернення.');
        if (!pairs.some(pair => pair.id === receipt.id)) pairs.push({ id: receipt.id, hash: await sha256(receipt.token) });
      }
      if (!pairs.length) return json({ items: [] });
      const rows = await db.prepare(`SELECT * FROM feedback WHERE ${pairs.map(() => '(id = ? AND receipt_hash = ?)').join(' OR ')} ORDER BY created_at DESC, id DESC`)
        .bind(...pairs.flatMap(pair => [pair.id, pair.hash])).all<FeedbackRow>();
      return json({ items: (rows.results ?? []).map(feedbackItem) });
    }
    if (path === '/api/feedback') {
      const body = await readBody(request);
      if (typeof body.requestId !== 'string' || !UUID.test(body.requestId)) fail(400, 'INVALID_REQUEST_ID', 'Не вдалося підготувати повідомлення. Оновіть сторінку.');
      if (body.type !== 'idea' && body.type !== 'bug') fail(400, 'INVALID_FEEDBACK_TYPE', 'Оберіть пропозицію або повідомлення про помилку.');
      if (body.website !== undefined && (typeof body.website !== 'string' || body.website.trim())) fail(400, 'INVALID_FEEDBACK', 'Не вдалося прийняти повідомлення.');
      if (typeof body.message !== 'string') fail(400, 'INVALID_MESSAGE', 'Напишіть повідомлення від 10 до 2000 символів.');
      const message = body.message.normalize('NFKC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
      if (Array.from(message).length < 10 || Array.from(message).length > 2000) fail(400, 'INVALID_MESSAGE', 'Повідомлення має містити від 10 до 2000 символів.');
      const nickname = body.nickname === undefined || typeof body.nickname === 'string' && !body.nickname.trim() ? '' : normalizeNickname(body.nickname);
      if (body.receiptToken !== undefined && (typeof body.receiptToken !== 'string' || !TOKEN.test(body.receiptToken))) fail(400, 'INVALID_RECEIPT', 'Не вдалося підготувати ключ звернення.');
      const receiptHash = typeof body.receiptToken === 'string' ? await sha256(body.receiptToken) : null;
      type StoredFeedback = { kind: string; nickname: string; message: string; receipt_hash: string | null };
      const existing = await db.prepare('SELECT kind, nickname, message, receipt_hash FROM feedback WHERE id = ?').bind(body.requestId).first<StoredFeedback>();
      const matches = (value: StoredFeedback | null) => value !== null && value.kind === body.type && value.nickname === nickname && value.message === message && value.receipt_hash === receiptHash;
      if (existing) {
        if (!matches(existing)) fail(409, 'FEEDBACK_ID_REUSED', 'Це повідомлення вже змінено. Надішліть його ще раз.');
        return json({ accepted: true, id: body.requestId });
      }
      await rate(db, `feedback:${ipHash}`, 5, 600_000, now);
      const saved = await db.prepare('INSERT INTO feedback (id, kind, nickname, message, created_at, receipt_hash) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING').bind(body.requestId, body.type, nickname, message, now, receiptHash).run();
      if (saved.meta?.changes !== 1) {
        const duplicate = await db.prepare('SELECT kind, nickname, message, receipt_hash FROM feedback WHERE id = ?').bind(body.requestId).first<StoredFeedback>();
        if (!matches(duplicate)) fail(409, 'FEEDBACK_ID_REUSED', 'Це повідомлення вже змінено. Надішліть його ще раз.');
      }
      return json({ accepted: true, id: body.requestId }, saved.meta?.changes === 1 ? 201 : 200);
    }
    if (path === '/api/player') {
      const existing = await authenticate(request, db, true);
      await rate(db, existing ? `rename:${existing.id}` : `register:${ipHash}`, existing ? 1 : 10, existing ? 60_000 : 3_600_000, now);
      const body = await readBody(request), nickname = normalizeNickname(body.nickname);
      if (existing) {
        if (now - existing.renamed_at < 60_000) throw new ApiError(429, 'RENAME_COOLDOWN', 'Ім’я можна змінювати раз на хвилину.', Math.ceil((60_000 - now + existing.renamed_at) / 1000));
        const result = await db.prepare('UPDATE players SET nickname = ?, renamed_at = ? WHERE id = ? AND renamed_at <= ?').bind(nickname, now, existing.id, now - 60_000).run();
        if (result.meta?.changes !== 1) throw new ApiError(429, 'RENAME_COOLDOWN', 'Ім’я можна змінювати раз на хвилину.', 60);
        return json({ playerId: existing.id, nickname });
      }
      const playerId = crypto.randomUUID(), token = newToken();
      await db.prepare('INSERT INTO players (id, token_hash, nickname, created_at, renamed_at) VALUES (?, ?, ?, ?, ?)').bind(playerId, await sha256(token), nickname, now, now).run();
      return json({ playerId, token, nickname }, 201);
    }
    const player = await authenticate(request, db, path === '/api/leaderboard');
    if (path === '/api/leaderboard') {
      const period = url.searchParams.get('period') ?? 'all';
      if (period !== 'all' && period !== 'week') fail(400, 'INVALID_PERIOD', 'Оберіть загальний або тижневий рейтинг.');
      const from = period === 'week' ? weekStart(now) : 0;
      const rows = await db.prepare(`${RANKED} SELECT * FROM ranked ORDER BY place LIMIT 100`).bind(from).all<AttemptRow>();
      const mine = player ? await playerRank(db, player.id, from) : null;
      return json({ entries: (rows.results ?? []).map(entry), myRank: mine ? entry(mine) : null, personalBest: await best(db, player?.id), period, weekStart: new Date(weekStart(now)).toISOString() });
    }
    if (!player) fail(401, 'AUTH_REQUIRED', 'Оберіть ім’я гравця для онлайн-рейтингу.');
    if (path === '/api/attempts') {
      const rows = await db.prepare('SELECT * FROM attempts WHERE player_id = ? ORDER BY created_at DESC, id DESC LIMIT 100').bind(player.id).all<AttemptRow>();
      return json({ attempts: (rows.results ?? []).map(attempt), personalBest: await best(db, player.id) });
    }
    if (path === '/api/sessions') {
      if (request.method === 'GET') {
        const sessionId = url.searchParams.get('sessionId');
        if (!sessionId || !UUID.test(sessionId)) fail(400, 'INVALID_SESSION', 'Некоректна ігрова сесія.');
        const stored = await db.prepare('SELECT * FROM game_sessions WHERE id = ? AND player_id = ?').bind(sessionId, player.id).first<GameSession>();
        if (!stored) fail(404, 'SESSION_NOT_FOUND', 'Ігрову сесію не знайдено.');
        const accepted = stored.used_at !== null;
        const storedResult = accepted ? await db.prepare('SELECT * FROM attempts WHERE session_id = ? AND player_id = ?').bind(sessionId, player.id).first<AttemptRow>() : null;
        const rank = storedResult ? await playerRank(db, player.id) : null;
        return json({ sessionId, sequence: stored.verification_sequence, accepted, ...(storedResult ? { result: attempt(storedResult), rank: rank?.place ?? null } : {}) });
      }
      await rate(db, `session:${player.id}`, 60, 3_600_000, now);
      await rate(db, `session-ip:${ipHash}`, 60, 60_000, now);
      const body = await readBody(request);
      await verifyTurnstile(request, body, env, options.fetch ?? fetch);
      const sessionId = crypto.randomUUID(), seed = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
      await db.prepare('INSERT INTO game_sessions (id, player_id, seed, rules_version, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').bind(sessionId, player.id, seed, RULES_VERSION, now, now + SESSION_TTL_MS).run();
      // Unused expired sessions have no historical value. Accepted sessions remain auditable.
      await db.prepare('DELETE FROM game_sessions WHERE expires_at < ? AND used_at IS NULL').bind(now - 86_400_000).run();
      return json({ sessionId, seed, rulesVersion: RULES_VERSION, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() }, 201);
    }
    await rate(db, `result:${player.id}`, 1000, 60_000, now);
    await rate(db, `result-ip:${ipHash}`, 1000, 60_000, now);
    const body = await readBody(request);
    if (typeof body.sessionId !== 'string' || !UUID.test(body.sessionId)) fail(400, 'INVALID_SESSION', 'Некоректна ігрова сесія.');
    const gameSession = await db.prepare('SELECT * FROM game_sessions WHERE id = ? AND player_id = ?').bind(body.sessionId, player.id).first<GameSession>();
    if (!gameSession) fail(404, 'SESSION_NOT_FOUND', 'Ігрову сесію не знайдено. Результат залишився локально.');
    if (gameSession.used_at !== null) fail(409, 'RESULT_ALREADY_SUBMITTED', 'Цей результат уже прийнято сервером.');
    if (gameSession.expires_at <= now) fail(410, 'SESSION_EXPIRED', 'Час онлайн-сесії вичерпано. Результат залишився локально.');
    if (!isSupportedRulesVersion(gameSession.rules_version)) fail(409, 'RULES_CHANGED', 'Правила рейтингу оновилися. Почніть нову партію.');
    if (!Number.isSafeInteger(body.sequence) || (body.sequence as number) < 0 || typeof body.final !== 'boolean') fail(400, 'INVALID_SEQUENCE', 'Некоректний порядок перевірки партії.');
    if (body.sequence !== gameSession.verification_sequence) throw new ApiError(409, 'CHUNK_OUT_OF_ORDER', 'Частину партії вже перевірено або пропущено. Оновіть стан сесії.', undefined, gameSession.verification_sequence);
    const claimed = { score: body.score, lines: body.lines, maxCombo: body.maxCombo, durationMs: body.durationMs };
    if (body.final && (![claimed.score, claimed.lines, claimed.maxCombo].every(v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)
      || typeof claimed.durationMs !== 'number' || !Number.isFinite(claimed.durationMs) || claimed.durationMs < 0)) fail(422, 'INVALID_RESULT', 'Результат містить неможливі значення.');
    const checkpoint = gameSession.verification_state ? JSON.parse(gameSession.verification_state) as ReplayCheckpoint : createReplayCheckpoint(gameSession.seed, gameSession.rules_version);
    let verified: { checkpoint: ReplayCheckpoint; result: ReplayResult | null };
    try {
      if (checkpoint.rulesVersion !== gameSession.rules_version) throw new ReplayError('invalid_checkpoint');
      verified = verifyReplayChunk(gameSession.seed, checkpoint, body.tape, body.final, body.final ? claimed as ReplayResult : undefined);
    }
    catch (error) {
      if (error instanceof ReplayError) fail(422, error.code, 'Сервер не підтвердив перебіг партії. Результат залишився локально.');
      throw error;
    }
    if (verified.checkpoint.elapsedMs > now - gameSession.created_at + 250) fail(422, 'DURATION_MISMATCH', 'Тривалість партії не відповідає серверному часу.');
    const nextSequence = gameSession.verification_sequence + 1;
    const digest = await sha256(`${gameSession.replay_hash}:${gameSession.verification_sequence}:${body.final ? 1 : 0}:${JSON.stringify(body.tape)}`);
    if (!body.final) {
      const updated = await db.prepare('UPDATE game_sessions SET verification_state = ?, verification_sequence = ?, replay_hash = ? WHERE id = ? AND player_id = ? AND used_at IS NULL AND verification_sequence = ? AND expires_at > ?').bind(JSON.stringify(verified.checkpoint), nextSequence, digest, gameSession.id, player.id, gameSession.verification_sequence, now).run();
      if (updated.meta?.changes !== 1) {
        const fresh = await db.prepare('SELECT verification_sequence FROM game_sessions WHERE id = ? AND player_id = ?').bind(gameSession.id, player.id).first<{ verification_sequence: number }>();
        throw new ApiError(409, 'CHUNK_OUT_OF_ORDER', 'Стан перевірки змінився. Оновіть стан сесії.', undefined, fresh?.verification_sequence);
      }
      return json({ accepted: false, sequence: nextSequence });
    }
    const result = verified.result;
    if (!result) fail(422, 'UNFINISHED', 'Партія ще не завершена.');
    const resultId = gameSession.id;
    const changes = await db.batch([
      db.prepare(`INSERT INTO attempts (id, session_id, player_id, score, lines, max_combo, duration_ms, created_at, rules_version, replay_hash)
        SELECT ?, id, player_id, ?, ?, ?, ?, ?, rules_version, ? FROM game_sessions
        WHERE id = ? AND player_id = ? AND used_at IS NULL AND expires_at > ? AND verification_sequence = ?`).bind(resultId, result.score, result.lines, result.maxCombo, result.durationMs, now, digest, gameSession.id, player.id, now, gameSession.verification_sequence),
      db.prepare('UPDATE game_sessions SET used_at = ?, verification_state = ?, verification_sequence = ?, replay_hash = ? WHERE id = ? AND player_id = ? AND used_at IS NULL AND verification_sequence = ? AND EXISTS (SELECT 1 FROM attempts WHERE session_id = game_sessions.id)').bind(now, JSON.stringify(verified.checkpoint), nextSequence, digest, gameSession.id, player.id, gameSession.verification_sequence),
    ]);
    if (changes[0]?.meta?.changes !== 1) fail(409, 'RESULT_ALREADY_SUBMITTED', 'Цей результат уже прийнято сервером.');
    const rank = await playerRank(db, player.id);
    return json({ accepted: true, result: { id: resultId, ...result, dateISO: new Date(now).toISOString() }, rank: rank?.place ?? null }, 201);
  } catch (error) {
    if (error instanceof ApiError) return json({ error: { code: error.code, message: error.message, ...(error.expectedSequence === undefined ? {} : { expectedSequence: error.expectedSequence }) } }, error.status, error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {});
    // Never return SQL messages, keys or stack traces to the public client.
    return json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Онлайн-рейтинг тимчасово недоступний. Локальна гра працює.' } }, 503);
  }
}
