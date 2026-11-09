export type MediaId = 'blackout_city' | 'repair_crew' | 'angry_resident' | 'dispatcher' | 'scheduled_outage' | 'emergency_outage';
export interface MediaCue { timeMs: number; sound: string }
export interface MediaAsset {
  id: string;
  path: string | null;
  type: 'video' | 'image' | 'frames';
  width: number;
  height: number;
  durationMs: number;
  fps: number;
  loop: boolean;
  placement: 'contain' | 'cover';
  fallback: string;
  cues: MediaCue[];
  frames?: string[];
  /** Optional alternatives, tried in order after path; MIME includes codec when known. */
  sources?: { path: string; mime: string }[];
}
export interface MediaManifest { version: number; assets: MediaAsset[] }
export interface MediaPlayOptions { loop?: boolean }
export const EMPTY_MANIFEST: MediaManifest = { version: 1, assets: [] };

export function validateManifest(value: unknown): MediaManifest {
  if (!value || typeof value !== 'object' || !Array.isArray((value as MediaManifest).assets)) return EMPTY_MANIFEST;
  const assets = (value as MediaManifest).assets.filter(asset => asset && typeof asset.id === 'string'
    && ['video', 'image', 'frames'].includes(asset.type)
    && (asset.path === null || typeof asset.path === 'string')
    && typeof asset.durationMs === 'number' && Number.isFinite(asset.durationMs) && asset.durationMs > 0
    && typeof asset.width === 'number' && Number.isFinite(asset.width) && asset.width > 0
    && typeof asset.height === 'number' && Number.isFinite(asset.height) && asset.height > 0)
    .map(asset => ({
      ...asset,
      fps: Number.isFinite(asset.fps) && asset.fps > 0 ? asset.fps : 12,
      loop: asset.loop === true,
      placement: asset.placement === 'cover' ? 'cover' as const : 'contain' as const,
      fallback: typeof asset.fallback === 'string' ? asset.fallback : 'procedural',
      frames: Array.isArray(asset.frames) ? asset.frames.filter(frame => typeof frame === 'string') : undefined,
      sources: Array.isArray(asset.sources) ? asset.sources.filter(source => source && typeof source.path === 'string' && typeof source.mime === 'string') : undefined,
      cues: Array.isArray(asset.cues) ? asset.cues.filter(cue => cue && Number.isFinite(cue.timeMs) && cue.timeMs >= 0 && typeof cue.sound === 'string') : [],
    }));
  return { version: 1, assets };
}

export async function loadManifest(path = '/media/manifest.json'): Promise<MediaManifest> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(path, { signal: controller.signal });
      if (!response.ok) return EMPTY_MANIFEST;
      return validateManifest(await response.json());
    } finally { clearTimeout(timeout); }
  } catch { return EMPTY_MANIFEST; }
}

/** Controlled HTML video / frame sequence playback; GIF files are not treated as textures. */
export class MediaPlayer {
  failureReason:string|null=null;
  private manifest: MediaManifest;
  private element: HTMLVideoElement | HTMLImageElement | null = null;
  private raf = 0;
  private generation = 0;
  private elapsedMs = 0;
  private lastTime = 0;
  private paused = false;
  private complete: (() => void) | null = null;
  private asset: MediaAsset | null = null;
  private lastId = '';
  private lastComplete: (() => void) | undefined;
  private lastOptions: MediaPlayOptions = {};
  private pendingCancel: (() => void) | null = null;
  private frameImages: HTMLImageElement[] = [];
  onCue: ((cue: MediaCue) => void) | null = null;
  private playedCues = new Set<number>();

  constructor(private container: HTMLElement, manifest: MediaManifest = EMPTY_MANIFEST) {
    this.manifest = manifest;
  }

  get isPlaying(): boolean { return this.asset !== null; }
  get playbackTimeMs(): number {
    return this.element instanceof HTMLVideoElement ? this.element.currentTime * 1_000 : this.elapsedMs;
  }
  get durationMs(): number {
    return this.element instanceof HTMLVideoElement && Number.isFinite(this.element.duration)
      ? this.element.duration * 1_000 : this.asset?.durationMs ?? 0;
  }

  setManifest(manifest: MediaManifest): void { this.manifest = validateManifest(manifest); }

