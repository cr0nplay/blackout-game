import { describe, expect, it, vi } from 'vitest';
import { RankingClient, RankingError, normalizeNickname, RANKING_IDENTITY_KEY, RANKING_PROMPT_KEY, REPLAY_CHUNK_SIZE } from '../src/ranking/client';

const identity = { playerId: '4dc464a1-f22b-42b8-ae29-a27ff01bd983', token: 'a'.repeat(48), nickname: 'ЄСвітло' };
const submission = { sessionId: 'session', score: 120, lines: 1, maxCombo: 1, durationMs: 2400, tape: [100, -5] };
const result = { id: 'attempt', score: 120, lines: 1, maxCombo: 1, durationMs: 2400, dateISO: '2026-11-08T12:00:00.000Z' };
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } };
}
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }); }

describe('online ranking client and independent browser identity', () => {
  it('normalizes unicode names and refuses HTML or names outside 3–20 codepoints before a request', async () => {
    expect(normalizeNickname('  Є\u0000Світло\u202e  ')).toBe('ЄСвітло');
    expect(normalizeNickname('Світло    є')).toBe('Світло є');
    expect(normalizeNickname('💡'.repeat(20))).toBe('💡'.repeat(20));
    const fetcher = vi.fn();
    const client = new RankingClient({ storage: null, fetcher });
    await expect(client.createOrRename('<img src=x>')).rejects.toMatchObject({ code: 'INVALID_NICKNAME' });
    await expect(client.createOrRename('є')).rejects.toMatchObject({ code: 'INVALID_NICKNAME' });
    await expect(client.createOrRename('💡'.repeat(21))).rejects.toMatchObject({ code: 'INVALID_NICKNAME' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('persists only its own identity/prompt keys, keeps local records and uses credentials for a rename', async () => {
    const storage = memoryStorage({ 'blackout-history-v2': '{"attempts":[{"score":42}]}', 'blackout-schedule-v1': '{"best":42}' });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(identity, 201)).mockResolvedValueOnce(json({ playerId: identity.playerId, nickname: 'Новий нік' }));
    const client = new RankingClient({ storage, fetcher });
    expect(client.shouldPrompt).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    await client.createOrRename(identity.nickname);
    expect(client.credentialsPersisted).toBe(true);
    expect(client.shouldPrompt).toBe(false);
    const renamed = await client.createOrRename('Новий нік');
    expect(renamed).toEqual({ ...identity, nickname: 'Новий нік' });
    const headers = new Headers(fetcher.mock.calls[1][1]?.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${identity.token}`);
    expect(headers.get('X-Player-Id')).toBe(identity.playerId);
    expect(storage.data.get('blackout-history-v2')).toBe('{"attempts":[{"score":42}]}');
    expect(storage.data.get('blackout-schedule-v1')).toBe('{"best":42}');
    expect(JSON.parse(storage.data.get(RANKING_IDENTITY_KEY)!)).toEqual(renamed);
    expect(storage.data.get(RANKING_PROMPT_KEY)).toBe('seen');
    expect(new RankingClient({ storage, fetcher }).player).toEqual(renamed);
  });

  it('allows dismissing onboarding and still creating a profile later', async () => {
    const storage = memoryStorage();
    const client = new RankingClient({ storage, fetcher: vi.fn<typeof fetch>().mockResolvedValue(json(identity, 201)) });
    client.dismissProfilePrompt();
    expect(client.shouldPrompt).toBe(false);
    expect(client.needsProfile).toBe(true);
    expect(new RankingClient({ storage }).shouldPrompt).toBe(false);
    await client.createOrRename(identity.nickname);
    expect(client.needsProfile).toBe(false);
  });

  it('survives damaged and blocked online storage while keeping a session-only profile usable', async () => {
    expect(new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: '{broken' }) }).player).toBeNull();
    const storage = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
    const client = new RankingClient({ storage, fetcher: vi.fn<typeof fetch>().mockResolvedValue(json(identity, 201)) });
    await client.createOrRename(identity.nickname);
    expect(client.player).toEqual(identity);
    expect(client.credentialsPersisted).toBe(false);
  });

  it('does not request or upload old local attempts on construction and handles offline without a fetch', async () => {
    const fetcher = vi.fn();
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity), 'blackout-history-v2': '{"attempts":[{"score":999999}]}' }), fetcher, isOnline: () => false });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(client.leaderboard('all')).rejects.toMatchObject({ code: 'OFFLINE' });
    await expect(client.submitResult(submission)).rejects.toMatchObject({ code: 'OFFLINE' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('requires a server-created profile before session creation and private history', async () => {
    const fetcher = vi.fn();
    const client = new RankingClient({ storage: null, fetcher });
    await expect(client.startSession()).rejects.toMatchObject({ code: 'PROFILE_REQUIRED' });
    await expect(client.attempts()).rejects.toMatchObject({ code: 'PROFILE_REQUIRED' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not treat rejected, missing or dropped acknowledgements as accepted and never repeats writes', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ error: { code: 'SESSION_USED', message: 'Результат уже надіслано.' } }, 409))
      .mockResolvedValueOnce(json({ accepted: false, result, rank: 1 }))
      .mockRejectedValueOnce(new TypeError('network reset'))
      .mockResolvedValueOnce(json({ sessionId: submission.sessionId, sequence: 0, accepted: false }))
      .mockResolvedValueOnce(json({ accepted: true, result, rank: 1 }));
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) }), fetcher });
    await expect(client.submitResult(submission)).rejects.toMatchObject({ code: 'SESSION_USED', status: 409 });
    await expect(client.submitResult(submission)).rejects.toMatchObject({ code: 'UNCONFIRMED' });
    await expect(client.submitResult(submission)).rejects.toMatchObject({ code: 'NETWORK' });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(await client.submitResult(submission)).toEqual({ accepted: true, result, rank: 1 });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('handles HTML hosting errors and aborts a slow server with a clear unconfirmed message', async () => {
    const htmlClient = new RankingClient({ storage: null, fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>not an API</html>')) });
    await expect(htmlClient.getConfig()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    const fetcher = vi.fn<typeof fetch>((_url, options) => new Promise((_resolve, reject) => { options!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }));
    const client = new RankingClient({ storage: null, fetcher, timeoutMs: 5 });
    await expect(client.getConfig()).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('uploads bounded replay chunks in order and waits for final server acceptance', async () => {
    let completeFinal!: (response: Response) => void;
    const finalResponse = new Promise<Response>(resolve => { completeFinal = resolve; });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ accepted: false, sequence: 1 })).mockImplementationOnce(() => finalResponse);
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) }), fetcher });
    const progress = vi.fn();
    const tape = Array(REPLAY_CHUNK_SIZE + 1).fill(16);
    let accepted = false;
    const sending = client.submitResult({ ...submission, tape }, progress).then(value => { accepted = true; return value; });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(accepted).toBe(false);
    expect(progress).toHaveBeenCalledWith(1, 2);
    expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({ sessionId: submission.sessionId, sequence: 0, final: false, tape: Array(REPLAY_CHUNK_SIZE).fill(16) });
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({ ...submission, tape: [16], sequence: 1, final: true });
    completeFinal(json({ accepted: true, result, rank: 1 }));
    expect((await sending).accepted).toBe(true);
    expect(progress).toHaveBeenLastCalledWith(2, 2);
  });

  it('stops on a lost chunk acknowledgement and rejects out-of-order or premature acceptance', async () => {
    const tape = Array(REPLAY_CHUNK_SIZE + 1).fill(16);
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('lost acknowledgement')).mockResolvedValueOnce(json({ sessionId: submission.sessionId, sequence: 0, accepted: false }));
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) }), fetcher });
    await expect(client.submitResult({ ...submission, tape })).rejects.toMatchObject({ code: 'NETWORK' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][1]?.method).toBe('GET');
    fetcher.mockResolvedValueOnce(json({ accepted: false, sequence: 7 }));
    await expect(client.submitResult({ ...submission, tape })).rejects.toMatchObject({ code: 'UNCONFIRMED' });
    fetcher.mockResolvedValueOnce(json({ accepted: true, result, rank: 1 }));
    await expect(client.submitResult({ ...submission, tape })).rejects.toMatchObject({ code: 'UNCONFIRMED' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('recovers a lost final acknowledgement only after a read confirms the committed result', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('lost final acknowledgement')).mockResolvedValueOnce(json({ sessionId: submission.sessionId, sequence: 1, accepted: true, result, rank: 3 }));
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) }), fetcher });
    expect(await client.submitResult(submission)).toEqual({ accepted: true, result, rank: 3 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'GET']);
  });

  it('shows the server-verified score as accepted when it differs from the local estimate', async () => {
    const verified = { ...result, score: 925, lines: 2, maxCombo: 2 };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ accepted: true, result: verified, rank: 1 }));
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) }), fetcher });
    expect(await client.submitResult(submission)).toEqual({ accepted: true, result: verified, rank: 1 });
  });

  it('continues after a lost nonfinal acknowledgement without replaying the committed chunk', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('lost chunk acknowledgement'))
      .mockResolvedValueOnce(json({ sessionId: submission.sessionId, sequence: 1, accepted: false }))
      .mockResolvedValueOnce(json({ accepted: true, result, rank: 3 }));
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) }), fetcher });
    expect((await client.submitResult({ ...submission, tape: Array(REPLAY_CHUNK_SIZE + 1).fill(16) })).accepted).toBe(true);
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'GET', 'POST']);
    expect(fetcher.mock.calls.filter(call => call[1]?.method === 'POST').map(call => JSON.parse(call[1]?.body as string).sequence)).toEqual([0, 1]);
  });

  it('checks configuration/session acknowledgements and posts only the optional public challenge token', async () => {
    const session = { sessionId: 'server-session', seed: 2435, rulesVersion: 'v3', expiresAt: '2026-11-08T16:00:00Z' };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ rulesVersion: 'v3', turnstileSiteKey: null, turnstileRequired: false })).mockResolvedValueOnce(json(session));
    const client = new RankingClient({ storage: memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) }), fetcher });
    expect(await client.getConfig()).toEqual({ rulesVersion: 'v3', turnstileSiteKey: null, turnstileRequired: false });
    expect(await client.startSession('public-challenge-response')).toEqual(session);
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({ turnstileToken: 'public-challenge-response' });
  });

  it('passes server authentication and rename cooldown failures through without mutating the saved identity', async () => {
    const storage = memoryStorage({ [RANKING_IDENTITY_KEY]: JSON.stringify(identity) });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ error: { code: 'NAME_COOLDOWN', message: 'Зачекайте хвилину перед зміною ніку.' } }, 429));
    const client = new RankingClient({ storage, fetcher });
    await expect(client.createOrRename('Інший нік')).rejects.toBeInstanceOf(RankingError);
    expect(client.player).toEqual(identity);
    expect(JSON.parse(storage.getItem(RANKING_IDENTITY_KEY)!)).toEqual(identity);
  });
});
