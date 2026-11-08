import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputController, type InputAction } from '../src/input';
import { BALANCE } from '../src/game/config';

class FakeButton extends EventTarget {
  dataset = { action: 'left' };
  style: Record<string, string> = {};
  classes = new Set<string>();
  classList = { add: (name: string) => this.classes.add(name), remove: (name: string) => this.classes.delete(name) };
  captured = new Set<number>();
  setPointerCapture(id: number) { this.captured.add(id); }
  hasPointerCapture(id: number) { return this.captured.has(id); }
  releasePointerCapture(id: number) { this.captured.delete(id); }
  closest() { return null; }
}

function dispatch(target: EventTarget, type: string, properties: Record<string, unknown> = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

describe('InputController', () => {
  let surface: EventTarget;
  let doc: EventTarget & { hidden: boolean; querySelectorAll: () => FakeButton[] };
  let button: FakeButton;
  let actions: InputAction[];
  let input: InputController;
  beforeEach(() => {
    surface = new EventTarget();
    button = new FakeButton();
    doc = Object.assign(new EventTarget(), { hidden: false, querySelectorAll: () => [button] });
    vi.stubGlobal('window', surface);
    vi.stubGlobal('document', doc);
    actions = [];
    input = new InputController(action => actions.push(action));
  });
  afterEach(() => { input.destroy(); vi.unstubAllGlobals(); });

  it('repeats held movement after delay, ignores OS repeat and stops on keyup', () => {
    dispatch(surface, 'keydown', { code: 'ArrowLeft', repeat: false });
    dispatch(surface, 'keydown', { code: 'ArrowLeft', repeat: true });
    input.update(100);
    expect(actions).toEqual(['left']);
    input.update(BALANCE.repeatDelayMs - 100);
    expect(actions).toEqual(['left', 'left']);
    input.update(BALANCE.repeatIntervalMs);
    expect(actions).toHaveLength(3);
    dispatch(surface, 'keyup', { code: 'ArrowLeft' });
    input.update(100);
    expect(actions).toHaveLength(3);
  });

  it('gives the latest horizontal key priority and restores the other after a fresh delay', () => {
    dispatch(surface, 'keydown', { code: 'ArrowLeft' });
    input.update(100);
    dispatch(surface, 'keydown', { code: 'ArrowRight' });
    input.update(100); input.update(BALANCE.repeatDelayMs - 100);
    input.update(BALANCE.repeatIntervalMs);
    expect(actions).toEqual(['left', 'right', 'right', 'right']);
    dispatch(surface, 'keyup', { code: 'ArrowRight' });
    input.update(100);
    expect(actions).toHaveLength(4);
    input.update(BALANCE.repeatDelayMs - 100);
    expect(actions).toEqual(['left', 'right', 'right', 'right', 'left']);
    dispatch(surface, 'keyup', { code: 'ArrowLeft' });
    input.update(100);
    expect(actions).toHaveLength(5);
  });

  it('shares one movement cadence across a keyboard key and same-direction touch', () => {
    dispatch(button, 'pointerdown', { pointerId: 3, pointerType: 'touch', button: 0 });
    input.update(100);
    dispatch(surface, 'keydown', { code: 'ArrowLeft' });
    expect(actions).toEqual(['left']);
    input.update(BALANCE.repeatDelayMs - 100);
    expect(actions).toEqual(['left', 'left']);
    dispatch(surface, 'keyup', { code: 'ArrowLeft' });
    input.update(BALANCE.repeatIntervalMs);
    expect(actions).toEqual(['left', 'left', 'left']);
    dispatch(surface, 'pointerup', { pointerId: 3 });
    input.update(100);
    expect(actions).toHaveLength(3);
  });

  it('supports rotation while a pointer holds movement and releases outside the button', () => {
    dispatch(button, 'pointerdown', { pointerId: 3, pointerType: 'touch', button: 0 });
    dispatch(surface, 'keydown', { code: 'ArrowUp', repeat: false });
    input.update(100); input.update(BALANCE.repeatDelayMs - 100);
    expect(actions).toEqual(['left', 'rotate', 'left']);
    expect(button.captured.has(3)).toBe(true);
    dispatch(surface, 'pointerup', { pointerId: 3 });
    expect(button.captured.size).toBe(0);
    input.update(100);
    expect(actions).toHaveLength(3);
  });

  it.each(['blur', 'orientationchange'])('clears held actions on %s', event => {
    dispatch(button, 'pointerdown', { pointerId: 4, pointerType: 'touch', button: 0 });
    dispatch(surface, event);
    input.update(100); input.update(100);
    expect(actions).toEqual(['left']);
    expect(button.classes.size).toBe(0);
  });

  it('clears a cancelled pointer without cancelling another finger', () => {
    dispatch(button, 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0 });
    dispatch(button, 'pointerdown', { pointerId: 2, pointerType: 'touch', button: 0 });
    dispatch(surface, 'pointercancel', { pointerId: 1 });
    input.update(100); input.update(BALANCE.repeatDelayMs - 100);
    expect(actions).toEqual(['left', 'left']);
    expect(button.classes.has('is-held')).toBe(true);
    dispatch(surface, 'pointerup', { pointerId: 2 });
    expect(button.classes.size).toBe(0);
  });

  it('does not swallow gameplay keys while disabled and keeps pause available', () => {
    input.enabled = false;
    const left = dispatch(surface, 'keydown', { code: 'ArrowLeft' });
    const pause = dispatch(surface, 'keydown', { code: 'KeyP' });
    expect(left.defaultPrevented).toBe(false);
    expect(pause.defaultPrevented).toBe(true);
    expect(actions).toEqual(['pause']);
  });

  it('accepts hard drop when a hidden menu button retained focus', () => {
    const hiddenButton = { closest: () => ({}), getClientRects: () => [] };
    const target = { closest: (selector: string) => selector === 'button, a' ? hiddenButton : null };
    dispatch(surface, 'keydown', { code: 'Space', target });
    expect(actions).toEqual(['hard']);
  });

  it('leaves Space to a visible focused native button', () => {
    const visibleButton = { closest: () => null, getClientRects: () => [{}] };
    const target = { closest: (selector: string) => selector === 'button, a' ? visibleButton : null };
    const event = dispatch(surface, 'keydown', { code: 'Space', target });
    expect(event.defaultPrevented).toBe(false);
    expect(actions).toEqual([]);
  });

  it('hard drops with Space even when a gameplay rotate button has focus', () => {
    const rotateButton = { dataset: { action: 'rotate' }, closest: () => null, getClientRects: () => [{}] };
    const target = { closest: (selector: string) => selector === 'button, a' ? rotateButton : null };
    const event = dispatch(surface, 'keydown', { code: 'Space', target });
    expect(event.defaultPrevented).toBe(true);
    expect(actions).toEqual(['hard']);
    dispatch(surface, 'keyup', { code: 'Space', target });
    dispatch(surface, 'keydown', { code: 'Space', target });
    expect(actions).toEqual(['hard', 'hard']);
  });

  it('preserves native keyboard activation of gameplay controls with Enter', () => {
    dispatch(button, 'click', { detail: 0 });
    expect(actions).toEqual(['left']);
    input.update(100); input.update(100);
    expect(actions).toEqual(['left']);
  });

  it('does not replay stale input or leave listeners after destroy', () => {
    dispatch(surface, 'keydown', { code: 'ArrowDown' });
    input.update(60_000);
    expect(actions.length).toBeLessThanOrEqual(3);
    input.destroy();
    dispatch(surface, 'keydown', { code: 'Space' });
    input.update(100);
    expect(actions.every(action => action === 'soft')).toBe(true);
  });
});