  async play(id: string, onComplete?: () => void, options: MediaPlayOptions = {}): Promise<boolean> {
    this.stop();
    this.failureReason=null;
    this.lastId = id;
    this.lastComplete = onComplete;
    this.lastOptions = { ...options };
    const sourceAsset = this.manifest.assets.find(candidate => candidate.id === id);
    // Per-play reactions must not change the shared looping idle definition.
    const asset = sourceAsset ? { ...sourceAsset, loop: options.loop ?? sourceAsset.loop } : undefined;
    // A GIF's internal looping cannot be controlled with an <img>; keep fallback.
    if (!asset || (!asset.path && !asset.frames?.length && !asset.sources?.length) || /\.gif(?:$|[?#])/i.test(asset.path ?? '')) {this.failureReason='missing-or-unsupported-entry';return false;}
    const generation = this.generation;
    if (this.container.dataset) {
      this.container.dataset.mediaId = id;
      this.container.dataset.mediaReady = 'false';
      this.container.dataset.mediaPresentation = this.container.id === 'dispatcher-media' && id.startsWith('dispatcher') ? 'portrait'
        : this.container.id === 'resident-media' && id.startsWith('angry_resident') ? 'resident'
          : this.container.id === 'crew-media' && id === 'repair_crew' ? 'crew' : 'full';
    }
    const video = asset.type === 'video';
    const element = document.createElement(video ? 'video' : 'img');
    if (element instanceof HTMLVideoElement) {
      element.playsInline = true;
      element.muted = true;
      element.preload = 'auto';
      element.loop = false;
    } else element.alt = '';
    element.style.cssText = `position:absolute;inset:0;width:100%;height:100%;object-fit:${asset.placement === 'cover' ? 'cover' : 'contain'};pointer-events:none`;
    if (this.container.id === 'crew-media' && id === 'repair_crew') element.style.setProperty('--crew-pan', '0%');
    this.element = element;
    const inferMime = (path: string) => /\.webm(?:$|[?#])/i.test(path) ? 'video/webm; codecs="vp9"' : 'video/mp4';
    const sources = video ? [
      ...(asset.path ? [{ path: asset.path, mime: inferMime(asset.path) }] : []), ...(asset.sources ?? []),
    ].filter(source => !(element instanceof HTMLVideoElement) || typeof element.canPlayType !== 'function' || element.canPlayType(source.mime) !== '')
      : [{ path: asset.type === 'frames' ? asset.frames?.[0] ?? '' : asset.path!, mime: '' }];
    let loaded = false;
    for (const source of sources) {
      if (generation !== this.generation) return false;
      if (!(await this.loadElement(element, source.path, video, generation))) continue;
      if (generation !== this.generation) return false;
      if (element instanceof HTMLVideoElement && !this.paused) {
        try { await element.play(); } catch { continue; }
        if (generation !== this.generation) return false;
        if (this.paused) element.pause();
      }
      loaded = true;
      break;
    }
    if (!loaded || generation !== this.generation) { if (generation === this.generation){this.failureReason=sources.length?'resource-load-or-play-failed':'unsupported-codec';this.stop();} return false; }
    if (asset.type === 'frames' && !(await this.preloadFrames(asset.frames ?? [], generation))) {
      this.failureReason='frame-preload-failed';
      if (generation === this.generation) this.stop();
      return false;
    }
    this.container.append(element);
    if (this.container.dataset) this.container.dataset.mediaReady = 'true';
    this.asset = asset;
    this.complete = onComplete ?? null;
    this.elapsedMs = 0;
    this.lastTime = performance.now();
    this.playedCues.clear();
    element.addEventListener('error', () => this.finish(generation), { once: true });
    if (element instanceof HTMLVideoElement) element.addEventListener('ended', () => {
      if (generation !== this.generation) return;
      if (asset.loop) {
        this.elapsedMs = 0;
        this.playedCues.clear();
        element.currentTime = 0;
        void element.play().catch(() => this.finish(generation));
      } else this.finish(generation);
    });
    if (!this.paused) this.raf = requestAnimationFrame(time => this.tick(time, generation));
    return true;
  }

  private loadElement(element: HTMLVideoElement | HTMLImageElement, path: string, video: boolean, generation: number): Promise<boolean> {
    return new Promise(resolve => {
      let settled = false;
      const finish = (success: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        element.removeEventListener(video ? 'loadeddata' : 'load', loaded);
        element.removeEventListener('error', failed);
        this.pendingCancel = null;
        resolve(success && generation === this.generation);
      };
      const loaded = () => finish(true);
      const failed = () => finish(false);
      const timeout = setTimeout(failed, 10_000);
      element.addEventListener(video ? 'loadeddata' : 'load', loaded, { once: true });
      element.addEventListener('error', failed, { once: true });
      this.pendingCancel = failed;
      element.src = path;
    });
  }

  private preloadFrames(paths: string[], generation: number): Promise<boolean> {
    return new Promise(resolve => {
      let remaining = paths.length;
      let settled = false;
      const finish = (success: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.pendingCancel = null;
        resolve(success && generation === this.generation);
      };
      const timeout = setTimeout(() => finish(false), 15_000);
      this.pendingCancel = () => finish(false);
      if (!remaining) { finish(false); return; }
      this.frameImages = paths.map(path => {
        const frame = new Image();
        frame.onload = () => { if (--remaining === 0) finish(true); };
        frame.onerror = () => finish(false);
        frame.src = path;
        return frame;
      });
    });
  }

  private tick(time: number, generation: number): void {
    if (generation !== this.generation || this.paused || !this.asset || !this.element) return;
    this.elapsedMs += Math.max(0, Math.min(100, time - this.lastTime));
    this.lastTime = time;
    const asset = this.asset;
    const video = this.element instanceof HTMLVideoElement ? this.element : null;
    // Video decoding can buffer independently of requestAnimationFrame. Cues follow
    // the actual playhead; only the final stall watchdog uses the elapsed clock.
    const playbackMs = video ? video.currentTime * 1_000 : this.elapsedMs;
    for (const [index, cue] of (asset.cues ?? []).entries()) {
      if (!this.playedCues.has(index) && playbackMs >= cue.timeMs) {
        this.playedCues.add(index);
        this.onCue?.(cue);
      }
    }
    const effectiveDuration = this.element instanceof HTMLVideoElement && Number.isFinite(this.element.duration)
      ? Math.max(100, this.element.duration * 1_000) : asset.durationMs;
    if (asset.type === 'frames' && asset.frames?.length) {
      const index = Math.floor(this.elapsedMs / 1_000 * (asset.fps || 12));
      const frame = asset.frames[Math.min(asset.frames.length - 1, index)];
      if (frame && this.element.getAttribute('src') !== frame) {
        this.element.src = frame;
        if (this.container.id === 'crew-media' && asset.id === 'repair_crew') {
          // The mobile viewport follows the crew from the van to the cabinet.
          // Keep a fixed scale and vertical anchor; change only on a new frame.
          const progress = Math.max(0, Math.min(1, (index - 8) / 12));
          const pan = `${-100 * progress * progress * (3 - 2 * progress)}%`;
          if (this.element.style.getPropertyValue('--crew-pan') !== pan) this.element.style.setProperty('--crew-pan', pan);
        }
      }
    }
    if (video && this.elapsedMs >= effectiveDuration + 5_000 && !asset.loop) { this.finish(generation); return; }
    if (!video && this.elapsedMs >= effectiveDuration) {
      if (asset.loop) {
        this.elapsedMs = 0;
        this.playedCues.clear();
        if (this.element instanceof HTMLVideoElement) { this.element.currentTime = 0; void this.element.play().catch(() => this.finish(generation)); }
      } else { this.finish(generation); return; }
    }
    this.raf = requestAnimationFrame(nextTime => this.tick(nextTime, generation));
  }

  private finish(generation: number): void {
    if (generation !== this.generation) return;
    const complete = this.complete;
    this.complete = null;
    this.stop();
    complete?.();
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    cancelAnimationFrame(this.raf);
    if (this.element instanceof HTMLVideoElement) this.element.pause();
  }

  resume(): void {
    if (!this.paused || !this.element) return;
    this.paused = false;
    if (!this.asset) return; // A pending load will start when it becomes ready.
    this.lastTime = performance.now();
    const generation = this.generation;
    if (this.element instanceof HTMLVideoElement) void this.element.play().catch(() => this.finish(generation));
    this.raf = requestAnimationFrame(time => this.tick(time, generation));
  }

  skip(): void { this.finish(this.generation); }
  async restart(): Promise<boolean> { return this.play(this.lastId, this.lastComplete, this.lastOptions); }

  stop(): void {
    this.generation++;
    this.pendingCancel?.();
    this.pendingCancel = null;
    cancelAnimationFrame(this.raf);
    this.complete = null;
    this.asset = null;
    if (this.container.dataset) {
      this.container.dataset.mediaReady = 'false';
      delete this.container.dataset.mediaId;
      delete this.container.dataset.mediaPresentation;
    }
    this.paused = false;
    if (this.element instanceof HTMLVideoElement) { this.element.pause(); this.element.removeAttribute('src'); this.element.load(); }
    else this.element?.removeAttribute('src');
    this.element?.remove();
    this.element = null;
    for(const frame of this.frameImages){frame.onload=null;frame.onerror=null;frame.removeAttribute('src');}
    this.frameImages = [];
  }

  dispose(): void { this.stop(); this.onCue = null; }
}
