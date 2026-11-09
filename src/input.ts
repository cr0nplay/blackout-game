import { BALANCE } from './game/config';

export type InputAction = 'left' | 'right' | 'rotate' | 'soft' | 'hard' | 'pause' | 'restart';
export type ControlMode = 'buttons' | 'gestures';

interface Hold {
  action: 'left' | 'right' | 'soft';
  elapsed: number;
  next: number;
}
interface BoardGesture {
  pointerId: number;
  startX: number; startY: number; lastX: number; lastY: number; startedAt: number;
  axis: 'horizontal' | 'vertical' | null;
  horizontalStep: number; verticalStep: number;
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
  private controlMode: ControlMode = 'buttons';
  private board: HTMLElement | null;
  private oldBoardTouchAction: string;
  private gesture: BoardGesture | null = null;

  constructor(
    private onAction: (action: InputAction) => void,
    private canPlay: () => boolean = () => true,
    private canPause: () => boolean = () => true,
  ) {
    this.board = document.querySelector<HTMLElement>('#board-canvas');
    this.oldBoardTouchAction = this.board?.style.touchAction ?? '';
    if (this.board) {
      this.board.dataset.controlMode = this.controlMode;
      this.listen(this.board, 'pointerdown', this.gestureStart as EventListener);
      this.listen(this.board, 'lostpointercapture', ((event: PointerEvent) => this.cancelGesture(event.pointerId)) as EventListener);
    }
    this.listen(window, 'keydown', this.keyDown as EventListener);
    this.listen(window, 'keyup', this.keyUp as EventListener);
    this.listen(window, 'pointerup', this.pointerEnd as EventListener);
    this.listen(window, 'pointercancel', this.pointerEnd as EventListener);
    this.listen(window, 'pointermove', this.gestureMove as EventListener);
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
      // Keyboard/assistive activation has no pointer type. A real touch click
      // can also have detail=0, but pointerdown already dispatched its action.
      this.listen(button, 'click', ((event: MouseEvent) => {
        if (event.detail === 0 && !(event as PointerEvent).pointerType && this.allowed(action)) {
          event.preventDefault();
          this.onAction(action);
        }
      }) as EventListener);
      this.listen(button, 'contextmenu', event => event.preventDefault());
    }
  }

  setControlMode(mode: ControlMode): void {
    if (this.disposed) return;
    const next = mode === 'gestures' ? 'gestures' : 'buttons';
    if (next !== this.controlMode) this.reset();
    this.controlMode = next;
    if (this.board) {
      this.board.style.touchAction = next === 'gestures' ? 'none' : this.oldBoardTouchAction;
      this.board.dataset.controlMode = next;
    }
  }

  private gestureStart = (event: PointerEvent) => {
    if (!this.board || this.controlMode !== 'gestures' || this.gesture || !this.allowed('rotate')) return;
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    event.preventDefault();
    const rect = this.board.getBoundingClientRect();
    this.gesture = {
      pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      lastX: event.clientX, lastY: event.clientY, startedAt: event.timeStamp, axis: null,
      horizontalStep: Math.max(16, Math.min(48, rect.width / BALANCE.columns)),
      verticalStep: Math.max(14, Math.min(40, rect.height / BALANCE.rows)),
    };
    try { this.board.setPointerCapture?.(event.pointerId); } catch { /* Touch may end before capture. */ }
  };

  private gestureMove = (event: PointerEvent) => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!this.allowed('rotate') || this.controlMode !== 'gestures') { this.cancelGesture(); return; }
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    event.preventDefault();
    if (!gesture.axis) {
      const x = Math.abs(event.clientX - gesture.startX), y = Math.abs(event.clientY - gesture.startY);
      if (Math.max(x, y) < 8) return;
      gesture.axis = x >= y ? 'horizontal' : 'vertical';
    }
    // A drag selects one axis. It can never accidentally become a hard drop.
    if (gesture.axis === 'horizontal') {
      let steps = 0;
      while (steps < BALANCE.columns && Math.abs(event.clientX - gesture.lastX) >= gesture.horizontalStep && this.gesture === gesture && this.allowed('left')) {
        steps++;
        const direction = Math.sign(event.clientX - gesture.lastX);
        gesture.lastX += direction * gesture.horizontalStep;
        this.onAction(direction < 0 ? 'left' : 'right');
      }
      if (steps === BALANCE.columns) gesture.lastX = event.clientX;
    } else {
      // Upward movement only repositions the finger; it never rotates/drops.
      if (event.clientY < gesture.lastY) gesture.lastY = event.clientY;
      let steps = 0;
      while (steps < BALANCE.rows && event.clientY - gesture.lastY >= gesture.verticalStep && this.gesture === gesture && this.allowed('soft')) {
        steps++;
        gesture.lastY += gesture.verticalStep;
        this.onAction('soft');
      }
      if (steps === BALANCE.rows) gesture.lastY = event.clientY;
    }
  };

  private cancelGesture(pointerId?: number): void {
    const gesture = this.gesture;
    if (!gesture || pointerId !== undefined && pointerId !== gesture.pointerId) return;
    this.gesture = null;
    try {
      if (this.board?.hasPointerCapture?.(gesture.pointerId)) this.board.releasePointerCapture(gesture.pointerId);
    } catch { /* Browser may have released the touch itself. */ }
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

  private pointerEnd = (event: PointerEvent) => {
    this.endPointer(event.pointerId);
    const gesture = this.gesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const tap = event.type === 'pointerup' && !gesture.axis
      && Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) < 8
      && event.timeStamp - gesture.startedAt >= 0 && event.timeStamp - gesture.startedAt <= 350;
    this.cancelGesture(event.pointerId);
    if (tap && this.controlMode === 'gestures' && this.allowed('rotate')) this.onAction('rotate');
  };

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
    this.cancelGesture();
    this.holds.clear();
    this.pressedKeys.clear();
    for (const pointerId of [...this.captures.keys()]) this.endPointer(pointerId);
  }

  destroy() {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
    this.removers.splice(0).forEach(remove => remove());
    if (this.board) {
      this.board.style.touchAction = this.oldBoardTouchAction;
      delete this.board.dataset.controlMode;
    }
  }
}
