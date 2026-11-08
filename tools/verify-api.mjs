import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

// Real HTTP smoke checks against Pages/workerd or the deployed site. Credentials
// stay in memory; reports contain only counts and IDs for precise QA cleanup.
const args = process.argv.slice(2);
const base = new URL(args.find(arg => !arg.startsWith('--')) ?? 'http://127.0.0.1:8788');
if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error('Use an ordinary HTTP(S) base URL without credentials.');
const reportIndex = args.indexOf('--report');
const reportPath = reportIndex >= 0 ? resolve(args[reportIndex + 1] ?? 'outputs/api-smoke.json') : null;
const qaTag = crypto.randomUUID().slice(0, 8);
const cleanupPlayerIds = [];
const checks = [];
const server = await createServer({ configFile: false, root: process.cwd(), logLevel: 'silent', server: { middlewareMode: true, watch: null }, appType: 'custom' });
let passed = false;

function assert(condition, message) { if (!condition) throw new Error(message); }
function checked(name) { checks.push(name); process.stdout.write(`PASS ${name}\n`); }
async function api(path, { method = 'GET', body, player, expected = 200, extraHeaders = {} } = {}) {
  const response = await fetch(new URL(`/api/${path}`, base), {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(player ? { 'X-Player-Id': player.playerId, Authorization: `Bearer ${player.token}` } : {}), ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  let data;
  try { data = await response.json(); } catch { throw new Error(`${method} /api/${path}: non-JSON response (${response.status})`); }
  assert(response.status === expected, `${method} /api/${path}: expected ${expected}, got ${response.status} (${data?.error?.code ?? 'no error code'})`);
  return { data, response };
}
try {
  const { GameEngine } = await server.ssrLoadModule('/src/game/engine.ts');
  const { verifyReplay, REPLAY_CHUNK_SIZE } = await server.ssrLoadModule('/src/ranking/replay.ts');
  const config = (await api('config')).data;
  assert(config.rulesVersion && typeof config.turnstileRequired === 'boolean', 'Invalid public configuration');
  if (config.turnstileRequired) throw new Error('Turnstile is enabled: this non-interactive smoke cannot obtain a human challenge token. Use browser testing; no protection bypass was attempted.');
  assert((await api('health')).data.ok === true, 'Health probe failed'); checked('migrated D1 health and public configuration');
  await api('attempts', { expected: 401 }); checked('unauthenticated history is rejected');
  await api('player', { method: 'POST', body: { nickname: '<b>QA</b>' }, expected: 400 }); checked('HTML nickname is rejected');
  const nickname = `QA-${qaTag}`;
  const first = (await api('player', { method: 'POST', body: { nickname: `QA\u202e-${qaTag}` }, expected: 201 })).data;
  cleanupPlayerIds.push(first.playerId);
  const second = (await api('player', { method: 'POST', body: { nickname }, expected: 201 })).data;
  cleanupPlayerIds.push(second.playerId);
  assert(first.nickname === nickname && second.nickname === nickname && first.playerId !== second.playerId, 'Unicode normalization or UUID isolation failed');
  checked('same normalized nickname retains two distinct player identities');
  await api('player', { method: 'POST', body: { nickname: 'QA нове ім’я' }, player: first, expected: 429 }); checked('rename cooldown');
  await api('attempts', { player: { ...first, token: '0'.repeat(64) }, expected: 401 }); checked('forged bearer credential is rejected');

  function completedTape(seed, prefix = 0) {
    const engine = new GameEngine(seed), tape = [];
    engine.start('play', seed); engine.drainEvents();
    let durationMs = 0;
    for (let i = 0; i < prefix; i++) { tape.push(0.01); durationMs += 0.01; engine.update(0.01); engine.drainEvents(); }
    while (!engine.gameOver && tape.length < 2000) { tape.push(-5); engine.hardDrop(); engine.drainEvents(); }
    assert(engine.gameOver, 'Legal engine top-out was not reached');
    const claimed = { score: engine.score, lines: engine.lines, maxCombo: engine.maxCombo, durationMs };
    const replayed = verifyReplay(seed, tape, claimed);
    assert(replayed.score === claimed.score, 'Local independent replay differs');
    return { tape, ...claimed };
  }
  async function submitRun(player, { long = false, tamper = false } = {}) {
    const session = (await api('sessions', { method: 'POST', body: {}, player, expected: 201 })).data;
    const run = completedTape(session.seed, long ? 800 : 0);
    if (long) {
      const outOfOrder = await api('results', { method: 'POST', player, body: { sessionId: session.sessionId, sequence: 1, final: false, tape: [0.01] }, expected: 409 });
      assert(outOfOrder.data.error.expectedSequence === 0, 'Out-of-order expected sequence is missing'); checked('out-of-order chunk is rejected');
      await api('results', { method: 'POST', player: second, body: { sessionId: session.sessionId, sequence: 0, final: false, tape: [0.01] }, expected: 404 }); checked('session owner is enforced');
    }
    let finalBody, accepted;
    for (let offset = 0, sequence = 0; offset < run.tape.length; offset += REPLAY_CHUNK_SIZE, sequence++) {
      const final = offset + REPLAY_CHUNK_SIZE >= run.tape.length;
      const body = { sessionId: session.sessionId, sequence, final, tape: run.tape.slice(offset, offset + REPLAY_CHUNK_SIZE), ...(final ? { score: run.score, lines: run.lines, maxCombo: run.maxCombo, durationMs: run.durationMs } : {}) };
      if (final && tamper) {
        await api('results', { method: 'POST', player, body: { ...body, score: run.score + 1 }, expected: 422 }); checked('forged score is rejected by actual replay');
      }
      const response = await api('results', { method: 'POST', player, body, expected: final ? 201 : 200 });
      if (!final) {
        assert(response.data.accepted === false && response.data.sequence === sequence + 1, 'Invalid intermediate acknowledgement');
        const status = (await api(`sessions?sessionId=${session.sessionId}`, { player })).data;
        assert(status.accepted === false && status.sequence === sequence + 1 && !('checkpoint' in status) && !('verification_state' in status), 'Server checkpoint status is invalid or exposed');
      } else { finalBody = body; accepted = response.data; }
    }
    assert(accepted.accepted === true && accepted.result.score === run.score && Number.isInteger(accepted.rank), 'Final result was not confirmed');
    const status = (await api(`sessions?sessionId=${session.sessionId}`, { player })).data;
    assert(status.accepted === true && status.result.id === accepted.result.id && status.rank === accepted.rank, 'Read-only confirmation recovery failed');
    await api('results', { method: 'POST', player, body: finalBody, expected: 409 });
    return accepted;
  }
  await submitRun(first, { long: true, tamper: true }); checked('multi-chunk replay, trusted checkpoint persistence and final acceptance');
  await submitRun(first); await submitRun(second); checked('multiple legal attempts and one-time result claims');
  const all = (await api('leaderboard?period=all', { player: first })).data;
  const qaEntries = all.entries.filter(entry => cleanupPlayerIds.includes(entry.playerId));
  assert(qaEntries.length === 2 && qaEntries.every(entry => entry.nickname === nickname), 'All-time ranking did not retain one best per distinct player');
  assert(all.myRank?.playerId === first.playerId && all.personalBest === all.myRank.score, 'Personal all-time rank/record differs');
  for (let i = 1; i < all.entries.length; i++) assert(all.entries[i - 1].score >= all.entries[i].score, 'Leaderboard sorting is incorrect');
  const week = (await api('leaderboard?period=week', { player: first })).data;
  assert(week.myRank?.playerId === first.playerId && week.entries.filter(entry => cleanupPlayerIds.includes(entry.playerId)).length === 2, 'Weekly ranking differs');
  const history = (await api('attempts', { player: first })).data;
  assert(history.attempts.length === 2 && history.personalBest === all.personalBest, 'Separate attempt history differs');
  checked('all-time/weekly sorting, unique players, personal rank and separate history');
  passed = true;
} finally {
  await server.close();
  const report = { baseURL: base.origin, passed, dateISO: new Date().toISOString(), checks, cleanupPlayerIds };
  if (reportPath) { await mkdir(dirname(reportPath), { recursive: true }); await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8'); }
  process.stdout.write(`${JSON.stringify({ passed, checks: checks.length, cleanupPlayerIds })}\n`);
}
