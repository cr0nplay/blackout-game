import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputController, type InputAction } from '../src/input';
import { BALANCE } from '../src/game/config';

class FakeButton extends EventTarget {
  dataset: Record<string, string> = { action: 'left' };
  style: Record<string, string> = {};
  classes = new Set<string>();
  classList = { add: (name: string) => this.classes.add(name), remove: (name: string) => this.classes.delete(name) };
  captured = new Set<number>();
  setPointerCapture(id: number) { this.captured.add(id); }
  hasPointerCapture(id: number) { return this.captured.has(id); }
  releasePointerCapture(id: number) { this.captured.delete(id); }
  closest() { return null; }
  getBoundingClientRect() { return { width: 300, height: 638 }; }
}

function dispatch(target: EventTarget, type: string, properties: Record<string, unknown> = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

describe('InputController', () => {
  let surface: EventTarget;
  let doc: EventTarget & { hidden: boolean; querySelectorAll: () => FakeButton[]; querySelector: () => FakeButton };
  let button: FakeButton;
  let board: FakeButton;
  let actions: InputAction[];
  let input: InputController;
  beforeEach(() => {
    surface = new EventTarget();
    button = new FakeButton();
    board = new FakeButton();
    doc = Object.assign(new EventTarget(), { hidden: false, querySelectorAll: () => [button], querySelector: () => board });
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

  it('does not dispatch a touch action twice when its compatibility click has detail zero', () => {
    dispatch(button, 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0 });
    dispatch(surface, 'pointerup', { pointerId: 1, pointerType: 'touch' });
    dispatch(button, 'click', { detail: 0, pointerType: 'touch' });
    expect(actions).toEqual(['left']);
    dispatch(button, 'click', { detail: 0, pointerType: '' });
    expect(actions).toEqual(['left', 'left']);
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

  it('leaves board touches to the browser in button mode and only enables touch/pen gestures explicitly', () => {
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    dispatch(surface, 'pointerup', { pointerId: 1, clientX: 100, clientY: 100 });
    expect(actions).toEqual([]); expect(board.captured.size).toBe(0);
    input.setControlMode('gestures');
    expect(board.style.touchAction).toBe('none');
    dispatch(board, 'pointerdown', { pointerId: 2, pointerType: 'mouse', clientX: 100, clientY: 100 });
    dispatch(surface, 'pointerup', { pointerId: 2, clientX: 100, clientY: 100 });
    expect(actions).toEqual([]);
  });

  it('rotates once for a short touch tap, but not for a long hold', () => {
    input.setControlMode('gestures');
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100, timeStamp: 100 });
    dispatch(surface, 'pointerup', { pointerId: 1, clientX: 103, clientY: 102, timeStamp: 200 });
    expect(actions).toEqual(['rotate']); expect(board.captured.size).toBe(0);
    dispatch(board, 'pointerdown', { pointerId: 2, pointerType: 'pen', clientX: 100, clientY: 100, timeStamp: 300 });
    dispatch(surface, 'pointerup', { pointerId: 2, clientX: 100, clientY: 100, timeStamp: 900 });
    expect(actions).toEqual(['rotate']);
  });

  it('moves in board-sized steps and locks the chosen drag axis without rotating on release', () => {
    input.setControlMode('gestures');
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    dispatch(surface, 'pointermove', { pointerId: 1, clientX: 115, clientY: 102 });
    expect(actions).toEqual([]);
    dispatch(surface, 'pointermove', { pointerId: 1, clientX: 195, clientY: 300 });
    expect(actions).toEqual(['right', 'right', 'right']);
    dispatch(surface, 'pointerup', { pointerId: 1, clientX: 195, clientY: 300 });
    expect(actions).toEqual(['right', 'right', 'right']);
  });

  it('soft-drops while dragging down and never turns a swipe into a hard drop', () => {
    input.setControlMode('gestures');
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    dispatch(surface, 'pointermove', { pointerId: 1, clientX: 103, clientY: 180 });
    expect(actions).toEqual(['soft', 'soft', 'soft']);
    dispatch(surface, 'pointerup', { pointerId: 1, clientX: 103, clientY: 500 });
    expect(actions).toEqual(['soft', 'soft', 'soft']);
    dispatch(button, 'pointerdown', { pointerId: 2, pointerType: 'touch', button: 0 });
    dispatch(surface, 'keydown', { code: 'Space' });
    expect(actions.slice(-2)).toEqual(['left', 'hard']);
  });

  it('ignores another board finger without cancelling the current drag', () => {
    input.setControlMode('gestures');
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    dispatch(board, 'pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 150, clientY: 100 });
    dispatch(surface, 'pointerup', { pointerId: 2, clientX: 150, clientY: 100 });
    expect(board.captured.has(1)).toBe(true);
    dispatch(surface, 'pointermove', { pointerId: 1, clientX: 131, clientY: 100 });
    dispatch(surface, 'pointerup', { pointerId: 1, clientX: 131, clientY: 100 });
    expect(actions).toEqual(['right']);
  });

  it('bounds a captured pointer jump to one board of actions and discards stale distance', () => {
    input.setControlMode('gestures');
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    dispatch(surface, 'pointermove', { pointerId: 1, clientX: 1e9, clientY: 100 });
    expect(actions).toHaveLength(BALANCE.columns);
    dispatch(surface, 'pointermove', { pointerId: 1, clientX: 1e9 + 1, clientY: 100 });
    expect(actions).toHaveLength(BALANCE.columns);
  });

  it.each(['pointercancel', 'lostpointercapture', 'blur'])('cancels a pending board tap on %s', event => {
    input.setControlMode('gestures');
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    dispatch(event === 'lostpointercapture' ? board : surface, event, { pointerId: 1 });
    dispatch(surface, 'pointerup', { pointerId: 1, clientX: 100, clientY: 100 });
    expect(actions).toEqual([]); expect(board.captured.size).toBe(0);
  });

  it('cancels gestures when the game becomes paused or the control mode changes', () => {
    input.destroy(); let playing = true;
    input = new InputController(action => actions.push(action), () => playing);
    input.setControlMode('gestures');
    dispatch(board, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    playing = false; input.update(16); playing = true;
    dispatch(surface, 'pointerup', { pointerId: 1, clientX: 100, clientY: 100 });
    expect(actions).toEqual([]);
    dispatch(board, 'pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 100, clientY: 100 });
    input.setControlMode('buttons');
    dispatch(surface, 'pointerup', { pointerId: 2, clientX: 100, clientY: 100 });
    expect(actions).toEqual([]); expect(board.style.touchAction).toBe('');
  });
});
