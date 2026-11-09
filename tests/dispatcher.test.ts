import { describe, expect, it, vi } from 'vitest';
import { DispatcherReactions } from '../src/systems/dispatcher';

function setup() {
  const runs: Array<{ id: string; done?: () => void; loop?: boolean; resolve: (loaded: boolean) => void }> = [];
  const media = { stop: vi.fn(), play: vi.fn((id: string, done?: () => void, options?: { loop?: boolean }) => new Promise<boolean>(resolve => runs.push({ id, done, loop: options?.loop, resolve }))) };
  const visible = vi.fn(), reactions = new DispatcherReactions(media, visible);
  return { runs, media, visible, reactions };
}

describe('dispatcher reaction continuity', () => {
  it('does not restart the same gesture and returns to a looping idle after completion', async () => {
    const { runs, reactions, visible } = setup();
    reactions.react('dispatcher_button'); reactions.react('dispatcher_button');
    expect(runs.map(run => run.id)).toEqual(['dispatcher_button']); expect(runs[0].loop).toBe(false);
    runs[0].resolve(true); await Promise.resolve(); expect(visible).toHaveBeenLastCalledWith(true);
    runs[0].done?.();
    expect(runs.map(run => run.id)).toEqual(['dispatcher_button', 'dispatcher_coffee']); expect(runs[1].loop).toBe(true);
    expect(reactions.activeReaction).toBeNull();
  });

  it('keeps only the latest different reaction while the current pose completes', () => {
    const { runs, reactions } = setup();
    reactions.react('dispatcher_button'); reactions.react('dispatcher_monitor'); reactions.react('dispatcher_shrug');
    expect(reactions.queuedReaction).toBe('dispatcher_shrug'); expect(runs).toHaveLength(1);
    runs[0].done?.(); expect(runs[1].id).toBe('dispatcher_shrug'); expect(reactions.queuedReaction).toBeNull();
    runs[1].done?.(); expect(runs[2].id).toBe('dispatcher_coffee');
  });

  it('drops an obsolete queued pose when the newest reaction is already on screen', () => {
    const { runs, reactions } = setup();
    reactions.react('dispatcher_button'); reactions.react('dispatcher_monitor'); reactions.react('dispatcher_button');
    expect(reactions.queuedReaction).toBeNull(); runs[0].done?.();
    expect(runs.map(run => run.id)).toEqual(['dispatcher_button', 'dispatcher_coffee']);
  });

  it('ignores old load/completion callbacks after restart or reduced effects', async () => {
    const { runs, reactions, visible, media } = setup();
    reactions.react('dispatcher_button'); reactions.react('dispatcher_monitor'); reactions.stop();
    runs[0].resolve(true); runs[0].done?.(); await Promise.resolve();
    expect(runs).toHaveLength(1); expect(visible).toHaveBeenLastCalledWith(false); expect(media.stop).toHaveBeenCalledOnce();
    reactions.react('dispatcher_shrug'); runs[1].resolve(true); await Promise.resolve();
    expect(visible).toHaveBeenLastCalledWith(true);
  });

  it('tries idle after a missing gesture without retrying a missing idle forever', async () => {
    const { runs, reactions } = setup();
    reactions.react('missing'); runs[0].resolve(false); await Promise.resolve();
    expect(runs[1].id).toBe('dispatcher_coffee'); runs[1].resolve(false); await Promise.resolve();
    expect(runs).toHaveLength(2); expect(reactions.activeReaction).toBeNull();
  });
});
