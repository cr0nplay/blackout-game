import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioManager } from '../src/systems/audio';

class FakeNode {
  connect = vi.fn();
  disconnect = vi.fn();
  gain = { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
}
class FakeOscillator extends FakeNode {
  type = 'sine';
  frequency = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
  onended: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
}
class FakeContext {
  static instances: FakeContext[] = [];
  state = 'running';
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillator[] = [];
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
  constructor() { FakeContext.instances.push(this); }
  createGain(): FakeNode { return new FakeNode(); }
  createOscillator(): FakeOscillator { const oscillator = new FakeOscillator(); this.oscillators.push(oscillator); return oscillator; }
}
class FakeVoice {
  static instances: FakeVoice[] = [];
  volume = 0;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async () => {});
  pause = vi.fn();
  removeAttribute = vi.fn();
  load = vi.fn();
  constructor(_path: string) { FakeVoice.instances.push(this); }
}

afterEach(() => { vi.unstubAllGlobals(); FakeContext.instances = []; FakeVoice.instances = []; });

describe('audio cleanup and browser gesture activation', () => {
  it('creates no audio context before activation and stops old resources on restart', async () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const audio = new AudioManager();
    audio.play('alarm');
    expect(FakeContext.instances).toHaveLength(0);
    await audio.unlock();
    audio.play('alarm'); audio.play('drop');
    const context = FakeContext.instances[0]!;
    expect(context.oscillators).toHaveLength(2);
    audio.stopAll();
    for (const oscillator of context.oscillators) {
      expect(oscillator.stop).toHaveBeenCalledTimes(2); // scheduled end plus immediate stop
      expect(oscillator.disconnect).toHaveBeenCalledOnce();
    }
    audio.play('restore');
    expect(context.oscillators).toHaveLength(3);
    audio.dispose();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('prevents overlapping voices and clears voice playback when disabled or stopped', async () => {
    vi.stubGlobal('Audio', FakeVoice);
    const audio = new AudioManager();
    expect(await audio.playVoice('/voice1.mp3')).toBe(true);
    expect(await audio.playVoice('/voice2.mp3')).toBe(true);
    expect(FakeVoice.instances[0]!.pause).toHaveBeenCalledOnce();
    audio.setVoices(false);
    expect(FakeVoice.instances[1]!.pause).toHaveBeenCalledOnce();
    expect(await audio.playVoice('/voice3.mp3')).toBe(false);
    expect(FakeVoice.instances).toHaveLength(2);
    audio.dispose();
  });

  it('silently degrades if audio is unavailable', async () => {
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('blocked'); } });
    const audio = new AudioManager();
    await expect(audio.unlock()).resolves.toBeUndefined();
    expect(() => audio.play('blackout')).not.toThrow();
    expect(() => audio.dispose()).not.toThrow();
  });
});
