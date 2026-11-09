import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Node 24's SQLite drives real SQL/constraints/transactions without a mock parser.
// @ts-ignore Node ships this builtin; the game intentionally has no @types/node dependency.
import { DatabaseSync } from 'node:sqlite';
import migration from '../migrations/0001_leaderboard.sql?raw';
import checkpointMigration from '../migrations/0002_verification_checkpoints.sql?raw';
import feedbackMigration from '../migrations/0003_feedback.sql?raw';
import feedbackRepliesMigration from '../migrations/0004_feedback_replies.sql?raw';
import feedbackPushMigration from '../migrations/0005_feedback_push.sql?raw';
import { handleApi, normalizeNickname, type D1Database, type D1Result, type D1Statement, type RankingEnv } from '../server/api';
import { GameEngine } from '../src/game/engine';
import { PREVIOUS_RULES_VERSION, RULES_VERSION } from '../src/ranking/replay';

class LocalD1 implements D1Database {
  sqlite = new DatabaseSync(':memory:');
  private batches = Promise.resolve();
  constructor() { this.sqlite.exec('PRAGMA foreign_keys=ON'); this.sqlite.exec(migration); this.sqlite.exec(checkpointMigration); this.sqlite.exec(feedbackMigration); this.sqlite.exec(feedbackRepliesMigration); this.sqlite.exec(feedbackPushMigration); }
  prepare(sql: string): D1Statement {
    const make = (values: unknown[] = []): D1Statement => ({
      bind: (...bound) => make(bound),
      first: async <T>(column?: string): Promise<T | null> => {
        const row = this.sqlite.prepare(sql).get(...values);
        return row ? (column ? row[column] : { ...row }) as T : null;
      },
      all: async <T>(): Promise<D1Result<T>> => ({ success: true, results: this.sqlite.prepare(sql).all(...values).map((r: object) => ({ ...r })) as T[] }),
      run: async (): Promise<D1Result> => ({ success: true, meta: { changes: Number(this.sqlite.prepare(sql).run(...values).changes) } }),
    });
    return make();
  }
  async batch(statements: D1Statement[]): Promise<D1Result[]> {
    const previous = this.batches;
    let unlock!: () => void;
    this.batches = new Promise<void>(resolve => { unlock = resolve; });
    await previous;
    this.sqlite.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.run()); this.sqlite.exec('COMMIT'); return results; }
    catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
    finally { unlock(); }
  }
}
interface Credentials { playerId: string; token: string; nickname: string }
let db: LocalD1, env: RankingEnv, now: number;
const epoch = Date.UTC(2026, 10, 8, 12);
function headers(player?: Credentials): Record<string, string> {
  return { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1', ...(player ? { 'X-Player-Id': player.playerId, Authorization: `Bearer ${player.token}` } : {}) };
}
async function request(path: string, options: { method?: string; body?: unknown; player?: Credentials; headers?: Record<string, string>; env?: RankingEnv; fetch?: typeof fetch } = {}) {
  const payload = path === 'results' && options.body && typeof options.body === 'object'
    ? { sequence: 0, final: true, ...options.body } : options.body;
  const response = await handleApi(new Request(`https://game.test/api/${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: { ...headers(options.player), ...options.headers },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  }), options.env ?? env, { now: () => now, fetch: options.fetch });
  return { response, data: await response.json() as any };
}
async function register(nickname = 'Гравець'): Promise<Credentials> {
  const { response, data } = await request('player', { body: { nickname } });
  expect(response.status).toBe(201); return data;
}
async function start(player: Credentials) {
  const { response, data } = await request('sessions', { body: {}, player });
  expect(response.status).toBe(201); return data as { sessionId: string; seed: number; rulesVersion: string; expiresAt: string };
}
function complete(seed: number, prefixTicks = 0) {
  const engine = new GameEngine(seed), tape: number[] = [];
  engine.start('play', seed); engine.drainEvents();
  let durationMs = 0;
  for (let i = 0; i < prefixTicks; i++) { tape.push(16); durationMs += 16; engine.update(16); engine.drainEvents(); }
  while (!engine.gameOver) {
    tape.push(100); durationMs += 100; engine.update(100); engine.drainEvents();
    if (!engine.gameOver) { tape.push(-5); engine.hardDrop(); engine.drainEvents(); }
  }
  return { tape, durationMs, score: engine.score, lines: engine.lines, maxCombo: engine.maxCombo };
}
/** Browser-style replay-1 driver with the frozen pre-fix placement rules. */
function completeLegacy(seed: number) {
  const engine = new GameEngine(seed, { lockDelayMs: 450, maxLockResets: 15, softDropLocks: false });
  const tape: number[] = [];
  let durationMs = 0;
  const tick = (dt: number) => { tape.push(dt); durationMs += dt; engine.update(dt); engine.drainEvents(); };
  engine.drainEvents();
  let moved = true;
  while (moved) { tape.push(-4); moved = engine.softDrop(); engine.drainEvents(); }
  tick(100); tick(100); tick(100);
  const splitAt = tape.length;
  expect(engine.snapshot().lockElapsed).toBe(300);
  expect(engine.board.flat().filter(Boolean)).toHaveLength(0);
  tape.push(-2); expect(engine.move(1)).toBe(true);
  expect(engine.lockResets).toBe(1);
  tape.push(-4); expect(engine.softDrop()).toBe(false);
  tick(100); tick(100); tick(100);
  tape.push(-5); engine.hardDrop(); engine.drainEvents();
  while (!engine.gameOver) {
    tick(100);
    if (!engine.gameOver) { tape.push(-5); engine.hardDrop(); engine.drainEvents(); }
  }
  return { tape, splitAt, durationMs, score: engine.score, lines: engine.lines, maxCombo: engine.maxCombo };
}
async function insertAttempt(player: Credentials, score: number, date: number, suffix = '') {
  const id = crypto.randomUUID();
  await db.prepare('INSERT INTO game_sessions(id,player_id,seed,rules_version,created_at,expires_at,used_at) VALUES(?,?,?,?,?,?,?)').bind(id, player.playerId, 42, RULES_VERSION, date, date + 1, date).run();
  await db.prepare('INSERT INTO attempts(id,session_id,player_id,score,lines,max_combo,duration_ms,created_at,rules_version,replay_hash) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(id, id, player.playerId, score, 1, 1, 1000, date, RULES_VERSION, suffix || 'hash').run();
}

beforeEach(() => { db = new LocalD1(); env = { DB: db }; now = epoch; });
afterEach(() => { db.sqlite.close(); vi.restoreAllMocks(); });

describe('private feedback inbox', () => {
  const draft = (values: Record<string, unknown> = {}) => ({ requestId: crypto.randomUUID(), type: 'idea', message: 'Додайте щоденну зміну з окремим рейтингом.', nickname: '', website: '', ...values });

  it('accepts anonymous ideas and named bug reports without creating a player or exposing the inbox', async () => {
    const idea = await request('feedback', { body: draft() });
    expect(idea.response.status).toBe(201); expect(idea.data.accepted).toBe(true);
    const bug = draft({ type: 'bug', nickname: "О'Браєн", message: "  На телефоні не працює поворот.\nКнопка не реагує після паузи.  " });
    expect((await request('feedback', { body: bug })).response.status).toBe(201);
    const stored = db.sqlite.prepare('SELECT * FROM feedback WHERE id=?').get(bug.requestId);
    expect(stored).toMatchObject({ kind: 'bug', nickname: "О'Браєн", message: bug.message.trim(), status: 'new', created_at: epoch });
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM players').get().n).toBe(0);
    expect((await request('feedback')).response.status).toBe(405);
    expect(JSON.stringify(idea.data)).not.toContain('щоденну');
  });

  it('validates the payload and honeypot before writing any report', async () => {
    for (const values of [{ type: 'spam' }, { requestId: 'not-a-uuid' }, { message: 'замало' }, { message: 'x'.repeat(2001) }, { nickname: '<script>' }, { nickname: 123 }, { website: 'https://spam.invalid' }, { message: '\u0000'.repeat(12) }]) {
      expect((await request('feedback', { body: draft(values) })).response.status).toBe(400);
    }
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback').get().n).toBe(0);
    const rejected = await request('feedback', { body: draft(), headers: { Origin: 'https://other.test' } });
    expect(rejected.response.status).toBe(403);
  });

  it('acknowledges a lost-response retry once and rejects reuse for different content', async () => {
    const body = draft();
    const responses = await Promise.all([request('feedback', { body }), request('feedback', { body })]);
    expect(responses.map(r => r.response.status).sort()).toEqual([200, 201]);
    expect((await request('feedback', { body })).data).toEqual({ accepted: true, id: body.requestId });
    const reused = await request('feedback', { body: { ...body, message: 'Це вже інше повідомлення про гру.' } });
    expect(reused.response.status).toBe(409); expect(reused.data.error.code).toBe('FEEDBACK_ID_REUSED');
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback').get().n).toBe(1);
  });

  it('limits new reports per IP, allows retries at the limit and resets the window', async () => {
    const first = draft(); expect((await request('feedback', { body: first })).response.status).toBe(201);
    for (let i = 0; i < 4; i++) expect((await request('feedback', { body: draft() })).response.status).toBe(201);
    const limited = await request('feedback', { body: draft() });
    expect(limited.response.status).toBe(429); expect(limited.response.headers.get('Retry-After')).toBe('600');
    expect((await request('feedback', { body: first })).response.status).toBe(200);
    now += 600_001;
    expect((await request('feedback', { body: draft() })).response.status).toBe(201);
  });

  it('fails without a migration instead of returning a false confirmation', async () => {
    db.sqlite.exec('DROP TABLE feedback');
    expect((await request('feedback', { body: draft() })).response.status).toBe(503);
    expect((await request('health')).response.status).toBe(503);
  });
});

describe('private feedback replies', () => {
  const adminToken = 'ac'.repeat(32), receiptToken = 'bd'.repeat(32);
  const adminHeaders = { Authorization: `Bearer ${adminToken}` };
  const draft = () => ({ requestId: crypto.randomUUID(), type: 'idea', message: 'Додайте нову подію в наступному оновленні.', receiptToken });
  beforeEach(() => { env.FEEDBACK_ADMIN_TOKEN = adminToken; });

  it('requires owner authentication for reading and writing, and rejects cross-site requests', async () => {
    const body = draft(); await request('feedback', { body });
    expect((await request('feedback/admin')).response.status).toBe(401);
    expect((await request('feedback/admin', { headers: { Authorization: `Bearer ${receiptToken}` } })).response.status).toBe(401);
    expect((await request('feedback/admin', { body: { id: body.requestId, status: 'resolved', reply: 'Тест' } })).response.status).toBe(401);
    expect((await request('feedback/admin', { headers: { ...adminHeaders, Origin: 'https://other.test' } })).response.status).toBe(403);
    expect((await request('feedback/admin', { env: { DB: db } })).response.status).toBe(503);
    const inbox = await request('feedback/admin', { headers: adminHeaders });
    expect(inbox.response.status).toBe(200); expect(inbox.data.items).toHaveLength(1);
    expect(JSON.stringify(inbox.data)).not.toMatch(/receipt_hash|receiptToken|bd{64}/);
    expect(inbox.response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('shows a saved reply only to its receipt owner and keeps replies out of public endpoints', async () => {
    const body = draft(); await request('feedback', { body });
    const saved = await request('feedback/admin', { headers: adminHeaders, body: { id: body.requestId, status: 'reviewed', reply: '  Дякуємо!\nРозглянемо для оновлення.  ' } });
    expect(saved.response.status).toBe(200);
    expect(saved.data.item).toMatchObject({ id: body.requestId, status: 'reviewed', reply: 'Дякуємо!\nРозглянемо для оновлення.', repliedAt: epoch });
    const own = await request('feedback/status', { body: { receipts: [{ id: body.requestId, token: receiptToken }] } });
    expect(own.data.items).toEqual([saved.data.item]);
    expect((await request('feedback/status', { body: { receipts: [{ id: body.requestId, token: adminToken }] } })).data.items).toEqual([]);
    expect((await request('feedback/status', { body: { receipts: [{ id: crypto.randomUUID(), token: receiptToken }] } })).data.items).toEqual([]);
    expect((await request('feedback/status', { body: { receipts: [] } })).data.items).toEqual([]);
    expect((await request('feedback')).response.status).toBe(405);
    expect((await request('feedback/status')).response.status).toBe(405);
    expect(JSON.stringify((await request('leaderboard')).data)).not.toContain('Розглянемо');
  });

  it('protects receipt identity across retries and never retroactively claims legacy anonymous submissions', async () => {
    const body = draft(); expect((await request('feedback', { body })).response.status).toBe(201);
    expect((await request('feedback', { body })).response.status).toBe(200);
    expect((await request('feedback', { body: { ...body, receiptToken: adminToken } })).response.status).toBe(409);
    expect((await request('feedback', { body: { ...body, receiptToken: undefined } })).response.status).toBe(409);
    const legacy = { ...draft(), receiptToken: undefined }; await request('feedback', { body: legacy });
    expect((await request('feedback', { body: { ...legacy, receiptToken } })).response.status).toBe(409);
    expect((await request('feedback/status', { body: { receipts: [{ id: legacy.requestId, token: receiptToken }] } })).data.items).toEqual([]);
    const hash = db.sqlite.prepare('SELECT receipt_hash FROM feedback WHERE id=?').get(body.requestId).receipt_hash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/); expect(hash).not.toBe(receiptToken);
  });

  it('validates bounded receipt batches and admin updates before modifying data', async () => {
    const body = draft(); await request('feedback', { body });
    for (const receipts of [null, [{ id: body.requestId, token: 'bad' }], [{ id: 'bad', token: receiptToken }], Array(51).fill({ id: body.requestId, token: receiptToken })]) {
      expect((await request('feedback/status', { body: { receipts } })).response.status).toBe(400);
    }
    for (const values of [{ status: 'unknown' }, { reply: 'x'.repeat(2001) }, { reply: null }, { id: 'bad' }]) {
      expect((await request('feedback/admin', { headers: adminHeaders, body: { id: body.requestId, status: 'reviewed', reply: 'Гарна ідея', ...values } })).response.status).toBe(400);
    }
    expect((await request('feedback/admin', { headers: adminHeaders, body: { id: crypto.randomUUID(), status: 'reviewed', reply: '' } })).response.status).toBe(404);
    expect((await request('feedback', { body: { ...draft(), receiptToken: 'bad' } })).response.status).toBe(400);
    const inbox = await request('feedback/admin', { headers: adminHeaders });
    expect(inbox.data.items[0]).toMatchObject({ status: 'new', reply: null, repliedAt: null });
  });

  it('preserves the reply date on status-only edits and supports correcting or clearing a reply', async () => {
    const body = draft(); await request('feedback', { body });
    const update = (reply: string, status = 'reviewed') => request('feedback/admin', { headers: adminHeaders, body: { id: body.requestId, status, reply } });
    expect((await update('Перша відповідь')).data.item.repliedAt).toBe(epoch);
    now += 1000; expect((await update('Перша відповідь', 'resolved')).data.item.repliedAt).toBe(epoch);
    expect((await update('Виправлена відповідь')).data.item.repliedAt).toBe(now);
    expect((await update('')).data.item).toMatchObject({ reply: null, repliedAt: null });
  });
});

describe('private Web Push subscriptions', () => {
  const receiptToken = 'ba'.repeat(32), adminToken = 'cd'.repeat(32);
  let subscription: { endpoint: string; expirationTime: null; keys: { p256dh: string; auth: string } };
  const encode = (buffer: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const report = () => ({ requestId: crypto.randomUUID(), type: 'idea', message: 'Зробіть нові події для диспетчера.', receiptToken });
  beforeEach(async () => {
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', keys.privateKey);
    env.FEEDBACK_VAPID_PUBLIC_KEY = encode(await crypto.subtle.exportKey('raw', keys.publicKey));
    env.FEEDBACK_VAPID_PRIVATE_KEY = jwk.d!; env.FEEDBACK_VAPID_SUBJECT = 'https://game.test'; env.FEEDBACK_ADMIN_TOKEN = adminToken;
    const client = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/unit-test', expirationTime: null, keys: { p256dh: encode(await crypto.subtle.exportKey('raw', client.publicKey)), auth: encode(crypto.getRandomValues(new Uint8Array(16))) } };
  });
  const adminReply = (id: string, reply: string, fetcher: typeof fetch) => request('feedback/admin', { body: { id, reply, status: 'reviewed' }, headers: { Authorization: `Bearer ${adminToken}` }, fetch: fetcher });

  it('exposes only the public VAPID key and requires verified receipt possession to subscribe', async () => {
    const config = await request('feedback/push/config');
    expect(config.data).toEqual({ publicKey: env.FEEDBACK_VAPID_PUBLIC_KEY });
    expect((await request('feedback/push/config', { env: { DB: db } })).data).toEqual({ publicKey: null });
    const body = report(); await request('feedback', { body });
    expect((await request('feedback/push', { body: { receipts: [{ id: body.requestId, token: adminToken }], subscription } })).response.status).toBe(403);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_subscriptions').get().n).toBe(0);
    const authorized = { receipts: [{ id: body.requestId, token: receiptToken }], subscription };
    expect((await request('feedback/push', { body: authorized })).response.status).toBe(200);
    expect((await request('feedback/push', { body: authorized })).response.status).toBe(200);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_links').get().n).toBe(1);
    expect((await request('feedback/push', { body: authorized, headers: { Origin: 'https://other.test' } })).response.status).toBe(403);
  });

  it('rejects arbitrary network targets and malformed keys, without storing them', async () => {
    const body = report(); await request('feedback', { body }); const receipts = [{ id: body.requestId, token: receiptToken }];
    for (const endpoint of ['http://fcm.googleapis.com/send', 'https://127.0.0.1/internal', 'https://fcm.googleapis.com.evil.test/send', 'https://fcm.googleapis.com:8443/send', 'https://user@fcm.googleapis.com/send']) {
      expect((await request('feedback/push', { body: { receipts, subscription: { ...subscription, endpoint } } })).response.status).toBe(400);
    }
    expect((await request('feedback/push', { body: { receipts, subscription: { ...subscription, keys: { ...subscription.keys, auth: 'bad' } } } })).response.status).toBe(400);
    const invalidPoint = encode(new Uint8Array([4, ...Array(64).fill(0)]));
    expect((await request('feedback/push', { body: { receipts, subscription: { ...subscription, keys: { ...subscription.keys, p256dh: invalidPoint } } } })).response.status).toBe(400);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_subscriptions').get().n).toBe(0);
  });

  it('sends encrypted generic notifications only for a new or changed reply and removes expired subscriptions', async () => {
    const body = report(); await request('feedback', { body });
    await request('feedback/push', { body: { receipts: [{ id: body.requestId, token: receiptToken }], subscription } });
    const fetcher = vi.fn(async () => new Response('', { status: 201 }));
    expect((await adminReply(body.requestId, 'Секретна відповідь для автора', fetcher)).response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [target, payload] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(target).toBe(subscription.endpoint); expect(payload.redirect).toBe('manual');
    const headers = new Headers(payload.headers); expect(headers.get('Content-Encoding')).toBe('aes128gcm'); expect(headers.get('Authorization')).toMatch(/^vapid /);
    expect(new Uint8Array(payload.body as ArrayBuffer).length).toBe(4096);
    expect(new TextDecoder().decode(payload.body as ArrayBuffer)).not.toContain('Секретна відповідь');
    await adminReply(body.requestId, 'Секретна відповідь для автора', fetcher); expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockImplementation(async () => new Response('', { status: 410 }));
    await adminReply(body.requestId, 'Виправлена відповідь', fetcher); expect(fetcher).toHaveBeenCalledTimes(2);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_subscriptions').get().n).toBe(0);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_links').get().n).toBe(0);
  });

  it('keeps the reply saved when push delivery fails, and allows receipt-authenticated unsubscribe', async () => {
    const body = report(); await request('feedback', { body }); const receipts = [{ id: body.requestId, token: receiptToken }];
    await request('feedback/push', { body: { receipts, subscription } });
    const fetcher = vi.fn(async () => { throw new Error('offline'); });
    const saved = await adminReply(body.requestId, 'Відповідь збережена попри збій push', fetcher);
    expect(saved.response.status).toBe(200); expect(saved.data.item.reply).toBe('Відповідь збережена попри збій push');
    expect((await request('feedback/push', { body: { receipts, subscription: null, endpoint: subscription.endpoint } })).data).toEqual({ accepted: true });
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_subscriptions').get().n).toBe(0);
  });

  it('supports 50 authorized receipts in bounded SQL and unsubscribes only the receipts presented', async () => {
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(receiptToken))), value => value.toString(16).padStart(2, '0')).join('');
    const receipts = Array.from({ length: 50 }, () => ({ id: crypto.randomUUID(), token: receiptToken }));
    for (const receipt of receipts) db.sqlite.prepare('INSERT INTO feedback(id,kind,message,created_at,receipt_hash) VALUES(?,?,?,?,?)').run(receipt.id, 'idea', 'Додайте новий режим гри.', epoch, hash);
    expect((await request('feedback/push', { body: { receipts, subscription } })).response.status).toBe(200);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_links').get().n).toBe(50);
    expect((await request('feedback/push', { body: { receipts: receipts.slice(0, 1), subscription: null, endpoint: subscription.endpoint } })).response.status).toBe(200);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_links').get().n).toBe(49);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_subscriptions').get().n).toBe(1);
    expect((await request('feedback/push', { body: { receipts: receipts.slice(1), subscription: null, endpoint: subscription.endpoint } })).response.status).toBe(200);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_subscriptions').get().n).toBe(0);
  });

  it('caps devices without acknowledging an unlinked subscription or leaving an orphan', async () => {
    const body = report(); await request('feedback', { body }); const receipts = [{ id: body.requestId, token: receiptToken }];
    for (let i = 0; i < 10; i++) {
      expect((await request('feedback/push', { body: { receipts, subscription: { ...subscription, endpoint: `${subscription.endpoint}-${i}` } } })).response.status).toBe(200);
    }
    expect((await request('feedback/push', { body: { receipts, subscription: { ...subscription, endpoint: `${subscription.endpoint}-0` } } })).response.status).toBe(200);
    expect((await request('feedback/push', { body: { receipts, subscription: { ...subscription, endpoint: `${subscription.endpoint}-11` } } })).response.status).toBe(429);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_links').get().n).toBe(10);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback_push_subscriptions').get().n).toBe(10);
  });

  it('schedules delivery with waitUntil so the saved reply returns before a slow push service', async () => {
    const body = report(); await request('feedback', { body });
    await request('feedback/push', { body: { receipts: [{ id: body.requestId, token: receiptToken }], subscription } });
    let finish!: (response: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    const deliveries: Promise<unknown>[] = [];
    const response = await handleApi(new Request('https://game.test/api/feedback/admin', { method: 'POST', headers: { ...headers(), Authorization: `Bearer ${adminToken}` }, body: JSON.stringify({ id: body.requestId, reply: 'Відповідь без затримки push-сервісу', status: 'reviewed' }) }), env,
      { now: () => now, fetch: fetcher, waitUntil: promise => deliveries.push(promise) });
    expect(response.status).toBe(200); expect(deliveries).toHaveLength(1);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    finish(new Response('', { status: 201 })); await Promise.all(deliveries);
  });
});

describe('D1-backed ranking API', () => {
  it('serves health/config, omits secret keys and fails closed on partial Turnstile configuration', async () => {
    expect((await request('health')).data).toEqual({ ok: true, rulesVersion: RULES_VERSION });
    expect((await request('config')).data).toEqual({ rulesVersion: RULES_VERSION, turnstileSiteKey: null, turnstileRequired: false });
    const enabled = await request('config', { env: { ...env, TURNSTILE_SITE_KEY: 'public-site', TURNSTILE_SECRET_KEY: 'private-secret' } });
    expect(enabled.data.turnstileSiteKey).toBe('public-site'); expect(JSON.stringify(enabled.data)).not.toContain('private-secret');
    expect((await request('config', { env: { ...env, TURNSTILE_SITE_KEY: 'public-site' } })).response.status).toBe(503);
  });

  it('uses an independent ID/token and only stores the token hash', async () => {
    const player = await register("О'Браєн");
    expect(player.playerId).toMatch(/^[\da-f-]{36}$/); expect(player.token).toMatch(/^[\da-f]{64}$/);
    const row = db.sqlite.prepare('SELECT * FROM players').get();
    expect(row.nickname).toBe("О'Браєн"); expect(row.token_hash).not.toBe(player.token); expect(row.token_hash).toHaveLength(64);
    expect((await request('attempts', { player })).data).toEqual({ attempts: [], personalBest: 0 });
    expect((await request('attempts', { player: { ...player, token: 'a'.repeat(64) } })).response.status).toBe(401);
    expect((await request('attempts')).response.status).toBe(401);
  });

  it('normalizes Unicode, strips controls/bidi, limits length and rejects markup', async () => {
    expect(normalizeNickname('  Ва\u0000д\u202Eік  ')).toBe('Вадік');
    expect(normalizeNickname('ＡＢＣ')).toBe('ABC');
    for (const nickname of ['аб', 'a'.repeat(21), '<img src=x>', 23]) {
      expect((await request('player', { body: { nickname } })).response.status).toBe(400);
    }
    expect((await register('🎮Світло')).nickname).toBe('🎮Світло');
  });

  it('throttles name changes atomically and keeps identity stable', async () => {
    const player = await register();
    expect((await request('player', { player, body: { nickname: 'Новий нік' } })).response.status).toBe(429);
    now += 60_001;
    const renamed = await request('player', { player, body: { nickname: 'Новий нік' } });
    expect(renamed.response.status).toBe(200); expect(renamed.data).toEqual({ playerId: player.playerId, nickname: 'Новий нік' });
    expect((await request('player', { player, body: { nickname: 'Ще нік' } })).response.status).toBe(429);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM players').get().n).toBe(1);
  });

  it('ranks one best attempt per player, separately by UTC week, with deterministic ties', async () => {
    const first = await register('Перший'), second = await register('Другий'), third = await register('Третій');
    const old = Date.UTC(2026, 9, 30, 12), current = Date.UTC(2026, 10, 3, 12);
    await insertAttempt(first, 5000, old); await insertAttempt(first, 1000, current);
    await insertAttempt(second, 2000, current); await insertAttempt(second, 800, current + 1);
    await insertAttempt(third, 2000, current + 1);
    const all = await request('leaderboard?period=all', { player: second });
    expect(all.data.entries.map((r: any) => r.score)).toEqual([5000, 2000, 2000]);
    expect(all.data.entries.map((r: any) => r.playerId)).toEqual([first.playerId, second.playerId, third.playerId]);
    expect(all.data.myRank.rank).toBe(2); expect(all.data.personalBest).toBe(2000);
    const week = await request('leaderboard?period=week', { player: first });
    expect(week.data.entries.map((r: any) => r.score)).toEqual([2000, 2000, 1000]);
    expect(week.data.myRank.rank).toBe(3); expect(week.data.personalBest).toBe(5000);
    expect(week.data.weekStart).toBe('2026-11-02T00:00:00.000Z');
    const history = await request('attempts', { player: second });
    expect(history.data.attempts.map((r: any) => r.score)).toEqual([800, 2000]);
    expect((await request('leaderboard?period=month')).response.status).toBe(400);
  });

  it('accepts only a real seeded replay, stores server totals and consumes the session once', async () => {
    const player = await register(), session = await start(player), run = complete(session.seed);
    expect(session.rulesVersion).toBe(RULES_VERSION); expect(session.seed).toBeGreaterThan(0);
    now += run.durationMs + 1000;
    const result = await request('results', { player, body: { sessionId: session.sessionId, ...run } });
    expect(result.response.status).toBe(201); expect(result.data.accepted).toBe(true);
    expect(result.data.result.score).toBe(run.score); expect(result.data.rank).toBe(1);
    const duplicate = await request('results', { player, body: { sessionId: session.sessionId, ...run } });
    expect(duplicate.response.status).toBe(409); expect(duplicate.data.error.code).toBe('RESULT_ALREADY_SUBMITTED');
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM attempts').get().n).toBe(1);
    expect(db.sqlite.prepare('SELECT used_at FROM game_sessions WHERE id=?').get(session.sessionId).used_at).toBe(now);
    const attempt = db.sqlite.prepare('SELECT * FROM attempts').get();
    expect(attempt.replay_hash).toHaveLength(64); expect(attempt.duration_ms).toBe(run.durationMs);
  });

  it('accepts an already-started replay-1 session after deployment, using the database rules only', async () => {
    const player = await register(), session = await start(player), run = completeLegacy(42);
    db.sqlite.prepare('UPDATE game_sessions SET seed=?,rules_version=? WHERE id=?').run(42, PREVIOUS_RULES_VERSION, session.sessionId);
    now += run.durationMs + 1000;
    const result = await request('results', { player, body: { sessionId: session.sessionId, ...run, rulesVersion: RULES_VERSION, checkpoint: { rulesVersion: RULES_VERSION } } });
    expect(result.response.status).toBe(201);
    expect(result.data.result.score).toBe(run.score);
    const stored = db.sqlite.prepare('SELECT rules_version,verification_state FROM game_sessions WHERE id=?').get(session.sessionId);
    expect(stored.rules_version).toBe(PREVIOUS_RULES_VERSION);
    expect(JSON.parse(stored.verification_state).rulesVersion).toBe(PREVIOUS_RULES_VERSION);
    expect(db.sqlite.prepare('SELECT rules_version FROM attempts WHERE session_id=?').get(session.sessionId).rules_version).toBe(PREVIOUS_RULES_VERSION);

    const current = await start(player);
    expect(current.rulesVersion).toBe(RULES_VERSION);
    db.sqlite.prepare('UPDATE game_sessions SET seed=? WHERE id=?').run(42, current.sessionId);
    now += run.durationMs + 1000;
    const spoofed = await request('results', { player, body: { sessionId: current.sessionId, ...run, rulesVersion: PREVIOUS_RULES_VERSION, checkpoint: { rulesVersion: PREVIOUS_RULES_VERSION } } });
    expect(spoofed.response.status).toBe(422);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM attempts WHERE session_id=?').get(current.sessionId).n).toBe(0);
  });

  it('resumes persisted replay-1 checkpoints and rejects a checkpoint whose version differs from its session', async () => {
    const player = await register(), session = await start(player), run = completeLegacy(42);
    db.sqlite.prepare('UPDATE game_sessions SET seed=?,rules_version=? WHERE id=?').run(42, PREVIOUS_RULES_VERSION, session.sessionId);
    now += run.durationMs + 1000;
    const first = await request('results', { player, body: { sessionId: session.sessionId, sequence: 0, final: false, tape: run.tape.slice(0, run.splitAt), rulesVersion: RULES_VERSION } });
    expect(first.data).toEqual({ accepted: false, sequence: 1 });
    const persisted = db.sqlite.prepare('SELECT verification_state FROM game_sessions WHERE id=?').get(session.sessionId).verification_state;
    const checkpoint = JSON.parse(persisted);
    expect(checkpoint.rulesVersion).toBe(PREVIOUS_RULES_VERSION);
    expect(checkpoint.engine.lockElapsed).toBe(300);
    expect(checkpoint.engine.board.flat().filter(Boolean)).toHaveLength(0);
    const body = { sessionId: session.sessionId, ...run, sequence: 1, final: true, tape: run.tape.slice(run.splitAt) };
    db.sqlite.prepare('UPDATE game_sessions SET verification_state=? WHERE id=?').run(JSON.stringify({ ...checkpoint, rulesVersion: RULES_VERSION }), session.sessionId);
    const mismatch = await request('results', { player, body });
    expect(mismatch.response.status).toBe(422);
    expect(mismatch.data.error.code).toBe('invalid_checkpoint');
    db.sqlite.prepare('UPDATE game_sessions SET verification_state=? WHERE id=?').run(persisted, session.sessionId);
    const final = await request('results', { player, body });
    expect(final.response.status).toBe(201);
    expect(final.data.result.score).toBe(run.score);
    expect(JSON.parse(db.sqlite.prepare('SELECT verification_state FROM game_sessions WHERE id=?').get(session.sessionId).verification_state).rulesVersion).toBe(PREVIOUS_RULES_VERSION);
  });

  it('rejects forged totals, unfinished tapes, illegal actions and impossible wall-clock time', async () => {
    const player = await register(), session = await start(player), run = complete(session.seed);
    expect(run.durationMs).toBeGreaterThan(250);
    expect((await request('results', { player, body: { sessionId: session.sessionId, ...run } })).data.error.code).toBe('DURATION_MISMATCH');
    now += 60_000;
    for (const invalid of [{ ...run, score: run.score + 1 }, { ...run, lines: -1 }, { ...run, tape: [100, -5] }, { ...run, tape: [-6] }]) {
      expect((await request('results', { player, body: { sessionId: session.sessionId, ...invalid } })).response.status).toBe(422);
    }
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM attempts').get().n).toBe(0);
  });

  it('accepts exactly one of two concurrent submissions of the same session', async () => {
    const player = await register(), session = await start(player), run = complete(session.seed);
    now += 60_000;
    const results = await Promise.all([
      request('results', { player, body: { sessionId: session.sessionId, ...run } }),
      request('results', { player, body: { sessionId: session.sessionId, ...run } }),
    ]);
    expect(results.map(r => r.response.status).sort()).toEqual([201, 409]);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM attempts').get().n).toBe(1);
  });

  it('persists trusted chunks in order, ignores client checkpoint data and recovers lost acknowledgements by GET', async () => {
    const player = await register(), other = await register('Другий'), session = await start(player), run = complete(session.seed, 700);
    now += run.durationMs + 1000;
    const first = await request('results', { player, body: { sessionId: session.sessionId, sequence: 0, final: false, tape: run.tape.slice(0, 250), checkpoint: { score: 999999999, elapsedMs: -1 } } });
    expect(first.response.status).toBe(200); expect(first.data).toEqual({ accepted: false, sequence: 1 });
    const state = db.sqlite.prepare('SELECT verification_state,verification_sequence FROM game_sessions WHERE id=?').get(session.sessionId);
    expect(JSON.parse(state.verification_state).elapsedMs).toBe(4000); expect(state.verification_sequence).toBe(1);
    const status = await request(`sessions?sessionId=${session.sessionId}`, { player });
    expect(status.data).toEqual({ sessionId: session.sessionId, sequence: 1, accepted: false });
    expect(JSON.stringify(status.data)).not.toContain('checkpoint');
    expect((await request(`sessions?sessionId=${session.sessionId}`, { player: other })).response.status).toBe(404);
    for (const sequence of [0, 2]) {
      const wrong = await request('results', { player, body: { sessionId: session.sessionId, sequence, final: false, tape: [16] } });
      expect(wrong.response.status).toBe(409); expect(wrong.data.error.expectedSequence).toBe(1);
    }
    const second = await request('results', { player, body: { sessionId: session.sessionId, sequence: 1, final: false, tape: run.tape.slice(250, 500) } });
    expect(second.data).toEqual({ accepted: false, sequence: 2 });
    const finalBody = { sessionId: session.sessionId, sequence: 2, final: true, ...run, tape: run.tape.slice(500) };
    expect((await request('results', { player, body: { ...finalBody, score: run.score + 1 } })).response.status).toBe(422);
    expect(db.sqlite.prepare('SELECT verification_sequence FROM game_sessions WHERE id=?').get(session.sessionId).verification_sequence).toBe(2);
    const final = await request('results', { player, body: finalBody });
    expect(final.response.status).toBe(201); expect(final.data.accepted).toBe(true);
    const confirmed = await request(`sessions?sessionId=${session.sessionId}`, { player });
    expect(confirmed.data.accepted).toBe(true); expect(confirmed.data.sequence).toBe(3);
    expect(confirmed.data.result).toEqual(final.data.result); expect(confirmed.data.rank).toBe(1);
  });

  it('CAS-protects nonfinal checkpoints and enforces 250 operations per chunk', async () => {
    const player = await register(), session = await start(player);
    now += 10_000;
    const oversized = await request('results', { player, body: { sessionId: session.sessionId, sequence: 0, final: false, tape: Array(251).fill(16) } });
    expect(oversized.response.status).toBe(422);
    const badSequence = await request('results', { player, body: { sessionId: session.sessionId, sequence: '0', final: false, tape: [16] } });
    expect(badSequence.response.status).toBe(400);
    const results = await Promise.all([
      request('results', { player, body: { sessionId: session.sessionId, sequence: 0, final: false, tape: Array(250).fill(16) } }),
      request('results', { player, body: { sessionId: session.sessionId, sequence: 0, final: false, tape: Array(250).fill(16) } }),
    ]);
    expect(results.map(r => r.response.status).sort()).toEqual([200, 409]);
    expect(db.sqlite.prepare('SELECT verification_sequence FROM game_sessions WHERE id=?').get(session.sessionId).verification_sequence).toBe(1);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM attempts').get().n).toBe(0);
  });

  it('binds results to the authenticated owner, expiry and exact rule version', async () => {
    const player = await register('Перший'), other = await register('Другий'), session = await start(player), run = complete(session.seed);
    now += 60_000;
    expect((await request('results', { player: other, body: { sessionId: session.sessionId, ...run } })).response.status).toBe(404);
    db.sqlite.prepare('UPDATE game_sessions SET rules_version=? WHERE id=?').run('old', session.sessionId);
    expect((await request('results', { player, body: { sessionId: session.sessionId, ...run } })).data.error.code).toBe('RULES_CHANGED');
    db.sqlite.prepare('UPDATE game_sessions SET rules_version=?,expires_at=? WHERE id=?').run(RULES_VERSION, now - 1, session.sessionId);
    expect((await request('results', { player, body: { sessionId: session.sessionId, ...run } })).response.status).toBe(410);
  });

  it('rejects cross-site writes, unsupported methods/content types and oversized bodies', async () => {
    expect((await request('player', { body: { nickname: 'Нікнейм' }, headers: { Origin: 'https://evil.test' } })).response.status).toBe(403);
    expect((await request('player', { body: { nickname: 'Нікнейм' }, headers: { 'Sec-Fetch-Site': 'cross-site' } })).response.status).toBe(403);
    expect((await request('player', { body: { nickname: 'Нікнейм' }, headers: { 'Content-Type': 'text/plain' } })).response.status).toBe(415);
    expect((await request('player', { body: { nickname: 'Нікнейм' }, headers: { 'Content-Length': '10485761' } })).response.status).toBe(413);
    expect((await request('results', { method: 'GET' })).response.status).toBe(405);
    const unknown = await request('unknown'); expect(unknown.response.status).toBe(404); expect(unknown.response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('returns Retry-After and keeps raw client IPs out of rate-limit storage', async () => {
    let response;
    for (let i = 0; i < 11; i++) response = await request('player', { body: { nickname: 'Гравець' } });
    expect(response!.response.status).toBe(429); expect(response!.response.headers.get('Retry-After')).toBe('3600');
    expect(JSON.stringify(db.sqlite.prepare('SELECT * FROM rate_limits').all())).not.toContain('203.0.113.1');
    now += 3_600_000;
    expect((await request('player', { body: { nickname: 'Новий' } })).response.status).toBe(201);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE expires_at <= ?').get(now).n).toBe(0);
  });

  it('performs server-side Turnstile verification and checks hostname/action', async () => {
    const player = await register();
    env.TURNSTILE_SITE_KEY = 'public'; env.TURNSTILE_SECRET_KEY = 'private';
    expect((await request('sessions', { player, body: {} })).data.error.code).toBe('TURNSTILE_REQUIRED');
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect((init?.body as FormData).get('secret')).toBe('private');
      return new Response(JSON.stringify({ success: true, hostname: 'game.test', action: 'ranked_session' }));
    }) as unknown as typeof fetch;
    expect((await request('sessions', { player, body: { turnstileToken: 'one-use-token' }, fetch: fetcher })).response.status).toBe(201);
    const foreign = (async () => new Response(JSON.stringify({ success: true, hostname: 'evil.test', action: 'ranked_session' }))) as typeof fetch;
    expect((await request('sessions', { player, body: { turnstileToken: 'other' }, fetch: foreign })).data.error.code).toBe('TURNSTILE_REJECTED');
    const down = (async () => { throw new Error('network'); }) as typeof fetch;
    expect((await request('sessions', { player, body: { turnstileToken: 'other' }, fetch: down })).response.status).toBe(503);
  });

  it('fails clearly without a binding/schema and never exposes SQL errors', async () => {
    expect((await request('health', { env: {} })).response.status).toBe(503);
    db.sqlite.exec('DROP TABLE attempts;DROP TABLE game_sessions;DROP TABLE players;');
    const result = await request('health'); expect(result.response.status).toBe(503);
    expect(result.data.error.code).toBe('SERVICE_UNAVAILABLE'); expect(JSON.stringify(result.data)).not.toContain('SELECT');
  });
});
