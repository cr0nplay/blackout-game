/** Run with: node tools/replay-benchmark.ts. No database or network writes. */
import { createServer } from 'vite';
import { performance } from 'node:perf_hooks';

// Main-thread CPU excludes Vite/V8 helper threads from request work.
const cpuUsage = process.threadCpuUsage?.bind(process) ?? process.cpuUsage.bind(process);
const loader = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null }, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [], entries: [] },
});
try {
  const { verifyReplay, createReplayCheckpoint, verifyReplayChunk, REPLAY_CHUNK_SIZE } = await loader.ssrLoadModule('/src/ranking/replay.ts');
  if (process.argv.includes('--cold-chunk')) {
    const persisted = JSON.stringify(createReplayCheckpoint(42)), tape = Array(REPLAY_CHUNK_SIZE).fill(100);
    const cpuStart = cpuUsage(), wallStart = performance.now();
    const response = verifyReplayChunk(42, JSON.parse(persisted), tape, false);
    JSON.stringify(response.checkpoint);
    const cpu = cpuUsage(cpuStart);
    console.log(JSON.stringify({
      node: process.version, mode: 'first-verification-in-fresh-process', operations: tape.length,
      wallMs: +(performance.now() - wallStart).toFixed(3), cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(3),
    }));
  } else if (process.argv.includes('--chunks')) {
    const base = createReplayCheckpoint(42);
    const later = verifyReplayChunk(42, verifyReplayChunk(42, base, Array(250).fill(100), false).checkpoint, Array(250).fill(100), false).checkpoint;
    const cases = [
      { name: 'tiny-deltas', checkpoint: base, tape: Array(REPLAY_CHUNK_SIZE).fill(1e-300) },
      { name: 'maximum-frame-deltas', checkpoint: base, tape: Array(REPLAY_CHUNK_SIZE).fill(100) },
      { name: 'scheduled-event-state', checkpoint: later, tape: Array(REPLAY_CHUNK_SIZE).fill(100) },
    ];
    const measurements = cases.map(({ name, checkpoint, tape }) => {
      const persisted = JSON.stringify(checkpoint), times: number[] = [];
      const cpuStart = cpuUsage();
      for (let i = 0; i < 100; i++) {
        const wallStart = performance.now();
        // Include both D1 JSON decoding and encoding of the next checkpoint.
        const response = verifyReplayChunk(42, JSON.parse(persisted), tape, false);
        JSON.stringify(response.checkpoint);
        times.push(performance.now() - wallStart);
      }
      const cpu = cpuUsage(cpuStart), coldMs = times[0]; times.sort((a, b) => a - b);
      return {
        name, operations: tape.length, checkpointBytes: Buffer.byteLength(persisted),
        firstWallMs: +coldMs.toFixed(3), medianWallMs: +times[50].toFixed(3),
        p95WallMs: +times[95].toFixed(3), maximumWallMs: +times[99].toFixed(3),
        meanCpuMs: +((cpu.user + cpu.system) / 100_000).toFixed(3),
      };
    });
    console.log(JSON.stringify({ node: process.version, platform: process.platform, mode: 'bounded-checkpoints', measurements }, null, 2));
  } else {
  const measure = (tape: number[]) => {
    const cpuStart = cpuUsage(), wallStart = performance.now();
    let outcome = 'accepted';
    try { verifyReplay(42, tape); }
    catch (error) { outcome = (error as { code?: string }).code ?? 'unexpected-error'; }
    const cpu = cpuUsage(cpuStart);
    return { outcome, wallMs: +(performance.now() - wallStart).toFixed(2), cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(2) };
  };
  const measurements = [];
  for (const count of [100_000, 500_000]) {
    // These tapes pass structure/rate/time checks. They remain in a live game
    // until all operations were evaluated, then are rejected as unfinished.
    // The tiny delta case probes attempts to consume CPU without game time.
    for (const dt of [0.1, 1e-300]) {
      const tape = Array<number>(count).fill(dt);
      const results = Array.from({ length: 3 }, () => measure(tape));
      measurements.push({ operations: count, dt, activeMs: count * dt, jsonBytes: Buffer.byteLength(JSON.stringify(tape)), results });
    }
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform, measurements }, null, 2));
  }
} finally {
  await loader.close();
}
