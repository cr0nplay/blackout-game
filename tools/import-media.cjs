/* Rebuild browser copies from delivered animation frames; originals remain untouched. */
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
const supplied = JSON.parse(fs.readFileSync(path.join(root, 'animations/manifest.json'), 'utf8'));
const outputRoot = path.join(root, 'public/media');
fs.mkdirSync(outputRoot, { recursive: true });
const assets = [];

async function convert(clip) {
  const input = path.join(root, 'animations', clip.id, 'frames', '%04d.png');
  const width = clip.alpha ? (clip.id === 'repair_crew' ? 640 : clip.id.startsWith('dispatcher') ? 320 : 256) : 960;
  const height = Math.round(width * clip.height / clip.width);
  const fps = clip.alpha ? 12 : clip.fps;
  const entry = {
    id: clip.id, path: null, type: clip.alpha ? 'frames' : 'video',
    width, height, durationMs: Math.round(clip.duration * 1000), fps,
    loop: clip.loop, placement: 'contain', fallback: `procedural-${clip.id}`,
    cues: [], source: `animations/${clip.id}/metadata.json`,
  };
  if (clip.alpha) {
    const folder = path.join(outputRoot, clip.id);
    fs.mkdirSync(folder, { recursive: true });
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(clip.fps), '-i', input,
      '-vf', `fps=${fps},scale=${width}:${height}:flags=lanczos`, '-c:v', 'libwebp', '-quality', '80',
      '-compression_level', '5', '-start_number', '0', '-f', 'image2', path.join(folder, '%04d.webp')], { windowsHide: true });
    entry.frames = fs.readdirSync(folder).filter(file => file.endsWith('.webp')).sort().map(file => `/media/${clip.id}/${file}`);
  } else {
    entry.path = `/media/${clip.id}.webm`;
    entry.sources = [{ path: `/media/${clip.id}.mp4`, mime: 'video/mp4' }];
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(clip.fps), '-i', input,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '25', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an',
      path.join(outputRoot, `${clip.id}.mp4`)], { windowsHide: true });
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(clip.fps), '-i', input,
      '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '33', '-row-mt', '1', '-threads', '2', '-pix_fmt', 'yuv420p', '-an',
      path.join(outputRoot, `${clip.id}.webm`)], { windowsHide: true });
  }
  if (clip.id === 'blackout_city') entry.cues = [{ timeMs: 1620, sound: 'explosion' }, { timeMs: 4200, sound: 'generator' }];
  if (clip.id === 'repair_crew') entry.cues = [{ timeMs: 2550, sound: 'spark' }];
  assets.push(entry);
  console.log(`Prepared ${clip.id}: ${entry.type}, ${width}x${height}, ${clip.duration}s`);
}

(async () => {
  const queue = [...supplied.animations];
  await Promise.all(Array.from({ length: 2 }, async () => { while (queue.length) await convert(queue.shift()); }));
  for (const [id, target] of [['angry_resident', 'angry_resident_gamer'], ['dispatcher', 'dispatcher_coffee'], ['emergency_outage', 'emergency_outage_transition']]) {
    assets.push({ ...assets.find(asset => asset.id === target), id });
  }
  assets.sort((a, b) => a.id.localeCompare(b.id));
  const manifest = { version: 1, assets };
  fs.writeFileSync(path.join(outputRoot, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Wrote ${assets.length} browser resource records. Originals preserved.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
