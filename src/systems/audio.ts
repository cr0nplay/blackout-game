export type SoundCue = 'move' | 'rotate' | 'drop' | 'lock' | 'clear' | 'warning' | 'spark' | 'explosion' | 'generator' | 'blackout' | 'outage' | 'alarm' | 'restore';
const NOTES: Record<SoundCue, [number, number, OscillatorType]> = {
  move: [180, 0.025, 'sine'], rotate: [320, 0.05, 'triangle'],
  drop: [90, 0.12, 'triangle'], lock: [130, 0.06, 'square'],
  clear: [640, 0.22, 'sine'], warning: [420, 0.18, 'triangle'],
  spark: [1100, 0.07, 'sawtooth'], explosion: [45, 0.45, 'sawtooth'],
  generator: [65, 0.6, 'triangle'],
  blackout: [55, 0.35, 'triangle'], outage: [160, 0.15, 'triangle'],
  alarm: [520, 0.25, 'sawtooth'], restore: [740, 0.25, 'sine'],
};

/** Local procedural effects. Dialogue remains text until real voice files arrive. */
export class AudioManager {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private oscillators = new Set<OscillatorNode>();
  private voice: HTMLAudioElement | null = null;
  private voiceGeneration = 0;
  private volume = 0.35;
  private voices = true;

  async unlock(): Promise<void> {
    try {
      if (!this.context) {
        this.context = new AudioContext();
        this.master = this.context.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(this.context.destination);
      }
      if (this.context.state === 'suspended') await this.context.resume();
    } catch { /* Missing audio or browser policy never prevents a game. */ }
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.master) this.master.gain.value = this.volume;
    if (this.voice) this.voice.volume = this.volume;
  }

  setVoices(enabled: boolean): void {
    this.voices = enabled;
    if (!enabled) this.stopVoice();
  }

  play(cue: SoundCue): void {
    const context = this.context;
    if (!context || !this.master || context.state !== 'running' || this.volume === 0) return;
    const note = NOTES[cue];
    if (!note) return;
    const [frequency, duration, type] = note;
    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(frequency, context.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, frequency * 0.45), context.currentTime + duration);
      gain.gain.setValueAtTime(0.12, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + duration);
      oscillator.connect(gain);
      gain.connect(this.master);
      this.oscillators.add(oscillator);
      oscillator.onended = () => { this.oscillators.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
      oscillator.start();
      oscillator.stop(context.currentTime + duration);
    } catch { /* Sound is optional. */ }
  }

  async playVoice(path: string): Promise<boolean> {
    if (!this.voices || !path || this.volume === 0) return false;
    this.stopVoice();
    const generation = this.voiceGeneration;
    try {
      const voice = new Audio(path);
      voice.volume = this.volume;
      this.voice = voice;
      voice.onended = () => { if (this.voice === voice) this.stopVoice(); };
      voice.onerror = () => { if (this.voice === voice) this.stopVoice(); };
      await voice.play();
      return generation === this.voiceGeneration;
    } catch { this.stopVoice(); return false; }
  }

  private stopVoice(): void {
    this.voiceGeneration++;
    if (this.voice) {
      this.voice.pause();
      this.voice.removeAttribute('src');
      this.voice.load();
      this.voice = null;
    }
  }

  stopAll(): void {
    this.stopVoice();
    for (const oscillator of this.oscillators) {
      try { oscillator.stop(); oscillator.disconnect(); } catch { /* Already ended. */ }
    }
    this.oscillators.clear();
  }

  dispose(): void {
    this.stopAll();
    void this.context?.close().catch(() => {});
    this.context = null;
    this.master = null;
  }
}
