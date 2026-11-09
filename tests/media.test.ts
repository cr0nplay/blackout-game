import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaPlayer, type MediaManifest } from '../src/systems/media';

// Small DOM harness tests lifecycle contracts; browser tests validate actual rendering.
class FakeImage extends EventTarget {
  style = { cssText: '' };
  alt = '';
  removed = false;
  onload:((event:Event)=>void)|null=null;
  onerror:((event:Event)=>void)|null=null;
  private path = '';
  set src(path: string) {
    this.path = path;
    if (path.includes('pending')) return;
    queueMicrotask(() => {
      const event=new Event(path.includes('missing')?'error':this instanceof FakeVideo?'loadeddata':'load');
      this.dispatchEvent(event);if(event.type==='load')this.onload?.(event);if(event.type==='error')this.onerror?.(event);
    });
  }
  get src(): string { return this.path; }
  getAttribute(): string { return this.path; }
  removeAttribute(): void { this.path = ''; }
  remove(): void { this.removed = true; }
}
class FakeVideo extends FakeImage {
  duration = 3;
  currentTime = 0;
  playsInline = false;
  muted = false;
  preload = '';
  loop = false;
  play = vi.fn(async () => {});
  pause = vi.fn();
  load = vi.fn();
}

const manifest: MediaManifest = {
  version: 1,
  assets: ['good', 'missing', 'pending', 'gif'].map(id => ({
    id, path: `/media/${id}.${id === 'gif' ? 'gif' : 'mp4'}`, type: 'video',
    width: 640, height: 360, durationMs: 5000, fps: 24, loop: false,
    placement: 'contain', fallback: 'procedural', cues: [],
  })),
};

