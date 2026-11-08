import { BALANCE } from './game/config';

export type InputAction = 'left' | 'right' | 'rotate' | 'soft' | 'hard' | 'pause' | 'restart';

interface Hold {
  action: 'left' | 'right' | 'soft';
  elapsed: number;
  next: number;
}

const KEY_ACTIONS: Record<string, InputAction> = {
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'rotate', ArrowDown: 'soft',
  Space: 'hard', KeyP: 'pause', Escape: 'pause',
};
const ACTIONS = new Set<InputAction>(['left', 'right', 'rotate', 'soft', 'hard', 'pause', 'restart']);

/** One owner for keyboard/pointer listeners. Call update only with current frame time. */
export class InputController {
  enabled = true;
  private holds = new Map<string, Hold>();
  private pressedKeys = new Set<string>();
  private captures = new Map<number, HTMLElement>();
  private removers: Array<() => void> = [];
  private disposed = false;

  constructor(
    private onAction: (action: InputAction) => void,
    private canPlay: () => boolean = () => true,
    private canPause: () => boolean = () => true,
  ) {
    this.listen(window, 'keydown', this.keyDown as EventListener);
    this.listen(window, 'keyup', this.keyUp as EventListener);
    this.listen(window, 'pointerup', this.pointerEnd as EventListener);
    this.listen(window, 'pointercancel', this.pointerEnd as EventListener);
    this.listen(window, 'blur', () => this.reset());
    this.listen(window, 'orientationchange', () => this.reset());
    this.listen(document, 'visibilitychange', () => { if (document.hidden) this.reset(); });
    for (const button of document.querySelectorAll<HTMLElement>('[data-action]')) {
      const action = button.dataset.action as InputAction;
      if (!ACTIONS.has(action)) continue;
      button.style.touchAction = 'none';
      this.listen(button, 'pointerdown', ((event: PointerEvent) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (!this.allowed(action)) return;
        event.preventDefault();
        const source = `pointer:${event.pointerId}`;
        this.endPointer(event.pointerId);
        this.captures.set(event.pointerId, button);
        try { button.setPointerCapture?.(event.pointerId); } catch { /* The pointer may already be gone. */ }
        button.classList.add('is-held');
        this.start(source, action);
      }) as EventListener);
      this.listen(button, 'lostpointercapture', ((event: PointerEvent) => this.endPointer(event.pointerId)) as EventListener);
      // Enter/Space on a focused native button dispatches a click with detail=0.
      this.listen(button, 'click', ((event: MouseEvent) => {
        if (event.detail === 0 && this.allowed(action)) {
          event.preventDefault();
          this.onAction(action);
        }
      }) as EventListener);
      this.listen(button, 'contextmenu', event => event.preventDefault());
    }
  }

  private listen(target: EventTarget, name: string, handler: EventListener) {
    target.addEventListener(name, handler);
    this.removers.push(() => target.removeEventListener(name, handler));
  }

  private allowed(action: InputAction) {
    if (this.disposed) return false;
    if (action === 'pause') return this.canPause();
    if (action === 'restart') return true;
    return this.enabled && this.canPlay();
  }

  private editing(target: EventTarget | null) {
    const node = target as HTMLElement | null;
    return Boolean(node?.closest?.('input, textarea, select, [contenteditable="true"]'));
  }

  private keyDown = (event: KeyboardEvent) => {
    if (this.editing(event.target)) return;
    const action = KEY_ACTIONS[event.code];
    if (!action || !this.allowed(action)) return;
    // Gameplay controls must not turn Space into a click on a previously
    // focused rotate/movement button. Other visible UI keeps native activation.
    const interactive = (event.target as HTMLElement | null)?.closest?.<HTMLElement>('button, a');
    if (event.code === 'Space' && interactive && !interactive.closest('[hidden]')
      && interactive.getClientRects().length > 0 && !ACTIONS.has(interactive.dataset?.action as InputAction)) return;
    event.preventDefault();
    if (event.repeat || this.pressedKeys.has(event.code)) return;
    this.pressedKeys.add(event.code);
    this.start(`key:${event.code}`, action);
  };

  private keyUp = (event: KeyboardEvent) => {
    const wasPressed = this.pressedKeys.delete(event.code);
    this.removeHold(`key:${event.code}`);
    if (wasPressed) event.preventDefault();
  };

  private start(source: string, action: InputAction) {
    if (action === 'left' || action === 'right' || action === 'soft') {
      const previous = this.horizontalHold()?.[1];
      const continuing = action !== 'soft' && previous?.action === action;
      this.holds.set(source, { action, elapsed: continuing ? previous.elapsed : 0,
        next: continuing ? previous.next : action === 'soft' ? BALANCE.softRepeatMs : BALANCE.repeatDelayMs });
      // Keyboard and touch may hold the same direction together. They share one
      // repeat cadence instead of moving twice for the same held direction.
      if (continuing) return;
    }
    this.onAction(action);
  }

  private horizontalHold(): [string, Hold] | undefined {
    let latest: [string, Hold] | undefined;
    for (const entry of this.holds) if (entry[1].action !== 'soft') latest = entry;
    return latest;
  }

  private removeHold(source: string): void {
    const previous = this.horizontalHold();
    this.holds.delete(source);
    const next = this.horizontalHold();
    if (previous?.[0] !== source || !next) return;
    // Releasing one of two same-direction sources keeps its cadence. Returning
    // to the opposite still-held direction starts a fresh delay, without a jump.
    next[1].elapsed = next[1].action === previous[1].action ? previous[1].elapsed : 0;
    next[1].next = next[1].action === previous[1].action ? previous[1].next : BALANCE.repeatDelayMs;
  }

  private pointerEnd = (event: PointerEvent) => this.endPointer(event.pointerId);

  private endPointer(pointerId: number) {
    this.removeHold(`pointer:${pointerId}`);
    const button = this.captures.get(pointerId);
    this.captures.delete(pointerId);
    if (!button) return;
    if (![...this.captures.values()].includes(button)) button.classList.remove('is-held');
    try {
      if (button.hasPointerCapture?.(pointerId)) button.releasePointerCapture(pointerId);
    } catch { /* Capture may be released automatically by the browser. */ }
  }

  update(deltaMs: number) {
    if (!this.enabled || !this.canPlay() || this.disposed) {
      this.reset();
      return;
    }
    // Never catch up input after background suspension or a long main-thread stall.
    const delta = Math.min(Math.max(Number.isFinite(deltaMs) ? deltaMs : 0, 0), 100);
    const horizontalSource = this.horizontalHold()?.[0];
    for (const [source, hold] of this.holds) {
      if (!this.holds.has(source) || hold.action !== 'soft' && source !== horizontalSource) continue;
      hold.elapsed += delta;
      while (hold.elapsed >= hold.next && this.allowed(hold.action) && this.holds.has(source)) {
        hold.next += hold.action === 'soft' ? BALANCE.softRepeatMs : BALANCE.repeatIntervalMs;
        this.onAction(hold.action);
      }
    }
  }

  reset() {
    this.holds.clear();
    this.pressedKeys.clear();
    for (const pointerId of [...this.captures.keys()]) this.endPointer(pointerId);
  }

  destroy() {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
    this.removers.splice(0).forEach(remove => remove());
  }
}