describe('controlled media playback lifecycle', () => {
  let elements: FakeVideo[];
  let player: MediaPlayer;
  const complete = vi.fn();

  beforeEach(() => {
    elements = [];
    vi.stubGlobal('HTMLVideoElement', FakeVideo);
    vi.stubGlobal('document', { createElement() { const video = new FakeVideo(); elements.push(video); return video; } });
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    player = new MediaPlayer({ append: vi.fn() } as unknown as HTMLElement, manifest);
    complete.mockClear();
  });
  afterEach(() => { player.dispose(); vi.unstubAllGlobals(); });

  it('completes a one-shot only once when ended and skip race', async () => {
    expect(await player.play('good', complete)).toBe(true);
    expect(player.durationMs).toBe(3000);
    elements[0]!.dispatchEvent(new Event('ended'));
    player.skip();
    elements[0]!.dispatchEvent(new Event('ended'));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(player.isPlaying).toBe(false);
  });

  it('plays a looping reaction once without changing the manifest and preserves that choice on restart', async () => {
    const idle = { ...manifest.assets[0]!, loop: true };
    const shared: MediaManifest = { version: 1, assets: [idle] };
    player.setManifest(shared);
    await player.play('good', complete, { loop: false });
    elements[0]!.dispatchEvent(new Event('ended'));
    expect(complete).toHaveBeenCalledOnce();
    expect(idle.loop).toBe(true);
    await player.restart();
    elements[1]!.dispatchEvent(new Event('ended'));
    expect(complete).toHaveBeenCalledTimes(2);
    await player.play('good', complete);
    elements[2]!.dispatchEvent(new Event('ended'));
    expect(complete).toHaveBeenCalledTimes(2);
    expect(player.isPlaying).toBe(true);
  });

  it('stops and removes old playback without invoking its callback on restart', async () => {
    await player.play('good', complete);
    const old = elements[0]!;
    expect(await player.restart()).toBe(true);
    expect(old.removed).toBe(true);
    expect(old.pause).toHaveBeenCalled();
    old.dispatchEvent(new Event('ended'));
    expect(complete).not.toHaveBeenCalled();
    elements[1]!.dispatchEvent(new Event('ended'));
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('falls back for absent files and uncontrolled GIF without a false completion', async () => {
    expect(await player.play('not-registered', complete)).toBe(false);
    expect(await player.play('gif', complete)).toBe(false);
    expect(await player.play('missing', complete)).toBe(false);
    expect(complete).not.toHaveBeenCalled();
    expect(player.isPlaying).toBe(false);
  });

  it('cancels an unresolved load and prevents late overlays after restart', async () => {
    const pending = player.play('pending', complete);
    player.stop();
    expect(await pending).toBe(false);
    elements[0]!.dispatchEvent(new Event('loadeddata'));
    expect(player.isPlaying).toBe(false);
    expect(complete).not.toHaveBeenCalled();
  });

  it('pauses/resumes video and cancels old frame callbacks on disposal', async () => {
    await player.play('good', complete);
    const video = elements[0]!;
    player.pause();
    expect(video.pause).toHaveBeenCalledTimes(1);
    player.resume();
    expect(video.play).toHaveBeenCalledTimes(2);
    player.dispose();
    expect(video.pause).toHaveBeenCalledTimes(2);
    expect(video.removed).toBe(true);
    expect(complete).not.toHaveBeenCalled();
  });

  it('preserves a pause received during loading and starts only after resume', async () => {
    const pending = player.play('pending', complete);
    player.pause();
    const video = elements[0]!;
    video.dispatchEvent(new Event('loadeddata'));
    expect(await pending).toBe(true);
    expect(video.play).not.toHaveBeenCalled();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    player.resume();
    expect(video.play).toHaveBeenCalledOnce();
    expect(requestAnimationFrame).toHaveBeenCalledOnce();
  });

  it('allows resume before loading completes without starting an unready video', async () => {
    const pending = player.play('pending');
    player.pause();player.resume();
    expect(elements[0]!.play).not.toHaveBeenCalled();
    elements[0]!.dispatchEvent(new Event('loadeddata'));
    expect(await pending).toBe(true);
    expect(elements[0]!.play).toHaveBeenCalledOnce();
  });

  it('ties video cues and completion to the playhead rather than render elapsed time', async () => {
    let frame: FrameRequestCallback = () => {};
    vi.stubGlobal('requestAnimationFrame', vi.fn(callback => { frame = callback; return 1; }));
    player.setManifest({ version: 1, assets: [{ ...manifest.assets[0]!, cues: [{ timeMs: 500, sound: 'spark' }] }] });
    const cue = vi.fn();player.onCue = cue;
    await player.play('good', complete);
    const start = performance.now();
    for (let i = 1; i <= 40; i++) frame(start + i * 100);
    expect(complete).not.toHaveBeenCalled();
    expect(cue).not.toHaveBeenCalled();
    elements[0]!.currentTime = 1;
    frame(start + 4100);
    expect(cue).toHaveBeenCalledOnce();
    elements[0]!.dispatchEvent(new Event('ended'));
    expect(complete).toHaveBeenCalledOnce();
  });

  it('tries the next supported source when the primary file fails to load', async () => {
    player.setManifest({ version: 1, assets: [{ ...manifest.assets[1]!, sources: [{ path: '/media/good.webm', mime: 'video/webm' }] }] });
    expect(await player.play('missing', complete)).toBe(true);
    expect(elements[0]!.src).toBe('/media/good.webm');
    expect(complete).not.toHaveBeenCalled();
  });

  it('aborts pending frame fetches and releases their handlers when a scene is left',async()=>{
    const frames:FakeImage[]=[];
    class Frame extends FakeImage{constructor(){super();frames.push(this);}}
    vi.stubGlobal('Image',Frame);
    vi.stubGlobal('document',{createElement:()=>new FakeImage()});
    player.setManifest({version:1,assets:[{...manifest.assets[0]!,id:'frames',type:'frames',path:null,frames:['/good.webp','/pending-frame.webp']}]});
    const pending=player.play('frames');
    for(let i=0;i<5;i++)await Promise.resolve();
    expect(frames).toHaveLength(2);player.stop();expect(await pending).toBe(false);
    expect(frames.every(frame=>frame.src===''&&frame.onload===null&&frame.onerror===null)).toBe(true);
  });
});
